# Capital Hub Phase 1.0.1D.3.3.1 — Critical Regression Hotfix

> Branch `work/capital-hub-phase-1.0.1` · Baseline `006d0f1` · Preview-only. No merge to main,
> no production change, no automatic financial transaction.

## Classification
**READY FOR MANUAL MAINNET VALIDATION** — the 403 regression is fixed and verified live; Send/
Cross-chain/Withdraw are restored; deposit preserved; zero new test failures.

---

## GATE A — Fix RPC Preflight Forbidden (root cause)
- **Root cause (confirmed):** in `functions/api/gateway/rpc-ready.js`, the check was
  `const allow = origin && (…)`. A same-origin `GET` (or any browser `fetch` without CORS) sends
  **no `Origin` header**, so `origin === ''` made `allow` falsy → **HTTP 403** for every request.
  This surfaced as "Destination network is not ready for server-side confirmation (forbidden)" and
  blocked Send / Cross-chain / Withdraw in Manage Funds.
- **Fix:** `noOriginOk = !origin && Sec-Fetch-Site !== 'cross-site'` (a same-origin GET without an
  Origin is allowed), plus full-origin allowlist (`CORE_ALLOWED_ORIGINS`) and full-origin same-origin
  (`origin === new URL(request.url).origin`) comparison. A cross-site request without Origin is
  still rejected. No CORS wildcard, no preview-domain whitelist, no `ok:true` fake — the RPC and
  `eth_chainId` are still genuinely validated.
- Live evidence:
  - `GET /api/gateway/rpc-ready?chainId=5042` (no Origin) → **200 `{"ok":true,"chainId":5042}`**
  - with `Origin: https://elligentttest.pages.dev` → 200
  - with `Origin: https://evil.example.com` → **403 forbidden**

## GATE B — Restore financial operations
- With the preflight fixed, Send / Cross-chain / Withdraw proceed: Review → RPC preflight →
  BurnIntent → atomic claim → gatewayMint → server `/confirm` → balance refresh. The two normal
  wallet interactions are preserved; no prior financial protection was removed.

## GATE C — Preserve native deposit
- Unchanged this phase: native Deposit in Manage Funds (enabled Review deposit → in-place modal with
  asset/network/amount) and the Overview deposit both remain functional. No mint requirements are
  applied to the deposit flow.

## GATE D — Sanitize financial records
- `GET /api/gateway/transfer` no longer returns `{ salt, ...record }`. It now projects only public
  fields: `salt, status, txHash, transferId, srcDomain, dstDomain, expirationBlock, submittedAt,
  updatedAt`. `mintClaimToken`, `attestation`, `signature`, `depositor` and internal auth data are
  never exposed. Verify / Transactions / History / recovery are preserved.

## GATE E — Atomic nonce only
- Removed the non-atomic KV `get`/`put` fallback from recovery authorization. The nonce is now
  consumed **only** via the GatewayOpLock DO (a nonce-derived salt `/reserve` — first wins, second
  `409 nonce_reused`); if the DO is unavailable the auth fails closed
  (`nonce_persistence_unavailable`). The nonce namespace is logically separate from financial
  records (keyed by a nonce-derived name). No existing financial record is altered or deleted.

## GATE F — RPC readiness
- The seven Mainnet RPCs are preserved. Error differentiation is now exact: `forbidden` (origin),
  `rpc_not_configured` (no RPC), `rpc_unreachable` (network), `rpc_chain_mismatch` (wrong chain).
  Auth errors are never reported as network unavailability.

## GATE G — Real browser / behavioral regression tests
- New `tests/gateway-rpc-ready.test.js` (8 tests): no-Origin success, allowlisted origin success,
  dynamic-preview same-origin success, external origin 403, cross-site-without-Origin 403,
  rpc_not_configured, rpc_unreachable, rpc_chain_mismatch.
- `gateway-execution-coordinator.test.js` (64 tests): recovery now runs against a real
  `GatewayOpLock` DO (atomic nonce + record persistence), plus a GATE D test asserting the GET
  status response never exposes `attestation`/`signature`/`mintClaimToken`/`depositor`.
- **Aggregate (gateway + capital-hub): 443 passed / 3 pre-existing failures** (gateway-balance UI6.3,
  gateway-ub-fase29 GF29-2, capital-hub "native execution is not enabled yet") — **zero new**.

## Deployment
- Pages `elligentttest` redeployed (deployment `ab97ce2e`, alias
  `https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev`). Worker / Durable Object /
  namespace / storage / RPCs / bindings / secrets unchanged and preserved.

## Files modified / added
- `functions/api/gateway/rpc-ready.js` — origin fix (no-Origin same-origin GET allowed).
- `functions/api/gateway/transfer.js` — GET explicit projection; recovery nonce DO-only.
- `tests/gateway-execution-coordinator.test.js` — DO-backed recovery env + GATE D sanitization test.
- `tests/gateway-rpc-ready.test.js` — new preflight regression tests.

## Limitations
1. Effective fees remain "not recorded".
2. No real Mainnet transaction executed (Send/Cross-chain/Withdraw restored to the signature step
   in the UI, not executed end-to-end here).
