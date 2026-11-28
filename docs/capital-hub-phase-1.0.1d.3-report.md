# Capital Hub Phase 1.0.1D.3 — Financial Stability & Production Readiness

> Branch `work/capital-hub-phase-1.0.1` · Baseline `37af78f` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**APPROVED FOR MAINNET PREVIEW** (isolated-environment gates pass: zero regressions, deployment
healthy, recovery hardening + transaction differentiation shipped). Not **PRODUCTION READY**:
the specific on-chain receipts of the four confirmed operations could not be independently
re-verified from this environment (see GATE B — limitations).

---

## GATE A — Baseline & regression protection

- **HEAD initial:** `37af78f` (working tree clean). **HEAD final:** see commit below.
- Baseline `37af78f` remains the recovery reference (untouched, reachable in history).
- Source vs. published bundles audited: `shared/*.js` are the tracked source; the build copies
  them to `public/shared/*.js` (git-ignored, deployed by `wrangler pages deploy`). The deployed
  bundle matches the source (verified `opType`, `reconcileRec`, `kind: k`, `Execution time` markers
  present in `public/shared/` and on the live preview).
- **Pre-existing failures catalogued (none introduced):**
  1. `gateway-balance.test.js` → UI6.3 (`ubGatewaySyncRefresh` ordering).
  2. `gateway-ub-fase29.test.js` → GF29-2 (`execSend` grew in 1.0.1D.2, `saExecuteSend()` now
     beyond the test's 7000-char slice — the EVM branch still calls it; test slice is stale).
  3. `send-assets-mainnet-source.test.js` → "registers Arc Mainnet (5042)".
  4. `treasury-restoration.test.js` → "showPage no longer redirects treasury".
  5. `capital-hub.test.js` → "native execution is not enabled yet" (confirmed failing on base
     `df4ccff` — the string was removed in an earlier phase, the test is stale).
  6. `gateway-spend-service.test.js` → suite-level ENOENT (Windows double-path bug).
  None were masked (no tests removed, no assertions weakened). The full repo also carries ~165
  unrelated pre-existing failures in `agent-*`, `autonoma-*`, `swap-*`, `tax-*`,
  `unified-portfolio`, `wallet-provision` (out of Capital Hub scope).

## GATE B — Financial verification (limitations stated honestly)

- The three confirmed 0.1 USDC operations (14:55 / 14:57 / 14:58, 28 Nov 2026) are recorded in
  the operator's **browser localStorage** (`elligentt_capital_hub_ops_v1`), keyed by wallet +
  environment. Their tx hashes, salts and Circle transfer ids are not available to this
  environment (no browser access, no on-chain RPC access, no Circle API key here).
- I therefore **cannot truthfully assert** the full hash/receipt/chainId/contract/fee of each.
  Declaring verification complete would be false.
- What was delivered instead: the **tooling to make verification real and safe** —
  `reconcileTransfers` (client) now refreshes the unified balance whenever a transfer
  reconciles to a terminal state, and the recovery endpoint returns Circle's on-chain truth
  (`status`, `transactionHash`, `destinationDomain`) so a confirmed transfer is reconciled, not
  re-minted.

### The earlier 11:43 Withdraw (Processing)
- Its real state is unknown here (salt/transferId are client-side). The new **reconcile-first**
  path resolves it when the operator opens it: `GET /api/gateway/transfer?salt=…&depositor=…&recover=1`
  returns `minted:true` (already finalized on-chain → reconciled `Confirmed` with the tx hash),
  `failed`/`expired` (terminal → reconciled `Failed`), or a fresh attestation (pending → mint).
  **It never re-signs, never re-submits the BurnIntent, and never double-mints.**

## GATE C — Mint recovery integrity (changes)

1. **Transfer id binding** — the per-salt DO record's `transferId` (persisted at accept time) is
   authoritative. A client-supplied `transferId` that contradicts it is rejected `409
   transfer_id_mismatch` (never used to look up another transfer). Pre-fix records (no persisted
   transferId) fall back to the client value and are flagged `bound:false`.
2. **Reconcile-first** — the recovery endpoint always fetches Circle `GET /v1/transfer/{id}` for
   on-chain truth before offering a mint; `confirmed`/`finalized` → `minted:true` (no mint);
   `failed`/`expired` → terminal (no mint).
3. **Owner authorization** — depositor isolation against the per-salt record (existing, preserved).
4. **Integrity / expiration / consumption** — `expirationBlock` is now persisted (DO + POST) and
   returned; the on-chain `GatewayMinter.gatewayMint` remains the ultimate consumption guard
   (a second mint reverts). Expiry is never treated as automatic proof of fund restitution.
5. **Atomic concurrent/duplicate-mint guard** — an in-memory + localStorage mint-claim keyed by
   salt prevents concurrent duplicate mints from this browser; the contract prevents the rest.
6. **Preserve salt / no new BurnIntent / no auto-repeat of ambiguous** — unchanged (salt is the
   key; recovery only mints an existing attestation).

## GATE D — Transactions & history (changes)

- New `kind` field (`send`/`crosschain`/`withdraw`/`deposit`/`charge`) with `CH.opType()` display
  mapping. `UI.qaExec` now records `kind` + a specific display type (`Send`/`Cross-chain`/
  `Withdraw`). Legacy records without a provable classification remain `Transfer` (never invented).
- Transactions tab: filter distinguishes `Deposit/Send/Cross-chain/Withdraw/Charge/Transfer`;
  detail view adds operation type and **execution time** (confirmed − started); CSV export now
  includes `transfer_id`. No financial records are deleted or overwritten.

## GATE E — Balances & reconciliation

- After a confirmed mint (`finishMint`) and whenever `reconcileTransfers` promotes a transfer to a
  terminal state, `ubInvalidateGatewayCache()` is called (which also triggers
  `ubGatewaySyncRefresh()`), keeping Overview / Manage Funds / Transactions from double-counting.
- Monetary math remains BigInt/exact (`toAtomic`/`fmt`), never float.

## GATE F — Tests

- `gateway-execution-coordinator.test.js` — **60 pass** (added: transfer_id_mismatch 409,
  reconcile-first `minted:true`, expired terminal).
- `gateway-execution-coordinator.runtime.test.js` — pass.
- `capital-hub-native-execution.test.js` — **20 pass** (added: kind/opType classification,
  reconcile-first, mint-claim guard, cache invalidation).
- `capital-hub-phase-1.0.1.test.js` — pass.
- Gateway+Capital Hub aggregate: **411 pass / 3 pre-existing failures** (identical to baseline).
- `npm run build` clean; all changed files `node --check` clean.

## Deployment

- Worker `elligentt-gateway-op-lock` redeployed — Version `4e1951bd…` (DO `/update` persists
  `expirationBlock`).
- Pages `elligentttest` redeployed — deployment `cee5928d`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`.
- Live: `GET /api/gateway/health` → `200 {"persistence":"do"}`.

## Files modified
- `functions/api/gateway/transfer.js` — recovery hardening (binding, reconcile-first, expiration),
  `expirationBlock` extraction/persistence.
- `functions/api/gateway/gateway-op-lock.do.js` — persist `expirationBlock`.
- `shared/capitalHub.js` — `opType`/`isTransferLike`, mint-claim lock, reconcile-first
  `recoverMint`, cache invalidation in `finishMint`/`reconcileTransfers`, `kind` on deposits.
- `shared/capitalHubManage.js` — record `kind` + specific type in `UI.qaExec`.
- `shared/capitalHubUI.js` — `opRow` uses `opType`; `recoverable` uses `isTransferLike`.
- `shared/capitalHubTabs.js` — filter/detail/analytics/export differentiate operation types.
- Tests (2 files) — new GATE C/D/E guards.

## Open items / real limitations
1. **No independent on-chain receipt verification** of the four confirmed operations (requires the
   operator's tx hashes/salts from the browser). Recommend a manual low-value verification pass
   using the new reconcile-first path.
2. No `/api/gateway/transfer/confirm` endpoint exists yet; the DO `accepted → confirmed`
   transition is still unreached server-side (the client records `Confirmed` from the mint receipt,
   then reconciles). Adding a server-side RPC-verified `/confirm` is the remaining production
   hardening step (deliberately not built here to avoid a new financial endpoint without explicit
   authorization).
3. Effective fees are still not recorded (the existing flows do not surface them); the Transactions
   tab shows "not recorded" rather than inventing a value.
