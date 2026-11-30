/**
 * CF Pages Function — GET /api/gateway/charge-lock-health
 *
 * Phase 1.0.1D.4.2.4 — GATEWAY_CHARGE_LOCK provisioning validation (PREVIEW).
 *
 * Non-destructive by default: probes a non-existent idempotency key via the
 * Charge DO's /status endpoint. A 404 = bound + reachable + authenticated
 * (the internal secret matched); 401 = secret missing/mismatched; 503 = unbound.
 *
 * Opt-in real atomicity test: `?concurrency=1` performs 50 concurrent /reserve
 * calls against the PROVISIONED SQLite DO for a fresh test intent, and reports
 * how many returned `created:true` (must be exactly 1) and how many distinct
 * canonical chargeIds were returned (must be exactly 1). Test data is written
 * only to the isolated GATEWAY_CHARGE_LOCK namespace — never to KV/Billing.
 */

function jsonResp(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestGet(ctx) {
  const { env, request } = ctx;
  const doBinding = env && env.GATEWAY_CHARGE_LOCK;
  const secret = env && env.CHARGE_DO_INTERNAL_SECRET ? env.CHARGE_DO_INTERNAL_SECRET : '';
  const url = new URL(request.url);

  if (!doBinding || typeof doBinding.idFromName !== 'function' || typeof doBinding.get !== 'function') {
    return jsonResp({ ok: false, bound: false, detail: 'GATEWAY_CHARGE_LOCK is not bound.' }, 503);
  }

  const probeHeaders = { 'X-DO-Internal-Secret': secret };

  // ── Non-destructive reachability + auth probe ─────────────────────────────
  try {
    const probeStub = doBinding.get(doBinding.idFromName('__charge_health_probe__'));
    const probe = await probeStub.fetch('https://internal/status', { headers: probeHeaders });
    if (probe.status === 401) {
      return jsonResp({ ok: false, bound: true, authenticated: false, detail: 'CHARGE_DO_INTERNAL_SECRET is missing or mismatched (DO returned 401).' }, 503);
    }
    if (probe.status !== 404) {
      return jsonResp({ ok: false, bound: true, detail: 'GATEWAY_CHARGE_LOCK probe returned HTTP ' + probe.status + '.' }, 503);
    }
  } catch (_) {
    return jsonResp({ ok: false, bound: true, authenticated: false, detail: 'GATEWAY_CHARGE_LOCK is bound but unreachable.' }, 503);
  }

  const base = { ok: true, bound: true, authenticated: true, detail: 'GATEWAY_CHARGE_LOCK is reachable and authenticated.' };

  // ── Opt-in autonomous projection test (GATE B) ────────────────────────────
  // Reserves a synthetic intent, transitions to `creating` with a persisted result,
  // then triggers the DO alarm to prove the outbox → KV projection (no browser).
  // Gated identically to the concurrency probe (non-production + admin secret).
  if (url.searchParams.get('projection') === '1') {
    if (env.GATEWAY_ENV === 'production') {
      return jsonResp({ ok: false, detail: 'projection probe is not available in production.' }, 403);
    }
    const adminSecret = env.CHARGE_DO_INTERNAL_SECRET || '';
    const providedAdmin = request.headers.get('X-Elligentt-Admin') || '';
    if (!adminSecret || providedAdmin !== adminSecret) {
      return jsonResp({ ok: false, detail: 'projection probe requires admin authorization.' }, 403);
    }
    try {
      const key = 'test.projection.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8);
      const chargeId = 'pl_test_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36));
      const result = { id: chargeId, label: 'Synthetic', amountAtomic: '100000000', feeAtomic: '2000000', totalAtomic: '102000000', assetDecimals: 6 };
      const stub = doBinding.get(doBinding.idFromName(key));
      const h = { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': secret };
      await stub.fetch('https://internal/reserve', { method: 'POST', headers: h, body: JSON.stringify({ idempotencyKey: key, payloadHash: 'test-projection-hash', ownerId: 'test-owner', chargeId }) });
      await stub.fetch('https://internal/update', { method: 'POST', headers: h, body: JSON.stringify({ state: 'creating', expectGeneration: 0, ownerId: 'test-owner', result }) });
      const alarmRes = await stub.fetch('https://internal/alarm', { method: 'POST', headers: h });
      const alarmBody = await alarmRes.json().catch(() => ({}));
      return jsonResp({
        ...base,
        projection: { chargeId, state: alarmBody.state, projected: alarmBody.state === 'created' },
      });
    } catch (e) {
      return jsonResp({ ...base, projection: { error: String(e && e.message ? e.message : e) } }, 503);
    }
  }

  // ── Opt-in real atomicity test (50 concurrent reserves) ───────────────────
  // GATE D — this is a MUTATING probe, so it is NOT part of the public read-only
  // health surface. It is gated to the non-production environment AND requires the
  // admin internal secret (X-Elligentt-Admin). It is never available in production
  // and never reachable by unauthenticated external users.
  if (url.searchParams.get('concurrency') === '1') {
    if (env.GATEWAY_ENV === 'production') {
      return jsonResp({ ok: false, detail: 'concurrency probe is not available in production.' }, 403);
    }
    const adminSecret = env.CHARGE_DO_INTERNAL_SECRET || '';
    const providedAdmin = request.headers.get('X-Elligentt-Admin') || '';
    if (!adminSecret || providedAdmin !== adminSecret) {
      return jsonResp({ ok: false, detail: 'concurrency probe requires admin authorization.' }, 403);
    }
    try {
      const key = 'test.concurrency.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8);
      const hash = 'test-payload-hash';
      const owner = 'test-owner';
      const chargeId = 'pl_test_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36));
      const stub = doBinding.get(doBinding.idFromName(key));
      const headers = { 'Content-Type': 'application/json', 'X-DO-Internal-Secret': secret };
      const results = await Promise.all(Array.from({ length: 50 }, () =>
        stub.fetch('https://internal/reserve', {
          method: 'POST', headers,
          body: JSON.stringify({ idempotencyKey: key, payloadHash: hash, ownerId: owner, chargeId }),
        })
      ));
      const bodies = await Promise.all(results.map((r) => r.json().catch(() => ({}))));
      const createdCount = bodies.filter((b) => b.created === true).length;
      const notCreated = bodies.filter((b) => b.created === false).length;
      const distinctChargeIds = new Set(bodies.map((b) => b.chargeId).filter(Boolean)).size;
      const states = [...new Set(bodies.map((b) => b.state).filter(Boolean))];
      return jsonResp({
        ...base,
        concurrency: { total: results.length, createdCount, notCreated, distinctChargeIds, states, atomic: createdCount === 1 && distinctChargeIds === 1 },
      });
    } catch (e) {
      return jsonResp({ ...base, concurrency: { error: String(e && e.message ? e.message : e) } }, 503);
    }
  }

  return jsonResp(base);
}
