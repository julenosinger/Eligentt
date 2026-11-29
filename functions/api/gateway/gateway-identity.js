/**
 * gateway-identity.js — strict environment-identity helpers for the Gateway DO.
 *
 * Phase 1.0.1D.4.0.4 (GATE B): eliminates the previous fail-open behaviour where
 * /api/gateway/health returned 200 when the /identity probe failed or was unknown.
 *
 * `verifyGatewayIdentity` returns { ok:true, environment } only when:
 *   1. the expected environment is explicitly configured (production | preview),
 *   2. the GATEWAY_OP_LOCK binding resolves to a reachable Worker,
 *   3. that Worker's authenticated `/identity` route returns a valid, known
 *      environment, and
 *   4. it exactly matches the expected environment.
 *
 * It FAILS CLOSED ({ ok:false, error }) on: unbound DO, missing/unknown identity,
 * identity timeout/network error, invalid payload, secret mismatch (401), or an
 * environment divergence. It never exposes the internal secret.
 *
 * Used by both /api/gateway/health (preflight) and /api/gateway/transfer
 * (before any mutation/submission) so financial routes cannot run against a
 * wrongly-bound environment.
 */

const KNOWN_ENVS = new Set(['production', 'preview']);

// Resolve the environment this Pages Function expects, from GATEWAY_ENV or the
// Pages built-in CF_PAGES_ENV_NAME. Normalises 'prod' → 'production'.
export function expectedGatewayEnv(env) {
  const e = ((env && (env.GATEWAY_ENV || env.CF_PAGES_ENV_NAME)) || '').toLowerCase();
  return e === 'prod' ? 'production' : e;
}

export function gatewayDoHeaders(env) {
  const h = { 'Content-Type': 'application/json' };
  if (env && env.DO_INTERNAL_SECRET) h['X-DO-Internal-Secret'] = env.DO_INTERNAL_SECRET;
  return h;
}

/**
 * Verify the Gateway DO environment identity (authenticated, fail-closed).
 * Returns { ok:true, environment } or { ok:false, error }.
 */
export async function verifyGatewayIdentity(env) {
  const expected = expectedGatewayEnv(env);
  if (!KNOWN_ENVS.has(expected)) {
    return { ok: false, error: 'gateway_env_unconfigured' };
  }
  const doBinding = env && env.GATEWAY_OP_LOCK;
  if (!doBinding || typeof doBinding.idFromName !== 'function' || typeof doBinding.get !== 'function') {
    return { ok: false, error: 'gateway_op_lock_unbound' };
  }
  try {
    const doId   = doBinding.idFromName('__identity_probe__');
    const doStub = doBinding.get(doId);
    const res    = await doStub.fetch('https://internal/identity', { headers: gatewayDoHeaders(env) });
    if (res.status === 401) return { ok: false, error: 'do_auth_failed' };
    if (res.status !== 200) return { ok: false, error: 'identity_unavailable' };

    let identity;
    try { identity = await res.json(); } catch(_) { return { ok: false, error: 'identity_invalid' }; }

    let actual = (identity && typeof identity.env === 'string' ? identity.env : '').toLowerCase();
    if (actual === 'prod') actual = 'production';
    if (!KNOWN_ENVS.has(actual)) return { ok: false, error: 'identity_unknown' };
    if (actual !== expected) return { ok: false, error: 'environment_mismatch', expected, actual };

    return { ok: true, environment: actual };
  } catch(_) {
    return { ok: false, error: 'identity_unavailable' };
  }
}
