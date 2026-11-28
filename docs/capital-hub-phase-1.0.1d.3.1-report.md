# Capital Hub Phase 1.0.1D.3.1 — Atomic Mint Protection & Settlement Integrity

> Branch `work/capital-hub-phase-1.0.1` · Baseline `b436d41` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — the integrity gates (B, C, D, F) are implemented and
tested with zero regressions; the isolated Preview is deployed and healthy. Not **FINANCIAL
INTEGRITY VERIFIED**: that requires the operator to run real Mainnet operations with independent
on-chain receipts (no real transaction was executed here).

---

## GATE A — Baseline
- **HEAD initial:** `b436d41` (clean). **HEAD final:** see commit below.
- Audited `transfer.js`, `gateway-op-lock.do.js`, `capitalHub.js`, `capitalHubManage.js`, and
  `_execGatewayMint`. **Key discovery:** a complete, server-side `/api/gateway/transfer/confirm`
  already exists (`transfer.js` `onRequestPostConfirm` + `transfer/confirm.js`) with RPC chainId
  check, `eth_getTransactionByHash`/`eth_getTransactionReceipt`, GatewayMinter address check,
  receipt status check, and **fixed-offset salt decoding** from the `gatewayMint` calldata — but it
  was **not wired to the client**. Reused it (did not rebuild a second motor).
- Pre-existing failures catalogued (unchanged, none masked): `gateway-balance` UI6.3,
  `gateway-ub-fase29` GF29-2, `capital-hub` "native execution is not enabled yet",
  `send-assets-mainnet-source`, `treasury-restoration`, and Windows-path `gateway-spend-service`.

## GATE B — Transfer ID binding (P0 fixed)
- Removed the insecure `if (!tid && clientTid) { tid = clientTid; }` fallback. A client-supplied
  `transferId` is **never** sufficient evidence.
- For a **post-fix** record, the persisted `record.transferId` is authoritative; a contradicting
  client value is rejected `409 transfer_id_mismatch`.
- For a **pre-fix** record (no persisted transferId), the client value is used **only** to fetch
  Circle `GET /v1/transfer/{id}`, and the returned `attestation.payload` is decoded (same fixed
  salt offsets `344`/`352` as `/confirm`) to prove its salt matches the operation's salt. On
  mismatch/unparseable → `409 transfer_id_unverifiable` + `requiresReview` (no mint, stays
  Requires Review).
- Financial identity immutability: the DO now **rejects** any `/update` that overwrites a
  non-null `transferId` with a different value (`409 transfer_id_immutable`).

## GATE C — Strict reconcile-first (P0 fixed)
- Removed the `.catch(() => run())` and null-response → `run()` fallbacks that could mint on a
  failed reconciliation (even with a locally-stored attestation).
- `recoverMint` now: timeout / non-2xx / invalid / Circle/RPC-unavailable / unverifiable
  transferId → **no mint, no signature**, clear error with a safe retry; preserves salt +
  transferId + recoverable state. Only a successful reconcile that returns a fresh attestation
  proceeds to mint.

## GATE D — Atomic mint protection (GatewayOpLock DO)
- New `minting` state. `accepted → minting` via a new atomic `/claim` (single winner — the DO
  serialises requests); `minting → confirmed|failed` via the existing `/confirm`; `minting →
  accepted` via `/unclaim` **only** with the matching claim token (fencing).
- New `POST /api/gateway/transfer/claim` and `/release` Pages functions (depositor isolation +
  DO auth). `/confirm` now accepts the `minting` state.
- Client `finishMint`: atomic claim → wallet `gatewayMint` → server `/confirm`. Releases the claim
  only on an **explicit** wallet rejection (`code 4001` / reject message); any other error keeps
  the claim (broadcast may have occurred → reconcile-first resolves). localStorage remains a
  UX-only complement, never financial authority.

## GATE E — Recovery authorization (audited)
- Recovery auth = per-operation salt (secret) + depositor isolation + **transferId binding**
  (GATE B salt proof). The recovered attestation is now proven to belong to the operation's salt,
  and can only mint to the operation's own recipient. No third signature was added to the normal
  financial flow. Residual (documented) risk: the `recover=1` read is bearer-by-salt; a challenge
  signature is the remaining hardening if a stronger proof is later required.

