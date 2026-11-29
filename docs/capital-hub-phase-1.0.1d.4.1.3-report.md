# Phase 1.0.1D.4.1.3 — Transaction Activity Panel & Layout Balance

> Branch: `work/capital-hub-standalone-phase-1.0.1d.4.1` · Baseline `c211c7a` → HEAD `74a17d2`
> Classification: **READY FOR MANUAL ACCEPTANCE** (technical gates pass; visual acceptance pending a real browser).

---

## 1. Root causes (GATE A)

1. **Uneven card heights:** `recentOps()` rendered a fixed 5-row, 8-column table (short), while `networkBalances()` rendered a 12-row, 6-column table (tall). With `chp-bottom` using `align-items:start`, Recent Operations left a large empty gap below it.
2. **Horizontal cutoff:** both cards used wide `<table>` layouts (8 and 6 columns) inside half-width grid cells, overflowing horizontally.

## 2. Changes

- **Recent Operations → premium activity panel** (`recentOps()` rewritten):
  - Fixed header (history icon + title + "View all" → internal Transactions tab).
  - Filters: All / Pending / Confirmed / Failed (`data-ch-rec-filter`).
  - Internally-scrolling list of compact rows (type icon, type + route, signed amount/asset, status + timestamp, chevron).
  - Click-to-expand details reusing existing fields (amount, source/dest, status, Transfer ID, tx hash + copy/explorer, recover/verify buttons).
  - Footer count ("Showing N of M · local history only").
  - Premium empty state distinguishing no-activity vs loading vs unavailable, with an internal "Manage Funds" CTA (`data-ch-open-manage`), and a note that history is per-wallet/browser.
- **Network Balances → compact expandable rows** (`networksTable()` rewritten): each network is a row (logo + name + primary badge, asset count, available balance, status, chevron); expanding reveals per-asset Gateway Balance + Pending (3-column grid). No wide table, no horizontal cutoff. "Details" still opens Networks internally.
- **Balanced layout:** `chp-bottom` now uses `align-items:stretch`; both `.ch-panel` children are flex columns with `min-height:0`, so Recent Operations matches Network Balances' height and scrolls internally (`overflow-y:auto` with a thin scrollbar).

## 3. Files modified

- `shared/capitalHubUI.js` — `recType/recDir/recIcon/recRow/recDetail/findOp`, `recentOps()`, `networkBalances()`, `networksTable()`; `S.rec` filter state; `bind()` handlers for `data-ch-rec`/`data-ch-rec-filter`/`data-ch-net`.
- `index.html` — activity-panel + network-balances CSS (filters, internal scroll, semantic in/out colors, empty state, footer, expandable rows, equal height) + responsive media queries.
- `tests/capital-hub-standalone.test.js` — activity-panel assertions.

## 4. Tests (GATE J)

- Baseline: **501 passed / 3 pre-existing** → now **505 passed / 3 pre-existing** — **zero new failures**.
- New assertions: filters (`all/pending/confirmed/failed` + `data-ch-rec-filter`), internal scroll (`chp-op-list` + `overflow-y:auto`), footer, premium empty state (`No recent activity` + internal Manage Funds CTA), compact network rows (`chp-nb-row`/`chp-nb-detail-grid`), equal-height grid (`align-items:stretch`).
- Build clean (4857 KB min); `node --check` clean; `shared/` → `public/shared/` synced.

## 5. Preview (GATE K)

- URL: `https://f3ca0cc8.elligentttest.pages.dev` (branch `work/capital-hub-standalone-phase-1.0.1d.4.1`).
- `GET /api/gateway/health` → `200 {"environment":"preview",…}`; `GET /api/gateway/rpc-ready?chainId=5042` → `200`.
- Deployed `capitalHubUI.js` has `data-ch-rec-filter`, `chp-op-list`, `chp-op-foot`, `No recent activity`, `chp-nb-row`, `chp-nb-detail-grid`; deployed `app.css` has `.chp-op-list{…overflow-y:auto}` and `.chp-bottom{align-items:stretch}`.

## 6. Remaining limitations

1. No browser tool — desktop/tablet/mobile (320–430px), light/dark, scroll-behavior and visual acceptance are **pending manual review** (GATE H).
2. Pre-existing Windows CRLF (`treasury-restoration.test.js`) and `moduleLoader.js` drift remain (unrelated).

## 7. Rollback

`git revert 74a17d2` (or delete the isolated branch); `main`/production untouched (preview-only).

## Final statement

Recent Operations is now a balanced premium activity panel with internal scroll, filters and a proper empty state, and Network Balances no longer clips horizontally — while the financial engine and all other tabs remain untouched. **Zero new failures; visual acceptance pending a real browser.**
