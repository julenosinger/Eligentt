/**
 * CF Pages Function — GET /api/gateway/health
 *
 * Phase 1.0.1D.2.4 — non-destructive operational preflight (P0.5).
 * Phase 1.0.1D.4.0.4 — STRICT environment identity (GATE B): the endpoint now
 *   fails closed (503) whenever the authenticated Worker's identity cannot be
 *   proven to match this environment (previously it could return 200 when the
 *   /identity probe failed or was unknown).
 *
 * Reports the Gateway transfer persistence availability WITHOUT performing any
 * financial operation, so the UI can surface an infrastructure problem BEFORE
 * asking the user to sign.
 *
 *   persistence: 'do'  → GATEWAY_OP_LOCK Durable Object is bound, reachable AND
 *                        its environment identity matches (strict).
 *   persistence: 'kv'  → GATEWAY_OPS_KV fallback (non-production only).
 *   persistence: 'none'→ no persistence binding — transfers will fail closed.
 *
 * The DO probe is a read on a non-existent salt (a 404 from the DO = reachable and
 * authorized); it never reserves or mutates state. The identity probe reads the
 * Worker's GATEWAY_ENV (never the secret).
 */

import { expectedGatewayEnv, verifyGatewayIdentity } from './gateway-identity.js';

function jsonResp(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function isProduction(env) {
  const e = expectedGatewayEnv(env);
  return e === 'production';
}

// Map a verifyGatewayIdentity error to a human-readable detail (no secrets).
function identityDetail(err) {
  switch (err && err.error) {
    case 'environment_mismatch':
      return 'GATEWAY_OP_LOCK environment identity mismatch (expected ' + err.expected + ', bound to ' + err.actual + ').';
    case 'do_auth_failed':
      return 'DO_INTERNAL_SECRET is missing or mismatched (DO returned 401).';
    case 'gateway_env_unconfigured':
      return 'GATEWAY_ENV is not configured (expected environment identity is missing).';
    case 'gateway_op_lock_unbound':
      return 'GATEWAY_OP_LOCK is not bound.';
    case 'identity_unknown':
      return 'GATEWAY_OP_LOCK identity is unknown or invalid.';
    case 'identity_invalid':
      return 'GATEWAY_OP_LOCK identity payload is invalid.';
    default:
      return 'GATEWAY_OP_LOCK identity verification failed (' + (err && err.error ? err.error : 'unknown') + ').';
  }
}

export async function onRequestGet(ctx) {
  const { env } = ctx;
  const doBinding = env && env.GATEWAY_OP_LOCK;
  const kvBinding = env && env.GATEWAY_OPS_KV;
  const prod = isProduction(env);
  const expectedEnv = expectedGatewayEnv(env);

  // ── DO probe (non-destructive) ───────────────────────────────────────────
  if (doBinding && typeof doBinding.idFromName === 'function' && typeof doBinding.get === 'function') {
    try {
      const doId   = doBinding.idFromName('__health_probe__');
      const doStub = doBinding.get(doId);
      const headers = { 'Content-Type': 'application/json' };
      if (env && env.DO_INTERNAL_SECRET) headers['X-DO-Internal-Secret'] = env.DO_INTERNAL_SECRET;
      // Probe with a well-formed salt that has no record → a 404 means reachable.
      const probeSalt = '0x' + '00'.repeat(32);
      const res = await doStub.fetch('https://internal/status?salt=' + probeSalt, { headers });
      // 404 (no record) = reachable; 401 = bound but DO_INTERNAL_SECRET missing/mismatched.
      if (res.status === 404) {
        // Reachable + authorized. STRICT environment identity (GATE B): fail-closed.
        const identity = await verifyGatewayIdentity(env);
        if (!identity.ok) {
          return jsonResp({
            ok: false,
            persistence: 'do',
            environment: expectedEnv || undefined,
            detail: identityDetail(identity),
          }, 503);
        }
        return jsonResp({ ok: true, persistence: 'do', environment: identity.environment, detail: 'GATEWAY_OP_LOCK is reachable.' });
      }
      if (res.status === 401) return jsonResp({ ok: false, persistence: 'do', detail: 'DO_INTERNAL_SECRET is missing or mismatched (DO returned 401).' }, 503);
      return jsonResp({ ok: false, persistence: 'do', detail: 'GATEWAY_OP_LOCK probe returned HTTP ' + res.status + '.' }, 503);
    } catch(_) {
      return jsonResp({ ok: false, persistence: 'do', detail: 'GATEWAY_OP_LOCK is bound but unreachable.' }, 503);
    }
  }

  // ── KV fallback (non-production only) ────────────────────────────────────
  if (kvBinding && !prod) {
    return jsonResp({ ok: true, persistence: 'kv', detail: 'GATEWAY_OPS_KV fallback (non-production).' });
  }

  if (prod && !doBinding) {
    return jsonResp({ ok: false, persistence: 'none', detail: 'GATEWAY_OP_LOCK is required in production and is not bound.' }, 503);
  }

  return jsonResp({ ok: false, persistence: 'none', detail: 'No persistence binding (GATEWAY_OP_LOCK or GATEWAY_OPS_KV). Transfers will fail closed.' }, 503);
}

export async function onRequestPost()  { return jsonResp({ error: 'method_not_allowed' }, 405); }
export async function onRequestPut()   { return jsonResp({ error: 'method_not_allowed' }, 405); }
export async function onRequestDelete(){ return jsonResp({ error: 'method_not_allowed' }, 405); }
