# Capital Hub Phase 1.0.1D.3.2 — Final Settlement Hardening & RPC Configuration

> Branch `work/capital-hub-phase-1.0.1` · Baseline `744277b` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — all integrity gates (A–H) implemented, RPCs configured,
zero regressions. Not **FINANCIAL INTEGRITY VERIFIED** (requires operator-run Mainnet ops with
independently verified receipts).

---

## GATE A — RPC configuration (blocker resolved)
- Configured `GATEWAY_RPC_URLS` in the Pages Preview `elligentttest` (via `wrangler.jsonc` `vars`,
  so `wrangler pages deploy` keeps it):
  `{"5042":"https://rpc.mainnet.arc.io","1":"https://eth.llamarpc.com","10":"https://mainnet.optimism.io","137":"https://polygon-rpc.com","8453":"https://mainnet.base.org","42161":"https://arb1.arbitrum.io/rpc"}`
- All URLs are **public** (no API keys) — none stored as secrets, none exposed in Git (they are
  already documented public endpoints in the app's existing `/api/rpc/*` proxies).
- Validated live: `eth_chainId` on Arc → `0x13b2` (5042), `eth_blockNumber` responds.
- `DO_INTERNAL_SECRET` was regenerated (cryptographically) and re-applied to **both** the Worker
  and Pages (they must match); the temp secret was deleted after deployment.
- `/api/gateway/health` → `200 {"persistence":"do"}`. Recovery now requires a wallet signature
  (GATE E); `/confirm` will return `rpc_not_configured` only for chains missing from the map.

## GATE B — Claim token security
- Removed `claimToken` from the `already_claimed` 409 response (a competing claimant can no longer
  read the winner's token). Token is delivered only to the winning claimant.
- Removed the `Math.random()` fallback in `randomToken()` — CSPRNG only, else the claim throws
  (fails closed).

## GATE C — Mandatory atomic claim
- Removed the `Promise.resolve({ ok: true, claimToken: null })` no-salt bypass. `finishMint`
  blocks with `missing_salt_mint_blocked` when the operation has no salt.
- Removed the `recoverMint` `return run()` path when no salt (blocks with a clear message).

## GATE D — Strict server-side settlement
- `finishMint` no longer records `Confirmed`/`Failed` from local evidence. The only terminal
  transitions are gated on `/api/gateway/transfer/confirm` (`cr.status === 'confirmed' | 'failed'`).
- A mint without a txHash returns `mint_no_txhash` (never Confirmed).

## GATE E — Recovery authorization
- The salt is no longer the sole auth. `GET /api/gateway/transfer?recover=1` now requires a
  `personal_sign` over the challenge `Elligentt Gateway Recovery\nsalt:<salt>\nnonce:<n>\ntimestamp:<t>`,
  verified server-side with `ethers.verifyMessage`, a 5-minute timestamp window, and a single-use
  nonce (RATE_LIMIT_KV TTL) for replay protection. The client signs via `buildRecoveryAuth`.
- Recovery is a separate flow — no third signature was added to the normal financial flow.

## GATE F — Strict reconcile-first (backend)
- Recovery never falls back to a stored attestation. The Circle `GET /v1/transfer/{id}` is
  mandatory; if the query fails (or no transferId) the endpoint returns `502 reconciliation_unavailable`
  + `requiresReview`. The attestation comes exclusively from Circle.

## GATE G — Pending settlement recovery
- New `CH.verifySettlement(opId)` + a "Verify" action on Processing transfers that already have a
  txHash — it re-runs `/confirm` (never re-signs/re-mints) and updates the record from server
  evidence, refreshing the balance on confirmation.

## GATE H — Safe claim release
- Release now occurs **only** on `e.code === 4001` (explicit EIP-1193 pre-broadcast rejection).
  Generic message matching (`reject|denied|declined`) was removed; the release result is awaited and
  reported. Timeout / RPC / unknown / post-broadcast / persistence errors keep the claim.

## GATE I — Balances, history & UX
- Layout preserved; classification (Deposit/Send/Cross-chain/Withdraw/Charge/Transfer) preserved;
  states remain Processing/Requires Review until server-verified; Unified Balance refreshes only
  after a verified settlement. BigInt/exact money math unchanged; fees shown as "not recorded".

## GATE J — Tests
- `gateway-op-lock-claim.test.js`: 7 pass — incl. **50 concurrent claims → 1 winner**, and the
  `already_claimed` response does **not** expose the token.
- `gateway-execution-coordinator.test.js`: **63 pass** — added GATE E 401 (missing signature),
  GATE F 502 (failed Circle query), GATE B unverifiable transferId, pre-fix salt-proof recovery
  (now using a real signing wallet + `personal_sign`).
- `capital-hub-native-execution.test.js`: **29 pass** — GATE C/D/H/G/E client guards.
- Aggregate (gateway + capital-hub): **430 passed / 3 pre-existing failures** (gateway-balance
  UI6.3, gateway-ub-fase29 GF29-2, capital-hub "native execution is not enabled yet") — **zero new**.

## GATE K — Cloudflare deployment
- Worker `elligentt-gateway-op-lock` redeployed (Version `8eda5268`); namespace, storage and bindings
  preserved (DO `/update` change is backward-compatible).
- Pages `elligentttest` redeployed (deployment `64216dfb`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`).
- Live: health `200 persistence:do`; recovery without signature → 401 (in tests); `GATEWAY_RPC_URLS`
  present in Preview env; deployed bundle contains `buildRecoveryAuth`/`verifySettlement`/`Verify`.

## Files modified
- `functions/api/gateway/gateway-op-lock.do.js` — claim token security (no exposure, no Math.random).
- `functions/api/gateway/transfer.js` — GATE E signature auth, GATE F Circle-only recovery,
  `ethers` import.
- `shared/capitalHub.js` — mandatory claim, strict settlement, safe release, `buildRecoveryAuth`,
  `verifySettlement`.
- `shared/capitalHubManage.js` / `shared/capitalHubUI.js` — Verify action wiring.
- `wrangler.jsonc` — `GATEWAY_RPC_URLS` vars.
- Tests (3 files).

## Remaining limitations
1. Effective fees remain "not recorded" (existing flows do not surface them).
2. Avalanche (43114) / World Chain (480) are in the app's domain map but have no public RPC in the
   codebase — left out of `GATEWAY_RPC_URLS` (would return `rpc_not_configured` if targeted).
3. No real Mainnet transaction executed; the four existing operations and the earlier 11:43
   Withdraw remain untouched. The 11:43 Withdraw can now be reconciled safely via "Complete mint"
   (reconcile-first + wallet signature) or, if it already has a txHash, via "Verify".

## Safe manual Mainnet validation (operator)
1. Confirm `GATEWAY_RPC_URLS` is set for the destination chain (Arc 5042 is configured).
2. Low-value Send/Withdraw/Cross-chain: expect **two** wallet interactions (BurnIntent signature →
   gatewayMint). Observe: atomic claim → mint → server `/confirm` → `Confirmed` + Unified Balance
   refresh.
3. Recovery: open Operations → "Complete mint" (recovery signature challenge + reconcile-first) or
   "Verify" (for Processing ops with a txHash). Never re-signs, never re-mints.
