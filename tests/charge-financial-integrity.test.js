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
function makeEnv(kvOverride = {}) {
  return {
    ALLOWED_ORIGINS: 'https://elligentttest.pages.dev',
    DEV_AUTH_BYPASS: 'false',
    AUTH_KV: makeKV({ [`session:${SID_A}`]: makeSession() }),
    PAYMENT_LINKS: makeKV(kvOverride),
    RATE_LIMIT_KV: makeKV(),
  };
}

const { onRequestPost: invoicePost } = await import('../functions/api/invoice.js');
const { onRequestPost: paylinksPost } = await import('../functions/api/payment-links.js');
const { GatewayChargeLock } = await import('../functions/api/gateway/gateway-charge-lock.do.js');

const RECIPIENT = '0x1234567890123456789012345678901234567890';
const KEY_A = 'chg.idem_key_alpha_000001';
const KEY_B = 'chg.idem_key_beta_000002';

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
    const env = makeEnv();
    const r1 = await create(env, '50', KEY_A);
    const r2 = await create(env, '50', KEY_A);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(200);
    const d2 = await r2.json();
    expect(d2.existed).toBe(true);
    expect(d2.link.id).toBe((await r1.json()).link.id);
  });

  it('same key + different payload → 409 conflict', async () => {
    const env = makeEnv();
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
    const env = makeEnv();
    const r1 = await create(env, '30', KEY_A);
    const r2 = await create(env, '30', KEY_A);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(200);
    const d2 = await r2.json();
    expect(d2.existed).toBe(true);
    expect(d2.link.id).toBe((await r1.json()).link.id);
  });

  it('same key + different payload → 409 conflict', async () => {
    const env = makeEnv();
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

describe('GatewayChargeLock — atomic one-creation-per-intent (GATE C/J)', () => {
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

  function reserve(lock, key, hash, owner, chargeId) {
    return lock.fetch(new Request('https://do/reserve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': SECRET },
      body: JSON.stringify({ idempotencyKey: key, payloadHash: hash, ownerId: owner, chargeId }),
    }));
  }

  it('50 concurrent reserves of the SAME intent → exactly one created', async () => {
    const st = makeState();
    const lock = new GatewayChargeLock(st, { DO_INTERNAL_SECRET: SECRET });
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
    const lock = new GatewayChargeLock(st, { DO_INTERNAL_SECRET: SECRET });
    await st._enqueue(() => reserve(lock, 'chg.intent_0002', 'hashA', 'user-a', 'pl_a'));
    const r2 = await st._enqueue(() => reserve(lock, 'chg.intent_0002', 'hashB', 'user-a', 'pl_b'));
    expect(r2.status).toBe(409);
  });
});
