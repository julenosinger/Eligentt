import { units, decimal, digest } from '../lib/billing-amounts.mjs';
import { RELAYER_CONFIG } from './shared-config.mjs';
import { checkPaymentLimit } from './rate-limit.mjs';

function getCorsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || 'https://elligente.pages.dev').split(',').map(s => s.trim());
  const origin = request.headers.get('Origin') || '';
  const corsOrigin = allowed.includes(origin) ? origin : allowed[0];
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key',
    'Content-Type': 'application/json',
  };
}

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: getCorsHeaders(context.request, context.env) });
}

function extractSessionToken(request) {
  const auth = request.headers.get('Authorization') || '';
  const bearer = auth.replace('Bearer ', '').trim();
  if (bearer && bearer.length >= 32) return bearer;
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(/elligente_sid=([^;]+)/);
  return m ? m[1].trim() : '';
}

// SECURITY — FAIL CLOSED:
// Absent AUTH_KV in production = 503, never open access.
// DEV_AUTH_BYPASS=true is the only explicit dev opt-out.
export async function requireSession(request, env) {
  if (!env.AUTH_KV) {
    if (env.DEV_AUTH_BYPASS === 'true') return { ok: true, user: null };
    return { ok: false, status: 503, error: 'Authentication service unavailable' };
  }
  const token = extractSessionToken(request);
  if (!token || token.length < 32) {
    return { ok: false, status: 401, error: 'Unauthorized — please log in' };
  }
  const raw = await env.AUTH_KV.get('session:' + token);
  if (!raw) {
    return { ok: false, status: 401, error: 'Session expired or invalid' };
  }
  let session;
  try { session = JSON.parse(raw); } catch (_) {
    return { ok: false, status: 401, error: 'Session corrupt' };
  }
  if (!session.userId || !session.email) {
    return { ok: false, status: 401, error: 'Session invalid' };
  }
  return { ok: true, user: session };
}

