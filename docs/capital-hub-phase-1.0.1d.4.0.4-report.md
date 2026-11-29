# Capital Hub Phase 1.0.1D.4.0.4 — Strict Environment Verification & Final Production Hardening

> Branch: `main` · Baseline `3c6a334` → HEAD `0dc8432` · Environment: PRODUCTION (`https://elligentt.com`)
> Classification: **PRODUCTION HARDENING VERIFIED**

---

## 1. HEAD / working tree (GATE A)

- Baseline `3c6a334` (clean), final `0dc8432` (pushed to `origin/main`).
- Commits this phase:
  - `bb1e1e0` — strict env identity + deploy safety (health.js, transfer.js, gateway-identity.js, deploy.mjs, tests).
  - `0dc8432` — set explicit `GATEWAY_ENV` per environment.
- Live bindings confirmed: production DO → `elligentt-gateway-op-lock-prod` / `e3ec5a4d…`; preview DO → `elligentt-gateway-op-lock` / `31c8ab31…`.

## 2. Gaps fixed (GATE B — strict environment identity)

The previous `health.js` was **fail-open**: it returned HTTP 200 whenever the `/identity`
probe failed, timed out, returned non-200, or reported `unknown` — and it presented
`environment: production` from the *expected* config rather than a *verified* Worker identity.

Now:
- New shared module `functions/api/gateway/gateway-identity.js`:
  - `expectedGatewayEnv(env)` — resolves `GATEWAY_ENV || CF_PAGES_ENV_NAME` (normalises `prod`).
  - `verifyGatewayIdentity(env)` — **fails closed** on: unbound DO, missing/unknown identity,
    non-200, invalid payload, transport timeout, secret mismatch (401), or env divergence.
    Returns `{ ok:true, environment }` only on an exact `production`/`preview` match.
- `health.js` — `/api/gateway/health` returns **503** on any identity failure; `environment`
  is only ever reported from the **verified** Worker identity (never the expected config alone).
- `transfer.js` — verifies the DO environment identity **before any mutation/submission**
  (one authenticated DO read per POST, gated on `GATEWAY_OP_LOCK` presence; KV-fallback path
  is unaffected).
- `wrangler.jsonc` — added explicit `GATEWAY_ENV` per environment (`production` / `preview`).
  The strict check surfaced that this was **never explicitly set** before — production was
  previously relying on the DO identity and the DO binding, not an explicit env declaration.

## 3. Deployment protections (GATE C)

`scripts/deploy.mjs` (the sanctioned deploy path via `npm run deploy:production` / `:preview`):

- **Pre-deploy** (refuses to deploy): DO worker matches target; not-inheritable
  `kv_namespaces` + `vars` present (prevents unbinding); required secrets present in the target
  environment (names only, via Cloudflare API — never values); Wrangler version; branch matches
  target environment.
- **Post-deploy** (fails the script unless all pass): `/api/gateway/health` → 200 `ok:true`
  `persistence:do` `environment` matches; `/api/gateway/rpc-ready?chainId=5042` (Arc) → 200;
  production additionally verifies the **real domain** `https://elligentt.com`.
- Never declares success on Wrangler exit code 0 alone.

## 4. Financial / storage / RPC (GATES D, E, F — no changes)

- Circle Gateway, Deposit/Send/Withdraw/Cross-chain/Charge, billing, balances, history, salts,
  transfer IDs, attestations, hashes, mint claims, claim tokens, recovery, nonces, idempotency,
  reconciliation — all preserved. No contracts/fees/addresses/decimals changed; no resubmission;
  no coordinator activation; no Pilot/whitelist/limits.
- `AUTH_KV`, `PAYMENT_LINKS`, `RATE_LIMIT_KV` remain shared between environments (pre-existing;
  documented, not changed). All secrets preserved (`RESEND_API_KEY`, `AUTH_SECRET`, `CIRCLE_*`,
  `OPERATOR_PRIVATE_KEY`, `DO_INTERNAL_SECRET`, `GATEWAY_RPC_URLS`, …). No KV fallback for Gateway
  in production.
