/**
 * gateway-env-identity.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.4.0.4 — GATE B (STRICT environment identity) + GATE C (permanent
 * deployment isolation). Verifies:
 *   1. The GatewayOpLock DO exposes /identity (GATEWAY_ENV) and still requires the secret.
 *   2. verifyGatewayIdentity FAILS CLOSED on absent/unknown/timeout/invalid/mismatch.
 *   3. /api/gateway/health fails-closed on identity failure (no more fail-open 200).
 *   4. /api/gateway/transfer verifies identity BEFORE any mutation/submission.
 *   5. wrangler.jsonc pins production → prod worker, preview → preview worker.
 *   6. package.json exposes deploy:production / deploy:preview.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { GatewayOpLock } from '../functions/api/gateway/gateway-op-lock.do.js';
import { verifyGatewayIdentity } from '../functions/api/gateway/gateway-identity.js';
import { onRequestGet as onHealthGet } from '../functions/api/gateway/health.js';
import { onRequestPost as onTransferPost } from '../functions/api/gateway/transfer.js';

const SECRET = 'test-internal-secret-1234567890abcdef';

// ── DO storage mock (same shape as gateway-op-lock-claim.test.js) ─────────────
function makeDOState() {
  const store = new Map();
  return {
    storage: {
      async get(k) { return store.has(k) ? store.get(k) : undefined; },
      async put(k, v) { store.set(k, v); },
      async delete(k) { store.delete(k); },
      async list() { return { keys: [...store.keys()].map((k) => ({ name: k })) }; },
      async getAlarm() { return null; },
      async setAlarm() {}, async deleteAlarm() {},
    },
    _store: store,
  };
}

function doFetch(lock, action, method, secret = SECRET) {
  const headers = { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': secret };
  return lock.fetch(new Request('https://do/' + action, { method, headers }));
}

// ── Generic DO binding mock (routes /identity and optionally /reserve) ────────
function makeDOBinding({
  identityEnv,
  identityStatus = 200,
  identityBody,      // raw body override (e.g. invalid JSON)
  identityThrows = false,
  statusStatus = 404,
} = {}) {
  const stub = {
    fetch: async (url) => {
      const action = new URL(url).pathname.split('/').pop();
      if (action === 'identity') {
        if (identityThrows) throw new Error('network down');
        if (identityBody !== undefined) return new Response(identityBody, { status: identityStatus });
        return new Response(JSON.stringify({ env: identityEnv }), { status: identityStatus });
      }
      return new Response(JSON.stringify({ error: 'not_found' }), { status: statusStatus });
    },
  };
  return { idFromName: () => ({}), get: () => stub };
}

describe('GatewayOpLock — /identity route (GATE D)', () => {
  it('returns the Worker GATEWAY_ENV (production)', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'production' });
    const res = await doFetch(lock, 'identity', 'GET');
    expect(res.status).toBe(200);
    expect((await res.json()).env).toBe('production');
  });

  it('returns the Worker GATEWAY_ENV (preview)', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'preview' });
    expect((await (await doFetch(lock, 'identity', 'GET')).json()).env).toBe('preview');
  });

  it('reports "unknown" when GATEWAY_ENV is absent', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET });
    expect((await (await doFetch(lock, 'identity', 'GET')).json()).env).toBe('unknown');
  });

  it('still requires the internal secret (401 without it)', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'production' });
    const res = await doFetch(lock, 'identity', 'GET', 'wrong-secret');
    expect(res.status).toBe(401);
  });

  it('never exposes the secret', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'production' });
    const res = await doFetch(lock, 'identity', 'GET');
    expect(await res.text()).not.toContain(SECRET);
  });
});

describe('verifyGatewayIdentity — strict fail-closed (GATE B)', () => {
  it('production + production → ok:true, environment=production', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const r = await verifyGatewayIdentity(env);
    expect(r.ok).toBe(true);
    expect(r.environment).toBe('production');
  });

  it('preview + preview → ok:true', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'preview' };
    expect((await verifyGatewayIdentity(env)).ok).toBe(true);
  });

  it('mismatched environment → environment_mismatch', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const r = await verifyGatewayIdentity(env);
    expect(r.ok).toBe(false);
    expect(r.error).toBe('environment_mismatch');
  });

  it('unknown identity → identity_unknown', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'unknown' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    expect((await verifyGatewayIdentity(env)).error).toBe('identity_unknown');
  });

  it('identity non-200 (timeout/500) → identity_unavailable', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production', identityStatus: 500 }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    expect((await verifyGatewayIdentity(env)).error).toBe('identity_unavailable');
  });

  it('identity transport error (throws) → identity_unavailable', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityThrows: true }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    expect((await verifyGatewayIdentity(env)).error).toBe('identity_unavailable');
  });

  it('invalid identity payload → identity_invalid', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityBody: 'not-json' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    expect((await verifyGatewayIdentity(env)).error).toBe('identity_invalid');
  });

  it('secret mismatch (401) → do_auth_failed', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production', identityStatus: 401 }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    expect((await verifyGatewayIdentity(env)).error).toBe('do_auth_failed');
  });

  it('expected env absent → gateway_env_unconfigured', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production' }), DO_INTERNAL_SECRET: SECRET }; // no CF_PAGES_ENV_NAME
    expect((await verifyGatewayIdentity(env)).error).toBe('gateway_env_unconfigured');
  });

  it('DO binding absent → gateway_op_lock_unbound', async () => {
    const env = { DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' }; // no GATEWAY_OP_LOCK
    expect((await verifyGatewayIdentity(env)).error).toBe('gateway_op_lock_unbound');
  });
});

describe('/api/gateway/health — STRICT identity (GATE B)', () => {
  it('production + production → ok:true, environment=production', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.persistence).toBe('do');
    expect(body.environment).toBe('production');
  });

  it('preview + preview → ok:true, environment=preview', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'preview' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(200);
    expect((await res.json()).environment).toBe('preview');
  });

  it('mismatch → 503 (never presents environment:production)', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.detail).toContain('identity mismatch');
  });

  it('UNKNOWN identity → 503 (fail-closed, no more fail-open 200)', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'unknown' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(503);
    expect((await res.json()).ok).toBe(false);
  });

  it('identity timeout → 503', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityThrows: true }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(503);
  });

  it('invalid identity payload → 503', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityBody: 'nope' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(503);
  });

  it('expected env absent → 503', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production' }), DO_INTERNAL_SECRET: SECRET }; // no CF_PAGES_ENV_NAME
    const res = await onHealthGet({ env });
    expect(res.status).toBe(503);
  });

  it('DO 401 → 503 with the secret-mismatch detail (unchanged)', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ statusStatus: 401 }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onHealthGet({ env });
    expect(res.status).toBe(503);
    expect((await res.json()).detail).toContain('DO_INTERNAL_SECRET is missing or mismatched');
  });
});

describe('/api/gateway/transfer — identity verification before mutation (GATE B)', () => {
  function makeItem() {
    return {
      burnIntent: { spec: {
        salt: '0x' + '11'.repeat(32),
        sourceSigner: '0x' + '22'.repeat(32),
        sourceDomain: 26,
        destinationDomain: 0,
      } },
      signature: '0x' + '33'.repeat(65),
    };
  }
  function makeRequest() {
    return new Request('https://elligentttest.pages.dev/api/gateway/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': 'https://elligentttest.pages.dev' },
      body: JSON.stringify([makeItem()]),
    });
  }

  it('blocks submission (503 environment_mismatch) when the DO identity diverges', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onTransferPost({ request: makeRequest(), env });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe('environment_mismatch');
    expect(body.blocked).toBe(true);
  });

  it('blocks submission (503 identity_unknown) when the DO identity is unknown', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'unknown' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onTransferPost({ request: makeRequest(), env });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('identity_unknown');
  });

  it('does NOT run the identity check when no DO binding is present (KV fallback path)', async () => {
    // No GATEWAY_OP_LOCK → the identity gate is skipped; flow reaches reserve.
    // With a KV binding + non-prod, reserve goes to KV (no DO), then forwards.
    const kv = { _m: new Map(), async get(k, o) { return this._m.has(k) ? (o && o.type === 'json' ? JSON.parse(this._m.get(k)) : this._m.get(k)) : null; }, async put(k, v) { this._m.set(k, String(v)); }, async delete(k) { this._m.delete(k); } };
    const env = { GATEWAY_OPS_KV: kv, DO_INTERNAL_SECRET: SECRET };
    globalThis.fetch = async () => new Response(JSON.stringify([{ attestation: { payload: '0xab', signature: '0xcd' } }]), { status: 200 });
    const res = await onTransferPost({ request: makeRequest(), env });
    // Identity gate skipped (no DO); the request is NOT blocked by an identity 503.
    expect(res.status).not.toBe(503);
    delete globalThis.fetch;
  });
});

// ── GATE C — permanent deployment isolation (config + scripts) ───────────────
function stripJsonComments(text) {
  let out = '', inStr = false, i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i], nc = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += nc; i += 2; continue; }
      if (c === '"') inStr = false;
      i += 1; continue;
    }
    if (c === '"') { inStr = true; out += c; i += 1; continue; }
    if (c === '/' && nc === '/') { while (i < n && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && nc === '*') { i += 2; while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i += 1;
  }
  return out;
}

describe('wrangler.jsonc — environment-specific DO isolation (GATE C)', () => {
  const cfg = JSON.parse(stripJsonComments(readFileSync('wrangler.jsonc', 'utf8')));

  it('env.production binds the PRODUCTION worker', () => {
    expect(cfg.env.production.durable_objects.bindings[0].script_name).toBe('elligentt-gateway-op-lock-prod');
  });

  it('env.preview binds the PREVIEW worker', () => {
    expect(cfg.env.preview.durable_objects.bindings[0].script_name).toBe('elligentt-gateway-op-lock');
  });

  it('production and preview DO workers are DIFFERENT', () => {
    expect(cfg.env.production.durable_objects.bindings[0].script_name).not.toBe(cfg.env.preview.durable_objects.bindings[0].script_name);
  });

  it('env sections include the not-inheritable fields (kv_namespaces + vars)', () => {
    for (const env of ['preview', 'production']) {
      const bindings = cfg.env[env].kv_namespaces;
      const missing = (cfg.env[env].vars.PREVIEW_UNBOUND_KV || '').split(',').filter(Boolean);
      expect([...bindings.map(k => k.binding), ...missing].sort()).toEqual(['AUTH_KV', 'PAYMENT_LINKS', 'RATE_LIMIT_KV']);
      if (env === 'production') expect(missing).toEqual([]);
      else {
        // Until provisioning, prove explicit unavailability and zero production access.
        if (!bindings.length) {
          expect(missing).toEqual(['AUTH_KV', 'PAYMENT_LINKS', 'RATE_LIMIT_KV']);
        } else {
          expect(missing).toEqual([]);
          expect(new Set(bindings.map(k => k.id)).size).toBe(3);
          for (const binding of bindings) {
            expect(binding.id).toMatch(/^[a-f0-9]{32}$/);
            expect(cfg.env.production.kv_namespaces.map(k => k.id)).not.toContain(binding.id);
          }
        }
      }
      expect(cfg.env[env].vars.GATEWAY_RPC_URLS).toBeTruthy();
      expect(cfg.env[env].vars.CORE_ALLOWED_ORIGINS).toContain('https://elligentt.com');
    }
  });

  it('GATEWAY_ENV is explicit per environment (production/preview)', () => {
    expect(cfg.env.production.vars.GATEWAY_ENV).toBe('production');
    expect(cfg.env.preview.vars.GATEWAY_ENV).toBe('preview');
  });
});

describe('package.json — deploy scripts (GATE C)', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

  it('exposes deploy:production', () => {
    expect(pkg.scripts['deploy:production']).toContain('deploy.mjs');
    expect(pkg.scripts['deploy:production']).toContain('production');
  });

  it('exposes deploy:preview', () => {
    expect(pkg.scripts['deploy:preview']).toContain('deploy.mjs');
    expect(pkg.scripts['deploy:preview']).toContain('preview');
  });

  it('generic "deploy" defaults to preview (never production)', () => {
    expect(pkg.scripts.deploy).toContain('preview');
    expect(pkg.scripts.deploy).not.toContain('production');
  });
});
