# Phase 1.0.1D.4.2.5 — Mainnet Validation & Final Integrity Gates

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · `a8a8670` → work-in-progress
> Classification: **READY FOR MANUAL MAINNET VALIDATION** — all technical gates pass; awaiting authorized manual payments on Arc Mainnet.

---

## 1. HEAD & baseline (GATE A)

| | |
|---|---|
| `main` | `94e8a36` (untouched) |
| Charge branch | `a8a8670` (expected) |
| Baseline | charge **37 tests**; full scope **614 passed / 10 pre-existing** (identical set) |

## 2. GATE B — Environment isolation (P0)

`PAYMENT_LINKS` is a shared KV. Added **server-side key prefixing**: in non-production (`GATEWAY_ENV !== 'production'`), the charge projection key becomes `preview:<chargeId>` while the canonical `chargeId` (URLs, DO, responses) stays unprefixed. Applied consistently to:
- `payment-links.js` (write + recovery + outbox re-projection),
- `invoice.js` (write + recovery + legacy read),
- `payment/[token].js` (public checkout GET/POST read + write + idempotent-retry reads).

Tests prove preview writes land under `preview:` and never the production key, and vice versa. Existing production records are never migrated/overwritten.

## 3. GATE C — Server-side charge security (P0)

The protected flow is now **server-identified** via `source:'capital-hub'` (sent by the Capital Hub's `create`). When present, a valid idempotency key is **mandatory** (400 `Idempotency key required` if omitted) and the Charge Lock is required (fail-closed). This cannot be bypassed by simply omitting the key. Conventional Billing (no `source` marker, no idempotency key) is preserved unchanged.

## 4. GATE D — Health endpoint hardening

`charge-lock-health.js`: the default surface is **read-only** (a 404 probe on a non-existent key). The mutating `?concurrency=1` probe is now gated to **non-production** AND requires the admin internal secret (`X-Elligentt-Admin`); it is never available in production or to unauthenticated users. No secrets/private ids are exposed.

## 5. GATE E — Autonomous durable recovery

- **SQLite outbox** (result persisted on `created`) — done.
- **Fencing/generation + authorized transitions** — done.
- **Alarm self-healing** — the DO now arms an alarm on non-terminal states and reconciles on timeout: `reserved → failed`, `creating/ambiguous → requires_review`; terminal states clear the alarm.
- **Idempotent projection** — the caller re-projects from the DO's persisted `result`.
- **Limitation (documented):** full autonomous DO→KV projection still requires a separate executor Worker (the DO has no KV binding); today the projection runs on the next client retry from the durable outbox, which is idempotent and browser-independent (survives close/crash/timeout).

## 6. GATE F/G — Financial integrity & end-to-end atomicity

BigInt `amountAtomic + feeAtomic = totalAtomic`, server-side 2% fee, deterministic canonical id, session-derived ownerId. Real 50-concurrent atomicity was already proven on the provisioned SQLite DO (D.4.2.4): `createdCount:1, distinctChargeIds:1`. Unit tests cover conflict, distinct intents, fencing, ownership, invalid transitions, fail-closed, outbox recovery, KV isolation, and server-enforced protected flow.

## 7. GATE H — Payment verification (audit)

The existing `payment/[token].js` flow already requires verifiable on-chain evidence before `Paid`: correct receipt status, matching USDC `Transfer` to the exact recipient+amount, matching fee transfer to TreasuryVault, correct chain/token, and PAYMENT_LOCK DO replay protection (`txused:` claim). Payment is never accepted on client assertion alone; pending is never shown as confirmed. No change required.

## 8. GATE I — Manual Mainnet validation roadmap (awaiting authorized user payments)

On Preview (Arc Mainnet 5042, USDC):
1. Create a Payment Link via Capital Hub → Manage Funds → Charge in USDC.
2. Verify amount, 2% fee and total (customer pays = amount + fee).
3. Confirm the same record appears in Billing.
4. Test Copy / Share / QR.
5. Reload the page → the charge is recovered (idempotent, no duplicate).
6. Perform an **authorized** manual payment.
7. Verify receipt + `Paid` status only after on-chain evidence.
8. Create an Invoice → verify customer name/email, expiration, PDF.
9. Repeat financial validation for the invoice.
10. Test "Create another" → a new independent intent (no mutation of the previous charge).
11. Confirm zero duplicates across all steps.

No payments, signatures or transactions are executed automatically.

## 9. GATE J/K/L — Regression, protection & delivery

- Full scope: **614 passed / 10 pre-existing** (identical baseline). Zero new failures.
- Preview health: `environment:preview`, `persistence:do`, RPC Arc 5042 → 200 (D.4.2.4).
- **Production untouched:** `elligentt.com`/`elligentt.xyz` `environment:production`; `main` at `94e8a36`; no merge, no production deploy, no real transactions.
- `DO_INTERNAL_SECRET` and `GatewayOpLock` untouched.

## 10. Files modified (this phase)

- `functions/api/payment-links.js`, `invoice.js` — `source:'capital-hub'` enforcement + KV prefix isolation.
- `functions/api/payment/[token].js` — KV prefix isolation for the public checkout.
- `functions/api/gateway/gateway-charge-lock.do.js` — autonomous alarm self-healing.
- `functions/api/gateway/charge-lock-health.js` — hardened (read-only default; admin-gated concurrency probe).
- `index.html` — `source:'capital-hub'` on the Capital Hub create requests.
- `tests/charge-financial-integrity.test.js` — 5 new tests (KV isolation ×2, server-enforced flow, alarm self-healing ×2).

## 11. Rollback (non-destructive)

Branch: `git branch -D work/capital-hub-charge-phase-1.0.1d.4.2` (or reset to `a8a8670`). Infra: remove the `GATEWAY_CHARGE_LOCK` binding + `CHARGE_DO_INTERNAL_SECRET` from Preview (no production impact).

## Final statement

KV isolation, server-side protected-flow enforcement, health-endpoint hardening and autonomous alarm self-healing are complete and tested. Atomicity is proven on the provisioned DO. The system is **READY FOR MANUAL MAINNET VALIDATION** pending authorized user payments. **Financial integrity is not claimed verified** (no real settlement executed). Not declared PRODUCTION READY before manual financial validation.
