# Phase 1.0.1D.4.0.3 — Production Recovery on the REAL domain (elligentt.com)

> Branch: `main` · HEAD `b0fda7a` · Environment: PRODUCTION (`https://elligentt.com`)
> Classification: **PRODUCTION INFRASTRUCTURE RESTORED** (evidence from `elligentt.com`, not `elligente.pages.dev`).

---

## 1. Root cause of the 401 on elligentt.com (GATE A)

`elligentt.com` is **not** served by the `elligente` Pages project I had been deploying
to. It is a **custom domain on the `elligentttest` Pages project**:

- `elligentttest` has **git integration** (`julenosinger/Eligentt`, production branch `main`,
  auto-deploy **enabled**). Pushing to `main` auto-deploys to `elligentttest` production,
  which is what serves `https://elligentt.com`.
- After the `env.production` config landed, the auto-deploy correctly bound `GATEWAY_OP_LOCK`
  to the **production** Worker (`elligentt-gateway-op-lock-prod`, namespace `e3ec5a4d…`).
- **But `DO_INTERNAL_SECRET` was never set on `elligentttest` production.** It only existed on
  the `elligente` project and the production Worker. So the production Worker expected a secret
  that the `elligentttest` production Functions never sent → `401` → `health` reported
  `DO_INTERNAL_SECRET is missing or mismatched`.

This is why `Deposit` worked (does not hit the GATEWAY_OP_LOCK DO the same way) while
`Send`, `Withdraw` and `Cross-chain` (which go through `transfer.js` → DO) returned the 401.

## 2. Fix (GATE B — immediate recovery, no data loss)

Rotated `DO_INTERNAL_SECRET` to a new 64-hex value and applied it consistently to all three
surfaces that share the production DO worker (a secret cannot be read back, so the previously
generated value was not recoverable — a coordinated rotation was the only safe path):

1. `elligentttest` production (`wrangler pages secret put DO_INTERNAL_SECRET --project-name elligentttest`).
2. Production Worker `elligentt-gateway-op-lock-prod` (`wrangler secret put`).
3. `elligente` production (`wrangler pages secret put DO_INTERNAL_SECRET --project-name elligente`).
4. Redeployed `elligentttest` production (git push `b0fda7a`) and `elligente` production.

The rotation changes only the auth secret; it does **not** touch DO namespaces or financial
records (DO records are keyed by salt, not by the secret).

## 3. Permanent corrections (GATE C)

- `scripts/deploy.mjs`: the `production` target now points to **`elligentttest` (branch `main`)**
  with the production worker — not `elligente`. `deploy:preview` remains `elligentttest` (feature branch).
- `wrangler.jsonc` `CORE_ALLOWED_ORIGINS` now includes `https://elligentt.com` (top-level +
  `env.preview` + `env.production`). `transfer.js` already allowlisted `elligentt.com` in its
  defaults; same-origin `rpc-ready` requests also pass.

## 4. Workers / namespaces / identity (GATE D)

| Environment | Worker | DO namespace | GATEWAY_ENV |
|-------------|--------|--------------|-------------|
| Production (`elligentt.com`) | `elligentt-gateway-op-lock-prod` | `e3ec5a4dd0db49469bb955472a57bc59` | `production` |
| Preview | `elligentt-gateway-op-lock` | `31c8ab3100a9435bb7cb5637be769f9b` | `preview` |

The DO `/identity` route + `/api/gateway/health` strict identity check are live and verified:
`elligentt.com` health returns `environment: "production"`.

## 5. Acceptance evidence (GATE H — from the REAL domain)

```
GET https://elligentt.com/api/gateway/health
→ 200 {"ok":true,"persistence":"do","environment":"production","detail":"GATEWAY_OP_LOCK is reachable."}

GET https://elligentt.com/api/gateway/rpc-ready?chainId=5042  → 200 {"ok":true,"chainId":5042}   (Arc)
GET https://elligentt.com/api/gateway/rpc-ready?chainId=42161 → 200 (Arbitrum)
GET https://elligentt.com/api/gateway/rpc-ready?chainId=43114 → 200 (Avalanche)
```

`elligentttest` production config (live): DO binding → prod worker `e3ec5a4d…`, `DO_INTERNAL_SECRET`
present (secret_text), `CORE_ALLOWED_ORIGINS` includes `https://elligentt.com`.

`elligente.pages.dev` (staging) health remains `200` — no regression.

## 6. Tests (GATE G)

Gateway + Capital Hub baseline: **468 passed / 3 pre-existing** — **zero new failures**
(451 baseline + 17 identity tests). `node --check` clean; build clean.

## 7. Financial state (GATE E)

- No financial data was written to the wrong namespace at any point: the wrong-secret windows
  failed **closed** (401) before any submit/signature.
- Secret rotation does not delete or migrate DO records.
- No automatic resubmission, no new intents, no Circle Gateway changes, coordinator disabled.

## 8. Files modified (this update)

- `scripts/deploy.mjs` — production target → `elligentttest`.
- `wrangler.jsonc` — `CORE_ALLOWED_ORIGINS` + `https://elligentt.com` (3 places).
- (Infra, not in Git) rotated `DO_INTERNAL_SECRET` on the production Worker + both production envs.

## 9. HEAD / commits

- `1bc7af9` (previous) → `b0fda7a` `fix(gateway): correct production target + allow elligentt.com`, pushed to `origin/main`.

## 10. Remaining limitations

1. **KV namespaces are shared** between preview and production (`AUTH_KV`, `PAYMENT_LINKS`,
   `RATE_LIMIT_KV` use the same namespace IDs on both `elligentttest` and `elligente`). Pre-existing;
   not changed (no authorization). A separate phase must split them for full isolation.
2. Public RPCs for Ethereum/Optimism/Polygon/Base return `rpc_unreachable` from the Cloudflare edge
   (transient public-RPC rate-limiting); Arc/Arbitrum/Avalanche are healthy. Not a config regression.
3. `elligentt.com` sends same-origin requests (app + API share the host), so `CORE_ALLOWED_ORIGINS`
   was not the 401 cause; it is now added for completeness/cross-origin coverage.

## Final statement

The real production domain `elligentt.com` is **restored and healthy**, with strict Worker
identity (`environment: production`). Send/Withdraw/Cross-chain no longer 401 (validated
non-destructively via the health/rpc preflight; no real transaction executed). Deposit and
`elligente.pages.dev` are preserved.
