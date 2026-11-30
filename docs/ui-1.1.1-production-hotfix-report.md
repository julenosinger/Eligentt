# Phase UI-1.1.1 — Recent Operations Production Hotfix

> Classification: **PRODUCTION HOTFIX VERIFIED** — isolated scroll fix merged to `main` and verified live in production.

---

## 1. HEAD & isolation (GATE A)

| | |
|---|---|
| `main` before | `97e5806` |
| `main` after | `ee88c30` (fast-forward, no force) |
| Hotfix branch | `work/ui-1.1.1-recent-operations-hotfix` |
| Source (inspected) | `dcfd56e` (D.4.2.2 branch) |

Only the 3 scroll-fix CSS changes were extracted from the D.4.2.2 branch. The incomplete Charge/Durable Object/idempotency/recovery work was **not** carried over.

## 2. Files modified (isolated diff)

- `index.html` — 3 CSS changes (+3/−3): `max-height:380px` on `.chp-op-list`, `min-height:0;max-height:380px;overflow-y:auto` on `.chp-nb-list`, mobile `max-height:320px` for both. All scoped to `#trs-capital-hub`.
- `tests/capital-hub-standalone.test.js` — 1 regression assertion locking the constraint.

`public/index.html` was deliberately **not** committed: it is a stale build artifact (already gitignored; Cloudflare Pages runs `npm run build` with output dir `public`, regenerating `public/index.html` + `public/app.css` from source `index.html`). The build's 4,700-line `public/index.html` diff is pre-existing script-extraction drift, not part of this hotfix.

## 3. Tests (GATE C, same environment)

- Capital Hub standalone: **22 passed**.
- Core regression scope: **250 passed / 3 pre-existing** (capital-hub "native execution", gateway-balance UI6.3, gateway-ub-fase29 GF29-2) — **zero new failures**.
- `npm run build` clean; `node --check` clean.

## 4. Production deployment (GATE E)

- **Deployment ID:** `716313f1-40df-4e8e-a984-225ecc86c39d` (production, branch `main`, commit `ee88c30`, `deploy/success`).
- Post-deploy:
  - `GET /` → `200`.
  - Gateway health → `200 {"ok":true,"persistence":"do","environment":"production"}`.
  - RPC Arc `5042` → `200`.
  - Deployed `app.css?h=6337d71b` (595 KB) contains:
    - `.chp-op-list{flex:1;min-height:0;max-height:380px;overflow-y:auto;…}`
    - `.chp-nb-list{…min-height:0;max-height:380px;overflow-y:auto;…}`
    - `#trs-capital-hub .chp-op-list{max-height:320px}` and `#trs-capital-hub .chp-nb-list{max-height:320px}` (mobile).

## 5. Financial freeze (GATE D) — preserved

No APIs, Workers, secrets, bindings, namespaces, RPCs, contracts, taxes, or mechanisms changed. No `localStorage`/`indexedDB`/journal/history clearing. Deposit, Send, Cross-chain, Withdraw, Charge, Circle Gateway, Billing, Swap, Bridge, Treasury, Unified Balance, x402, Autonoma — untouched.

## 6. D.4.2.2 branch preserved (GATE F)

`work/capital-hub-charge-phase-1.0.1d.4.2` remains at `dcfd56e` — not deleted, reset, or altered.

## 7. Limitations

- Real-browser scroll acceptance (0/1/17/50/100/500 operations, desktop/tablet/mobile, light/dark) is covered by the structural constraint + assertions but was not re-run in a headless browser during this hotfix; the D.4.2.2 branch retains the full visual-acceptance scope.
- The `public/index.html` committed snapshot continues to lag a fresh build (pre-existing drift), out of scope.

## 8. Rollback (non-destructive)

`git revert ee88c30` on `main`, then push (auto-deploy reverts to `97e5806`). No `--force`, no reset; history, localStorage, and financial records preserved.

## Final statement

The Recent Operations scroll regression is fixed in production with a 3-line, strictly-scoped CSS change. **Financial integrity is not claimed verified** (no real settlement executed).
