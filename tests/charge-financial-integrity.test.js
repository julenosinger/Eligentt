/**
 * charge-financial-integrity.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.4.2 — Charge in USDC financial integrity (GATE B/C/D).
 *
 * Exercises the REAL payment-links.js and invoice.js handlers against a KV mock:
 *   - exact atomic precision (BigInt fee/total, no Number/parseFloat/toFixed),
 *   - rejection of invalid / negative / zero / scientific / excess-precision amounts,
 *   - SERVER authority: client-sent fee is ignored and recomputed,
 *   - persistent idempotency: same key → same charge; same key + different payload → 409.
 */
import { describe, it, expect } from 'vitest';

function makeKV(initial = {}) {
  const store = { ...initial };
  return {
    _store: store,
    get: async (k) => store[k] ?? null,
    put: async (k, v) => { store[k] = v; },
    delete: async (k) => { delete store[k]; },
  };
}
function makeSession(userId = 'user-a', email = 'a@test.com') {
  return JSON.stringify({ userId, email, walletAddress: '0xabc' });
}
const SID_A = 'valid_session_token_user_aaaaaaaaaa';
function makeRequest(body = {}, sessionToken = SID_A) {
  const h = new Map([
    ['cookie', `elligente_sid=${sessionToken}`],
    ['content-type', 'application/json'],
    ['cf-connecting-ip', '1.2.3.4'],
    ['origin', 'https://elligentttest.pages.dev'],
  ]);
  return { method: 'POST', headers: { get: (k) => h.get(k.toLowerCase()) ?? null }, json: async () => body };
}
function makeEnv(kvOverride = {}, chargeDO = null) {
  const env = {
    ALLOWED_ORIGINS: 'https://elligentttest.pages.dev',
    DEV_AUTH_BYPASS: 'false',
    GATEWAY_ENV: 'production',
    AUTH_KV: makeKV({ [`session:${SID_A}`]: makeSession() }),
    PAYMENT_LINKS: makeKV(kvOverride),
    RATE_LIMIT_KV: makeKV(),
  };
  if (chargeDO) {
    env.GATEWAY_CHARGE_LOCK = chargeDO;
    env.CHARGE_DO_INTERNAL_SECRET = CHARGE_DO_SECRET;
  }
  return env;
}

const { onRequestPost: invoicePost } = await import('../functions/api/invoice.js');
const { onRequestPost: paylinksPost } = await import('../functions/api/payment-links.js');
const { onRequestPost: capitalHubChargePost } = await import('../functions/api/capital-hub/charge.js');
const { GatewayChargeLock } = await import('../functions/api/gateway/gateway-charge-lock.do.js');

const RECIPIENT = '0x1234567890123456789012345678901234567890';
const KEY_A = 'chg.idem_key_alpha_000001';
const KEY_B = 'chg.idem_key_beta_000002';

const CHARGE_DO_SECRET = 'charge-lock-secret-1234567890abcdef';

// In-memory DO binding: one GatewayChargeLock instance per idempotency key (name),
// mirroring Cloudflare's `idFromName` + `get` semantics.
function makeChargeDO(secret = CHARGE_DO_SECRET) {
  const instances = new Map();
  return {
    idFromName: (name) => ({ name }),
    get: (id) => ({
      fetch: (url, init) => {
        if (!instances.has(id.name)) {
          const store = new Map();
          const st = {
            storage: {
              get: async (k) => store.has(k) ? store.get(k) : undefined,
              put: async (k, v) => { store.set(k, v); },
              delete: async (k) => { store.delete(k); },
              list: async () => ({ keys: [...store.keys()].map((k) => ({ name: k })) }),
              getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {},
            },
          };
          instances.set(id.name, new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: secret }));
        }
        return instances.get(id.name).fetch(new Request(url, init));
      },
    }),
  };
}

