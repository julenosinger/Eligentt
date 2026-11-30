# Phase 1.0.1D.4.2.3 — Charge Atomic Provisioning & Durable Lifecycle Completion

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · `dcfd56e` → `0e7ba61` (merge) + work-in-progress
> Classification: **PARTIALLY IMPLEMENTED** — code + behavioral tests complete (GATE C/D/E/F/G/H); GATE B provisioning BLOCKED (commands documented, not executed).

---

## 1. HEAD & baseline (GATE A)

| | |
|---|---|
| `main` (published) | `94e8a36` (UI-1.1.2 confirmed live on `elligentt.com` + `elligentt.xyz`) |
| Charge branch before | `dcfd56e` |
| After main merge | `0e7ba61` (clean, no conflicts; `index.html` auto-merged) |

UI-1.1.2 was confirmed published **before** incorporating `main`. The merged source retains both the Charge work (`_validAmount`/`_idemKey`, `GatewayChargeLock`) and the UI-1.1.1/1.1.2 changes (scroll fix + Balance hidden). D.4.2.2 work (scroll fix) preserved.

## 2. GATE B — Provisioning (BLOCKED — documented, not executed)

**Infra state (verified via Cloudflare API):**
- Worker `elligentt-gateway-charge-lock` — EXISTS (deployed).
- DO namespace `fb039e3ac2a84abcbf61242433740794` (`GatewayChargeLock`) — EXISTS.
- `GATEWAY_CHARGE_LOCK` binding on preview Pages — **NOT** added.
- `CHARGE_DO_INTERNAL_SECRET` on worker/preview — **NOT** set (only `DO_INTERNAL_SECRET` exists).

The code now uses a **dedicated `CHARGE_DO_INTERNAL_SECRET`** (not `DO_INTERNAL_SECRET`), so `GatewayOpLock` is never rotated. Remaining commands (require operator execution — a write-only secret cannot be verified programmatically):

```bash
# 1. Redeploy the Worker with the hardened DO (fencing + transitions + ownership).
cd workers/gateway-charge-lock && npx wrangler deploy

# 2. Generate + set the independent internal secret (same value in BOTH places).
SECRET=$(openssl rand -hex 32)
cd workers/gateway-charge-lock && echo "$SECRET" | npx wrangler secret put CHARGE_DO_INTERNAL_SECRET
npx wrangler pages secret put CHARGE_DO_INTERNAL_SECRET --project-name intelligentttest   # preview env

# 3. Bind GATEWAY_CHARGE_LOCK → namespace fb039e3ac2a84abcbf61242433740794 on the PREVIEW Pages project
#    (Cloudflare Dashboard → Pages → elligentttest → Settings → Functions → Durable Object bindings).
```

**I did not simulate successful provisioning.** The system **fails closed** (503) until the binding exists — no non-atomic fallback.

## 3. GATE C — Strict atomic idempotency (done)

- `reserveCharge()` in `payment-links.js` + `invoice.js` no longer falls back to KV. Missing/unavailable DO → **503 `charge_lock_unavailable`** before any record is written.
- Same intent + payload → recovers the original; same key + different payload → **409**; distinct intents with identical payload → allowed.

## 4. GATE D/E — Lifecycle, fencing, ownership (done)

`GatewayChargeLock` hardened:
- **Fencing**: monotonic `generation`; `/update` with `expectGeneration` rejects stale writers (409 `stale_writer`).
- **Authorized transitions**: `reserved → creating → created|ambiguous|failed`; `ambiguous → created|failed` (reconciliation). Anything else → 409 `invalid_transition`.
- **Ownership**: immutable `ownerId` validated on `/status` and `/update` (403 `ownership_conflict`); every route requires the internal secret.
- **Recovery**: `created:false` + missing projection reconciles by DO state — `ambiguous`/`failed` → 409 `charge_reconcile_required` (never auto-recreate); `reserved`/`creating`/`created` → idempotent re-projection.
- Functions advance `reserved → creating` (before side effects) → KV projection → `created` (fenced); KV write failure → `failed`.

## 5. GATE F — Canonical Billing integration (preserved)

- Canonical id = deterministic charge id (`pl_`/`inv_` from the idempotency key); the PAYMENT_LINKS KV projection is the authority for the charge record; the DO is the authority for reservation lifecycle. No duplication on retry. Legacy non-idempotent records preserved.

## 6. GATE G — Post-creation UX (done)

After creation, Manage Funds now offers: **Copy link · Share · QR code · PDF (invoices only) · View in Billing · Create another**. Implementations live in `window.CapitalHubChargeActions` (`index.html`), so `capitalHubManage.js` stays presentation-only (no `setTimeout`/`showPage`/`fetch`). "Create another" resets only the form. "Awaiting Payment" is shown — creation is never reported as a paid/settled.

## 7. GATE H — Behavioral tests (done)

`tests/charge-financial-integrity.test.js` expanded to **29 tests**: 50-concurrent same intent → 1 created; distinct intents with identical payload; payload/ownership conflict; fencing (stale writer); authorized/invalid transitions; full lifecycle (gen 0→1→2); ambiguous reconciliation; ownership on update/status; DO-unavailable fail-closed (503, KV untouched); non-idempotent backward compat; exact precision + server fee; post-creation actions.

## 8. GATE I/J — Regression & production protection

- **Charge + Capital Hub + UI + gateway core: 606 passed / 10 pre-existing failures** (identical baseline: 5 evm-routing + 2 ub-structure + capital-hub "native execution" + gateway-balance UI6.3 + gateway-ub-fase29 GF29-2). **Zero new failures.**
- `npm run build` clean; `node --check` clean on all modified files.
- Production (`elligentt.com`, `elligentttest`, `elligentt-gateway-op-lock-prod`) untouched. No merge to `main`, no production deploy, no real transactions.

## 9. Files modified

- `functions/api/gateway/gateway-charge-lock.do.js` — fencing + transitions + ownership + `CHARGE_DO_INTERNAL_SECRET`.
- `functions/api/payment-links.js`, `functions/api/invoice.js` — KV fallback removed; durable lifecycle.
- `shared/capitalHubManage.js` — post-creation actions render + dispatch.
- `index.html` — `CapitalHubChargeActions` + QR modal CSS.
- `tests/charge-financial-integrity.test.js` — behavioral tests.
- `wrangler.jsonc` — `GATEWAY_CHARGE_LOCK` binding (preview only).

## 10. Rollback (non-destructive)

`git branch -D work/capital-hub-charge-phase-1.0.1d.4.2` (or reset to `dcfd56e`); `main`/production untouched. No force push, no financial-record deletion.

## Final statement

Atomic charge idempotency, durable lifecycle with fencing and reconciliation, and the post-creation UX are complete and tested. Provisioning of the real `GatewayChargeLock` DO binding is **BLOCKED** pending operator execution of the documented commands (write-only secret + preview binding). The system fails closed until then. **Financial integrity is not claimed verified** (no real settlement executed).
