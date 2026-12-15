import { personalPair } from '../agent-signer/_wallet.mjs';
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

  const KV = env.AUTH_KV;
  if (!KV) return json({ ok: false, error: 'AUTH_KV not configured' }, 503);

  const session = await verifySession(env,request,true);
  if (session.reason === 'wallet_provisioning') return json({ok:false,error:'Wallet provisioning already in progress',inProgress: true},409);
  if (!session.ok) return json({ok:false,error:session.reason},session.status);
  const {user} = session;
  async function persist(walletId,address) {
    // Re-read before writing. Do not overwrite profile edits or another link.
    const live = JSON.parse(await KV.get('user:'+session.email));
    if (!live || live.id !== user.id || (live.email && live.email !== session.email) ||
        (live.circleWalletId && live.circleWalletId !== walletId) ||
        (live.circleWalletAddress && live.circleWalletAddress.toLowerCase() !== address.toLowerCase())) {
      throw Error('Account association changed');
    }
    await KV.put('user:'+session.email,JSON.stringify({...live,circleWalletId:walletId,circleWalletAddress:address}));
  }
  if (session.recovered) {
    try { await persist(user.circleWalletId,user.circleWalletAddress); }
    catch (_) { return json({ok:false,error:'wallet_reconciliation_required'},409); }
  }

  // Idempotent: already has a Circle wallet
  if (user.circleWalletId && user.circleWalletAddress) {
    return json({
      ok: true,
      alreadyProvisioned: true,
      walletId: user.circleWalletId,
      address: user.circleWalletAddress,
    });
  }

  if (new URL(request.url).searchParams.get('mode') === 'restore') {
    return json({ok:false,error:'wallet_reconciliation_required'},409);
  }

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
    // Stale 'provisioning' or 'ambiguous' → fall through. The deterministic
    // idempotency key makes the re-create below a get-or-create (no duplicate).
  }

  if (!env.CIRCLE_API_KEY || !env.CIRCLE_ENTITY_SECRET) return json({ok:false,error:'circle_not_configured'},503);
  // 2) Mark provisioning (durable; TTL covers the slowest Circle attempt).
  await KV.put(stateKey, JSON.stringify({ status: 'provisioning', startedAt: Date.now() }), { expirationTtl: 600 });

  let circleWallet;
  try {
    circleWallet = await createUserWallet(env, user.id);
  } catch (e) {
    // Ambiguous: Circle may have created the wallet but the response is
    // inconclusive. Record 'ambiguous' — do NOT create a replacement wallet here.
    // A retry reuses the same deterministic idempotency key and reconciles.
    await KV.put(stateKey, JSON.stringify({ status: 'ambiguous', startedAt: Date.now() }), { expirationTtl: 600 });
    return json({ ok: false, error: 'Circle wallet provisioning failed', reconcile: true }, 502);
  }

  if (!personalPair(env,circleWallet?.walletId,circleWallet?.address) || circleWallet.blockchain !== 'ARC' ||
      (circleWallet.refId && circleWallet.refId !== user.id)) {
    return json({ok:false,error:'wallet_reconciliation_required',reconcile:true},409);
  }
  const receipt = JSON.stringify({ status: 'done', walletId: circleWallet.walletId, address: circleWallet.address,
    userId:user.id,doneAt:Date.now() });
  try {
    await KV.put(stateKey,receipt,{ expirationTtl: 86400 });
    await persist(circleWallet.walletId,circleWallet.address);
  } catch (_) {
    // Keep the reconciliation evidence beyond the normal cache TTL if the
    // profile write failed. Never retry a creation in this request.
    await KV.put(stateKey,receipt);
    return json({ok:false,error:'wallet_persistence_unconfirmed',reconcile:true},503);
  }

  return json({
    ok: true,
    alreadyProvisioned: false,
    walletId: circleWallet.walletId,
    address: circleWallet.address,
  });
}
