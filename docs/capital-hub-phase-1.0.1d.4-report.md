# Capital Hub Phase 1.0.1D.4 — Charge in USDC & Billing Integration

> Branch `work/capital-hub-phase-1.0.1` · Baseline `4d9a3e3` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — native Charge in USDC implemented in Manage Funds, reusing
the existing Payment Links / Invoices engines; zero new test failures. Not **FINANCIAL INTEGRITY
VERIFIED** (no real payment received/verified here).

---

## GATE A — Architecture discovery (reused)
- **Payment Links** (`createPayLink`, `#page-invoices` links segment): fee `PAYLINK_FEE_BPS` (200 =
  2%), `feeReceiver = TREASURY_VAULT_ADDRESS`, persists via `Store.save('links')` + POST
  `/api/payment-links` (session-authenticated, server-computed fee, canonical id `pl_<uuid>`).
- **Invoices** (`createInvoice`): fee `INVOICE_FEE_BPS` (200), persists via `Store.save('invoices')`
  + POST `/api/invoice` (canonical `inv_<token>`).
- **Fees** — single source of truth `config/fees.js` (`ElligenteFees`).
- **Settlement destination** — the payment is an ERC-20 transfer to the merchant's `recipient`
  wallet + platform fee to `TREASURY_VAULT_ADDRESS`; **not** a Gateway deposit.

## GATE B — Native Charge in USDC
- New native form in Manage Funds: Payment type (Payment Link / Invoice), Amount, Settlement
  network (Arc default), Beneficiary, Customer name/email, Description, Reference ID, Expiration.
- Review summary (details panel): payment type, amount, settlement network, beneficiary, platform
  fee (from `ElligenteFees`, BigInt-exact), estimated net amount, expiration, and an explicit
  "Paid to the beneficiary wallet (not credited to Gateway)" note.
- Button `data-ch-exec="charge"` (enabled when wallet + amount + valid beneficiary). Creating a
  charge does **not** move funds or request signatures.

## GATE C — Payment Links & Invoices reuse
- New `window.CapitalHubCharge.create(opts)` in `index.html` posts to the **existing** backends
  (`/api/payment-links` / `/api/invoice`), receives the canonical id + server fee, and mirrors the
  record into the local `Store` (`links`/`invoices`) so it also appears in Billing. No duplicate
  persistence, no duplicate records, canonical identity per charge. After creation the Capital Hub
  shows the Charge ID + payment link (openable/copyable); the QR/sharing remains available via the
  existing Billing engines.

## GATE D — Gateway settlement (investigation)
- **Direct receipt into the Circle Gateway unified balance is NOT supported** by the existing
  architecture (a Gateway credit requires an authorized deposit/`depositForBurn`, not a plain ERC-20
  transfer). Therefore the charge settles to the merchant's beneficiary wallet (explicitly labeled),
  with the platform fee to the treasury vault. A later Gateway deposit remains a separate,
  user-authorized action (the existing Deposit flow). No wallet settlement is ever presented as
  Gateway settlement, and no new contracts or improvised mechanisms were introduced.

## GATE E — Cross-chain payment
- The charge reuses the existing payment engine's chain handling (Arc default; server-side chain
  resolution against `RELAYER_CONFIG.CHAIN_REGISTRY`). No Capital Hub cross-chain motor was changed.
  The known Base pendency remains documented and isolated (Base RPC verified healthy; the prior
  error was the rpc-ready 403, fixed in 1.0.1D.3.3.1).

## GATE F — Payment lifecycle
- Charges are created as `Active` / `Outstanding`; the existing Billing state machine (Active →
  Paid/Expired/Cancelled, invoice `Outstanding → Paid`) is unchanged. The Capital Hub records the
  charge as `Processing` locally (never `Paid` — a charge is only confirmed by the existing
  on-chain verification in Billing). No charge is counted as received capital until verified.

## GATE G — Transactions integration
- Charges are recorded in the Capital Hub journal with `kind: 'charge'` / `type: 'Charge'` (+
  chargeId, recipient, network), so the Transactions tab differentiates Deposit / Send / Cross-chain
  / Withdraw / Charge. Unpaid charges are never counted as capital received; Unified Balance is not
  touched for a charge creation.

## GATE H — UI/UX
- Existing layout/typography/light-dark/responsive preserved. Charge steps are now
  Review → Create Request → Await Payment → Confirm Payment → Settlement. No new modals, no overflow,
  no forced redirect.

## GATE I — Security & financial integrity
- All prior protections preserved (atomic mint claim, mandatory claim token, recovery auth, atomic
  nonce, strict reconcile-first, RPC preflight, server `/confirm`, Verify). Charges go through the
  existing session-authenticated backends; the merchant cannot alter recipient/amount/network after
  creation (server-owned record).

## GATE J — Tests
- Baseline: 443 passed / 3 pre-existing (gateway-balance UI6.3, gateway-ub-fase29 GF29-2,
  capital-hub "native execution is not enabled yet").
- `capital-hub-native-execution.test.js` (37): new Charge engine/readiness/wallet-settlement guards.
- **Aggregate: 447 passed / 3 pre-existing failures — zero new.** Build clean; `node --check` clean.

## GATE K — Preview deployment
- Pages `elligentttest` redeployed (deployment `8ea01358`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`). Worker / DO / namespace / storage /
  RPCs / bindings / secrets preserved.
- Live: health `200 persistence:do`; deployed bundle contains `CapitalHubCharge`; deployed
  `capitalHubManage.js` contains the native charge form.

## Files modified / added
- `index.html` — `window.CapitalHubCharge` (link/invoice create reusing the backends).
- `shared/capitalHubManage.js` — native Charge form, readiness, execution, details summary, steps.
- `tests/capital-hub-native-execution.test.js`.

## Limitations
1. Charge settlement is **wallet settlement** (not Gateway) — documented explicitly in the UI and
   this report; a subsequent Gateway deposit is a separate, user-authorized action.
2. QR-code generation for the created charge remains in the existing Billing engine (the Capital Hub
   shows the link + Charge ID; "View Invoice"/"Download PDF" are available in the respective tabs).
3. No real payment was received/verified here.

## Manual validation procedure
1. Manage Funds → Charge in USDC → choose Payment Link or Invoice → fill amount/network/beneficiary →
   "Create payment request". The request appears in Manage Funds (Charge ID + link) and in
   Billing → Payment Links / Invoices.
2. Pay the link from another wallet; confirm the status flips to Paid in Billing (on-chain
   verification), and the Capital Hub charge reconciles accordingly — never credited to the Gateway.
