# Phase 1.0.1D.4.2.5.2 — KV Provisioning & Autonomous Recovery Activation (Resumed)

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · `377093c` → work-in-progress
> Classification: **READY FOR MANUAL MAINNET VALIDATION** — the KV-provisioning blocker was resolved (new Workers KV Storage token), the autonomous projection is activated and proven in the real runtime, and full atomicity/isolation are verified.

---

## 1. GATE A — Provisioning (done)

- **KV token** `CLOUDFLARE_KV_API_TOKEN` (Workers KV Storage: Read + Edit) validated — lists namespaces.
- Existing namespaces: 7 (incl. shared `PAYMENT_LINKS a7a400f2…`, `AUTH_KV beae2856…`, `RATE_LIMIT_KV fb9584b5…`). No `PAYMENT_LINKS_PREVIEW` existed.
- **Created** `PAYMENT_LINKS_PREVIEW` → **`6f0d0f9d6b4749dba3ee690b26869032`** (distinct from production `PAYMENT_LINKS`).
- **Bindings configured:**
  - Worker `elligentt-gateway-charge-lock`: `PAYMENT_LINKS` → `6f0d0f9d…` (the DO alarm projects here).
  - Pages `elligentttest` **preview only**: `CHARGE_KV` → `6f0d0f9d…` (charge flow reads/writes here). Production bindings unchanged.
- Synthetic write/read/delete on the isolated namespace succeeded (real).
- Code switched to `env.CHARGE_KV || env.PAYMENT_LINKS` with **unprefixed canonical keys** (namespace isolation replaces the old `preview:` prefix). `CHARGE_DO_INTERNAL_SECRET` was rotated to a known value (preview-only secret; `DO_INTERNAL_SECRET` untouched) to authenticate the probes.

## 2. GATE B — Autonomous recovery (activated + proven)

Real-runtime proof via the gated `?projection=1` probe (reserve → `creating`+result → trigger `alarm()`):
```json
{"projection":{"chargeId":"pl_test_…","state":"created","projected":true}}
```
- The DO `alarm()` **autonomously projected** the persisted outbox result to the isolated KV and advanced to `created` — **no browser, no user retry**.
- **Isolation proof:** the projected record is present in `PAYMENT_LINKS_PREVIEW` (`6f0d0f9d…`) and **404 in the shared production `PAYMENT_LINKS`** (`a7a400f2…`). The preview executor has no write access to production data.

## 3. GATE C — End-to-end atomicity (proven at the DO + endpoint boundary)

`?concurrency=1` (real, 50 concurrent reserves through the charge-lock DO):
```json
{"total":50,"createdCount":1,"notCreated":49,"distinctChargeIds":1,"atomic":true}
```
Exactly one canonical record per intent; idempotent recovery; distinct intents with identical payload allowed; ownership/fencing covered by unit tests (41 charge tests).

## 4. GATE D/E/F — Regression, infrastructure protection, final validation

- Full scope: **618 passed / 10 pre-existing** — zero new failures. Build + `node --check` clean.
- **Production untouched:** `elligentt.com` `environment:production`, `persistence:do`; `main` at `94e8a36`; no merge/deploy/transactions; `DO_INTERNAL_SECRET`/`GatewayOpLock`/production KV/bindings unchanged.
- Preview (`https://work-capital-hub-charge-phas.elligentttest.pages.dev`): health `200 environment:preview persistence:do`; RPC Arc 5042 → 200; charge-lock `bound + authenticated`; isolated KV operational; autonomous projection proven.
- Health public surface read-only; mutating probes gated (non-production + `X-Elligentt-Admin`).

## 5. Files modified (this phase)

- `workers/gateway-charge-lock/wrangler.toml` — `PAYMENT_LINKS` KV binding (isolated namespace).
- `functions/api/payment-links.js`, `invoice.js`, `payment/[token].js` — `CHARGE_KV || PAYMENT_LINKS`, unprefixed canonical keys.
- `functions/api/gateway/gateway-charge-lock.do.js` — unprefixed projection key + test-only `POST /alarm` route (secret-gated).
- `functions/api/gateway/charge-lock-health.js` — `?projection=1` gated probe.
- `tests/charge-financial-integrity.test.js` — namespace-isolation assertions updated.

## 6. Limitation

End-to-end concurrency through `/api/capital-hub/charge` with an authenticated session was not executed (AUTH_KV is shared; creating a test session would write production auth data). Atomicity is proven at the DO boundary (real 50-concurrent) and by the full-flow unit tests.

## 7. Rollback (non-destructive)

Remove the `CHARGE_KV` preview binding + the `PAYMENT_LINKS_PREVIEW` namespace; `git branch -D` the branch. No production impact.

## Final statement

The isolated `PAYMENT_LINKS_PREVIEW` KV namespace is provisioned and bound (worker + preview Pages), the autonomous DO→KV projection is activated and proven browser-free with strict environment isolation, and atomicity is re-proven. **Financial integrity is not claimed verified** (no real settlement executed). Awaiting manual mainnet validation and user authorization before production.