export async function onRequestPost(context) {
  const headers = getCorsHeaders(context.request, context.env);

  const auth = await requireSession(context.request, context.env);
  if (!auth.ok) {
    return new Response(JSON.stringify({ error: auth.error }), { status: auth.status, headers });
  }

  const clientIP = context.request.headers.get('CF-Connecting-IP') || context.request.headers.get('X-Forwarded-For') || 'unknown';
  const rateCheck = await checkPaymentLimit(context.env.RATE_LIMIT_KV, clientIP);
  if (!rateCheck.allowed) {
    return new Response(JSON.stringify({ error: 'Rate limit exceeded', retryAfter: rateCheck.retryAfter }), {
      status: 429, headers: { ...headers, 'Retry-After': String(rateCheck.retryAfter) },
    });
  }

  try {
    const body = await context.request.json();
    const { label, amount, type, desc, recipient, token, chain, chainId: bodyChainId, expiry } = body;

    if (!recipient || /^0x0{40}$/i.test(recipient) || !/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
      return new Response(JSON.stringify({ error: 'Invalid recipient address' }), { status: 400, headers });
    }
    if (type !== 'open' && (!amount || amount <= 0)) {
      return new Response(JSON.stringify({ error: 'Invalid amount' }), { status: 400, headers });
    }

    const feeBps = RELAYER_CONFIG.PAYLINK_FEE_BPS || 200;
    let feeAmount = 0;
    let totalAmount = 0;

    // Step 1 — resolve destination chain (single source of truth).
    const nameToId = RELAYER_CONFIG.CHAIN_NAME_TO_ID || {};
    const registry  = RELAYER_CONFIG.CHAIN_REGISTRY || {};
    let resolvedChainId = RELAYER_CONFIG.ARC_CHAIN_ID;
    let resolvedChain   = 'Arc Mainnet';
    if (chain && typeof chain === 'string' && nameToId[chain]) {
      resolvedChainId = nameToId[chain];
      resolvedChain   = chain;
    } else if (bodyChainId && registry[Number(bodyChainId)]) {
      resolvedChainId = Number(bodyChainId);
      resolvedChain   = registry[resolvedChainId].name;
    }
    if ((bodyChainId != null && Number(bodyChainId) !== resolvedChainId) ||
        (chain && !Object.hasOwn(nameToId, chain) && chain !== 'Arc Mainnet')) {
      return new Response(JSON.stringify({ error: 'Unsupported destination chain' }), { status: 400, headers });
    }

    // Step 2 — resolve decimals AFTER chain resolution (no duplicate/temp chainId).
    const _plTokenSym = (token || 'USDC').trim().toUpperCase();
    const entry = registry[resolvedChainId]?.tokens[_plTokenSym];
    if (!entry?.address) return Response.json({error:'Unsupported token'}, {status:400,headers});
    const _plDecimals = entry.decimals;
    let exactAmount = 0;
    if (type !== 'open') {
      const amountRaw = units(amount, _plDecimals);
      if (!amountRaw) throw new RangeError('Zero payment');
      const feeRaw = amountRaw * BigInt(feeBps) / 10000n;
      exactAmount = decimal(amountRaw, _plDecimals);
      feeAmount = decimal(feeRaw, _plDecimals);
      totalAmount = decimal(amountRaw + feeRaw, _plDecimals);
    }

    const key = context.request.headers.get('Idempotency-Key');
    if (key !== null && !/^[A-Za-z0-9_-]{8,128}$/.test(key))
      return Response.json({error:'Invalid idempotency key'},{status:400,headers});
    const id = 'pl_' + (key ? digest([auth.user?.userId,auth.user?.walletAddress,key]).slice(2) : crypto.randomUUID());
    const requestDigest = digest([label,exactAmount,type,desc,recipient,_plTokenSym,resolvedChainId,expiry]);

    let expiresAt = null;
    if (expiry && expiry !== 'never') {
      const map = { '24h': 86400000, '7d': 604800000, '30d': 2592000000 };
      if (map[expiry]) expiresAt = new Date(Date.now() + map[expiry]).toISOString();
    }

    const link = {
      id, requestDigest,
      // OWNERSHIP fields — server-side only, never from client body.
      userId:      auth.user ? auth.user.userId    : null,
      ownerEmail:  auth.user ? auth.user.email     : null,
      ownerWallet: auth.user ? (auth.user.walletAddress || null) : null,
      createdBy:   auth.user ? auth.user.userId    : 'anonymous',
      label:       label || 'Payment',
      amount:      exactAmount,
      feeAmount,
      totalAmount,
      feeBps,
      feeReceiver: RELAYER_CONFIG.TREASURY_VAULT,
      type:        type || 'fixed',
      desc:        desc || '',
      recipient,
      token:       _plTokenSym,
      tokenDecimals: _plDecimals,
      chain:       resolvedChain,
      chainId:     resolvedChainId,
      expiry:      expiry || 'never',
      expiresAt,
      status:      'Active',
      payments:    0,
      scans:       0,
      created:     new Date().toISOString(),
      paidTx:      null,
      paidBy:      null,
      paidAt:      null,
    };

    const KV = context.env.PAYMENT_LINKS;
    if (!KV) return new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers });

    if (key) {
      const previous = await KV.get(id);
      if (previous) {
        const stored = JSON.parse(previous);
        if (stored.userId !== link.userId || stored.requestDigest !== requestDigest)
          return Response.json({error:'Payment request conflict'},{status:409,headers});
        return Response.json({ok:true,existed:true,link:_publicView(stored)},{headers});
      }
    }
    const ttl = expiresAt
      ? Math.max(Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000) + 86400, 86400)
      : undefined;
    await KV.put(id, JSON.stringify(link), ttl ? { expirationTtl: ttl } : undefined);

    return new Response(JSON.stringify({ ok: true, link: _publicView(link) }), { status: 201, headers });
  } catch (e) {
    if (e instanceof RangeError || e.code === 'NUMERIC_FAULT') return Response.json({error:'Invalid amount or precision'},{status:400,headers});
    return new Response(JSON.stringify({ error: 'Server error' }), { status: 500, headers });
  }
}

// Strip ALL internal ownership/server fields from client response.
// userId, ownerEmail, ownerWallet, createdBy are server-side only.
function _publicView(link) {
  // eslint-disable-next-line no-unused-vars
  const { ownerEmail, ownerWallet, userId, createdBy, requestDigest, ...pub } = link;
  return pub;
}
