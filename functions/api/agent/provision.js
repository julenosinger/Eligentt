import { findByOwner, personalPair, verifyWallet } from '../agent-signer/_wallet.mjs';
import { verifySession } from '../agent-signer/_session.mjs';
/**
 * POST /api/agent/provision
 * ═══════════════════════════════════════════════════════════════════════
 * Provisions a per-user Circle developer-controlled wallet for authenticated
 * users who did not get one at registration (e.g. registered before this
 * feature was deployed, or when Circle was unavailable at signup time).
 *
 * Idempotent: if the user already has a Circle wallet, returns the existing one.
 *
 * Required: valid session (elligente_sid cookie or Authorization: Bearer).
 * Required secrets: CIRCLE_API_KEY, CIRCLE_ENTITY_SECRET.
 * Optional secret: CIRCLE_WALLET_SET_ID (shared wallet set; if absent, a new
 *   wallet set is created per user — fine for low volume).
 */

import { createUserWallet } from '../agent-signer/_circle.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control':'private, no-store', ...CORS },
  });
}

// Only coalesce concurrent work after authenticating each caller. Requests
// in different isolates still use the exact same provider idempotency keys.
const inflight = new WeakMap();
const busy = () => json({ok:false,error:'Wallet provisioning already in progress',inProgress: true},409);
const reconcile = () => json({ok:false,error:'wallet_reconciliation_required',reconcile: true},409);

export async function onRequest(context) {
  try { return await provision(context); }
  catch (_) { return json({ok:false,error:'identity_storage_unavailable'},503); }
}
async function provision({request,env}) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'Method not allowed' }, 405);
  }

  if (request.headers.get('Origin') && request.headers.get('Origin')!==new URL(request.url).origin &&
      !request.headers.has('Authorization')) return json({ok:false,error:'origin_mismatch'},403);
  const KV = env.AUTH_KV;
  if (!KV) return json({ ok: false, error: 'AUTH_KV not configured' }, 503);

  const session = await verifySession(env,request,true);
  if (session.reason === 'wallet_provisioning') return json({ok:false,error:'Wallet provisioning already in progress',inProgress: true},409);
  if (!session.ok) return json({ok:false,error:session.reason},session.status);
  const {user} = session;
  const active = inflight.get(KV) || new Set();
  if (active.has(user.id)) return busy();
  inflight.set(KV,active);
  active.add(user.id);
  try { return await reconcileOrCreate(request,env,session); }
  finally { active.delete(user.id); }
}

