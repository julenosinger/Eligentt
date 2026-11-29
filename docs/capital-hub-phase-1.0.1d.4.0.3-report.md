# Capital Hub Phase 1.0.1D.4.0.3 — Production Recovery & Permanent Deployment Integrity

> Branch: `main` · HEAD `690cc77` · Environment: PRODUCTION
> Classification: **PRODUCTION INFRASTRUCTURE RESTORED** — the HTTP 401 root cause is
> eliminated permanently; production is healthy and environment identity is verifiable.

---

## 1. Root cause of the HTTP 401 (GATE A)

`GatewayOpLock` (Durable Object) authenticates every request by comparing
`this.env.DO_INTERNAL_SECRET` (the **Worker's** secret) with the
`X-DO-Internal-Secret` header (the **Pages Function's** `env.DO_INTERNAL_SECRET`).
A mismatch → `401`, and the whole operation fails closed (never a partial submit).

The 401 is produced when the production Pages binding resolves to the **preview**
Worker, whose `DO_INTERNAL_SECRET` differs from the production secret. Two structural
causes were identified and both are now eliminated:

1. **`wrangler.jsonc` hardcoded the preview Worker.** `durable_objects.bindings[0].script_name`
   was `"elligentt-gateway-op-lock"` (preview). `wrangler pages deploy` re-applies this
   binding on every deploy, so any production deploy silently re-pointed `GATEWAY_OP_LOCK`
   at the preview Worker → secret mismatch → 401.

2. **`notInheritable` fields.** In wrangler, `vars`, `kv_namespaces` and `durable_objects`
   are `notInheritable`: when `env` sections exist, the top-level values are **not**
   inherited. The first env-section attempt omitted `vars`/`kv_namespaces` and a deploy
   wiped the KV bindings and plain-text config vars (caught and fixed in this phase;
   restored with no data loss — see §11).

## 2. Configuration — before vs after (no secrets)

**Before** (single, environment-blind):
```jsonc
"durable_objects": { "bindings": [ { "name": "GATEWAY_OP_LOCK", "class_name": "GatewayOpLock", "script_name": "elligentt-gateway-op-lock" } ] }
```

**After** (explicit per-environment, all three not-inheritable fields duplicated):
```jsonc
"env": {
  "preview": {
    "kv_namespaces": [ AUTH_KV, PAYMENT_LINKS, RATE_LIMIT_KV ],
    "durable_objects": { "bindings": [ { "name": "GATEWAY_OP_LOCK", "class_name": "GatewayOpLock", "script_name": "elligentt-gateway-op-lock" } ] },
    "vars": { AUTH_MODE, RATE_LIMIT_MODE, CIRCUIT_BREAKER, OBSERVABILITY, AUDIT, CORE_ALLOWED_ORIGINS, GATEWAY_RPC_URLS }
  },
  "production": {
    "kv_namespaces": [ AUTH_KV, PAYMENT_LINKS, RATE_LIMIT_KV ],
    "durable_objects": { "bindings": [ { "name": "GATEWAY_OP_LOCK", "class_name": "GatewayOpLock", "script_name": "elligentt-gateway-op-lock-prod" } ] },
    "vars": { ...same 7 vars... }
  }
}
```

`wrangler pages deploy` derives the environment from the branch
(`production_branch` → `production`, otherwise → `preview`) and applies the matching
section — the binding is now always correct and cannot cross environments.

## 3. Worker / namespace identity

| Environment | Worker | Version | DO namespace | GATEWAY_ENV |
|-------------|--------|---------|--------------|-------------|
| Production  | `elligentt-gateway-op-lock-prod` | `83d40894` | `e3ec5a4dd0db49469bb955472a57bc59` | `production` |
| Preview     | `elligentt-gateway-op-lock`      | `84ef4043` | `31c8ab3100a9435bb7cb5637be769f9b` | `preview` |

Production and preview use **separate** Workers and **separate** Durable Object
namespaces — financial records are never mixed. (KV namespaces are a separate,
pre-existing sharing — see §13.)

## 4. Cloudflare evidence

- Production `elligente` deployment config (live): `durable_object_namespaces.GATEWAY_OP_LOCK`
  = `{ namespace_id: e3ec5a4d…, class_name: GatewayOpLock, service: elligentt-gateway-op-lock-prod }`.
- Production env vars: **22** (15 `secret_text` + 7 `plain_text`), all present; secrets
  preserved across deploys (`AGENT_SIGNER_PROOF_SECRET`, `AUTH_SECRET`, `CIRCLE_*`,
  `DO_INTERNAL_SECRET`, `OPERATOR_PRIVATE_KEY`, `RESEND_API_KEY`, `TOWER_API_KEY`,
  `TURBO_RELAYER_PRIVATE_KEY`, `LIFI_API_KEY`, `KIT_KEY`, …).
- Production KV: `AUTH_KV=beae2856…`, `PAYMENT_LINKS=a7a400f2…`, `RATE_LIMIT_KV=fb9584b5…`.
- No git integration on `elligente` (no auto-revert on push).

## 5. Permanent deployment mechanism (GATE C)

- `scripts/deploy.mjs <preview|production>` is the sole sanctioned deploy path.
- `npm run deploy:production` → `elligente`, branch `main`, worker `…-prod` (blocked unless on `main`).
- `npm run deploy:preview` → `elligentttest`, current branch, worker `…` (blocked if on `main`).
- The generic `npm run deploy` now **defaults to preview** (fail-safe).
- Guards (all `exit 1`, verified): wrong DO worker; missing `kv_namespaces`; missing
  `vars.GATEWAY_RPC_URLS`/`CORE_ALLOWED_ORIGINS`; wrong branch.
- No manual PATCH is required after any deploy.

## 6. Environment identity (GATE D)

- Workers now carry a `GATEWAY_ENV` var (`production`/`preview`).
- `GatewayOpLock` exposes `GET /identity` → `{ env }` (never the secret, still secret-gated).
- `/api/gateway/health` compares the DO's reported env against the Pages env
  (`GATEWAY_ENV || CF_PAGES_ENV_NAME`) and returns **503 on mismatch** (fail before any
  signing). Response shape is additive (`environment` field); `unknown` identity is
  backward-compatible (no false failure).

## 7. Files modified

- `wrangler.jsonc` — `env.preview` / `env.production` with per-env `durable_objects`,
  `kv_namespaces`, `vars`.
- `workers/gateway-op-lock/wrangler.toml` — `[vars] GATEWAY_ENV = "preview"`.
- `workers/gateway-op-lock-prod/wrangler.toml` — `[vars] GATEWAY_ENV = "production"`.
- `functions/api/gateway/gateway-op-lock.do.js` — `GET /identity` route.
- `functions/api/gateway/health.js` — environment identity verification.
- `scripts/deploy.mjs` — new guarded deploy script.
- `package.json` — `deploy:production`, `deploy:preview`, fail-safe `deploy`.
- `tests/gateway-env-identity.test.js` — 17 behavioral tests.
- `public/index.html` — build hash only.

## 8. Tests (GATE G)

- **Baseline gateway + capital-hub: 468 passed / 3 pre-existing** (451 baseline + 17 new
  identity tests) — **zero new failures**. Pre-existing: capital-hub "native execution is
  not enabled yet", gateway-balance UI6.3, gateway-ub-fase29 GF29-2.
- New coverage: DO `/identity` (production/preview/unknown/secret-gated/no-secret-leak),
  health identity match/mismatch/backward-compat/401, wrangler.jsonc env pinning, package.json
  deploy scripts.
- `node --check` clean on all changed JS; build clean; JSONC parse verified.

## 9. HEAD & commits

- `00cad08` (previous) → `690cc77` `fix(gateway): permanent env isolation + identity (1.0.1D.4.0.3)`, pushed to `origin/main`.

## 10. Production endpoints (GATE H)

- `GET https://elligente.pages.dev/api/gateway/health` → `200 {"ok":true,"persistence":"do","environment":"production"}`.
- `GET /api/gateway/rpc-ready?chainId=5042` → `200 {"ok":true}` (Arc).
- `GET /api/gateway/rpc-ready?chainId=42161` → `200` (Arbitrum); `43114` → `200` (Avalanche).
- No HTTP 401 anywhere on the gateway endpoints.
- Active production deployment: `d0309cdd` (created by `npm run deploy:production`).

## 11. Pending operations / financial state (GATE E)

- **No financial data was written to the wrong namespace.** During every wrong-binding
  window, operations failed **closed** (HTTP 401 / `rpc_not_configured`) before any
  submit/signature — nothing was persisted to the preview DO from production.
- **No data was deleted.** The transient KV/plain-text-vars wipe during this phase removed
  only the **bindings/config**, not the underlying KV data (sessions, payment links,
  rate-limit state). Restoring the bindings restored access to the same data.
- No automatic resubmission, no new intents, no Circle Gateway changes, coordinator
  remains disabled.

## 12. Safe rollback (preserves financial records)

- **Code**: `git revert 690cc77` (or `git checkout 00cad08 -- <files>`) then re-deploy via
  `npm run deploy:production`.
- **Infrastructure**: the DO namespace (`e3ec5a4d…`) and KV namespaces are never deleted by
  any deploy; a rollback only changes bindings/secrets. To restore a prior state, re-point
  `GATEWAY_OP_LOCK` to the desired Worker and ensure `DO_INTERNAL_SECRET` matches on both
  the Worker and the Pages production env (using `wrangler pages secret put`).

## 13. Remaining limitations (GATE F)

1. **KV namespaces are shared** between preview and production: `AUTH_KV`, `PAYMENT_LINKS`,
   `RATE_LIMIT_KV` use the **same** namespace IDs on both `elligentttest` and `elligente`.
   Risk: preview and production share sessions, payment links and rate-limit state. This is
   pre-existing and was **not changed** (no authorization to split). A separate phase must
   split these KV namespaces for full financial/session isolation.
2. Public RPCs for Ethereum/Optimism/Polygon/Base currently return `rpc_unreachable` from the
   Cloudflare edge (transient public-RPC rate-limiting); Arc/Arbitrum/Avalanche are healthy.
   Not a config regression (`rpc_not_configured` is gone).
3. Environment identity is enforced in the `/health` preflight; `transfer.js` continues to
   rely on the DO secret 401 fail-closed (unchanged, safe).

## Final statement

Production is **restored and healthy**, the 401 cause is **permanently** removed, and the
deployment path can no longer cross-bind environments. **Financial integrity was not verified
by real financial activity** — no real transaction was executed (non-destructive validation only).