## GATE F — Server-side settlement verification (wired)
- The client now settles a mint through the existing `/api/gateway/transfer/confirm`, which
  independently verifies chainId, receipt status, GatewayMinter contract, salt-in-calldata, and
  finality — then atomically persists `accepted/minting → confirmed` (or `failed`). Frontend
  txHash/status alone is never trusted. If verification is unavailable, the op stays **Processing**
  (never Confirmed/Failed on frontend evidence).
- **Requires `GATEWAY_RPC_URLS`** (JSON map `{ "<chainId>": "<rpc>" }`) in Pages env for
  confirmation to complete; without it `/confirm` returns `503 rpc_not_configured` and the op
  stays Processing (correct fail-closed). Not configured here (no RPC URL was authorized/verified).

## GATE G — Transactions, fees & balances
- Classification preserved (Deposit/Send/Cross-chain/Withdraw/Charge/Transfer legacy). Fees are
  only shown as "not recorded" (never invented); BigInt/exact money math unchanged. After a
  **verified** confirmation, `ubInvalidateGatewayCache()` refreshes the Unified Balance without
  double counting.

## GATE H — Tests (behavioral, not just string checks)
- New `gateway-op-lock-claim.test.js`: **7 pass** — claim `accepted→minting` with token, second
  claim 409, **50 concurrent claims → exactly 1 authorized**, unclaim token fencing, minting→confirmed,
  transferId immutability.
- `gateway-execution-coordinator.test.js`: **61 pass** — added GATE B `transfer_id_unverifiable`
  (mismatched salt) + pre-fix salt-proof recovery.
- `capital-hub-native-execution.test.js`: **24 pass** — added GATE D/F client assertions
  (claim/confirm/release, reject-only release, fail-closed reconcile).
- `capital-hub.test.js`: endpoint allowlist updated to the transfer family (claim/release/confirm).
- **Aggregate (gateway + capital-hub): 423 passed / 3 pre-existing failures** — zero new failures.
- Build clean; `node --check` clean on all changed files.

## GATE I — Cloudflare Preview
- Worker `elligentt-gateway-op-lock` redeployed (Version `13e63d8f…`); existing namespace, bindings
  and secrets preserved (no namespace recreated, no storage deleted). DO `/update` change is
  backward-compatible with existing records.
- Pages `elligentttest` redeployed (deployment `a9935152`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`).
- Live evidence:
  - `GET /api/gateway/health` → `200 {"ok":true,"persistence":"do"}`
  - `POST /api/gateway/transfer/claim` (unknown salt) → `404 not_found` (routing + DO auth OK)
  - `POST /api/gateway/transfer/release` (no salt) → `400 salt_required`
  - Deployed `shared/capitalHub.js` contains `transfer/claim`, `transfer/confirm`, `transfer/release`.

## Files modified / added
- `functions/api/gateway/gateway-op-lock.do.js` — `minting` state, `/claim` + `/unclaim`, transferId
  immutability, claim token.
- `functions/api/gateway/transfer.js` — GATE B salt-proof binding, claim/release endpoints,
  `/confirm` accepts `minting`.
- `functions/api/gateway/transfer/claim.js`, `release.js` — new routing entries.
- `shared/capitalHub.js` — atomic claim→mint→confirm/release in `finishMint`, strict fail-closed
  `recoverMint`, `opById`, endpoint helpers.
- Tests (4 files) — new behavioral guards + updated endpoint allowlist.

## Limitations / remaining
1. **`GATEWAY_RPC_URLS` not configured** in Preview → `/confirm` returns `503 rpc_not_configured`,
   so a successful mint stays **Processing** until the operator configures the per-chain RPC map
   (correct fail-closed; provides the exact shape in the report below).
2. Effective fees remain "not recorded" (existing flows do not surface them).
3. No real Mainnet transaction was executed; the four existing operations are untouched.

## Safe manual Mainnet validation procedure (operator)
1. Configure `GATEWAY_RPC_URLS` (Pages env) — e.g. `{"5042":"https://rpc.mainnet.arc.io"}` (verify
   the RPC URL/chain before use; `/confirm` self-checks `eth_chainId`).
2. Perform a low-value Send/Withdraw/Cross-chain. Confirm the wallet is asked **twice**
   (BurnIntent signature → gatewayMint). Observe: atomic claim → mint → server `/confirm` →
   `Confirmed` + Unified Balance refresh.
3. For the earlier 11:43 Withdraw: open Operations → "Complete mint". It reconciles-first (Circle
   on-chain truth); if already finalized it reconciles `Confirmed`, if expired/failed it
   reconciles `Failed` — never re-signs, never re-submits, never double-mints.
