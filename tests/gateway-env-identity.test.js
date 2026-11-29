/**
 * gateway-env-identity.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.4.0.3 — GATE D (environment identity) + GATE C (permanent
 * deployment isolation). Verifies:
 *   1. The GatewayOpLock DO exposes a /identity route that reports its Worker's
 *      GATEWAY_ENV (never the secret) and still requires the internal secret.
 *   2. /api/gateway/health fails-closed on an environment identity mismatch and
 *      proves identity when it matches (backward compatible when identity is
 *      unknown).
 *   3. wrangler.jsonc pins production → `elligentt-gateway-op-lock-prod` and
 *      preview → `elligentt-gateway-op-lock`, so `wrangler pages deploy` can
 *      never cross-bind environments.
 *   4. package.json exposes `deploy:production` and `deploy:preview`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { GatewayOpLock } from '../functions/api/gateway/gateway-op-lock.do.js';
import { onRequestGet } from '../functions/api/gateway/health.js';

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

// ── health DO binding mock ────────────────────────────────────────────────────
function makeDOBinding({ identityEnv, statusStatus = 404, identityStatus = 200 } = {}) {
  const stub = {
    fetch: async (url) => {
      const action = new URL(url).pathname.split('/').pop();
      if (action === 'identity') {
        return new Response(JSON.stringify({ env: identityEnv }), { status: identityStatus });
      }
      return new Response(JSON.stringify({ error: 'not_found' }), { status: statusStatus });
    },
  };
  return {
    idFromName: () => ({}),
    get: () => stub,
  };
}

describe('GatewayOpLock — environment identity (GATE D)', () => {
  it('GET /identity returns the Worker GATEWAY_ENV (production)', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'production' });
    const res = await doFetch(lock, 'identity', 'GET');
    expect(res.status).toBe(200);
    expect((await res.json()).env).toBe('production');
  });

  it('GET /identity returns the Worker GATEWAY_ENV (preview)', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'preview' });
    const res = await doFetch(lock, 'identity', 'GET');
    expect((await res.json()).env).toBe('preview');
  });

  it('GET /identity reports "unknown" when GATEWAY_ENV is absent', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET });
    const res = await doFetch(lock, 'identity', 'GET');
    expect((await res.json()).env).toBe('unknown');
  });

  it('GET /identity still requires the internal secret (401 without it)', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'production' });
    const res = await doFetch(lock, 'identity', 'GET', 'wrong-secret');
    expect(res.status).toBe(401);
  });

  it('GET /identity never exposes the secret', async () => {
    const lock = new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET, GATEWAY_ENV: 'production' });
    const res = await doFetch(lock, 'identity', 'GET');
    const text = await res.text();
    expect(text).not.toContain(SECRET);
  });
});

describe('/api/gateway/health — identity verification (GATE D)', () => {
  it('production + production DO identity → ok:true, environment=production', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'production' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onRequestGet({ env });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.persistence).toBe('do');
    expect(body.environment).toBe('production');
  });

  it('preview + preview DO identity → ok:true, environment=preview', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'preview' };
    const res = await onRequestGet({ env });
    expect(res.status).toBe(200);
    expect((await res.json()).environment).toBe('preview');
  });

  it('production + PREVIEW DO identity → 503 mismatch (fail before any signing)', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'preview' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onRequestGet({ env });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.detail).toContain('identity mismatch');
  });

  it('unknown DO identity → ok:true (backward compatible, no false failure)', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ identityEnv: 'unknown' }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onRequestGet({ env });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it('DO 401 → 503 with the secret-mismatch detail (unchanged)', async () => {
    const env = { GATEWAY_OP_LOCK: makeDOBinding({ statusStatus: 401 }), DO_INTERNAL_SECRET: SECRET, CF_PAGES_ENV_NAME: 'production' };
    const res = await onRequestGet({ env });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.detail).toContain('DO_INTERNAL_SECRET is missing or mismatched');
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
  const raw = readFileSync('wrangler.jsonc', 'utf8');
  const cfg = JSON.parse(stripJsonComments(raw));

  it('env.production binds the PRODUCTION worker', () => {
    expect(cfg.env.production.durable_objects.bindings[0].script_name).toBe('elligentt-gateway-op-lock-prod');
  });

  it('env.preview binds the PREVIEW worker', () => {
    expect(cfg.env.preview.durable_objects.bindings[0].script_name).toBe('elligentt-gateway-op-lock');
  });

  it('production and preview DO workers are DIFFERENT (financial isolation)', () => {
    const prod = cfg.env.production.durable_objects.bindings[0].script_name;
    const prev = cfg.env.preview.durable_objects.bindings[0].script_name;
    expect(prod).not.toBe(prev);
  });

  it('only supported Pages env names are used (preview/production)', () => {
    expect(Object.keys(cfg.env).sort()).toEqual(['preview', 'production']);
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

  it('the generic "deploy" script is fail-safe (defaults to preview, never production)', () => {
    expect(pkg.scripts.deploy).toContain('preview');
    expect(pkg.scripts.deploy).not.toContain('production');
  });
});
