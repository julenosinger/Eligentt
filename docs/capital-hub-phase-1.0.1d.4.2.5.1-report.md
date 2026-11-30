# Phase 1.0.1D.4.2.5.1 — Final Integrity Closure

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · `8bb1e20` → work-in-progress
> Classification: **PARTIALLY IMPLEMENTED** — GATE B (server-bound identity) and GATE C (KV isolation) complete; GATE D (autonomous projection) code complete but the isolated KV-namespace binding is **BLOCKED by a missing Cloudflare permission** (Workers KV Storage).

---

## 1. HEAD & baseline (GATE A)

| | |
|---|---|
| `main` | `94e8a36` (untouched) |
| Charge branch | `8bb1e20` (expected) |
| Baseline | charge **41 tests**; full scope **618 passed / 10 pre-existing** (identical set) |

## 2. GATE B — Server-bound charge identity (P0) — DONE

The client-supplied `source:'capital-hub'` marker is no longer the trust boundary. Added a **dedicated endpoint** `POST /api/capital-hub/charge` whose identity is bound to the server: the idempotency key is **mandatory** (400 if omitted) and `source:'capital-hub'` is **forced server-side** before delegating to the internal Billing services. The Capital Hub now calls this endpoint (`kind:'link'|'invoice'`). A client cannot reach the protected path without an idempotency key, so omitting/altering `source` or the key cannot bypass the Charge Lock. Conventional `/api/payment-links` and `/api/invoice` are unchanged.

## 3. GATE C — Complete environment isolation (P0) — DONE (server-side prefix)

All charge-record KV consumers use the environment-prefixed key (`preview:<chargeId>` in non-production, unprefixed canonical id in production):
- Creation: `payment-links.js`, `invoice.js` (write).
- Checkout: `payment/[token].js` (GET/POST read + write + idempotent-retry reads).
- Recovery + outbox re-projection (same prefixed key).

Production never reads preview records and preview never reads/modifies production records (the canonical id is preserved; only the storage key is prefixed). Treasury/ledger/core list the KV for their own purposes (separate features) — unchanged. No cross-environment fallback, no migration/overwrite of production data.

## 4. GATE D — Autonomous projection & recovery (P0) — CODE DONE, INFRA BLOCKED

- The DO now persists the outbox `result` on the `creating` transition (before the KV write), so the canonical projection is available to an autonomous executor.
- The DO `alarm()` handler now performs **autonomous projection**: if a KV binding and the persisted `result` are present, it projects the record (environment-prefixed key) and advances to `created`; otherwise it self-heals (`reserved→failed`, `creating/ambiguous→requires_review`).
- **BLOCKER:** provisioning the isolated KV namespace for the executor requires **Workers KV Storage** permission (both list and create return **401 Unauthorized** on the active token `cfut_…`). Without a preview-only namespace, binding the shared `PAYMENT_LINKS` to the executor would grant it write access to production data — explicitly forbidden (GATE D/H).

Required (operator, with KV Storage permission):
```bash
NAMESPACE_ID=$(curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/storage/kv/namespaces" \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  --data '{"title":"PAYMENT_LINKS_PREVIEW"}' | jq -r .result.id)
# bind to the charge-lock worker (workers/gateway-charge-lock/wrangler.toml):
#   [[kv_namespaces]]  binding = "PAYMENT_LINKS"  id = "$NAMESPACE_ID"
# bind to the PREVIEW Pages as CHARGE_KV, and switch the charge flow to
#   const KV = env.CHARGE_KV || env.PAYMENT_LINKS   (drop the preview: prefix)
```

Until then, projection on a dangling intent runs on the next client retry from the durable outbox (idempotent, browser-independent after the retry), and the alarm still self-heals the DO state autonomously.

## 5. GATE E/F — Atomicity & financial integrity

End-to-end atomicity was proven on the provisioned SQLite DO in D.4.2.4 (`50 concurrent → 1 created, 1 distinct chargeId`). BigInt `amountAtomic + feeAtomic = totalAtomic`, server-side 2%, deterministic canonical id, session-derived ownerId — preserved. Payment verification (`payment/[token].js`) requires on-chain evidence (receipt, correct USDC contract/chain/recipient/amount, fee to TreasuryVault, PAYMENT_LOCK replay protection) before `Paid`.

## 6. GATE G/H/I/J — Billing/UI, Cloudflare, regression

- Billing conventional preserved (dedicated endpoint reuses the internal services; legacy path unchanged).
- Health public surface remains read-only; mutating concurrency probe is non-production + admin-secret gated.
- Preview infra (worker `elligentt-gateway-charge-lock`, namespace `fb039e3a…`, `GATEWAY_CHARGE_LOCK`, `CHARGE_DO_INTERNAL_SECRET`) unchanged this phase; `DO_INTERNAL_SECRET`/`GatewayOpLock` untouched.
- **618 passed / 10 pre-existing** — zero new failures. Build clean; `node --check` clean.
- Production (`elligentt.com`/`elligentt.xyz`) untouched; `main` at `94e8a36`; no merge/deploy/transactions.

## 7. Files modified (this phase)

- `functions/api/capital-hub/charge.js` — NEW dedicated server-bound endpoint.
- `functions/api/payment-links.js`, `invoice.js` — store outbox `result` at `creating`.
- `functions/api/gateway/gateway-charge-lock.do.js` — alarm autonomous projection (forward-compatible) + result on any transition.
- `index.html` — Capital Hub calls the dedicated endpoint.
- `tests/charge-financial-integrity.test.js` — 4 new tests (dedicated endpoint ×3, autonomous projection).

## 8. Rollback (non-destructive)

Branch: `git branch -D work/capital-hub-charge-phase-1.0.1d.4.2` (or reset to `8bb1e20`). No production impact.

## Final statement

Server-bound charge identity (dedicated endpoint) and complete KV isolation are implemented and tested. The autonomous DO→KV projection code is complete and unit-tested, but its isolated KV-namespace binding is **blocked by a missing Workers KV Storage permission** on the active token — the projection therefore still requires a client retry until an operator provisions the namespace. **Financial integrity is not claimed verified** (no real settlement executed). Not declared PRODUCTION READY.
