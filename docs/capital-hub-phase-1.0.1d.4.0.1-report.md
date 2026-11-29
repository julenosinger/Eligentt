# Capital Hub Phase 1.0.1D.4.0.1 — Charge Authentication & Financial Consistency Hotfix

> Branch `work/capital-hub-phase-1.0.1` · Baseline `8ca27f0` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — the 401 root cause is fixed (session-aware Charge with the
existing auth flow), the fee summary is corrected, and zero new test failures.

---

## GATE A — Authentication root cause
- The backend `requireSession` (payment-links.js / invoice.js) authenticates via the **HttpOnly
  `elligente_sid` cookie** (or `Authorization: Bearer`), stored in `AUTH_KV` at `session:<token>`
  (set by `/api/auth/login` / `/api/auth/verify`). When the token is absent/short it returns
  `401 Unauthorized — please log in`.
- **Root cause:** the Capital Hub Charge posted without checking for an authenticated **session**.
  A connected wallet (MetaMask) is **not** a session. The operator had a wallet connected but no
  `elligente_sid` session, so creation returned 401. (The original Payment Links/Invoices use the
  same session requirement; the Charge path simply surfaced the 401 as "Create failed".)

## GATE B — Authentication fix
- `window.CapitalHubCharge.session()` checks the existing `GET /api/auth/session` before creating.
- `UI.qaExec('charge')` checks the session first; if absent it shows "Log in to create payment
  requests. Your form will be kept." and opens the **existing** auth modal (`authOpen()`). The form
  is in-memory (`M.f.charge`), so it is preserved across login. A 401 from the backend mid-request is
  also mapped to `auth_required` and re-prompts login. No `requireSession`/`AUTH_KV`/ownership
  checks removed; no `DEV_AUTH_BYPASS`; no fake auth; no token exposure.

## GATE C — Financial summary consistency
- Corrected: the fee is **additional**. `details()` now shows "Customer pays = amount + fee"
  (BigInt-exact via `ElligenteFees.PAYLINK_FEE_BPS` / `INVOICE_FEE_BPS`), and the beneficiary
  receives the charge amount. Removed the incorrect "Estimated net amount = amount − fee". No fee
  policy changed; no hardcoded values.

## GATE D — Expiration & form state
- The Expiration selector is now rendered via `sel()` bound to `f.exp` (defaults to `never`), so it
  stays in sync across renders. `window.CapitalHubCharge._expiryIso()` maps `24h/7d/30d` to ISO
  dates for the invoice backend and passes `never`/`24h/7d/30d` through to the payment-links backend
  (`never` → no expiry).

## GATE E — Creation integrity
- `window.CapitalHubCharge._creating` guards against double-click/concurrent creation
  (`already_creating`); the button is also disabled during creation and restored in `finally`. No
  funds move during creation; success is only reported from the canonical backend response
  (`res.link` with the server id).

## GATE F — Behavioral validation
- `capital-hub-native-execution.test.js` (41): added guards for session requirement (`/api/auth/session`,
  `authOpen`, `auth_required`), financial summary (`Customer pays`, no `gross - fee`), expiry
  (`_expiryIso`, `sel('ch-qf-charge-exp')`, `f.exp`), double-click (`_creating`, `already_creating`).
- **Aggregate: 451 passed / 3 pre-existing failures** (gateway-balance UI6.3, gateway-ub-fase29
  GF29-2, capital-hub "native execution is not enabled yet") — **zero new**. Build clean; `node --check`
  clean.

## Deployment
- Pages `elligentttest` redeployed (deployment `e138f674`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`). Live bundle `app.2acbd5f7.js`
  contains the session/auth/`_creating` changes; live `capitalHubManage.js` contains the session
  check + "Customer pays". Worker / DO / KV / secrets unchanged.

## Files modified
- `index.html` — `CapitalHubCharge.session()`, `_expiryIso()`, `_creating` guard, 401→`auth_required`.
- `shared/capitalHubManage.js` — session pre-check + `authOpen`, double-click disable, "Customer pays"
  summary, expiry selector sync.
- `tests/capital-hub-native-execution.test.js`.

## Limitations
1. Charge settlement remains **wallet settlement** (not Gateway), as documented in D.4.
2. QR / View Invoice / Download PDF remain in the existing Billing engines.
3. No real payment created/verified here (validation is non-financial: link/invoice creation only).

## Manual validation
1. With a wallet connected but **no session**, open Manage Funds → Charge → "Create payment request":
   the Capital Hub prompts to log in and preserves the form; after login, creation succeeds.
2. With a valid session, create a Payment Link and an Invoice; confirm both appear in Manage Funds
   (Charge ID + link) and in Billing → Payment Links / Invoices, with "Customer pays = amount + fee".
