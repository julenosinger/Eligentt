# Phase 1.0.1D.4.2.1 — Atomic Charge Integrity & Billing Lifecycle

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · Baseline `536b1b7` → HEAD `1e7f262`
> Classification: **PARTIALLY IMPLEMENTED** — atomic DO delivered + tested; DO provisioning to Preview and a few lifecycle/UX gates remain pending.

---

## 1. Root causes (GATE A)

1. **Intent/key conflation (GATE B):** `CapitalHubCharge._idemKey` was `SHA-256(wallet + payload)`, so two legitimate identical charges collided into the same key (false conflict) and "same intent, different payload" could not be detected as a conflict.
2. **Non-atomic idempotency (GATE C):** D.4.2 used KV `get`/`put` (non-atomic); concurrent same-key requests could both see "not exists".
3. **Incomplete exact fields (GATE E):** only `amountAtomic` was persisted; `feeAmount`/`totalAmount` were still Numbers.

## 2. What was implemented

### GATE B — unique financial intent
- `_idemKey` now returns a **unique per-intent key** (`crypto.randomUUID()`), or a caller-provided key (reused across retries). The payload is no longer part of the key identity — it is the `payloadHash` used for conflict detection.

### GATE C — atomic idempotency (Durable Object)
- New **`GatewayChargeLock`** SQLite-backed DO (`functions/api/gateway/gateway-charge-lock.do.js`): keyed by idempotency key, atomic `reserve`/`status`/`update`, immutable `payloadHash`+`ownerId`, `reserved → creating → created | ambiguous | failed`.
- `payment-links.js` / `invoice.js` use the DO via `reserveCharge()` (with a KV get/put fallback when the binding is absent). `409` on conflict; `200 existed:true` on idempotent retry.
- Worker `workers/gateway-charge-lock/` deployed (namespace `fb039e3a…`); independent of the Gateway Operation Lock.

### GATE E — end-to-end precision
- `amountAtomic`, `feeAtomic`, `totalAtomic`, `assetDecimals` persisted; invariant `amountAtomic + feeAtomic = totalAtomic` (BigInt). Number fields remain only for backward-compatible display.

## 3. Tests (GATE J)

- **519 passed / 3 pre-existing — zero new failures** (516 + 3).
- New: **50-concurrent `reserve` of the same intent → exactly one created** (serialized single-flight), same-key-different-payload → 409, client `_idemKey` uniqueness, atomic invariant.
- Build clean (4858 KB); `node --check` clean.

## 4. Preview (GATE L)

- URL: `https://4002d922.elligentttest.pages.dev` (branch `work/capital-hub-charge-phase-1.0.1d.4.2`).
- `GET /api/gateway/health` → `200 {"environment":"preview"}`; `GET /api/gateway/rpc-ready?chainId=5042` → `200`.
- Deployed client has `randomUUID` + `idempotencyKey`; server uses the DO path (KV fallback active until the binding is provisioned).

## 5. Pending (why PARTIALLY IMPLEMENTED)

1. **DO binding not yet provisioned to Preview.** The `GATEWAY_CHARGE_LOCK` binding requires the charge-lock Worker to share the preview `DO_INTERNAL_SECRET` (write-only), which needs a **preview-only secret rotation** across the preview Gateway Worker + charge-lock Worker + preview Pages. Not performed (documented for the operator). Until then the preview uses the KV fallback (functional, non-atomic).
2. **GATE D (durable recovery)** — `reserved → creating → created` states exist, but the crash/ambiguity recovery protocol (fencing, reconciliation on ambiguous) is not yet exercised end-to-end.
3. **GATE F (Billing canonical sync)** — KV remains the shared canonical store; the DO→KV idempotent projection is implemented but not yet wired to a Billing read path beyond the existing shared `PAYMENT_LINKS` namespace.
4. **GATE H (Charge UX completion)** — post-creation actions (Copy/Share/QR/View Invoice/Download PDF/View in Billing/Create another) not added.

## 6. Rollback

`git branch -D work/capital-hub-charge-phase-1.0.1d.4.2` (code) and delete the `elligentt-gateway-charge-lock` Worker/namespace (no production impact). Production (`elligentt.com`) and the Gateway Worker/namespace are untouched.

## Final statement

The atomic Charge Durable Object (one effective creation per intent), the unique-intent key separation, and end-to-end atomic precision are implemented and tested (concurrency-proven). DO provisioning to Preview and the remaining lifecycle/UX gates are documented as pending — **financial integrity is not claimed verified** (no real settlement executed).
