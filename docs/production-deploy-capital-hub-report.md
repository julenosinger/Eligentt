# Capital Hub — Production Deploy (elligente.pages.dev)

> Branch: `main` · HEAD `36cc509` · Date: 2026-11-28
> This is the production rollout of the Capital Hub (Deposit / Send / Withdraw / Cross-chain / Charge)
> plus its financial-integrity hardening. Preview-only work previously merged into
> `work/capital-hub-phase-1.0.1` is now live on production.

## Classification
**PRODUCTION LIVE** — verified healthy. Zero regressions vs. the pre-deploy baseline.

## Scope
- Merged `work/capital-hub-phase-1.0.1` (46 commits) into `main` via fast-forward (`80734f2..36cc509`).
- Added a **separate** production Durable Object Worker so production financial state is never mixed
  with preview state.
- Set production-only secrets/bindings and redeployed the `elligente` Pages project.

## Infrastructure changes (production `elligente` project only)
1. **New production Worker** `elligentt-gateway-op-lock-prod` (Version `8befc477`) — re-exports the same
   `GatewayOpLock` class from `functions/api/gateway/gateway-op-lock.do.js`; source identical to preview,
   only the Worker name differs.
2. **New Durable Object namespace** `e3ec5a4dd0db49469bb955472a57bc59` (`elligentt-gateway-op-lock-prod_GatewayOpLock`)
   — **separate from preview** namespace `31c8ab3100a9435bb7cb5637be769f9b`. Financial records are isolated.
3. **Production `DO_INTERNAL_SECRET`** — generated (64 hex, secret_text), set on both the production Worker
   and the production Pages environment (matching values, as required for DO 401-proof auth).
4. **Production `GATEWAY_RPC_URLS`** — 7 public RPCs (Arc `5042`, Ethereum `1`, Optimism `10`, Polygon `137`,
   Base `8453`, Arbitrum `42161`, Avalanche `43114`).
5. **Production `GATEWAY_OP_LOCK` binding** — PATCHed to the production namespace/service
   (`elligentt-gateway-op-lock-prod`). All 22 pre-existing production env vars/secrets preserved
   (CIRCLE_*, OPERATOR_PRIVATE_KEY, RESEND_API_KEY, AUTH_SECRET, KIT_KEY, LIFI_API_KEY, TOWER_API_KEY,
   TURBO_RELAYER_PRIVATE_KEY, AGENT_SIGNER_PROOF_SECRET, EXECDAAT_APP_SECRET, TEST_API_KEY, …).

## Financial isolation (guaranteed)
- Production DO namespace (`e3ec5a4d…`) ≠ preview DO namespace (`31c8ab31…`). No shared state.
- Production Worker (`elligentt-gateway-op-lock-prod`) ≠ preview Worker (`elligentt-gateway-op-lock`).

## Tests (on `main`)
- Gateway + Capital Hub baseline suite: **451 passed / 3 pre-existing failures** — identical to pre-merge.
  - `capital-hub.test.js` → "native execution is not enabled yet" (pre-existing, presentation-only).
  - `gateway-balance.test.js` → UI6.3 (pre-existing).
  - `gateway-ub-fase29.test.js` → GF29-2 (pre-existing).
- **Zero new failures.** No contracts, taxes, RPCs, or addresses changed; no auto financial transactions;
  no coordinator enabled; no Pilot/whitelist/limits introduced.

## Live verification (production)
- `GET https://elligente.pages.dev/api/gateway/health` → `200 {"ok":true,"persistence":"do"}`
- `GET https://elligente.pages.dev/api/gateway/rpc-ready?chainId=5042` → `200 {"ok":true}`
- `GET https://elligente.pages.dev/` → `200`

## Files added (committed on `main` in `36cc509`)
- `workers/gateway-op-lock-prod/wrangler.toml` — production Worker config (`name = "elligentt-gateway-op-lock-prod"`).
- `workers/gateway-op-lock-prod/worker.js` — re-exports `GatewayOpLock`; no public HTTP route.

## Hygiene
- Temporary production DO secret file removed from local temp; secret never committed to Git.
- `wrangler.jsonc` reverted to preview Worker (`script_name = "elligentt-gateway-op-lock"`) after the
  production deploy.

## Operational caveat (important)
`wrangler pages deploy --project-name elligente` reads `wrangler.jsonc`, whose DO `script_name` points to the
**preview** Worker. Deploying via that command re-syncs the production DO binding back to the preview Worker.
**After each future production deploy, re-apply the production DO binding PATCH** (namespace
`e3ec5a4dd0db49469bb955472a57bc59` / service `elligentt-gateway-op-lock-prod`), or move DO binding management
to the Pages API for both environments so the binding is never overwritten.
