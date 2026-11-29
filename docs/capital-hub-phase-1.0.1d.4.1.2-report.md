# Phase 1.0.1D.4.1.2 — Internal Quick Actions & Layout Optimization

> Branch: `work/capital-hub-standalone-phase-1.0.1d.4.1` · Baseline `43f759a` → HEAD `0b40cf4`
> Classification: **READY FOR MANUAL ACCEPTANCE** (technical gates pass; visual acceptance pending a real browser).

---

## 1. Root cause — incorrect redirects (GATE A)

The five Overview Quick Actions used `data-ch-act` → `launch(kind)`, which redirected **outside** the Capital Hub: `deposit` → the shared deposit modal, `charge` → `showPage('links')` (Billing), and `send`/`crosschain`/`withdraw` → `showPage('send')` + `saSetOrigin('gateway')` (Send Assets). This is why the Overview sent the user to other tabs instead of staying in the Capital Hub.

**Fix:** the five buttons now use `data-ch-open-manage` → `UI.openManage(k)`, which:
1. selects the operation in the Manage Funds form (`M.act = k`),
2. switches to the Manage Funds tab (`UI.setTab('manage')`),
3. re-renders the existing form,
4. syncs the route (`/capital-hub/manage-funds`).

No signing/approval/transaction is triggered — navigation + operation selection only. `launch()` is preserved for its remaining legitimate consumers (`UI.qaOpen` "existing flows" secondary button, `UI.launch`).

## 2. Root cause — excessive side gutter (GATE B)

`#trs-capital-hub` carried `max-width:1180px; margin:0 auto`, capping and centering the content inside the full-width `.main` (which is `flex:1` next to the sidebar), producing the empty side gutters.

**Fix:** `#trs-capital-hub` now uses `width:100%; max-width:none; min-width:0; box-sizing:border-box; padding:18px 24px 36px`, with responsive horizontal padding (tablet 16px, mobile 12px). No `100vw`, no negative margins, no absolute positioning, no global sidebar/page changes.

## 3. Files modified

- `shared/capitalHubUI.js` — `actions()` (5 × `data-ch-open-manage`, no disabled/no-wallet gate), `bind()` selector + `data-ch-open-manage` handler, expose `UI.syncTabUrl`.
- `shared/capitalHubManage.js` — `UI.openManage(k)` (internal navigation + operation selection).
- `index.html` — full-width `#trs-capital-hub` + responsive padding media queries.
- `tests/capital-hub-standalone.test.js` — internal-navigation assertions.

## 4. Five shortcuts — behavior (GATE A/D)

| Button | → | Manage Funds operation |
|---|---|---|
| Deposit | `openManage('deposit')` | Deposit |
| Send | `openManage('send')` | Send |
| Cross-chain | `openManage('crosschain')` | Cross-chain |
| Withdraw | `openManage('withdraw')` | Withdraw |
| Charge in USDC | `openManage('charge')` | Charge in USDC |

Each stays on the Capital Hub, activates Manage Funds, selects the operation, renders the existing form, and syncs the route. No external redirect, no auto-transaction.

## 5. Tests (GATE F)

- Baseline: **500 passed / 3 pre-existing** → now **501 passed / 3 pre-existing** — **zero new failures**.
- New/updated assertions: the 5 buttons use `data-ch-open-manage`; `UI.openManage` exists and calls `UI.setTab('manage')`; the Overview `actions()` block contains no `showPage('send')`/`showPage('links')`/`data-ch-act`.
- Build clean (4846 KB min); `node --check` clean; `shared/` → `public/shared/` synced.

## 6. Preview (GATE G)

- URL: `https://dc7a751d.elligentttest.pages.dev` (branch `work/capital-hub-standalone-phase-1.0.1d.4.1`).
- `GET /api/gateway/health` → `200 {"environment":"preview",…}`; `GET /api/gateway/rpc-ready?chainId=5042` → `200`.
- Deployed `capitalHubUI.js` has `data-ch-open-manage`; deployed `capitalHubManage.js` has `UI.openManage` + `setTab('manage')`; deployed `app.css` has `max-width:none` + responsive padding.

## 7. Remaining limitations

1. No browser tool — desktop/tablet/mobile (320–430px), light/dark, and sidebar expand/collapse visual validation is **pending manual review**.
2. Pre-existing Windows CRLF (`treasury-restoration.test.js`) and `moduleLoader.js` drift remain (unrelated).

## 8. Rollback

`git revert 0b40cf4` (or delete the isolated branch); `main`/production are untouched (preview-only).

## Final statement

All five Overview operations now stay inside the Capital Hub (navigating to the correct Manage Funds operation), and the dashboard uses the full available width. The premium design and the financial engine are fully preserved. **Zero new failures; visual acceptance pending a real browser.**
