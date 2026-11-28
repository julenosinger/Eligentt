/**
 * gateway-op-lock-claim.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.3.1 — GATE D: atomic mint claim on the GatewayOpLock DO.
 *
 * Exercises the REAL GatewayOpLock DO class (no re-implementation) against a
 * DO-compatible storage mock with serialized single-flight semantics.
 */
import { describe, it, expect } from 'vitest';
import { GatewayOpLock } from '../functions/api/gateway/gateway-op-lock.do.js';

const SECRET    = 'test-internal-secret-1234567890abcdef';
const SALT      = '0x' + '11'.repeat(32);
const DEPOSITOR = '0x' + '22'.repeat(20);

function makeDOState() {
  const store = new Map();
  const storage = {
    async get(k) { return store.has(k) ? store.get(k) : undefined; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); },
    async list() { return { keys: [...store.keys()].map((k) => ({ name: k })) }; },
    async getAlarm() { return null; },
    async setAlarm() {}, async deleteAlarm() {},
  };
  return { storage, _store: store };
}

function makeLock() { return new GatewayOpLock(makeDOState(), { DO_INTERNAL_SECRET: SECRET }); }

function doFetch(lock, action, method, body) {
  const headers = { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': SECRET };
  return lock.fetch(new Request('https://do/' + action, { method, headers, body: body ? JSON.stringify(body) : undefined }));
}

describe('GatewayOpLock — atomic mint claim (GATE D)', () => {
  it('claim: accepted → minting with a claim token (single winner)', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted' });
    const claim = await doFetch(lock, 'claim', 'POST', {});
    expect(claim.status).toBe(200);
    const body = await claim.json();
    expect(body.ok).toBe(true);
    expect(body.claimToken).toBeTruthy();
    expect(body.record.status).toBe('minting');
  });

  it('a second claim is rejected (409, already_claimed)', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted' });
    await doFetch(lock, 'claim', 'POST', {});
    const second = await doFetch(lock, 'claim', 'POST', {});
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.error).toBe('already_claimed');
    // GATE B: the winning claim token must NEVER be exposed to a competing claimant.
    expect(body.claimToken).toBeUndefined();
  });

  it('50 concurrent claims → exactly ONE authorized (serialized single-flight)', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted' });

    // Serialize fetches to mimic the DO runtime's single-flight guarantee.
    let q = Promise.resolve();
    function serialized() {
      const run = q.then(() => doFetch(lock, 'claim', 'POST', {}));
      q = run.then(() => {}, () => {});
      return run;
    }
    const results = await Promise.all(Array.from({ length: 50 }, () => serialized()));
    const ok = results.filter((r) => r.status === 200).length;
    const conflict = results.filter((r) => r.status === 409).length;
    expect(ok).toBe(1);
    expect(conflict).toBe(49);
  });

  it('unclaim with the wrong token is rejected (409, claim_token_mismatch)', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted' });
    await doFetch(lock, 'claim', 'POST', {});
    const bad = await doFetch(lock, 'unclaim', 'POST', { claimToken: 'wrong-token' });
    expect(bad.status).toBe(409);
    expect((await bad.json()).error).toBe('claim_token_mismatch');
    const st = await doFetch(lock, 'status', 'GET');
    expect((await st.json()).record.status).toBe('minting');
  });

  it('unclaim with the correct token releases minting → accepted', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted' });
    const claim = await doFetch(lock, 'claim', 'POST', {});
    const { claimToken } = await claim.json();
    const rel = await doFetch(lock, 'unclaim', 'POST', { claimToken });
    expect(rel.status).toBe(200);
    expect((await rel.json()).record.status).toBe('accepted');
  });

  it('minting → confirmed is allowed (server settlement via /confirm)', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted' });
    await doFetch(lock, 'claim', 'POST', {});
    const conf = await doFetch(lock, 'update', 'POST', { status: 'confirmed', txHash: '0x' + '33'.repeat(32) });
    expect(conf.status).toBe(200);
    expect((await conf.json()).record.status).toBe('confirmed');
  });

  it('transferId is immutable once persisted (GATE B)', async () => {
    const lock = makeLock();
    await doFetch(lock, 'reserve', 'POST', { salt: SALT, depositor: DEPOSITOR });
    await doFetch(lock, 'update', 'POST', { status: 'accepted', transferId: '11111111-1111-1111-1111-111111111111' });
    const bad = await doFetch(lock, 'update', 'POST', { status: 'minting', transferId: '22222222-2222-2222-2222-222222222222' });
    expect(bad.status).toBe(409);
    expect((await bad.json()).error).toBe('transfer_id_immutable');
  });
});
