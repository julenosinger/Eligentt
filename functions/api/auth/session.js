import { getAuthCors } from './_cors.mjs';

function mkJson(headers) {
  return (data, status = 200) => new Response(JSON.stringify(data), { status, headers });
}

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: getAuthCors(context.request, context.env) });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const json = mkJson(getAuthCors(request, env));
  const KV = env.AUTH_KV;
  if (!KV) return json({ error: 'AUTH_KV not configured' }, 503);

  // The cookie identifies the current browser login. A stale same-tab token
  // must not override a newer HttpOnly cookie or be returned in the response.
  const cookie = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)elligente_sid=([^;]+)/)?.[1];
  const bearer = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const token = cookie || bearer;
  if (!token || token.length < 32) {
    return json({ error: 'Invalid session token' }, 401);
  }

  try {
    const sessionRaw = await KV.get(`session:${token}`);
    if (!sessionRaw) {
      return json({ error: 'Session expired or invalid' }, 401);
    }

    const session = JSON.parse(sessionRaw);

    const end = Number(session.createdAt) + 86400000;
    if (!Number.isFinite(end) || Number(session.createdAt) > Date.now() || end <= Date.now() || (session.expiresAt != null && !(Number(session.expiresAt) > Date.now()))) {
      return json({ error: 'Session expired or invalid' }, 401);
    }
    const userRaw = await KV.get(`user:${session.email}`);
    if (!userRaw) {
      return json({ error: 'User not found' }, 404);
    }

    const user = JSON.parse(userRaw);
    if (!session.email || !session.userId || session.userId !== user.id || !user.wallet || (user.email && user.email !== session.email) ||
        (session.walletAddress && session.walletAddress.toLowerCase() !== user.wallet.address?.toLowerCase())) {
      return json({error:'Session identity changed'},401);
    }
    const circleLinked = !!(user.circleWalletId && user.circleWalletAddress &&
        (!session.circleWalletId || user.circleWalletId === session.circleWalletId) &&
        (!session.circleWalletAddress || user.circleWalletAddress.toLowerCase() === session.circleWalletAddress.toLowerCase()));
    const ownerId = env.OWNER_USER_ID || '';

    // Check custodial unlock state
    let custodialUnlocked = false;
    try {
      const unlockRaw = await KV.get(`unlock:${token}`);
      if (unlockRaw) {
        const unlock = JSON.parse(unlockRaw);
        custodialUnlocked = (Date.now() < unlock.expiresAt);
      }
    } catch (_) {}

    const headers = new Headers(getAuthCors(request, env));
    headers.set('Cache-Control','private, no-store');
    headers.set('Set-Cookie', `elligente_sid=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.max(0, Math.floor((Math.min(end, session.expiresAt ?? end) - Date.now()) / 1000))}`);

    return new Response(JSON.stringify({
      ok: true,
      custodialUnlocked,
      bearerMatched: !!bearer && token === bearer,
      profile: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatar: user.avatar,
        wallet: {
          address: user.wallet.address,
          type: user.wallet.type,
          network: user.wallet.network,
          chainId: user.wallet.chainId,
        },
        circleWallet: circleLinked ? {id:user.circleWalletId,address:user.circleWalletAddress} : null,
        auth: user.auth,
        stats: user.stats,
        permissions: {
          settings: !!(ownerId && user.id === ownerId),
        },
      },
    }), { status: 200, headers });
  } catch (_) {
    return json({error:'Session storage unavailable'},503);
  }
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const json = mkJson(getAuthCors(request, env));
  const KV = env.AUTH_KV;
  if (!KV) return json({ error: 'AUTH_KV not configured' }, 503);

  const cookie = request.headers.get('Cookie')?.match(/(?:^|;\s*)elligente_sid=([^;]+)/)?.[1]?.trim();
  const bearer = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  // A delayed logout from tab A must never revoke tab B's newer login.
  if (cookie && bearer && cookie !== bearer) return json({error:'Session identity changed'},409);
  const token = cookie || bearer;
  if (token && token.length >= 32) {
    await KV.delete(`session:${token}`);
    await KV.delete(`unlock:${token}`);
  }

  const headers = new Headers(getAuthCors(request, env));
  headers.set('Set-Cookie', 'elligente_sid=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');

  return new Response(JSON.stringify({ ok: true, message: 'Session destroyed' }), { status: 200, headers });
}
