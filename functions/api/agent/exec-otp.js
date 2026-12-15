/**
 * POST /api/agent/exec-otp
 *
 * Two-phase endpoint for email OTP-based execution authorization:
 *
 *   Phase 1 — request:  { action: 'request', intentId, operation, amount, asset, destination }
 *             → sends 6-digit OTP to the authenticated user's email
 *             → returns { ok: true, sent: true, expiresIn: 300 }
 *
 *   Phase 2 — verify:   { action: 'verify', intentId, code }
 *             → validates OTP, returns a signed execution token
 *             → returns { ok: true, execToken, circleWalletId, circleWalletAddress }
 *
 * The execToken is a short-lived (5 min) HMAC-signed claim that the Autonoma
 * execution path accepts in place of the front-end authorization object.
 * It binds: intentId + userId + circleWalletId + operation + amount + expiresAt.
 *
 * SECURITY:
 *   - OTP stored only as salted PBKDF2 hash in KV (TTL 5 min)
 *   - Max 3 attempts per intentId before lockout (1 min)
 *   - execToken is HMAC-SHA256 signed with AUTH_SECRET — forgery requires the secret
 *   - execToken expires in 5 minutes and is single-use (consumed on verify)
 */

import { verifySession } from '../agent-signer/_session.mjs';
import { timingSafeEqualHex } from '../core/application-secret.mjs';
import { challenge, fingerprint } from '../../lib/auth-challenge.mjs';
import { sendCode } from '../../lib/otp-mail.mjs';

function mkJson(corsH) {
  return (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control':'private, no-store',
      'Access-Control-Allow-Origin': '*' }, corsH),
  });
}

// ── Crypto helpers ──────────────────────────────────────────────────────────

function randomDigits(n) {
  // Rejection sampling avoids modulo bias in six-digit codes.
  let digits = '';
  while (digits.length < n) {
    for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) {
      if (b < 250) digits += b % 10;
      if (digits.length === n) break;
    }
  }
  return digits;
}

function randomHex(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hashOTP(code, salt) {
  const enc = new TextEncoder();
  const mat = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, mat, 256);
  return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSign(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Use an independent one-time gate per accepted code in Preview. Stale KV
// reads cannot turn an already consumed code into a second authorization.
async function redeem(env, key, salt, valid) {
  return challenge(env, key + ':' + salt, {action:'attempt',salt,valid});
}

async function deliverExecOTP(env, email, code, operation, amount, asset) {
  const opLabel = operation ? operation.charAt(0).toUpperCase() + operation.slice(1) : 'Operation';
  const amtLabel = amount ? ` ${amount} ${asset || 'USDC'}` : '';
  const subject = `Elligentt — confirm your ${opLabel}`;
  const text = `Your Elligentt authorization code for ${opLabel}${amtLabel} is ${code}. It expires in 5 minutes. If you did not request this, ignore this email.`;
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px">` +
    `<div style="font-size:18px;font-weight:800;color:#0f1117;margin-bottom:6px">Elligentt</div>` +
    `<div style="font-size:13px;color:#475569;margin-bottom:8px">Authorize this operation:</div>` +
    `<div style="font-size:14px;font-weight:700;color:#0f1117;background:#f1f5f9;padding:10px 16px;border-radius:8px;margin-bottom:12px">` +
    `${opLabel}${amtLabel}</div>` +
    `<div style="font-size:13px;color:#475569;margin-bottom:12px">Enter this code to confirm:</div>` +
    `<div style="font-size:30px;font-weight:800;letter-spacing:8px;background:#0f1117;color:#06F7E9;padding:16px;border-radius:10px;text-align:center">${code}</div>` +
    `<div style="font-size:12px;color:#94a3b8;margin-top:16px">Expires in 5 minutes. If you did not request this, ignore this email.</div>` +
    `</div>`;
  return sendCode(env, email, {subject,text,html});
}

// ── Main handler ─────────────────────────────────────────────────────────────

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  }});
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const json = mkJson({});

  // Correlation id ties every log line + error response to this exact request,
  // without ever logging OTP codes, tokens, secrets or sensitive payload data.
  const correlationId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : ('cid_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10));

  const KV = env.AUTH_KV;
  if (!KV) return json({ error: 'AUTH_KV not configured', correlationId }, 503);
  if (!env.AUTH_SECRET) return json({ error: 'Server misconfiguration', correlationId }, 503);

  try {
    return await handleExecOTP(context, json, correlationId);
  } catch {
    console.error(JSON.stringify({event:'exec_otp_error',correlationId,ts:Date.now()}));
    return json({error:'Authorization unavailable',correlationId},500);
  }
}

