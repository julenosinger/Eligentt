// The Circle wallet belongs to the authenticated account. A provider error
// never constitutes evidence that a wallet is absent.
import { W3S_BASE, CANONICAL_CIRCLE_WALLET } from './_circle.js';

export const sameAddress = (a,b) => typeof a === 'string' && typeof b === 'string' &&
  /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a) && a.toLowerCase() === b.toLowerCase();

export function personalPair(env,id,address) {
  return typeof id==='string' && /^[\w-]+$/.test(id) && sameAddress(address,address) &&
    id!==env.CIRCLE_WALLET_ID && !sameAddress(address,env.CIRCLE_WALLET_ADDRESS) &&
    !sameAddress(address,CANONICAL_CIRCLE_WALLET);
}

export async function readCircle(env,path) {
  if (!env.CIRCLE_API_KEY) return {error:'circle_not_configured',status:503};
  try {
    const response = await fetch(W3S_BASE + path, {
      headers:{Authorization:'Bearer '+env.CIRCLE_API_KEY,Accept:'application/json'},
      redirect:'manual',signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const error = [401,403].includes(response.status) ? 'circle_credentials_rejected' :
        response.status === 404 ? 'circle_record_unavailable' : 'circle_unavailable';
      return {error,status:502};
    }
    const {data} = await response.json().catch(()=>({}));
    if (!data || typeof data!=='object' || Array.isArray(data)) return {error:'circle_response_invalid',status:502};
    return {data};
  } catch (_) { return {error:'circle_unavailable',status:502}; }
}

// A provider reference is only a search key. A unique result still requires
// an independent GET by id and local account evidence before any repair.
export async function findByOwner(env,userId) {
  const res = await readCircle(env,'/wallets?refId='+encodeURIComponent(userId)+'&pageSize=2');
  if (res.error) return res;
  const rows = res.data.wallets;
  if (!Array.isArray(rows)) return {error:'circle_response_invalid',status:502};
  if (!rows.length) return {wallet:null};
  const w = rows[0];
  if (rows.length!==1 || w?.refId!==userId || w.blockchain!=='ARC' || !personalPair(env,w.id,w.address))
    return {error:'wallet_reconciliation_required',status:409};
  return {wallet:w};
}

export async function verifyWallet(env,{userId,walletId,walletAddress},requireOwner=false) {
  if (!personalPair(env,walletId,walletAddress)) {
    return {error:'wallet_identity_conflict',status:409};
  }
  const result = await readCircle(env,'/wallets/'+encodeURIComponent(walletId));
  if (result.error) return result;
  const w = result.data.wallet;
  if (w?.id !== walletId || !sameAddress(w.address,walletAddress) ||
      ((requireOwner || w.refId) && w.refId !== userId)) return {error:'wallet_identity_conflict',status:409};
  if (w.custodyType && w.custodyType !== 'DEVELOPER') return {error:'wallet_identity_conflict',status:409};
  if (w.blockchain !== 'ARC') return {error:'wallet_network_mismatch',status:409};
  return {wallet:{id:w.id,address:w.address,state:w.state || 'UNKNOWN',blockchain:w.blockchain,accountType:w.accountType}};
}

// A completed server-side provisioning record is keyed by immutable user ID.
// A session hint alone requires the independent refId created by createUserWallet.
// GETs can recover the association without a write. Only the authenticated
// provision endpoint may persist a verified repair.
export async function resolveAssociation(env,user,session) {
  const conflict = {ok:false,reason:'wallet_reconciliation_required',status:409};
  const id = user.circleWalletId, address = user.circleWalletAddress;
  const savedId = session.circleWalletId, savedAddress = session.circleWalletAddress;
  if ((id && savedId && id !== savedId) ||
      (address && savedAddress && !sameAddress(address,savedAddress))) return {ok:false,reason:'invalid_session',status:401};
  // The non-expiring link survives a failed profile write and a lost
  // provisioning response. Never resolve contradictory local evidence.
  const kv = env.AUTH_KV;
  const linkRaw = await kv.get('circle_link:'+user.id);
  const link = linkRaw == null ? null : JSON.parse(linkRaw);
  if (linkRaw != null && (link?.userId!==user.id || link.environment!==(env.GATEWAY_ENV || 'default') ||
      !personalPair(env,link.walletId,link.address) || (id && id!==link.walletId) ||
      (address && !sameAddress(address,link.address)))) return conflict;
  const raw = await kv.get('provision_state:'+user.id);
  const record = raw == null ? null : JSON.parse(raw);
  if (raw!=null && (!record?.status || (record.userId && record.userId!==user.id) ||
      !['done','provisioning','ambiguous'].includes(record.status))) return conflict;
  const done = record?.status === 'done';
  if (record?.environment && record.environment !== (env.GATEWAY_ENV || 'default')) return conflict;
  if (id && address) {
    if (!personalPair(env,id,address) || (done && (record.walletId !== id ||
        !sameAddress(record.address,address)))) return conflict;
    return {ok:true,user};
  }
  if (done && link && (link.walletId!==record.walletId || !sameAddress(link.address,record.address))) return conflict;
  let walletId = done ? record.walletId : link?.walletId || id || savedId;
  let walletAddress = done ? record.address : link?.address || address || savedAddress;
  if (!done && !link && !walletId) {
    const [sent,failed] = await Promise.all([kv.get('circle_attempt:'+user.id),kv.get('circle_failure:'+user.id)]);
    const attempt = JSON.parse(sent ?? 'null'), failure = JSON.parse(failed ?? 'null');
    // Eventual consistency can expose the failure before the attempt marker.
    // Either one requires reconciliation, even if the other is unreadable.
    if ((sent != null && attempt?.status !== 'provisioning') || (failed != null && failure?.status !== 'ambiguous') ||
        [attempt,failure].some(m=>m && (m.userId!==user.id || m.environment!==(env.GATEWAY_ENV || 'default')))) return conflict;
    if (!record && !attempt && !failure && !walletAddress) return {ok:true,user};
    const marker = record || attempt;
    if (marker?.status === 'provisioning' && Date.now()-marker.startedAt < 120000 && !failure) return {ok:false,reason:'wallet_provisioning',status:409};
    // Never interpret a stale intent or lost POST response as a free slot.
    // Addresses without an ID must also match the provider's account refId.
    const lookup = await findByOwner(env,user.id);
    if (lookup.error) return {ok:false,reason:lookup.error,status:lookup.status};
    if (!lookup.wallet) return conflict;
    walletId = lookup.wallet.id;
    walletAddress = lookup.wallet.address;
  }
  // A partial identifier is not permission to re-provision. Require the
  // provider's matching refId to recover a missing address.
  if (!done && walletId && !walletAddress && /^[\w-]+$/.test(walletId) && walletId!==env.CIRCLE_WALLET_ID) {
    const lookup = await readCircle(env,'/wallets/'+encodeURIComponent(walletId));
    if (lookup.error) return {ok:false,reason:lookup.error,status:lookup.status};
    walletAddress = lookup.data.wallet?.address;
  }
  if (!walletId || !walletAddress || (record?.userId && record.userId !== user.id) ||
      [id,savedId].some(x=>x && x!==walletId) ||
      [address,savedAddress].some(x=>x && !sameAddress(x,walletAddress))) return conflict;
  const remote = await verifyWallet(env,{userId:user.id,walletId,walletAddress},!done || !!link);
  if (remote.error) return {ok:false,reason:remote.error,status:remote.status};
  return {ok:true,user:{...user,circleWalletId:walletId,circleWalletAddress:walletAddress},
    recovered:true,verifiedWallet:remote.wallet};
}

export async function checkSignerWallet(env,session) {
  const {user} = session;
  const result = session.verifiedWallet ? {wallet:session.verifiedWallet} :
    await verifyWallet(env,{userId:user.id,walletId:user.circleWalletId,walletAddress:user.circleWalletAddress});
  if (result.error) return result;
  if (result.wallet.state!=='LIVE') return {error:'wallet_not_active',status:409};
  return result;
}