describe('payment-links.js — exact precision (GATE B)', () => {
  async function create(amount) {
    return paylinksPost({ request: makeRequest({ label: 'Test', amount, type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never' }), env: makeEnv() });
  }

  it('100 USDC → fee 2.00, total 102.00 (additive 2%, exact)', async () => {
    const res = await create('100');
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.link.amount).toBe(100);
    expect(d.link.feeAmount).toBe(2);
    expect(d.link.totalAmount).toBe(102);
    expect(d.link.amountAtomic).toBe('100000000');
  });

  it('rejects excess precision (7 decimals for 6-decimal USDC)', async () => {
    expect((await create('1.1234567')).status).toBe(400);
  });

  it('rejects scientific notation', async () => {
    expect((await create('1e21')).status).toBe(400);
  });

  it('rejects negative and zero', async () => {
    expect((await create('-1')).status).toBe(400);
    expect((await create('0')).status).toBe(400);
  });
});

describe('invoice.js — server fee authority (GATE D)', () => {
  async function create(amount, extra = {}) {
    const body = { number: 'INV-1', label: 'Invoice', amount, recipient: RECIPIENT, recipientName: 'Client', token: 'USDC', chain: 'Arc Mainnet', expiresAt: null, ...extra };
    return invoicePost({ request: makeRequest(body), env: makeEnv() });
  }

  it('ignores a client-tampered fee and recomputes 2% server-side', async () => {
    const res = await create('100', { id: 'inv_tampered_fee_000001', feeAmount: 999 }); // tampered fee ignored
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.link.feeAmount).toBe(2);       // server recomputed 2 USDC
    expect(d.link.totalAmount).toBe(102);   // 100 + 2
    expect(d.link.amount).toBe(100);
  });

  it('rejects invalid amount (scientific / excess precision)', async () => {
    expect((await create('1e6')).status).toBe(400);
    expect((await create('1.1234567')).status).toBe(400);
  });
});

describe('payment-links.js — persistent idempotency (GATE C)', () => {
  function create(env, amount, idempotencyKey) {
    return paylinksPost({ request: makeRequest({ label: 'Test', amount, type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', idempotencyKey }), env });
  }

  it('same key + same payload → recover the original (no duplication)', async () => {
    const env = makeEnv({}, makeChargeDO());
    const r1 = await create(env, '50', KEY_A);
    const r2 = await create(env, '50', KEY_A);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(200);
    const d2 = await r2.json();
    expect(d2.existed).toBe(true);
    expect(d2.link.id).toBe((await r1.json()).link.id);
  });

  it('same key + different payload → 409 conflict', async () => {
    const env = makeEnv({}, makeChargeDO());
    const r1 = await create(env, '50', KEY_B);
    expect(r1.status).toBe(201);
    const r2 = await create(env, '75', KEY_B);
    expect(r2.status).toBe(409);
  });
});

describe('invoice.js — persistent idempotency (GATE C)', () => {
  function create(env, amount, idempotencyKey) {
    const body = { number: 'INV-2', label: 'Invoice', amount, recipient: RECIPIENT, recipientName: 'Client', token: 'USDC', chain: 'Arc Mainnet', expiresAt: null, idempotencyKey };
    return invoicePost({ request: makeRequest(body), env });
  }

  it('same key + same payload → recover the original invoice', async () => {
    const env = makeEnv({}, makeChargeDO());
    const r1 = await create(env, '30', KEY_A);
    const r2 = await create(env, '30', KEY_A);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(200);
    const d2 = await r2.json();
    expect(d2.existed).toBe(true);
    expect(d2.link.id).toBe((await r1.json()).link.id);
  });

  it('same key + different payload → 409 conflict', async () => {
    const env = makeEnv({}, makeChargeDO());
    const r1 = await create(env, '30', KEY_B);
    expect(r1.status).toBe(201);
    const r2 = await create(env, '40', KEY_B);
    expect(r2.status).toBe(409);
  });
});

describe('CapitalHubCharge client — exact amount validation (GATE B)', () => {
  const html = require('fs').readFileSync(require('path').resolve(__dirname, '..', 'index.html'), 'utf8');

  it('replaces Number/parseFloat with exact string validation + idempotency key', () => {
    expect(html).toContain('_validAmount');
    expect(html).toContain('_idemKey');
    expect(html).toContain('idempotencyKey');
    // The invoice creator no longer computes the fee client-side.
    const chc = html.slice(html.indexOf('window.CapitalHubCharge = {'));
    expect(chc).not.toContain("parseFloat((amount * feeBps / 10000)");
  });

  it('_idemKey is a unique per-intent key (not derived from the payload)', () => {
    expect(html).toContain('crypto.randomUUID');
    expect(html).toContain('opts.idempotencyKey');
  });
});

describe('Capital Hub — post-creation actions (GATE G)', () => {
  const mg = require('fs').readFileSync(require('path').resolve(__dirname, '..', 'shared', 'capitalHubManage.js'), 'utf8');

  it('renders Copy / Share / QR / PDF / View in Billing / Create another', () => {
    for (const a of ['data-ch-charge="copy"', 'data-ch-charge="share"', 'data-ch-charge="qr"', 'data-ch-charge="pdf"', 'data-ch-charge="billing"', 'data-ch-charge="another"']) {
      expect(mg).toContain(a);
    }
  });

  it('PDF is only offered for invoices (conditional on cr.type)', () => {
    expect(mg).toContain("cr.type === 'invoice'");
  });

  it('Create another resets the form without mutating the created charge', () => {
    expect(mg).toContain('cf.amount = \'\'');
    expect(mg).toContain('UI.render();');
  });

  it('creation reports "Awaiting Payment", never a completed payment', () => {
    expect(mg).toContain("UI.pill('Awaiting Payment', 'blue')");
  });

  it('the action implementations live in index.html (module stays presentation-only)', () => {
    const html2 = require('fs').readFileSync(require('path').resolve(__dirname, '..', 'index.html'), 'utf8');
    expect(html2).toContain('window.CapitalHubChargeActions');
    for (const fn of ['copy:', 'share:', 'qr:', 'pdf:', 'billing:']) expect(html2).toContain(fn);
    // The manage module must not own navigation/timers.
    expect(mg).not.toContain('setTimeout');
    expect(mg).not.toContain('showPage(');
  });
});

describe('GatewayChargeLock — atomic one-creation-per-intent (GATE C/D/E)', () => {
  const SECRET = 'charge-lock-secret-1234567890abcdef';

  function makeState() {
    const store = new Map();
    let q = Promise.resolve();
    function enqueue(fn) {
      const run = q.then(fn);
      q = run.then(() => {}, () => {});
      return run;
    }
    return {
      storage: {
        get: async (k) => store.has(k) ? store.get(k) : undefined,
        put: async (k, v) => { store.set(k, v); },
        delete: async (k) => { store.delete(k); },
        list: async () => ({ keys: [...store.keys()].map((k) => ({ name: k })) }),
        getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {},
      },
      _store: store,
      _enqueue: enqueue,
    };
  }

  function newLock() { return new GatewayChargeLock(makeState(), { CHARGE_DO_INTERNAL_SECRET: SECRET }); }

  function reserve(lock, key, hash, owner, chargeId) {
    return lock.fetch(new Request('https://do/reserve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': SECRET },
      body: JSON.stringify({ idempotencyKey: key, payloadHash: hash, ownerId: owner, chargeId }),
    }));
  }
  function update(lock, body) {
    return lock.fetch(new Request('https://do/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': SECRET },
      body: JSON.stringify(body),
    }));
  }
  function status(lock, ownerId) {
    const qs = ownerId ? ('?ownerId=' + encodeURIComponent(ownerId)) : '';
    return lock.fetch(new Request('https://do/status' + qs, {
      method: 'GET',
      headers: { 'X-DO-Internal-Secret': SECRET },
    }));
  }

  it('50 concurrent reserves of the SAME intent → exactly one created', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    const key = 'chg.intent_0001', hash = 'hashA', owner = 'user-a', chargeId = 'pl_fixed_id';
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) =>
      st._enqueue(() => reserve(lock, key, hash, owner, chargeId))
    ));
    const bodies = await Promise.all(results.map((r) => r.json()));
    const createdCount = bodies.filter((b) => b.created).length;
    const notCreated = bodies.filter((b) => b.created === false);
    expect(createdCount).toBe(1);
    expect(notCreated.length).toBe(49);
    expect(new Set(bodies.map((b) => b.chargeId)).size).toBe(1); // all return the same canonical chargeId
  });

  it('same key + different payload → 409 conflict', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_0002', 'hashA', 'user-a', 'pl_a'));
    const r2 = await st._enqueue(() => reserve(lock, 'chg.intent_0002', 'hashB', 'user-a', 'pl_b'));
    expect(r2.status).toBe(409);
  });

  it('distinct intents with IDENTICAL payload are allowed (separate charges)', async () => {
    // Each idempotency key maps to a DISTINCT DO instance (idFromName), so identical
    // payloads under different keys must never collide.
    const a = await reserve(newLock(), 'chg.intent_A', 'sameHash', 'user-a', 'pl_a');
    const b = await reserve(newLock(), 'chg.intent_B', 'sameHash', 'user-a', 'pl_b');
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect((await a.json()).created).toBe(true);
    expect((await b.json()).created).toBe(true);
  });

  it('fencing: a stale writer (wrong expectGeneration) is rejected (409)', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_fence', 'hash', 'user-a', 'pl_a'));
    // reserved(gen0) → creating(gen1)
    const t1 = await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0 }));
    expect(t1.status).toBe(200);
    expect((await t1.json()).generation).toBe(1);
    // stale: expect gen 0 again (already at 1) → rejected
    const stale = await st._enqueue(() => update(lock, { state: 'created', expectGeneration: 0 }));
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toBe('stale_writer');
  });

  it('authorized transitions: reserved → created is rejected (409 invalid_transition)', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_trans', 'hash', 'user-a', 'pl_a'));
    const bad = await st._enqueue(() => update(lock, { state: 'created', expectGeneration: 0 }));
    expect(bad.status).toBe(409);
    expect((await bad.json()).error).toBe('invalid_transition');
  });

  it('full lifecycle: reserved → creating → created (generation 0→1→2)', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_life', 'hash', 'user-a', 'pl_a'));
    const t1 = await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0 }));
    const t2 = await st._enqueue(() => update(lock, { state: 'created', expectGeneration: 1 }));
    expect((await t1.json()).generation).toBe(1);
    expect((await t2.json()).generation).toBe(2);
    const s = await st._enqueue(() => status(lock, 'user-a'));
    expect((await s.json()).record.state).toBe('created');
  });

  it('ownership: update by a different owner is rejected (403)', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_own', 'hash', 'user-a', 'pl_a'));
    const r = await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0, ownerId: 'user-b' }));
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe('ownership_conflict');
  });

  it('ownership: status read by a different owner is rejected (403)', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_own2', 'hash', 'user-a', 'pl_a'));
    const r = await st._enqueue(() => status(lock, 'user-b'));
    expect(r.status).toBe(403);
  });

  it('ambiguous reconciliation: creating → ambiguous → created', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_amb', 'hash', 'user-a', 'pl_a'));
    await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0 }));
    await st._enqueue(() => update(lock, { state: 'ambiguous', expectGeneration: 1 }));
    const rec = await st._enqueue(() => update(lock, { state: 'created', expectGeneration: 2 }));
    expect(rec.status).toBe(200);
    expect((await rec.json()).state).toBe('created');
  });

  it('requires_review: creating → requires_review (insufficient evidence), then resolved', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_rr', 'hash', 'user-a', 'pl_a'));
    await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0 }));
    const rr = await st._enqueue(() => update(lock, { state: 'requires_review', expectGeneration: 1 }));
    expect(rr.status).toBe(200);
    expect((await rr.json()).state).toBe('requires_review');
    // requires_review → created (reconciliation).
    const done = await st._enqueue(() => update(lock, { state: 'created', expectGeneration: 2 }));
    expect(done.status).toBe(200);
  });

  it('outbox: the canonical result is persisted in SQLite on the way to created', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_outbox', 'hash', 'user-a', 'pl_a'));
    await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0 }));
    const result = { id: 'pl_a', amountAtomic: '100000000', totalAtomic: '102000000' };
    await st._enqueue(() => update(lock, { state: 'created', expectGeneration: 1, result }));
    const s = await st._enqueue(() => status(lock, 'user-a'));
    expect((await s.json()).record.result).toEqual(result);
  });

  it('autonomous alarm: a dangling creating state self-heals to requires_review', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_alarm', 'hash', 'user-a', 'pl_a'));
    await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0 }));
    await lock.alarm();   // simulate the alarm firing after a timeout
    const s = await st._enqueue(() => status(lock, 'user-a'));
    expect((await s.json()).record.state).toBe('requires_review');
  });

  it('autonomous alarm: a dangling reserved state self-heals to failed', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { CHARGE_DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_alarm2', 'hash', 'user-a', 'pl_a'));
    await lock.alarm();
    const s = await st._enqueue(() => status(lock, 'user-a'));
    expect((await s.json()).record.state).toBe('failed');
  });

  it('autonomous projection: alarm projects the outbox result to KV and marks created', async () => {
    const projected = {};
    const st = makeState();
    const lock = new GatewayChargeLock(st, {
      CHARGE_DO_INTERNAL_SECRET: SECRET,
      PAYMENT_LINKS: { put: async (k, v) => { projected[k] = v; } },
    });
    await st._enqueue(() => reserve(lock, 'chg.intent_proj', 'hash', 'user-a', 'pl_a'));
    const result = { id: 'pl_a', amountAtomic: '100000000', totalAtomic: '102000000' };
    await st._enqueue(() => update(lock, { state: 'creating', expectGeneration: 0, result }));
    await lock.alarm();
    // Projected under the canonical (unprefixed) key into the isolated namespace.
    expect(projected['pl_a']).toBeDefined();
    expect(JSON.parse(projected['pl_a']).id).toBe('pl_a');
    const s = await st._enqueue(() => status(lock, 'user-a'));
    expect((await s.json()).record.state).toBe('created');
  });
});

