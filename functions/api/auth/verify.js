import { hmacSha256Hex } from '../core/application-secret.mjs';
import { hashPassword } from '../../lib/password-kdf.mjs';
import { challenge, fingerprint } from '../../lib/auth-challenge.mjs';
import { ethers } from 'ethers';

import { getAuthCors } from './_cors.mjs';
import { resumeProvisioning } from '../agent/provision.js';

// SECURITY: responses use a per-request CORS allowlist (see _cors.mjs).
function mkJson(corsHeaders) {
  return (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, corsHeaders),
  });
}

// SECURITY: encryption key is derived from AUTH_SECRET + a per-user salt.
// New wallets are always written in v2 (salted) format.
async function deriveEncryptionKey(secret, saltStr) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey(
    'raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(saltStr), iterations: 100000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

async function encryptData(plaintext, cryptoKey, saltStr) {
  const enc = new TextEncoder();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, enc.encode(plaintext));
  return JSON.stringify({ iv: Array.from(iv), ct: Array.from(new Uint8Array(cipher)), salt: saltStr, version: 2 });
}


const PBKDF2_V2 = 600000;
const HASH_PREFIX_V2 = 'v2:';

// SECURITY: hash submitted OTP the same way register.js stored it (salted PBKDF2).
async function hashOTP(code, salt) {
  return hashPassword(code, salt);
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function generateSessionToken() {
  const arr = new Uint8Array(32);
  crypto.getRandomValues(arr);
  return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('');
}

function generateUserId() {
  const arr = new Uint8Array(6);
  crypto.getRandomValues(arr);
  return 'USR-' + Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: getAuthCors(context.request, context.env) });
}

export async function onRequestPost(context) {
  // Top-level error boundary: always return JSON, never let Cloudflare fall through to index.html.
  try {
    return await _handleVerify(context);
  } catch (err) {
    console.error('[AUTH/verify] verification unavailable');
    return mkJson(getAuthCors(context.request,context.env))({error:'Verification unavailable'},503);
  }
}

