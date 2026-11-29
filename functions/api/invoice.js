import { ethers } from 'ethers';
import { RELAYER_CONFIG } from './shared-config.mjs';
import { checkPaymentLimit } from './rate-limit.mjs';
import { decimalToAtomic, isValidIdempotencyKey, canon } from './gateway/coordinator-util.js';

async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function atomicToDecimal(atomic, dec) {
  const s = String(atomic).padStart(dec + 1, '0');
  const intPart = s.slice(0, -dec) || '0';
  const fracPart = s.slice(-dec);
  return dec > 0 ? intPart + '.' + fracPart : intPart;
}
function invoiceCanonicalPayload(body, feeBps) {
  return JSON.stringify([
    canon(String(body.amount || '')),
    canon(body.recipient || ''),
    canon(body.recipientName || ''),
    canon(body.desc || ''),
    canon(body.token || 'USDC'),
    canon(body.chain || 'Arc Mainnet'),
    canon(body.expiresAt || ''),
    canon(body.number || ''),
    String(feeBps),
  ]);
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

const TOKEN_RE = /^inv_[A-Za-z0-9_-]{6,64}$/;
const ADDR_RE  = /^0x[0-9a-fA-F]{40}$/;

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
// If AUTH_KV is absent in production, reject ALL mutations.
// We detect "dev-only" mode via an explicit opt-in env flag (DEV_AUTH_BYPASS=true).
// Never expose internals in the error response.
async function requireSession(request, env) {
  if (!env.AUTH_KV) {
    // Allow unauthenticated only when DEV_AUTH_BYPASS is explicitly set.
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
    const { id: clientId, idempotencyKey, number, label, amount, recipient, recipientName, desc, token, chain, chainId: bodyChainId, expiresAt } = body;

    if (!recipient || !ADDR_RE.test(recipient)) {
      return new Response(JSON.stringify({ error: 'Invalid recipient address' }), { status: 400, headers });
    }

    const feeBps = RELAYER_CONFIG.INVOICE_FEE_BPS || 200;

    // Resolve and validate destination chain against server-side registry.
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

    // Resolve decimals AFTER chain resolution.
    const _tokenSym   = (typeof token === 'string' && token.trim()) ? token.trim().toUpperCase() : 'USDC';
    const _chainEntry = registry[resolvedChainId];
    const _tokenEntry = _chainEntry ? (_chainEntry.tokens[_tokenSym] || _chainEntry.tokens['USDC']) : null;
    const _decimals   = _tokenEntry ? _tokenEntry.decimals : 6;

    // EXACT amount + SERVER-COMPUTED fee (BigInt). Never trust a client-sent fee.
    const amountAtomic = decimalToAtomic(String(amount == null ? '' : amount), _decimals);
    if (amountAtomic === null || BigInt(amountAtomic) <= 0n) {
      return new Response(JSON.stringify({ error: 'Invalid amount' }), { status: 400, headers });
    }
    const amountRaw = BigInt(amountAtomic);
    const feeRaw    = (amountRaw * BigInt(feeBps)) / 10000n;
    const totalRaw  = amountRaw + feeRaw;
    const recipientAmount = Number(atomicToDecimal(amountRaw, _decimals));
    const fee             = Number(atomicToDecimal(feeRaw, _decimals));
    const totalAmount     = Number(atomicToDecimal(totalRaw, _decimals));

    // Idempotency: deterministic id from the key, or accept a valid client id (backward compat).
    const _idemKey     = (typeof idempotencyKey === 'string' && isValidIdempotencyKey(idempotencyKey)) ? idempotencyKey : null;
    const _payloadHash = _idemKey ? await sha256Hex(invoiceCanonicalPayload({ amount, recipient, recipientName, desc, token, chain, expiresAt, number }, feeBps)) : null;
    const id = _idemKey
      ? ('inv_' + (await sha256Hex('inv-idem:' + _idemKey)).slice(0, 24))
      : ((clientId && TOKEN_RE.test(clientId)) ? clientId : ('inv_' + crypto.randomUUID()));

    const KV = context.env.PAYMENT_LINKS;
    if (!KV) return new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers });

    // Idempotency + ownership: same key + same payload → recover; different owner/payload → 409.
    const existingRaw = await KV.get(id);
    if (existingRaw) {
      let existing = null;
      try { existing = JSON.parse(existingRaw); } catch (_) {}
      const ownerId = auth.user ? auth.user.userId : null;
      const recordOwner = existing && existing.userId ? existing.userId : null;
      if (recordOwner !== ownerId) {
        return new Response(JSON.stringify({ error: 'Invoice ID conflict' }), { status: 409, headers });
      }
      if (_idemKey && existing && existing.payloadHash && existing.payloadHash !== _payloadHash) {
        return new Response(JSON.stringify({ error: 'Idempotency key conflict' }), { status: 409, headers });
      }
      if (_idemKey && existing && existing.payloadHash === _payloadHash) {
        return new Response(JSON.stringify({ ok: true, link: _publicView(existing), existed: true }), { status: 200, headers });
      }
      if (existing && existing.status === 'Paid') {
        return new Response(JSON.stringify({ ok: true, link: _publicView(existing), existed: true }), { status: 200, headers });
      }
    }

    let expiry = 'never';
    let expiresAtIso = null;
    if (expiresAt) {
      const d = new Date(expiresAt);
      if (!isNaN(d.getTime())) { expiresAtIso = d.toISOString(); expiry = 'date'; }
    }

    const link = {
      id,
      kind: 'invoice',
      type: 'fixed',
      // OWNERSHIP fields — server-side, never from client body.
      userId:      auth.user ? auth.user.userId    : null,
      ownerEmail:  auth.user ? auth.user.email     : null,
      ownerWallet: auth.user ? (auth.user.walletAddress || null) : null,
      createdBy:   auth.user ? auth.user.userId    : 'anonymous',
      number:      typeof number === 'string' ? number.slice(0, 64) : '',
      label:       typeof label === 'string' && label.trim() ? label.trim().slice(0, 120) : 'Invoice',
      recipientName: typeof recipientName === 'string' ? recipientName.slice(0, 120) : '',
      desc:        typeof desc === 'string' ? desc.slice(0, 500) : '',
      amount:      recipientAmount,
      feeAmount:   fee,
      totalAmount,
      feeBps,
      feeReceiver: RELAYER_CONFIG.TREASURY_VAULT,
      recipient,
      token:       _tokenSym,
      tokenDecimals: _decimals,
      chain:       resolvedChain,
      chainId:     resolvedChainId,
      expiry,
      expiresAt:   expiresAtIso,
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

    const ttl = expiresAtIso
      ? Math.max(Math.ceil((new Date(expiresAtIso).getTime() - Date.now()) / 1000) + 86400, 86400)
      : undefined;
    await KV.put(id, JSON.stringify(link), ttl ? { expirationTtl: ttl } : undefined);

    return new Response(JSON.stringify({ ok: true, link: _publicView(link) }), { status: 201, headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Server error' }), { status: 500, headers });
  }
}

// Strip ALL internal ownership/server fields before sending to client.
// userId, ownerEmail, ownerWallet, createdBy are server-side only.
function _publicView(link) {
  // eslint-disable-next-line no-unused-vars
  const { ownerEmail, ownerWallet, userId, createdBy, ...pub } = link;
  return pub;
}
