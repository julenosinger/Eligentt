# Capital Hub Phase 1.0.1D.3.4 — Deposit Reactivity & RPC Reliability

> Branch `work/capital-hub-phase-1.0.1` · Baseline `a47f586` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — Deposit button restored (balance queried via RPC,
independent of the wallet's active chain); Base cross-chain cause identified (the already-fixed
403, not an RPC outage); zero new test failures.

---

## GATE A — Deposit regression (root cause)
- **Root cause:** `capitalHubManage.js` `walletBal(asset, net)` did
  `if (net !== activeId()) return null` and read `CH.walletBalances()` (from `UB.state.assets`,
  tied to the wallet's **active chain**). After a Cross-chain (which switches the wallet and can
  leave `activeChainId` stale), `net !== activeId()` was true, so the form rendered "Switch your
  wallet to this network" and `isReady('deposit')` returned `false` — even though the wallet was on
  Arc with 446.47 USDC. The balance was never the problem.
- **Fix (GATE B):** the deposit balance is now queried **via the chain RPC proxy**
  (`/api/rpc/arc` → `eth_call balanceOf`) on the **selected** source network, independent of the
  wallet's active chain. New `CH.walletBalanceOnChain(asset, chainId)` (uses
  `/api/gateway/deposit-params` for the token address) + `refreshDepositBal`/`depositBal` in the
  Manage Funds form. `isReady('deposit')`/`check`/`MAX` now use the RPC-queried BigInt balance
  (exact decimals, never the Gateway balance, never `activeChainId`).

## GATE B — Independent network balance
- `CH.walletBalanceOnChain(asset, chainId)` queries the token balance on the selected chain via the
  chain RPC proxy. Reactivity: refetches on asset/network change, on wallet `accountsChanged`/
  `chainChanged`, on `WALLET_CONNECTED`, and after any Gateway operation (`CH.on`); stale-response
  guard (`balFor` key = wallet+asset+chain); loading state; exact BigInt balance; MAX uses the
  fetched balance. No forced network switch to read the balance (switching happens only at
  execution, in the existing modal engine).

## GATE C — Review deposit
- The button enables when: wallet connected, asset/network supported, amount valid, RPC-queried
  balance present and sufficient, executor available. Reuses `ubGwDepOpen`/`ubGwDepExecute`; the
  modal opens in-place with asset/network/amount pre-filled. Overview deposit preserved. No
  validations were removed.

## GATE D — Base (8453) investigation
- **Verified healthy:** Base RPC `https://mainnet.base.org` → `eth_chainId` = `0x2105` (8453),
  `eth_blockNumber` responds, `eth_getTransactionByHash` available (returns `null` for unknown).
  `GET /api/gateway/rpc-ready?chainId=8453` → `200 {"ok":true}`. The reported Cross-chain→Base error
  was the **rpc-ready 403 regression** (fixed in 1.0.1D.3.3.1), not a Base RPC outage. No RPC
  failover was added (unnecessary — the endpoint is healthy); no automatic resubmission.

## GATE E — Network synchronization
- The deposit balance cache is keyed by wallet+asset+chain and invalidated on `accountsChanged`,
  `chainChanged`, `WALLET_CONNECTED`, and after any operation. Returning to Deposit after a
  Cross-chain re-queries the balance (no mandatory refresh).

## GATE F — Financial integrity (preserved)
- Atomic mint claim, mandatory claim token, recovery authorization + atomic nonce, strict
  reconcile-first, RPC preflight, server-side `/confirm`, Verify, history and balances are all
  unchanged this phase.

## GATE G — Tests
- Baseline: 443 passed / 3 pre-existing (gateway-balance UI6.3, gateway-ub-fase29 GF29-2,
  capital-hub "native execution is not enabled yet").
- `capital-hub-native-execution.test.js` updated for the RPC-queried deposit balance.
- `capital-hub.test.js` endpoint allowlist extended with the app's own read-only endpoints
  (`/api/gateway/deposit-params` + the chain RPC proxies).
- **Aggregate: 443 passed / 3 pre-existing failures — zero new.** Build clean; `node --check` clean.

## Deployment
- Pages `elligentttest` redeployed (deployment `a3344925`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`). Worker / DO / namespace / storage /
  RPCs / bindings / secrets preserved.
- Live: health `200 persistence:do`; `rpc-ready?chainId=8453` (no Origin) → `200 ok:true`;
  `deposit-params?token=USDC&chainId=5042` → tokenAddress + Arc Mainnet.

## Files modified
- `shared/capitalHub.js` — `walletBalanceOnChain` (RPC balance query).
- `shared/capitalHubManage.js` — `depositBal`/`refreshDepositBal`/`invalidateDepBal`, form + isReady
  + MAX use the RPC balance, reactivity listeners.
- `tests/capital-hub-native-execution.test.js`, `tests/capital-hub.test.js`.

## Limitations
1. The balance is fetched once per wallet+asset+chain (no periodic auto-refresh while idle on the
   form); it refreshes on navigation/asset/network/wallet change and after operations.
2. Effective fees remain "not recorded".
3. No real Mainnet transaction executed here.
