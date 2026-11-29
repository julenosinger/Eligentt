# Capital Hub - Phase 1.0 Gateway Execution Audit (financial integrity)

Audit date baseline: `80734f2` (main, 2026-11-27). Re-checked against `7f0de2f` (see the addendum). Only tests and documentation were added by this phase; no production code was modified.

Classification at `80734f2`: **APPROVED to plan the extraction; native execution BLOCKED** until the P0 and the P1 gates below were closed.

## 1. Active execution paths (what actually runs)

| Flow | Entry | Notes |
|---|---|---|
| Gateway deposit | `ubGwDepExecute` (Unified Balance modal) | `approve(exact amount)` then `GatewayWallet.deposit`, both signed by the connected wallet; balance credit happens later, after Circle finality. |
| Gateway transfer (Send Assets origin = Gateway) | `saDispatchSend` -> `saExecGateway` | Builds and signs the EIP-712 BurnIntent, submits it, receives an attestation. Never mints. |
| Gateway transfer + mint (Unified Balance send) | `UBScreen.execSend` -> `saExecGateway` -> `_execGatewayMint` | The only path that calls `GatewayMinter.gatewayMint` from the browser. |
| `GatewaySpendService` | none | Not loaded by `index.html` (no script tag). Only a guarded Bridge probe references it, so the service never ran. |
| Server proxy `/api/gateway/transfer` | none at `80734f2` | Atomic salt reservation exists server-side but the production executor did not call it. |

## 2. Findings (severity, evidence, status at 80734f2)

P0
* **F-01 Send Assets (Gateway origin) never mints.** `saDispatchSend` calls `saExecGateway()` and discards the result, so the attestation and operator signature are lost. The UI only toasts "Ready to mint". Circle's response also carries `expirationBlock` (the attestation expires), which the app ignores. Whether the unified balance is debited at attestation time was NOT verified from the repository or the docs fetched: it must be confirmed with a minimal-amount mainnet test authorised by the owner.

P1
* **F-02 Attestation and `transferId` never persisted** (neither executor nor mint helper), so a refresh, a rejected mint or a gas failure loses the only copy. Circle documents `GET /v1/transfer/{id}`, which could recover it if the id were stored.
* **F-03 False success in the mint helper.** After 3 minutes without a receipt `_execGatewayMint` returned the hash and the caller displayed "confirmed".
* **F-04 Production executor bypassed the idempotency proxy.** It posted straight to Circle, so no server-side salt record, no cross-session replay protection, no ambiguous-state recovery. `GATEWAY_OPS_KV` / the Durable Object were also not configured in `wrangler.jsonc` of that commit.
* **F-05 No recipient validation inside the executor** (only the Send Assets button state validated). A short or over-long string was padded into a malformed bytes32.
* **F-06 Network failure after signing was classified `error`, not `ambiguous`**, and there is no client lock, so a retry can submit a second transfer.
* **F-07 Mint verification** is limited to the receipt status: no check of recipient or amount against the intent.

P2
* LK-2 response shape fragility (array vs object); LK-6 amounts with too many decimals were truncated silently; LK-7 testnet chain ids and the testnet host still mapped in a mainnet-only app; LK-8 source domain taken from the ACTIVE chain with no Gateway balance pre-check; LK-12 no switch back to the original chain after minting; LK-13 deposit reads the signer address but never compares it with the wallet validated; LK-16 `ubGetGatewayBalance` returns "0" for an asset whose fetch failed (errors only visible in `data.errors`); LK-17 token tables differ between the executor and `deposit-params` (cirBTC on Base only in the executor); LK-18 the Capital Hub transfer reconciliation queried server records the executor never created; fixed maxFee (2.01 USDC) although Circle publishes `/v1/estimate`.

P3
* LK-14 allowance never read (always approves, exact amount); LK-15 no gas estimate (summary says "Estimated after network switch"); LK-19 Gateway addresses duplicated by hand in four places and absent from `config/contracts.js`; misleading source comments (the executor is described as `GatewaySpendService`); `GATEWAY_SPEND_BLOCKED` is a constant `false` and its comment claims a server gate the active path did not use.

## 3. GatewaySpendService vs saExecGateway

