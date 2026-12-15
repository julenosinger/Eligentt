import {resolveAssociation} from './_wallet.mjs';
// Follow the login / restore contract. A public wallet address is only a
// consistency check, never a bearer credential or an account selector.
export function extractToken(request) {
  const auth = request.headers.get('Authorization');
  if (auth) return auth.match(/^Bearer\s+(\S+)$/i)?.[1] || '';
  return (request.headers.get('Cookie') || '').match(/(?:^|;\s*)elligente_sid=([^;]+)/)?.[1]?.trim() || '';
}

export async function verifySession(env, request, forAgent = false) {
  const token = extractToken(request);
  const invalid = {ok:false,reason:'invalid_session',status:401,sessionState:'invalid'};
  const unavailable = {ok:false,reason:'identity_storage_unavailable',status:503};
  const cookie = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)elligente_sid=([^;]+)/)?.[1]?.trim();
  if (!cookie && !request.headers.get('Authorization')) return {...invalid,sessionState:'anonymous'};
  if (token.length < 32 || (cookie && token !== cookie)) return invalid;
  if (!env.AUTH_KV?.get) return unavailable;
  try {
    const session = JSON.parse(await env.AUTH_KV.get('session:' + token));
    const now = Date.now();
    if (session && (Number(session.createdAt)+86400000 <= now || (session.expiresAt != null && Number(session.expiresAt) <= now)))
      return {...invalid,sessionState:'expired'};
    if (!session?.userId || !session.email || !(Number(session.createdAt) + 86400000 > now) ||
        Number(session.createdAt) > now || (session.expiresAt != null && !(Number(session.expiresAt) > now))) return invalid;
    const user = JSON.parse(await env.AUTH_KV.get('user:' + session.email));
    if (!user) return {...invalid,sessionState:'account_missing'};
    if (user.id !== session.userId || (user.email && user.email !== session.email) ||
        (session.walletAddress && session.walletAddress.toLowerCase() !== user.wallet?.address?.toLowerCase())) return invalid;
    if (forAgent) {
      const linked = await resolveAssociation(env,user,session);
      if (!linked.ok) return linked;
      return {...session,...linked,token};
    }
    if ((session.circleWalletId && session.circleWalletId !== user.circleWalletId) ||
        (session.circleWalletAddress && session.circleWalletAddress.toLowerCase() !== user.circleWalletAddress?.toLowerCase())) return invalid;
    return {...session,ok:true,user,token};
  } catch (_) {
    return unavailable;
  }
}

export async function resolveUserWallet(env, request) {
  const session = await verifySession(env,request,true);
  if (!session.ok) return {error:session.reason,status:session.status,sessionState:session.sessionState};
  const {user} = session;
  const personal = !!(user.circleWalletId && user.circleWalletAddress);
  return {
    apiKey: env.CIRCLE_API_KEY, email:session.email, userId:user.id,
    walletAddress:personal ? user.circleWalletAddress : '',
    walletId:personal ? user.circleWalletId : '',
    isPerUser:personal, needsProvision:!personal, verifiedWallet:session.verifiedWallet, recovered:!!session.recovered,
    expiresAt:Math.min(Number(session.createdAt)+86400000,session.expiresAt ?? Infinity)
  };
}
