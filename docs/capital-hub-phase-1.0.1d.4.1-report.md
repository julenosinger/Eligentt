# Phase 1.0.1D.4.1 — Capital Hub Standalone Architecture

> Branch: `work/capital-hub-standalone-phase-1.0.1d.4.1` · Baseline `6aea42a` → HEAD `18dfc16`
> Classification: **APPROVED FOR ISOLATED DEVELOPMENT** (preview-only; no merge to `main`, no production change).

---

## 1. HEAD & branch

- Baseline `6aea42a` (main, clean), isolated branch `work/capital-hub-standalone-phase-1.0.1d.4.1` at `18dfc16` (pushed).
- `main` is **untouched** (no auto-deploy to `elligentt.com` — this branch is preview-only, per GATE J).

## 2. Architecture: before → after

**Before:** Capital Hub was embedded as a sub-section of Treasury (`#page-treasury` → `.trs-sidebar` item → `showTrsSection('capital-hub')` → `#trs-capital-hub` → `#ch-root`). It was reached only via the Treasury "Protocol" nav item, and had **no** URL routes (only an in-page tab state `S.tab`).

**After:** Capital Hub is a **first-level nav item** (`nav-capital-hub`, in the Payments group, next to Balance and Billing) opening a **first-level page** (`#page-capital-hub` → `#ch-root`). Its six internal sections are now URL-routed.

## 3. Sitemap & routes implemented (GATE C)

| Route | Internal tab |
|---|---|
| `/capital-hub` | `overview` (default) |
| `/capital-hub/overview` | `overview` |
| `/capital-hub/manage-funds` | `manage` |
| `/capital-hub/networks` | `networks` |
| `/capital-hub/transactions` | `transactions` |
| `/capital-hub/analytics` | `analytics` |
| `/capital-hub/security` | `security` |

- Reuses the existing `showPage(id)` + `history.replaceState` router (no parallel framework).
- Direct URL, refresh, and browser back/forward preserve the selected section (sub-route parsed on load into `window.__chRouteTab`; tab clicks sync the URL via `syncTabUrl()`).
- Invalid/unknown sub-sections fall back safely to `overview`.
- No financial data, signatures, or secrets are ever placed in the URL.

## 4. Files modified

- `index.html` — `nav-capital-hub` sidebar item; `#page-capital-hub` page; removed Treasury sub-nav item + `#trs-capital-hub` from Treasury; `showPage('capital-hub')` init (onShow + sub-route tab); `showTrsSection('capital-hub')` redirect; initial-route sub-route parsing; page layout CSS (scoped to `#trs-capital-hub`).
- `shared/capitalHubUI.js` — `visible()` scoped to `#page-capital-hub`; `CH_SECTIONS`/`CH_TABS` route maps; `tabFromSection`/`sectionFromTab`/`setTab`; `syncTabUrl()` on tab change.
- `tests/capital-hub.test.js` — updated nav/hook assertions for the standalone structure.
- `tests/capital-hub-standalone.test.js` — **new** (17 source-level behavioral tests).

## 5. Financial engine preservation (GATE F)

Zero changes to the financial engine. `saExecGateway`, `_execGatewayMint`/`UBScreen.gatewayMint`, `ubGwDepOpen`/`_ubGwDep`, `CapitalHubCharge`, `window.CapitalHub`/`CapitalHubUI`, `GatewaySpendService`, `functions/api/gateway/*`, salts/transfer-ids/attestations/claims/nonces/recovery/reconciliation, and the strict environment identity are all untouched. No contracts/taxes/addresses/decimals/payloads changed; no coordinator activation; no Pilot/whitelist/limits. No new endpoints or secrets.

## 6. Tests (before/after)

- Baseline (main `6aea42a`): **486 passed / 3 pre-existing** (capital-hub "native execution", gateway-balance UI6.3, gateway-ub-fase29 GF29-2).
- After (this branch): **496 passed / 3 pre-existing** — **zero new failures** (added 17 standalone-structure tests; updated the two nav/hook assertions in `capital-hub.test.js`).
- `node --check` clean; build clean (4841 KB min).

## 7. Preview deployment (GATE J)

- Preview URL: `https://4c6be6d9.elligentttest.pages.dev` (branch `work/capital-hub-standalone-phase-1.0.1d.4.1`).
- `GET /api/gateway/health` → `200 {"ok":true,"persistence":"do","environment":"preview",…}` (correct **preview** identity + binding).
- `GET /api/gateway/rpc-ready?chainId=5042` → `200`.
- Deployed `index.html` has `nav-capital-hub`, `page-capital-hub`, `ch-root`; deployed `shared/capitalHubUI.js` has `tabFromSection`/`sectionFromTab`/`setTab`/`page-capital-hub`/`/capital-hub/`.

## 8. Remaining limitations

1. **Browser-level visual validation (screenshots, mobile 320–430px, light/dark) is not automated** — no browser tool is available in this environment. Source-level tests + deployed-structure checks pass; visual acceptance is deferred to manual review in a real browser (per GATE I).
2. `tests/treasury-restoration.test.js` fails on Windows due to a **pre-existing CRLF-vs-LF** assertion (`core.autocrlf=true`); unrelated to this phase (the treasury line is untouched). Passes on Linux CI.
3. Pre-existing `shared/ ↔ public/shared/moduleLoader.js` drift (bundle fast-path) remains — out of scope, not introduced here.
4. UI is **reused** (the existing professional Capital Hub header/overview/manage-funds/transactions/tabs), not redesigned — GATE D's "professional UI" is satisfied by the existing design; the structural move is the primary change.

## 9. Rollback

- **Code:** delete/close the isolated branch (`git branch -D work/capital-hub-standalone-phase-1.0.1d.4.1`). `main` is unaffected.
- **Preview:** a subsequent deploy of `main` (or any branch) replaces the preview; the production domain `elligentt.com` is never touched by this branch.

## Final statement

Capital Hub is now a standalone, first-level, URL-routed page while the financial engine, production, and every other feature remain untouched. This is **approved for isolated development / preview**; merging to `main` (which auto-deploys to production `elligentt.com`) requires explicit authorization.