async function reconcileOrCreate(request,env,session) {
  const {user} = session;
  const KV = env.AUTH_KV;
  async function persist(walletId,address) {
    // Re-read before writing. Do not overwrite profile edits or another link.
    const live = JSON.parse(await KV.get('user:'+session.email));
    if (!live || live.id !== user.id || (live.email && live.email !== session.email) ||
        (live.circleWalletId && live.circleWalletId !== walletId) ||
        (live.circleWalletAddress && live.circleWalletAddress.toLowerCase() !== address.toLowerCase())) {
      throw Error('Account association changed');
    }
    if ('circleNeedsProvision' in live) live.circleNeedsProvision = false;
    await KV.put('user:'+session.email,JSON.stringify({...live,circleWalletId:walletId,circleWalletAddress:address}));
  }
  if (session.recovered) {
    try { await persist(user.circleWalletId,user.circleWalletAddress); }
    catch (_) { return json({ok:false,error:'wallet_reconciliation_required'},409); }
  }

  // Idempotent: already has a Circle wallet
  if (user.circleWalletId && user.circleWalletAddress) {
    // Plain retries report a saved link even during provider outages.
    // Explicit repairs and the separate status endpoint require live evidence.
    const restore = new URL(request.url).searchParams.get('mode') === 'restore';
    if (restore && !session.verifiedWallet) {
      const checked = await verifyWallet(env,{userId:user.id,walletId:user.circleWalletId,
        walletAddress:user.circleWalletAddress});
      if (checked.error) return json({ok:false,error:checked.error,reconcile:true},checked.status);
    }
    return json({
      ok: true,
      alreadyProvisioned: true,
      ownershipVerified: restore || !!session.verifiedWallet,
      walletId: user.circleWalletId,
      address: user.circleWalletAddress,
    });
  }

  if (new URL(request.url).searchParams.get('mode') === 'restore') {
    return json({ok:false,error:'wallet_reconciliation_required'},409);
  }

  if (user.auth?.verified!==true) return json({ok:false,error:'verification_required'},403);

  // Provision new Circle wallet — durable per-user state machine so concurrent
  // requests (double-click, multi-tab, OTP + explicit provision race, CF retry)
  // and ambiguous outcomes (Circle created but KV persist failed) resolve to ONE
  // logical wallet. The deterministic Circle idempotency key in createUserWallet
  // (derived from user.id) is the authoritative dedupe; this state machine adds
  // durable pending/done state + reconciliation and a fast 409 for in-flight
  // requests. It does NOT rely on KV atomicity (KV has no CAS).
  const stateKey = 'provision_state:' + user.id;

  // 1) Reconcile a prior completion whose user-record write failed.
  const stateRaw = await KV.get(stateKey);
  if (stateRaw) {
    let st;
    try { st = JSON.parse(stateRaw); } catch (_) { return json({ok:false,error:'wallet_reconciliation_required'},409); }
    // A concurrent completion can appear between the initial and second read.
    // Revalidate the owner, session and provider before persisting a repair.
    if (st && st.status === 'done' && st.walletId && st.address) {
      const latest = await verifySession(env,request,true);
      if (!latest.ok) return json({ok:false,error:latest.reason},latest.status);
      if (latest.user.id !== user.id || latest.user.circleWalletId !== st.walletId ||
          latest.user.circleWalletAddress?.toLowerCase() !== st.address.toLowerCase()) {
        return json({ok:false,error:'wallet_reconciliation_required'},409);
      }
      if (latest.recovered) await persist(st.walletId,st.address);
      return json({ok:true, alreadyProvisioned: true, walletId: st.walletId,address:st.address});
    }
    if (!st || !['provisioning','ambiguous'].includes(st.status)) {
      return json({ok:false,error:'wallet_reconciliation_required'},409);
    }
    if (st && st.status === 'provisioning' && (Date.now() - (st.startedAt || 0)) < 120000) {
      return json({ ok: false, error: 'Wallet provisioning already in progress', inProgress: true }, 409);
    }
    return reconcile();
  }

  if (!env.CIRCLE_API_KEY || !env.CIRCLE_ENTITY_SECRET) return json({ok:false,error:'circle_not_configured'},503);
  const owner = {userId:user.id,environment:env.GATEWAY_ENV || 'default'};
  const prior = await findByOwner(env,user.id);
  if (prior.error) return json({ok:false,error:prior.error},prior.status);
  // A remote match with no local evidence requires owner reconciliation.
  // In particular, never import an existing production account into Preview.
  if (prior.wallet) return reconcile();
  const attemptKey = 'circle_attempt:'+user.id;
  const linkKey = 'circle_link:'+user.id;
  if (await KV.get(attemptKey) || await KV.get(linkKey) || await KV.get('circle_failure:'+user.id)) return reconcile();

  // Recheck the session after the external lookup. An account change, a
  // completed write or a delayed provider response cannot authorize another POST.
  const current = await verifySession(env,request,true);
  if (!current.ok || current.user.id!==user.id || current.user.circleWalletId ||
      current.user.auth?.verified!==true) return reconcile();
  let submitted = false;
  async function beforeSubmit() {
    // Key retrieval and wallet-set creation can take seconds. Check again
    // at the wallet POST boundary, after any other tab could have signed out.
    const live = await verifySession(env,request,true);
    if (!live.ok || live.user.id!==user.id || live.user.auth?.verified!==true ||
        live.user.circleWalletId || live.user.circleWalletAddress) throw Error('Account changed');
    await KV.put(attemptKey,JSON.stringify({...owner,status:'provisioning',startedAt:Date.now()}));
    submitted = true;
    console.log('[Circle] step:circle_create_start');
  }
  let circleWallet;
  try {
    circleWallet = await createUserWallet(env, user.id, undefined, beforeSubmit);
  } catch (e) {
    // A failure before wallet submission is retryable. After the provider
    // boundary an unanswered request can only be recovered through evidence.
    if (!submitted) return json({ok:false,error:'wallet_provisioning_failed'},502);
    await KV.put('circle_failure:'+user.id,JSON.stringify({...owner,status: 'ambiguous',at:Date.now()}));
    return json({ ok: false, error: 'Circle wallet provisioning failed', reconcile: true }, 502);
  }
  if (!personalPair(env,circleWallet?.walletId,circleWallet?.address) || circleWallet.blockchain !== 'ARC' ||
      (circleWallet.refId && circleWallet.refId !== user.id)) return reconcile();

  const {walletId,address} = circleWallet;
  const candidate = {...owner,walletId,address};
  // Separate append-only keys avoid the KV per-key write rate limit. A
  // candidate cannot authorize anything without a matching provider GET.
  const previous = JSON.parse(await KV.get(linkKey));
  if (previous && (previous.walletId!==walletId || previous.userId!==user.id ||
      previous.environment!==owner.environment || previous.address?.toLowerCase()!==address.toLowerCase())) return reconcile();
  if (!previous) await KV.put(linkKey,JSON.stringify(candidate));
  const checked = await verifyWallet(env,{userId:user.id,walletId,walletAddress:address},true);
  if (checked.error) return json({ok:false,error:checked.error,reconcile:true},checked.status);
  try {
    await persist(walletId,address);
    // Compatibility cache only. The verified profile and the recovery link
    // survive expiry. Never publish "done" before both have been persisted.
    const receipt = JSON.stringify({ status: 'done', walletId: circleWallet.walletId, address,
      ...owner,doneAt:Date.now() });
    await KV.put(stateKey,receipt,{ expirationTtl: 86400 });
  } catch (_) {
    return json({ok:false,error:'wallet_persistence_unconfirmed',reconcile:true},503);
  }

  return json({
    ok: true,
    alreadyProvisioned: false,
    walletId: circleWallet.walletId,
    address: circleWallet.address,
  });
}

// Only the OTP/password handlers can schedule this for an account marked at
// verified signup. No GET, page load or wallet connection initiates creation.
export function resumeProvisioning(context,user,token) {
  const {env,request} = context;
  if (user.circleNeedsProvision!==true || user.auth?.verified!==true || user.circleWalletId || user.circleWalletAddress)
    return 'not_requested';
  if (!env.CIRCLE_API_KEY || !env.CIRCLE_ENTITY_SECRET) return 'not_configured';
  const task = onRequest({env,request:new Request(new URL('/api/agent/provision',request.url),{
    method:'POST',headers:{Authorization:'Bearer '+token}
  })}).then(async response=>{
    if (!response.ok) console.warn('[Circle] Account link needs verification',response.status);
    await response.body?.cancel();
  });
  if (!context.waitUntil) return task.then(()=> 'requested');
  context.waitUntil(task);
  return 'requested';
}