* Same BurnIntent (verified field by field in tests): domains, contracts, tokens, depositor/recipient padding, `maxBlockHeight = maxUint256`, `maxFee`.
* The service adds: Gateway balance pre-check, cryptographic signature verification (fail-closed), in-flight lock, server salt query, echoed-intent verification, wrong-chain guard before the mint, server-side `/confirm`.
* The service lacks: a chain switch before minting, persistence of the attestation, and it assumes the proxy infrastructure, which was not deployed. Its 263 tests exercise the service against itself, never against the live path.
* Recommendation: **C - consolidate incrementally.** Extract the working production sequence first (behaviour-preserving, with the characterization suite as the golden reference), then port the service's protections one at a time. Never activate the service as is.
* Circle's Forwarding Service (`enableForwarder=true`) would remove the mint step and the destination gas for the user; needs a product and fee decision.

## 4. Balances and isolation

* Gateway balances come only from `/api/gateway/balances` through the shared `_ubGwCache` (per wallet, 90 s staleness, null on failure). The EVM wallet (`UB.state`) and the Treasury Vault (`VaultStore`) are separate sources and the Capital Hub never adds them to the unified balance.
* `deposit-params` serves only Circle mainnet chains and the published GatewayWallet.
* Payment links / invoices: a session is required, the server verifies the on-chain transfer to the recipient before marking a link paid, and a protocol fee transaction goes to the Treasury Vault. Funds go to the beneficiary wallet on the chosen chain, not into the Gateway.

## 5. Tests added

`tests/gateway-execution-characterization.test.js` runs the REAL functions extracted from `index.html` in a sandbox with mocked wallet, fetch and ethers (no network, no funds). Titles are tagged `[CHAR]` (characterization), `[SEC]` (security) and `[LK-n]` (known limitation that pins the current flawed behaviour); `[FIXED-n]` marks a former limitation that is now resolved.

## 6. Plan for the extraction (not started)

1. Extract a DOM-free execution core from `saExecGateway`, `_execGatewayMint` and `ubGwDepExecute` behind adapters that keep their current signatures.
2. Persist `{transferId, salt, attestation, signature, expirationBlock}` before any mint attempt; add a recovery action using `GET /v1/transfer/{id}`.
3. Port, one at a time and each behind its characterization test: balance pre-check, in-flight lock, ambiguous classification, echoed-intent verification, receipt cross-check.
4. Rollback: every adapter keeps the old function name; reverting means pointing it back to the previous body.

---

## Addendum - status after syncing `origin/main` 7f0de2f (2026-11-29)

The repository moved from `80734f2` to `7f0de2f` (Gateway Execution Coordinator, hardened `saExecGateway`, standalone Capital Hub with native execution, production Durable-Object worker).

| Finding | Status at `7f0de2f` | Evidence |
|---|---|---|
| F-01 (P0) Send Assets Gateway origin never mints | **STILL OPEN** for the Send Assets button | `saDispatchSend` still calls `saExecGateway()` and discards the result. The Capital Hub native path persists the attestation and mints. |
| F-02 attestation not persisted | **Mitigated** for Capital Hub; open for Send Assets | Capital Hub journals the attestation and has a mint-claim lock. |
| F-03 hash returned as "confirmed" | **FIXED** | `_execGatewayMint` returns `{status: confirmed, failed or pending}`; `execSend` branches on it. |
| F-04 executor bypassed the idempotency proxy | **FIXED for mainnet** | Mainnet posts to `/api/gateway/transfer` with an `idempotencyKey` after `/api/gateway/intent` and `/api/gateway/health` preflight; testnet still posts directly to Circle. |
| F-05 recipient not validated | **FIXED** | format and zero-address checks before signing. |
| LK-2 / LK-6 | **FIXED** | array and object responses accepted; `amount_too_precise`. |
| LK-7 | **Partly fixed** | mixed mainnet/testnet is blocked; testnet ids and host remain. |
| LK-18 | **FIXED** | both sides use the same `/api/gateway/transfer` record. |
| F-06 network failure after signing = `error` | **STILL OPEN** | |
| client-side lock (double click) | **STILL OPEN** | each call gets a fresh identity key, so the server only dedups a retry of the same intent. |
| LK-8 domain / balance pre-check | **STILL OPEN** | |
| LK-12, 13, 14, 15, 16, 17, 19 | not re-verified as fixed | unchanged code paths |

Test state after the sync: 141 failures, the 136 earlier ones plus 5 source-slicing tests written by others that slice the source text and no longer line up (capital-hub Phase 0 disabled-button assertion, gateway-spend-service GSS13.3 and GSS16.4, gateway-ub-fase29 GF29-2, ub-actions-phase28 UB28-5). They were not triaged. The characterization suite was re-baselined (62 passing); no assertion was weakened.
