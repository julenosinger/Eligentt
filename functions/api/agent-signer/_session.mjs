// Follow the login / restore contract. A public wallet address is only a
// consistency check, never a bearer credential or an account selector.
export function extractToken(request) {
  const auth = request.headers.get('Authorization');
  if (auth) return auth.match(/^Bearer\s+(\S+)$/i)?.[1] || '';
  return (request.headers.get('Cookie') || '').match(/(?:^|;\s*)elligente_sid=([^;]+)/)?.[1]?.trim() || '';
}

export async function verifySession(env, request) {
  const token = extractToken(request);
  const invalid = {ok:false,reason:'invalid_session',status:401};
  const unavailable = {ok:false,reason:'identity_storage_unavailable',status:503};
  if (token.length < 32) return invalid;
  if (!env.AUTH_KV?.get) return unavailable;
  try {
    const session = JSON.parse(await env.AUTH_KV.get('session:' + token));
    const now = Date.now();
    if (!session?.userId || !session.email || !(Number(session.createdAt) + 86400000 > now) ||
        Number(session.createdAt) > now || (session.expiresAt != null && !(Number(session.expiresAt) > now))) return invalid;
    const user = JSON.parse(await env.AUTH_KV.get('user:' + session.email));
    if (!user || user.id !== session.userId || (user.email && user.email !== session.email) ||
        (session.walletAddress && session.walletAddress.toLowerCase() !== user.wallet?.address?.toLowerCase()) ||
        (session.circleWalletId && session.circleWalletId !== user.circleWalletId) ||
        (session.circleWalletAddress && session.circleWalletAddress.toLowerCase() !== user.circleWalletAddress?.toLowerCase())) return invalid;
    return {...session,ok:true,user,token};
  } catch (_) {
    return unavailable;
  }
}

export async function resolveUserWallet(env, request) {
  const session = await verifySession(env,request);
  if (!session.ok) return {error:session.reason,status:session.status};
  const {user} = session;
  const personal = !!(user.circleWalletId && user.circleWalletAddress);
  return {
    apiKey: env.CIRCLE_API_KEY, email:session.email, userId:user.id,
    walletAddress:personal ? user.circleWalletAddress : '',
    walletId:personal ? user.circleWalletId : '',
    isPerUser:personal, needsProvision:!personal
  };
}