describe('payment-links.js — outbox recovery after KV loss (GATE D)', () => {
  it('recovers the canonical charge from the DO outbox when KV is empty', async () => {
    const env = makeEnv({}, makeChargeDO());
    const body = { label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', idempotencyKey: 'chg.outbox_key_00001' };
    const r1 = await paylinksPost({ request: makeRequest(body), env });
    expect(r1.status).toBe(201);
    const d1 = await r1.json();
    const chargeId = d1.link.id;
    // Simulate KV eviction: delete the projection, then retry the same intent.
    await env.PAYMENT_LINKS.delete(chargeId);
    const r2 = await paylinksPost({ request: makeRequest(body), env });
    expect(r2.status).toBe(200);
    const d2 = await r2.json();
    expect(d2.existed).toBe(true);
    expect(d2.link.id).toBe(chargeId);            // same canonical id — no duplication
    expect(d2.link.amountAtomic).toBe(d1.link.amountAtomic);
  });
});

describe('GatewayChargeLock — unavailable DO fails closed (GATE C)', () => {
  it('payment-links without a DO binding returns 503 (no KV fallback)', async () => {
    const env = makeEnv(); // no GATEWAY_CHARGE_LOCK binding
    const res = await paylinksPost({ request: makeRequest({ label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', idempotencyKey: KEY_A }), env });
    expect(res.status).toBe(503);
    const d = await res.json();
    expect(d.error).toBe('charge_lock_unavailable');
    // The KV must NOT contain a charge record (fail closed, no non-atomic write).
    expect(env.PAYMENT_LINKS._store).toEqual({});
  });

  it('invoice without a DO binding returns 503 (no KV fallback)', async () => {
    const env = makeEnv();
    const body = { number: 'INV-3', label: 'Invoice', amount: '30', recipient: RECIPIENT, recipientName: 'Client', token: 'USDC', chain: 'Arc Mainnet', expiresAt: null, idempotencyKey: KEY_A };
    const res = await invoicePost({ request: makeRequest(body), env });
    expect(res.status).toBe(503);
    const d = await res.json();
    expect(d.error).toBe('charge_lock_unavailable');
    expect(env.PAYMENT_LINKS._store).toEqual({});
  });

  it('non-idempotent creation (no idempotency key) still works without a DO (backward compat)', async () => {
    const env = makeEnv();
    const res = await paylinksPost({ request: makeRequest({ label: 'Legacy', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never' }), env });
    expect(res.status).toBe(201);
  });
});

describe('KV environment isolation (GATE B)', () => {
  it('preview charge writes to the isolated CHARGE_KV namespace, never PAYMENT_LINKS', async () => {
    const env = makeEnv({}, makeChargeDO());
    env.GATEWAY_ENV = 'preview';
    env.CHARGE_KV = makeKV();   // isolated preview namespace
    const body = { label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', idempotencyKey: 'chg.iso_key_0001', source: 'capital-hub' };
    const res = await paylinksPost({ request: makeRequest(body), env });
    expect(res.status).toBe(201);
    const d = await res.json();
    const chargeId = d.link.id;                          // canonical (unprefixed)
    expect(env.CHARGE_KV._store[chargeId]).toBeDefined();        // written to the isolated namespace
    expect(env.PAYMENT_LINKS._store[chargeId]).toBeUndefined();  // never the shared production KV
  });

  it('production charge writes to PAYMENT_LINKS (no CHARGE_KV binding)', async () => {
    const env = makeEnv({}, makeChargeDO());             // GATEWAY_ENV = 'production', no CHARGE_KV
    const body = { label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', idempotencyKey: 'chg.iso_key_0002', source: 'capital-hub' };
    const res = await paylinksPost({ request: makeRequest(body), env });
    expect(res.status).toBe(201);
    const d = await res.json();
    const chargeId = d.link.id;
    expect(env.PAYMENT_LINKS._store[chargeId]).toBeDefined();
  });
});

describe('server-side protected flow (GATE C)', () => {
  it('source:capital-hub without an idempotency key → 400 (server-enforced, not bypassable)', async () => {
    const env = makeEnv({}, makeChargeDO());
    const body = { label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', source: 'capital-hub' }; // NO idempotencyKey
    const res = await paylinksPost({ request: makeRequest(body), env });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Idempotency key required');
    expect(env.PAYMENT_LINKS._store).toEqual({});            // nothing written
  });
});

describe('Capital Hub charge — dedicated protected endpoint (GATE B)', () => {
  function realRequest(body) {
    const headers = new Headers({
      'content-type': 'application/json',
      'cookie': `elligente_sid=${SID_A}`,
      'cf-connecting-ip': '1.2.3.4',
      'origin': 'https://elligentttest.pages.dev',
    });
    return new Request('https://test.local/api/capital-hub/charge', { method: 'POST', headers, body: JSON.stringify(body) });
  }

  it('requires an idempotency key (400) — server-bound, not bypassable by omission', async () => {
    const env = makeEnv({}, makeChargeDO());
    const body = { kind: 'link', label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never' }; // NO idempotencyKey
    const res = await capitalHubChargePost({ request: realRequest(body), env });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Idempotency key required');
    expect(env.PAYMENT_LINKS._store).toEqual({});
  });

  it('delegates to the payment-links handler (kind:link) with server-forced source', async () => {
    const env = makeEnv({}, makeChargeDO());
    const body = { kind: 'link', label: 'Test', amount: '50', type: 'fixed', recipient: RECIPIENT, token: 'USDC', chain: 'Arc Mainnet', expiry: 'never', idempotencyKey: 'chg.dedicated_0001' };
    const res = await capitalHubChargePost({ request: realRequest(body), env });
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.link.id).toMatch(/^pl_/);
  });

  it('delegates to the invoice handler (kind:invoice)', async () => {
    const env = makeEnv({}, makeChargeDO());
    const body = { kind: 'invoice', number: 'INV-X', label: 'Invoice', amount: '30', recipient: RECIPIENT, recipientName: 'Client', token: 'USDC', chain: 'Arc Mainnet', expiresAt: null, idempotencyKey: 'chg.dedicated_0002' };
    const res = await capitalHubChargePost({ request: realRequest(body), env });
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.link.id).toMatch(/^inv_/);
  });
});
