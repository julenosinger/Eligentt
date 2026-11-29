# Phase 1.0.1D.4.2.2 — Charge Atomic Recovery, Security & Activity Panel Fix

> Branch: `work/capital-hub-charge-phase-1.0.1d.4.2` · `e37c1dc` → `aca82b5`
> Classification: **PARTIALLY IMPLEMENTED** — GATE A (integration) + GATE G (scroll fix) done; atomic provisioning/recovery/UX pending.

---

## 1. GATE A — Integration (done)

- Merged `main` (`97e5806`, which carries UI-1.0/1.0.1/1.0.2/1.1) into the Charge branch. Source files (`index.html`, `shared/capitalHubManage.js`, `shared/pageHeader.js`) auto-merged cleanly; only the build artifact `public/index.html` conflicted (resolved by rebuilding).
- Merge commit `ca8e4cb`; verified both the Charge changes (DO, precision, idempotency) and the UI changes (unified header, Manage Funds premium) survived.
- **Charge + Capital Hub + UI tests: 189 passed / 1 pre-existing** ("native execution") — zero new.

## 2. GATE G — Recent Operations scroll fix (done)

Root cause: `.chp-op-list` had `flex:1` with no max-height, so the list's intrinsic height grew the grid row as history grew, expanding Network Balances.

Fix (scoped to `#trs-capital-hub` only):
- `.chp-op-list`: `max-height:380px` + `overflow-y:auto` (only the internal list scrolls; header/filters/footer stay fixed).
- `.chp-nb-list`: `max-height:380px` + `overflow-y:auto` (balanced height).
- Mobile (`max-width:560px`): `max-height:320px` for both lists.
- New test assertion confirming the constraints.

## 3. Files modified

- `index.html` / `public/index.html` — GATE G CSS constraint + merged UI.
- `tests/capital-hub-standalone.test.js` — scroll-constraint assertion.
- (merge) all UI-1.0/1.0.1/1.0.2/1.1 files integrated.

## 4. Tests & build

- Capital Hub standalone: 22 passed. Charge/Capital Hub/UI combined: 189/1.
- Build clean; `node --check` clean.

## 5. Pending (why PARTIALLY IMPLEMENTED)

1. **GATE B** — the atomic `GatewayChargeLock` DO is implemented + tested (D.4.2.1), but the **KV fallback is still present** in `reserveCharge()` (not yet eliminated).
2. **GATE C** — durable recovery (fencing/generation, ambiguous reconciliation, DO→KV projection) not implemented end-to-end.
3. **GATE F** — post-creation UX (Copy/Share/QR/PDF/View in Billing/Create another) not added.
4. **GATE I** — `GatewayChargeLock` provisioning to Preview requires a preview-only `DO_INTERNAL_SECRET` rotation (write-only secret) — requires operator authorization; not performed.

## 6. Production protection (GATE K)

No merge to `main`, no production deploy, no financial transaction. Production infrastructure, contracts, fees, addresses, and pending operations are preserved.

## 7. Rollback

Delete the branch (`git branch -D work/capital-hub-charge-phase-1.0.1d.4.2`); `main`/production untouched.

## Final statement

The Charge branch is now integrated with the latest UI work and the Recent Operations scroll regression is fixed. Atomic DO provisioning, durable recovery, and post-creation UX remain documented as pending. **Financial integrity is not claimed verified.**
