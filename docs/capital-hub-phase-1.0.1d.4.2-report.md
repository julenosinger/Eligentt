# Phase 1.0.1D.4.2 — Charge Financial Integrity & Billing Synchronization

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · Baseline `7f0de2f` → HEAD `6d3ccc0`
> Classification: **READY FOR MANUAL ACCEPTANCE** (isolated development, preview-only).

---

## 1. Root causes (GATE A)

Audited `CapitalHubCharge` (index.html), `payment-links.js`, `invoice.js`:

1. **Unsafe precision (GATE B):** `CapitalHubCharge._createLink/_createInvoice` used `Number()` / `parseFloat()` / `.toFixed()`; `invoice.js` trusted a client-sent `feeAmount`; `payment-links.js` used `parseFloat(amount).toFixed(decimals)` before `ethers.parseUnits`.
2. **No persistent idempotency (GATE C):** only an in-memory `_creating` flag; the invoice `id`/`publicToken` was generated client-side (random) — double-click/retry created a new record; no reconciliation on ambiguous response.
3. **No server fee authority for invoices (GATE D):** the client computed and sent `feeAmount`, which the server accepted (only `fee ≥ 0 && fee ≤ amount`).

## 2. Fixes

### GATE B — exact atomic precision
- Reused `decimalToAtomic` (from `coordinator-util.js`): validates decimal-string form, rejects scientific/negative/excess-precision, converts to atomic **string**.
- Added `atomicToDecimal` (atomic → exact decimal string).
- `payment-links.js` + `invoice.js` now compute `fee = amount × feeBps / 10000` and `total = amount + fee` in **BigInt**; results are persisted exactly (`amountAtomic`) and exposed as `amount`/`feeAmount`/`totalAmount` (Number, backward-compatible) — invariant `amount + feeAmount = totalAmount` preserved.
- Client `CapitalHubCharge._validAmount` rejects invalid/negative/zero/scientific/>6-decimals; no `Number`/`parseFloat`/`toFixed` for authoritative values.

### GATE C — persistent idempotency
- Client derives a deterministic `idempotencyKey` (SHA-256 of wallet + canonical payload: type, amount, recipient, token, chain, expiry, desc, label, customer, number).
- Server derives the charge `id` from the key (`pl_`/`inv_` + SHA-256) and stores a `payloadHash` (SHA-256 of the canonical payload).
- Same key + same payload → **200 recover original** (`existed:true`); same key + different payload → **409**; different owner → **409**. Double-click / refresh / retry after timeout recover the same charge (no duplication).
- Backward compatible: invoice without an idempotency key still accepts a valid client `id`.

### GATE D — server authority
- Invoice fee is now **recomputed server-side** (client-sent `feeAmount` ignored).
- Amount validated server-side in atomic units; ownership (userId) still server-enforced.

## 3. Files modified

- `functions/api/payment-links.js` — exact precision, idempotency, `amountAtomic`/`payloadHash`.
- `functions/api/invoice.js` — exact precision, server fee authority, idempotency, `amountAtomic`/`payloadHash`.
- `index.html` — `CapitalHubCharge._validAmount`/`_idemKey`, exact amount + idempotency key in `_createLink`/`_createInvoice` (client fee calc removed).
- `tests/charge-financial-integrity.test.js` — new (11 behavioral tests).

## 4. Tests (GATE K)

- **516 passed / 3 pre-existing** — **zero new failures** (505 baseline + 11 new).
- New coverage: exact fee (100→2/102), reject excess-precision/scientific/negative/zero, server fee authority (tampered fee ignored), payment-link + invoice idempotency (recover/409 conflict), client `_validAmount`/`_idemKey`.
- Pre-existing (catalogued, unchanged): capital-hub "native execution", gateway-balance UI6.3, gateway-ub-fase29 GF29-2 (plus unrelated `billing-patch-final.test.js` `payment/[token].js` 422-vs-409, and Windows CRLF/`gateway-spend-service` collection errors).
- Build clean (4858 KB); `node --check` clean.

## 5. Preview (GATE L)

- URL: `https://ee9136d3.elligentttest.pages.dev` (branch `work/capital-hub-charge-phase-1.0.1d.4.2`).
- `GET /api/gateway/health` → `200 {"environment":"preview",…}`; `GET /api/gateway/rpc-ready?chainId=5042` → `200`.
- Deployed `inline-1` bundle has `_validAmount`, `_idemKey`, `idempotencyKey`, `amount_required`; deployed `app` bundle has `amountAtomic`.

## 6. Remaining limitations

1. **Atomic concurrent exclusion** is provided by deterministic-id + payload-hash (KV `get`/`put`), not a Durable Object. For strict "only one effective creation under concurrent same-key requests", a DO would be required — documented for future authorization (per GATE C).
2. Settlement model unchanged: Charge settles to the connected EVM wallet (not Gateway); no auto-deposit.
3. KV namespaces remain shared (pre-existing); no RPC fixes this phase.

## 7. Rollback

Delete the isolated branch (`git branch -D work/capital-hub-charge-phase-1.0.1d.4.2`). `main` (production) is untouched.

## Final statement

Charge in USDC now uses exact atomic precision (BigInt), server-authoritative fees, and persistent deterministic idempotency (no duplicate charges), while remaining fully backward-compatible and preserving the approved UI and financial engine. **Financial integrity is not claimed verified** (no real settlement executed — non-destructive validation only).
