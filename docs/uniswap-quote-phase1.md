# Uniswap on Arc - Phase 1 (quote-only reference route in Swap)

Scope: read-only. Uniswap v3 and v4 liquidity on Arc mainnet (chain 5042) is quoted live and shown in
"Available Routes" as a Reference route. It is never selectable, never executable and never signs or sends.

## What was added
- shared/UniswapAdapter.js (new): finds live v3 pools (fee tiers 100/500/3000/10000) and hookless v4 pools,
  quotes each through the Uniswap Quoters (eth_call only), picks the highest output, reports price impact
  against the fee-free mid price, and returns an aggregator-shaped quote with executable=false.
  - Arc mainnet and same-chain only. 0x0 / 0xEeee native sentinels rejected. Verified Arc addresses only.
  - A Quoter revert means "this pool cannot fill this size" (skipped). Any other RPC failure is reported as an
    error (UNISWAP_RPC_ERROR), never as "no route".
  - Own read provider: static network, no JSON-RPC batching (the public RPC rejects large batches).
  - Identical quotes inside 8 seconds share one result (no repeated reads).
- shared/SwapAggregator.js: Uniswap is the 5th source, appended after the existing results so Tower / local /
  LI.FI indexing is unchanged. Skipped for cross-chain requests and for the Unified Balance flow (excludeLocal).
- shared/swapUiModes.js: provider label "Uniswap" with the winning pool (for example "v3 0.05% - quote only").
  The "Best Rate" badge goes to the best SELECTABLE route, so a reference-only quote never carries it. With an
  executable top row the behaviour is identical to before.
- index.html: script tag, and the no-route message now names Tower and Uniswap as reference-only.

## Verified live (read-only, Arc mainnet)
USDC/EURC has live v3 (0.05%, 0.3%, 1%) and v4 pools; cirBTC/USDC has v3 pools (0.01%, 1%). The 1% pools are
thin: a large order shows a price impact near 99% and is correctly flagged.

## Not in this phase
Execution. A Uniswap swap needs: ERC-20 approve to Permit2, a signed Permit2 PermitSingle, Universal Router 2.1.2
calldata with minHopPriceX36, simulation, gas estimate with the 20 gwei floor, and the 1% slippage and 1% / 5%
price-impact gates. That is a new funds-moving path and needs its own review (Phase 2).

## Tests
tests/uniswap-quote-adapter.test.js (24): real adapter, aggregator and route-list code with a fake RPC layer.
Browser checks: real Swap form (typing an amount shows the Uniswap Reference route), Light and Dark.