async function handleExecOTP(context, json, correlationId) {
  const { request, env } = context;
  const KV = env.AUTH_KV;

  const auth = await verifySession(env,request,true);
  if (!auth.ok) return json({ error:auth.reason,correlationId },auth.status);
  const sess = {...auth,circleWalletId:auth.user.circleWalletId,circleWalletAddress:auth.user.circleWalletAddress};

  let body;
  try { body = await request.json(); } catch (_) {
    return json({ error: 'Invalid JSON', correlationId }, 400);
  }

  const { action, intentId, operation, amount, asset, destination, code } = body;

  if (!intentId || typeof intentId !== 'string' || intentId.length > 128) {
    return json({ error: 'Invalid intentId', correlationId }, 400);
  }

  const otpKey = `execotp:${sess.userId}:${intentId}`;
  const preview = env.GATEWAY_ENV === 'preview';
  if ((action === 'request' || action === 'verify') && (!sess.circleWalletId || !sess.circleWalletAddress))
    return json({error:'Personal wallet verification required',correlationId},409);
  const subjectId = await fingerprint(JSON.stringify([sess.token,sess.userId,sess.circleWalletId,sess.circleWalletAddress]));
  // ── Phase 1: request OTP ──────────────────────────────────────────────────
  if (action === 'request') {
    if ((operation != null && typeof operation !== 'string') || intentId.includes(':') || [operation, amount, asset, destination].some(v => v != null &&
        (!['string','number'].includes(typeof v) || /[:<>&\r\n]/.test(String(v))))) {
      return json({error:'Invalid authorization details',correlationId},400);
    }
    // Rate limit: max 3 requests per intentId per user per 5 min
    const rlKey = `execotp:rl:${sess.userId}:${intentId}`;
    const rlRaw = await KV.get(rlKey);
    const previous = rlRaw && JSON.parse(rlRaw);
    const rl = previous && Date.now() - previous.firstAt < 300000 ? previous : {count:0,firstAt:Date.now()};
    if (rl.count >= 3) {
      return json({ error: 'Too many OTP requests. Please wait a few minutes.', correlationId }, 429);
    }

    const rawCode = randomDigits(6);
    const salt = randomHex(16);
    const hashed = await hashOTP(rawCode, salt);

    await KV.put(rlKey, JSON.stringify({count:rl.count+1,firstAt:rl.firstAt}), {expirationTtl:300});
    const last = JSON.parse((await KV.get(otpKey)) ?? 'null');
    const scope = otpKey + ':' + salt;
    if (preview && await challenge(env,scope,{action:'start',salt}) !== 200)
      return json({error:'Authorization unavailable',correlationId},503);

    if (!await deliverExecOTP(env,sess.email,rawCode,operation,amount,asset)) {
      return json({error:'Authorization email unavailable',correlationId},503);
    }
    if (preview) {
      // Invalidate the previous accepted code on resend. An already spent
      // challenge is harmless. A coordination outage must fail closed.
      if (last?.coordinated && ![200,401].includes(await redeem(env,otpKey,last.salt,true)))
        return json({error:'Authorization unavailable',correlationId},503);
      if (await challenge(env,scope,{action:'accepted',salt}) !== 200)
        return json({error:'Authorization unavailable',correlationId},503);
    }
    await KV.put(otpKey, JSON.stringify({
      hash: hashed, salt, attempts: 0, subjectId, coordinated:preview,
      operation: operation || '', amount: amount || 0, asset: asset || 'USDC',
      destination: destination || '', createdAt: Date.now(),
    }), { expirationTtl: 300 });
    return json({ ok: true, sent: true, email: sess.email, expiresIn: 300, correlationId });
  }

  // ── Phase 2: verify OTP ───────────────────────────────────────────────────
  if (action === 'verify') {
    if (!code || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return json({ error: 'Invalid code format', correlationId }, 400);
    }

    const otpRaw = await KV.get(otpKey);
    if (!otpRaw) return json({ error: 'Code expired or not found', correlationId }, 400);

    let otp;
    try { otp = JSON.parse(otpRaw); } catch (_) {
      return json({ error: 'Invalid OTP state', correlationId }, 500);
    }

    const expires = otp.createdAt + 300000;
    if (!Number.isFinite(otp.createdAt) || otp.createdAt > Date.now() || Date.now() >= expires ||
        (otp.subjectId && otp.subjectId !== subjectId)) {
      return json({error:'Invalid or expired code',correlationId},401);
    }
    if (otp.attempts >= 3) {
      await KV.delete(otpKey);
      return json({ error: 'Too many failed attempts. Request a new code.', correlationId }, 429);
    }

    const hashed = await hashOTP(code, otp.salt);
    const valid = timingSafeEqualHex(hashed,otp.hash);
    if (Date.now() >= expires) return json({error:'Code expired',correlationId},401);
    if (otp.coordinated) {
      const status = await redeem(env,otpKey,otp.salt,valid);
      if (status !== (valid ? 200 : 401))
        return json({error:'Invalid, expired or unavailable code',correlationId},status === 200 ? 401 : status);
    }
    if (!valid) {
      otp.attempts = (otp.attempts || 0) + 1;
      if (otp.attempts >= 3) {
        await KV.delete(otpKey);
      } else {
        const ttl = Math.max(60,Math.ceil((expires-Date.now())/1000));
        await KV.put(otpKey, JSON.stringify(otp), { expirationTtl:ttl });
      }
      const remaining = 3 - otp.attempts;
      return json({ error: `Invalid code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`, correlationId }, 401);
    }

    // Recheck the authenticated subject after asynchronous verification.
    const live = await verifySession(env,request,true);
    if (!live.ok || live.userId !== sess.userId || live.user.circleWalletId !== sess.circleWalletId ||
        live.user.circleWalletAddress !== sess.circleWalletAddress || Date.now() >= expires)
      return json({error:'Authorization expired',correlationId},401);
    await KV.delete(otpKey);

    // Build execToken: HMAC-signed claim.
    // NOTE: btoa (not Buffer) — the Workers runtime does not provide a Buffer global.
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const payload = [
      sess.userId, intentId, sess.circleWalletId || '', otp.operation,
      String(otp.amount), otp.asset, otp.destination, String(expiresAt)
    ].join(':');
    const sig = await hmacSign(env.AUTH_SECRET, payload);
    const execToken = btoa(JSON.stringify({ payload, sig }));

    return json({
      ok: true,
      execToken,
      circleWalletId: sess.circleWalletId || null,
      circleWalletAddress: sess.circleWalletAddress || null,
      operation: otp.operation,
      amount: otp.amount,
      asset: otp.asset,
      destination: otp.destination,
      expiresAt,
      correlationId,
    });
  }

  return json({ error: 'Invalid action. Use "request" or "verify".', correlationId }, 400);
}
