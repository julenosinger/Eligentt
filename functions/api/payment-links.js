import { ethers } from 'ethers';
import { RELAYER_CONFIG } from './shared-config.mjs';
import { checkPaymentLimit } from './rate-limit.mjs';
import { decimalToAtomic, isValidIdempotencyKey, canon } from './gateway/coordinator-util.js';

// Deterministic charge id from an idempotency key (SHA-256, server-authoritative).
async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Canonical payload fingerprint for conflict detection (same key + different payload → 409).
function canonicalPayload(body, feeBps) {
  return JSON.stringify([
    body.type || 'fixed',
    canon(String(body.amount || '')),
    canon(body.recipient || ''),
    canon(body.token || 'USDC'),
    canon(body.chain || 'Arc Mainnet'),
    canon(body.expiry || 'never'),
    canon(body.desc || ''),
    canon(body.label || 'Payment'),
    String(feeBps),
  ]);
}

// Exact atomic → decimal string (no float). Used to persist authoritative amounts.
function atomicToDecimal(atomic, dec) {
  const s = String(atomic).padStart(dec + 1, '0');
  const intPart = s.slice(0, -dec) || '0';
  const fracPart = s.slice(-dec);
  return dec > 0 ? intPart + '.' + fracPart : intPart;
}

function getCorsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || 'https://elligente.pages.dev').split(',').map(s => s.trim());
  const origin = request.headers.get('Origin') || '';
  const corsOrigin = allowed.includes(origin) ? origin : allowed[0];
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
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
async function requireSession(request, env) {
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
    const { label, amount, type, desc, recipient, token, chain, chainId: bodyChainId, expiry, idempotencyKey } = body;

    if (!recipient || !/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
      return new Response(JSON.stringify({ error: 'Invalid recipient address' }), { status: 400, headers });
    }

    const feeBps = RELAYER_CONFIG.PAYLINK_FEE_BPS || 200;
    let feeAmount = 0;
    let totalAmount = 0;
    let amountAtomic = '0';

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
    if (chain && typeof chain === 'string' && chain !== 'Arc Mainnet' && !nameToId[chain]) {
      return new Response(JSON.stringify({ error: 'Unsupported destination chain' }), { status: 400, headers });
    }

    // Step 2 — resolve decimals AFTER chain resolution (no duplicate/temp chainId).
    const _plTokenSym   = (typeof token === 'string' && token.trim()) ? token.trim().toUpperCase() : 'USDC';
    const _plChainEntry = registry[resolvedChainId];
    const _plTokenEntry = _plChainEntry ? (_plChainEntry.tokens[_plTokenSym] || _plChainEntry.tokens['USDC']) : null;
    const _plDecimals   = _plTokenEntry ? _plTokenEntry.decimals : 6;

    // Step 3 — EXACT fee math in atomic units (BigInt). Never Number/parseFloat/toFixed.
    if (type !== 'open') {
      amountAtomic = decimalToAtomic(String(amount == null ? '' : amount), _plDecimals);
      if (amountAtomic === null) {
        return new Response(JSON.stringify({ error: 'Invalid amount' }), { status: 400, headers });
      }
      const amountRaw = BigInt(amountAtomic);
      if (amountRaw <= 0n) {
        return new Response(JSON.stringify({ error: 'Invalid amount' }), { status: 400, headers });
      }
      const feeRaw   = (amountRaw * BigInt(feeBps)) / 10000n;
      const totalRaw = amountRaw + feeRaw;
      feeAmount   = Number(atomicToDecimal(feeRaw, _plDecimals));
      totalAmount = Number(atomicToDecimal(totalRaw, _plDecimals));
    }

    // Step 4 — idempotency: same intent → same id; same key + different payload → 409.
    const _idemKey     = (typeof idempotencyKey === 'string' && isValidIdempotencyKey(idempotencyKey)) ? idempotencyKey : null;
    const _payloadHash = _idemKey ? await sha256Hex(canonicalPayload({ label, amount, type, desc, recipient, token, chain, expiry }, feeBps)) : null;
    const id = _idemKey ? ('pl_' + (await sha256Hex('pl-idem:' + _idemKey)).slice(0, 28)) : ('pl_' + crypto.randomUUID());

    const KV = context.env.PAYMENT_LINKS;
    if (!KV) return new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers });

    // Idempotency: recover the original charge (same payload) or conflict (different payload).
    if (_idemKey) {
      const existingRaw = await KV.get(id);
      if (existingRaw) {
        let existing = null;
        try { existing = JSON.parse(existingRaw); } catch (_) {}
        if (existing && existing.payloadHash === _payloadHash) {
          return new Response(JSON.stringify({ ok: true, link: _publicView(existing), existed: true }), { status: 200, headers });
        }
        return new Response(JSON.stringify({ error: 'Idempotency key conflict' }), { status: 409, headers });
      }
    }

    let expiresAt = null;
    if (expiry && expiry !== 'never') {
      const map = { '24h': 86400000, '7d': 604800000, '30d': 2592000000 };
      if (map[expiry]) expiresAt = new Date(Date.now() + map[expiry]).toISOString();
    }

    const link = {
      id,
      // OWNERSHIP fields — server-side only, never from client body.
      userId:      auth.user ? auth.user.userId    : null,
      ownerEmail:  auth.user ? auth.user.email     : null,
      ownerWallet: auth.user ? (auth.user.walletAddress || null) : null,
      createdBy:   auth.user ? auth.user.userId    : 'anonymous',
      label:       label || 'Payment',
      amount:      type === 'open' ? 0 : Number(atomicToDecimal(BigInt(amountAtomic), _plDecimals)),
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
      // EXACT authoritative fields (atomic string + idempotency fingerprint).
      amountAtomic,
      payloadHash: _payloadHash,
    };

    const ttl = expiresAt
      ? Math.max(Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000) + 86400, 86400)
      : undefined;
    await KV.put(id, JSON.stringify(link), ttl ? { expirationTtl: ttl } : undefined);

    return new Response(JSON.stringify({ ok: true, link: _publicView(link) }), { status: 201, headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Server error' }), { status: 500, headers });
  }
}

// Strip ALL internal ownership/server fields from client response.
// userId, ownerEmail, ownerWallet, createdBy are server-side only.
function _publicView(link) {
  // eslint-disable-next-line no-unused-vars
  const { ownerEmail, ownerWallet, userId, createdBy, ...pub } = link;
  return pub;
}
