# Capital Hub Phase 1.0.1D.3.3 — Final Corrections, Native Deposit & Mainnet Acceptance

> Branch `work/capital-hub-phase-1.0.1` · Baseline `a2c43e6` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — Native Deposit works in Manage Funds; integrity gates
(B/C/D/E/F) corrected; zero regressions. Not **FINANCIAL INTEGRITY VERIFIED** (requires operator
Mainnet receipts).

---

## GATE A — Native Deposit (root cause + fix)
- **Root cause:** `capitalHubManage.js` treated `deposit` as non-native. `isReady()` returned
  `false` for deposit (only `send/crosschain/withdraw` were allowed), and `form()` rendered the
  deposit button in the disabled `else` branch with a "Use existing deposit window" link — so the
  "Review deposit" button was always disabled.
- **Fix (reuse, no new motor):**
  - `isReady('deposit')` now validates wallet + positive amount + source-network wallet balance
    (`walletBal(asset, pickNet(asset))`), never the Gateway balance.
  - `form()` adds `deposit` to the native set → the "Review deposit" button is `data-ch-exec`
    (enabled when valid), no longer the redirect link.
  - `UI.qaExec('deposit')` calls `UI.launch('deposit', asset, net, amount)` — the **same** engine
    the Overview uses — which opens the existing Gateway deposit modal **in-place** (no tab
    redirect). The user stays in Manage Funds.
  - `ubGwDepOpen(token, chainId, amount)` now pre-selects the source chain and pre-fills the amount
    from the Manage Funds form (backward-compatible: Overview calls `ubGwDepOpen(asset)`).
- Overview deposit is unchanged (`UI.launch('deposit', asset)` still works).

## GATE B — Atomic recovery nonce
- `verifyRecoveryAuth` now consumes the nonce **atomically via the GatewayOpLock DO** (a
  nonce-derived salt `/reserve` — first wins, second `409 nonce_reused`), instead of a non-atomic
  KV get/put with a silent `catch`. Fail-closed: DO unavailable → `nonce_persistence_unavailable`.

## GATE C — Mandatory claim token
- `finishMint` now rejects `claim.ok === true` without a real `claimToken` (`claim_token_missing`).
  No `gatewayMint` is requested without salt + atomic claim + valid token.

## GATE D — Financial endpoint authorization (signature transport)
- The recovery signature is no longer a URL query string. New `POST /api/gateway/transfer/recover`
  carries `{ salt, depositor, transferId, nonce, timestamp, signature }` in the body. The
  `GET /api/gateway/transfer` is now status-only (no `recover=1`). The recovery routine is shared
  (`recoverOperation`) — one implementation, no duplicated motor.

## GATE E — Complete RPC coverage
- `GATEWAY_RPC_URLS` now covers 7 chains (all with **verified public** RPCs, `eth_chainId`-checked):
  5042 Arc, 1 Ethereum, 10 OP, 137 Polygon, 8453 Base, 42161 Arbitrum, **43114 Avalanche**
  (`https://api.avax.network/ext/bc/C/rpc` → `0xa86a`). World Chain (480) has no verifiable public
  RPC → left out (would `rpc_not_configured`). No endpoints invented; no credentials in Git.

## GATE F — RPC preflight
- New non-financial `GET /api/gateway/rpc-ready?chainId=…` (verifies `GATEWAY_RPC_URLS` +
  `eth_chainId`). `UI.qaExec` runs `CH.rpcReady(destChainId)` **before** the BurnIntent signature
  and blocks only that operation's network (never unrelated chains). Deposit validation (params/
  allowance/balance) already lives in the existing modal engine.

## GATE G — Settlement & recovery (preserved)
- Verify (txHash Processing), reconcile-first before Complete mint, expirationBlock handling, and
  no-new-mint-on-broadcast all preserved from 1.0.1D.3.1/.3.2. The earlier 11:43 Withdraw
  reconciles via "Complete mint" (signature + reconcile-first) or "Verify" (txHash) — never a new
  BurnIntent.

## GATE H — Tests
- `capital-hub-native-execution.test.js`: **33 pass** — native deposit readiness + engine reuse,
  deposit engine chainId/amount pre-fill, claim-token-missing, RPC preflight gating.
- `gateway-execution-coordinator.test.js`: **63 pass** — recovery now exercised via
  `POST /recover` with a real signing wallet (401 missing signature, 404 depositor isolation,
  409 transferId mismatch, 502 failed Circle, minted:true/expired, GATE B unverifiable).
- Aggregate (gateway + capital-hub): **434 passed / 3 pre-existing failures** (gateway-balance
  UI6.3, gateway-ub-fase29 GF29-2, capital-hub "native execution is not enabled yet") — **zero new**.
- Build clean; `node --check` clean on all changed files.

## GATE I — Cloudflare Preview
- Worker unchanged this phase (DO already current from 1.0.1D.3.2); namespace/storage/bindings/
  secrets preserved.
- Pages redeployed (deployment `e14db33d`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`).
- Live evidence:
  - `GET /api/gateway/health` → `200 {"persistence":"do"}`
  - `GET /api/gateway/rpc-ready?chainId=5042` → `200 {"ok":true}`
  - `GET /api/gateway/rpc-ready?chainId=43114` → `200 {"ok":true}`
  - `POST /api/gateway/transfer/recover` (no body) → `400 salt_required`
  - `GATEWAY_RPC_URLS` now contains the 7-chain map (incl. Avalanche).

## Files modified / added
- `index.html` — `ubGwDepOpen(token, chainId, amount)` pre-fill.
- `shared/capitalHubManage.js` — native deposit (isReady/form/qaExec) + RPC preflight.
- `shared/capitalHubUI.js` — `launch(kind, asset, net, amount)`.
- `shared/capitalHub.js` — claim-token check, recovery POST, `rpcReady`.
- `functions/api/gateway/transfer.js` — atomic nonce, `recoverOperation` + `onRequestPostRecover`.
- `functions/api/gateway/transfer/recover.js`, `functions/api/gateway/rpc-ready.js` — new routes.
- `wrangler.jsonc` — Avalanche RPC.
- Tests (3 files).

## Limitations
1. World Chain (480) has no verifiable public RPC → not in `GATEWAY_RPC_URLS`.
2. Effective fees remain "not recorded".
3. No real Mainnet transaction executed.

## Manual Mainnet validation procedure
1. Manage Funds → Deposit: select asset/network/amount (or MAX) → "Review deposit" enables →
   opens the deposit modal in-place → approve + deposit → on-chain confirm → Gateway credit +
   history/balance refresh. Overview deposit unchanged.
2. Send/Withdraw/Cross-chain: RPC preflight runs first; then BurnIntent signature → gatewayMint →
   server `/confirm` → Confirmed.
3. Recovery: "Complete mint" (wallet-signature + reconcile-first) or "Verify" (existing txHash).