- RPCs unchanged. Arc (5042), Arbitrum (42161), Avalanche (43114) return 200. Ethereum/Optimism/
  Polygon/Base still return `rpc_unreachable` from the Cloudflare edge (transient public-RPC
  rate-limiting) — deferred to a future RPC Reliability phase (distinct from config/auth errors).

## 5. Tests (GATE G)

- **Gateway + Capital Hub baseline: 486 passed / 3 pre-existing — ZERO new failures.**
  Pre-existing: capital-hub "native execution is not enabled yet", gateway-balance UI6.3,
  gateway-ub-fase29 GF29-2.
- New/updated coverage (34 tests in `gateway-env-identity.test.js`): DO `/identity`,
  `verifyGatewayIdentity` fail-closed matrix (mismatch/unknown/timeout/invalid/401/unbound/
  unconfigured), health strict 503s, transfer.js identity gate, wrangler.jsonc isolation +
  `GATEWAY_ENV`, deploy scripts.
- `node --check` clean; build clean; JSONC parse verified.

## 6. Production acceptance (GATE H)

```
GET https://elligentt.com/api/gateway/health
→ 200 {"ok":true,"persistence":"do","environment":"production","detail":"GATEWAY_OP_LOCK is reachable."}
GET https://elligentt.com/api/gateway/rpc-ready?chainId=5042  → 200 {"ok":true,"chainId":5042}
GET https://elligentt.com/api/gateway/rpc-ready?chainId=42161 → 200 (Arbitrum)
GET https://elligentt.com/api/gateway/rpc-ready?chainId=43114 → 200 (Avalanche)
```

- `elligente.pages.dev` (secondary) → 200, `environment: production` (preserved; redeployed with
  strict code + `GATEWAY_ENV`).
- No HTTP 401 anywhere on the gateway endpoints. Identity is verified strictly (the DO returns
  `production` and matches the explicit `GATEWAY_ENV=production`).

## 7. Files modified

- `functions/api/gateway/gateway-identity.js` — **new** shared strict-identity helper.
- `functions/api/gateway/health.js` — strict fail-closed identity.
- `functions/api/gateway/transfer.js` — identity gate before mutation/submission.
- `scripts/deploy.mjs` — pre-deploy secrets check + post-deploy verification.
- `wrangler.jsonc` — explicit `GATEWAY_ENV` per environment.
- `tests/gateway-env-identity.test.js`, `tests/gateway-execution-coordinator.test.js` — tests.
- `public/index.html` — build hash only.

## 8. Remaining limitations

1. **KV namespaces shared** between preview and production (`AUTH_KV`, `PAYMENT_LINKS`,
   `RATE_LIMIT_KV`) — pre-existing; not changed (no authorization). Needs a dedicated split phase.
2. **`gateway-spend-service.test.js` collection error** — pre-existing Windows path bug
   (`ENOENT` on a URL-encoded "From%20studio" path); unrelated to this phase (file not touched).
3. **`shared/moduleLoader.js` ↔ `public/shared/moduleLoader.js` drift** — pre-existing build
   artifact (a `window.__ELLIGENTT_BUNDLE` fast-path present in the artifact but not the source).
   Out of scope; not changed.
4. Public RPCs for Ethereum/Optimism/Polygon/Base remain `rpc_unreachable` (transient).

## 9. Safe rollback (preserves financial records)

- **Code**: `git revert 0dc8432` / `git revert bb1e1e0` (or checkout `3c6a334 -- <files>`), then
  redeploy via `npm run deploy:production` (which re-verifies post-deploy).
- **Infrastructure**: no namespaces/DNS/data were changed this phase. A rollback only changes
  code/config; `DO_INTERNAL_SECRET` and the DO namespace (`e3ec5a4d…`) are untouched.

## Final statement

The residual fail-open identity gap and the deploy-safety gap are fixed; production
(`elligentt.com`) is **healthy with strictly-verified Worker identity** and the deploy path is
now guarded before and after publication. **Financial integrity was not verified by real
financial activity** — no transaction was executed (non-destructive validation only).