async function _handleVerify(context) {
  const { request, env } = context;
  const json = mkJson(getAuthCors(request, env));
  const KV = env.AUTH_KV;
  if (!KV) return json({ error: 'AUTH_KV not configured' }, 503);

  // SECURITY: never fall back to a hardcoded secret. Fail closed if missing.
  const serverSecret = env.AUTH_SECRET;
  if (!serverSecret) {
    console.error('[AUTH] AUTH_SECRET not configured');
    return json({ error: 'Server misconfiguration' }, 500);
  }

  let body;
  try { body = await request.json(); } catch (_) {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const { email, code, password, name } = body;
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return json({ error: 'Invalid email' }, 400);
  }
  const normalizedEmail = email.trim().toLowerCase();
  const preview = env.GATEWAY_ENV === 'preview';
  // Setting the initial password follows email verification. Never replay the
  // OTP. Require the exact fresh, host-only signup session and an empty hash.
  if (body.setupPassword === true) {
    const sid = request.headers.get('Cookie')?.match(/(?:^|;\s*)elligente_sid=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (!sid || request.headers.get('Origin') !== new URL(request.url).origin ||
        typeof password !== 'string' || password.length < 6) return json({error:'Invalid setup request'},403);
    const session = JSON.parse(await KV.get('session:'+sid));
    const user = JSON.parse(await KV.get('user:'+normalizedEmail));
    if (!session || !user || !session.initialPassword || session.email !== normalizedEmail ||
        session.userId !== user.id || user.passwordHash || !user.auth?.verified ||
        !(session.createdAt <= Date.now() && Date.now() < session.createdAt+600000) ||
        (session.expiresAt != null && !(session.expiresAt > Date.now())))
      return json({error:'Password setup expired'},403);
    const rawHash = await hashPassword(password,user.passwordSalt,PBKDF2_V2, env);
    if (preview) {
      const status = await challenge(env,normalizedEmail,{action:'password',session:await fingerprint(sid)});
      if (status !== 200) return json({error:'Password setup unavailable'},status);
    }
    // Automatic provisioning can finish while the password is derived.
    // Keep the latest verified association, or stop on a changed account.
    const current = JSON.parse(await KV.get('user:'+normalizedEmail));
    if (!current?.auth?.verified || current.id !== user.id || current.passwordHash ||
        current.passwordSalt !== user.passwordSalt || current.email !== normalizedEmail)
      return json({error:'Password setup expired'},403);
    current.passwordHash = HASH_PREFIX_V2 + rawHash;
    await KV.put('user:'+normalizedEmail,JSON.stringify(current));
    return json({ok:true});
  }
  if (typeof code !== 'string' || !/^\d{6}$/.test(code))
    return json({error:'Invalid verification code'},400);

  const verifyRaw = await KV.get(`verify:${normalizedEmail}`);
  if (!verifyRaw) {
    return json({ error: 'No verification code found. Request a new one.' }, 400);
  }

  const verifyData = JSON.parse(verifyRaw);

  if (verifyData.attempts >= 5) {
    await KV.delete(`verify:${normalizedEmail}`);
    return json({ error: 'Too many failed attempts. Request a new code.' }, 429);
  }

  // SECURITY: enforce expiry (defence-in-depth on top of KV TTL).
  if (!Number.isFinite(verifyData.expiresAt) || Date.now() >= verifyData.expiresAt) {
    await KV.delete(`verify:${normalizedEmail}`);
    return json({ error: 'Verification code expired. Request a new one.' }, 401);
  }

  // SECURITY: compare against salted hash (v2). Legacy plaintext records
  // (created before this change, TTL <= 10 min) remain supported during rollout.
  let codeOk;
  if (verifyData.otpHash && verifyData.salt) {
    const submittedHash = await hashOTP(code, verifyData.salt);
    codeOk = timingSafeEqualHex(submittedHash, verifyData.otpHash);
  } else {
    codeOk = typeof verifyData.code === 'string' && timingSafeEqualHex(code, verifyData.code);
  }

  const sessionToken = generateSessionToken();
  if (preview) {
    const status = await challenge(env,normalizedEmail,{action:'attempt',salt:verifyData.salt,
      valid:codeOk,session:await fingerprint(sessionToken)});
    if (status !== 200 || !codeOk) return json({error:status === 503 ? 'Verification unavailable' :
      'Invalid or expired code'},status === 200 ? 401 : status);
  }
  if (!codeOk) {
    verifyData.attempts = (verifyData.attempts || 0) + 1;
    await KV.put(`verify:${normalizedEmail}`, JSON.stringify(verifyData), { expirationTtl: 600 });
    return json({ error: 'Invalid verification code', attemptsRemaining: 5 - verifyData.attempts }, 401);
  }

  await KV.delete(`verify:${normalizedEmail}`);
  console.log('[AUTH/verify] step:otp_ok');

  let user;
  const existingRaw = await KV.get(`user:${normalizedEmail}`);
  console.log('[AUTH/verify] step:kv_user_read existing=' + !!existingRaw);

  // A transient miss or account replacement after the challenge was issued
  // must not turn recovery into a fresh registration and a second wallet.
  const existing = existingRaw == null ? null : JSON.parse(existingRaw);
  if (('accountId' in verifyData && verifyData.accountId !== (existing?.id ?? null)) ||
      (existingRaw != null && (!existing?.id || (existing.email && existing.email !== normalizedEmail)))) {
    return json({error:'Account changed. Request a fresh verification code.'},409);
  }

  // One-way continuity evidence for verified Preview accounts. It can only
  // veto accidental re-registration after loss of a profile, never identify
  // a wallet, restore an account by email or import another environment.
  const anchor = preview ? 'circle_account:' + await hmacSha256Hex(serverSecret,'preview:account:' + normalizedEmail) : null;
  const known = preview ? await KV.get(anchor) : null;
  if (known != null && (!existing || known !== await fingerprint(existing.id)))
    return json({error:'Account reconciliation required'},409);

  if (existing) {
    user = existing;
    user.auth.lastLogin = Date.now();
    user.auth.verified = true;

    if (password && typeof password === 'string' && password.length >= 6) {
      const salt = user.passwordSalt;
      const rawHash = await hashPassword(password, salt, PBKDF2_V2, env);
      user.passwordHash = HASH_PREFIX_V2 + rawHash;
    }
  } else {
    // New user: create account WITHOUT a local/internal wallet.
    // The Circle developer-controlled wallet is provisioned separately via
    // POST /api/agent/provision (explicit user action) or auto-provisioned
    // below if Circle is configured. No local key is generated here.
    console.log('[AUTH/verify] step:new_user_no_internal_wallet');

    const passwordSalt = Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
    let passwordHash = null;
    if (password && typeof password === 'string' && password.length >= 6) {
      passwordHash = HASH_PREFIX_V2 + await hashPassword(password, passwordSalt, PBKDF2_V2, env);
    }

    user = {
      id: generateUserId(),
      email: normalizedEmail,
      name: name || normalizedEmail.split('@')[0],
      avatar: null,
      wallet: {
        address: null,
        type: 'none',
        network: 'Arc Mainnet',
        chainId: 5042,
      },
      passwordHash,
      passwordSalt,
      auth: {
        provider: 'email',
        verified: true,
        createdAt: Date.now(),
        lastLogin: Date.now(),
      },
      stats: {
        transactions: 0,
        volume: 0,
        swaps: 0,
        bridges: 0,
        payments: 0,
      },
      createdAt: Date.now(),
    };
  }

  // Persist the immutable account and session before any external effect.
  // A subsequent verified login can resume this explicit signup intent.
  if (!existingRaw) user.circleNeedsProvision = true;

  // A password reset can also overlap a completed Circle association.
  const currentRaw = await KV.get('user:'+normalizedEmail);
  if (currentRaw !== existingRaw) {
    const current = currentRaw == null ? null : JSON.parse(currentRaw);
    const prior = existingRaw == null ? null : JSON.parse(existingRaw);
    if (!prior || current?.id !== prior.id || current.email !== prior.email ||
        current.passwordSalt !== prior.passwordSalt || current.passwordHash !== prior.passwordHash)
      return json({error:'Account changed. Request a fresh verification code.'},409);
    user = {...current,passwordHash:user.passwordHash,
      auth:{...current.auth,lastLogin:user.auth.lastLogin,verified:true}};
  }
  console.log('[AUTH/verify] step:kv_save_start');
  await KV.put(`user:${normalizedEmail}`, JSON.stringify(user));
  if (preview && known == null) await KV.put(anchor,await fingerprint(user.id));
  console.log('[AUTH/verify] step:kv_save_ok');


  await KV.put(`session:${sessionToken}`, JSON.stringify({
    email: normalizedEmail,
    userId: user.id,
    initialPassword: !existingRaw && !user.passwordHash,
    walletAddress: user.wallet.address,
    circleWalletId: user.circleWalletId || null,
    circleWalletAddress: user.circleWalletAddress || null,
    createdAt: Date.now(),
  }), { expirationTtl: 86400 });
  console.log('[AUTH/verify] step:session_ok isNew=' + !existingRaw);

  const provisioning = await resumeProvisioning(context,user,sessionToken);
  const corsH = getAuthCors(request, env);
  const responseHeaders = Object.assign({
    'Content-Type': 'application/json',
    'Set-Cookie': `elligente_sid=${sessionToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`,
  }, corsH);

  return new Response(JSON.stringify({
    ok: true,
    isNewUser: !existingRaw,
    provisioning,
    sessionToken,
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
      circleWallet: user.circleWalletId ? {
        id: user.circleWalletId,
        address: user.circleWalletAddress,
      } : null,
      auth: user.auth,
      stats: user.stats,
    },
  }), { status: 200, headers: responseHeaders });
}
