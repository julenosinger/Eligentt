# Phase UI-1.0.1 - True Single Header and Global Page Standardization

Branch: `work/unified-dynamic-header-ui-1.0` (started from `b0c8f66`, in sync with `main` `7f0de2f`).
Scope: layout and structure only. Charge branch D.4.2.1 not merged. No financial, API, Worker, RPC, secret or binding file touched.

Classification: **READY FOR MANUAL ACCEPTANCE (technical gates)**. Remote infrastructure checks (Cloudflare Preview: health, persistence:do, environment:preview, rpc-ready) are **pending by agreement** - nothing was published.

## 1. Root cause of the two bars

* A global `.topbar` (49px) held hamburger, Batch stepper and the three global controls (`#theme-toggle-btn`, `#active-network-pill`, `#wchip`).
* Every page then rendered its own header (`.page-header`, `.sa-header`, `.rwa-header`, ...), 56-63px, below it. UI-1.0 only restyled the Capital Hub header, so two bars remained everywhere.
* 8 pages had no standard header at all (batch, pool, send, recipients, autonoma, autonoma2, rwa, tax) and used 5 different inline/ad-hoc header structures. Pool's "header" wrapper alone was 145px.

## 2. Architecture

`shared/pageHeader.js` - `PageHeaderRegistry` (about 200 lines, no business logic).

* Each page owns ONE header element marked `data-ph` (identity: icon, title, subtitle; optional `.ph-status`; optional action groups `.ph-actions` (collapsible) or `.ph-primary` (always visible)).
* On navigation `showPage()` calls `PageHeaderRegistry.activate(id)` (one hook, try/catch, same tick, no flicker). The registry MOVES (never clones) `#mobile-hamburger`, `#wf-stepper` (Batch only) and `.tb-right` into the active page's header. Ids, inline handlers and listeners attached by other modules therefore keep working, and nothing is duplicated.
* `register(id, spec)` gives a page its behaviour: `swap` is `mode:'park'` (keeps its own header and top-bar logic, exactly as before), `batch` has `stepper:true`. Other pages use the default mount.
* The old `.topbar` becomes `ph-empty` (`display:none`) when nothing is left in it, so no residual space remains. If JS fails the controls stay in the topbar (progressive enhancement).
* Overflow: at 1280px and below the secondary actions of a page collapse behind one `#ph-more` button (same DOM nodes shown as a popover, closed by outside click, Escape and navigation). The primary group stays in the bar.
* One delegated click listener and one keydown listener, registered once. No timers, no observers, no polling, no requests.
* Geometry: `--ph-h: 56px`. A single CSS block (`<style id="ph-unified-header">`) holds the bar rules; pages keep their own look.

Why not move the page headers into the topbar instead: page-scoped CSS (`#page-x ...`) would stop matching the moved nodes, and Recipients' JS looks up `.page-header` inside its page.

## 3. Pages (22 routed ids)

| Page | Result |
|---|---|
| Capital Hub | identity left; Powered by, Mainnet badge, Refresh, theme, network, wallet right; six sub tabs directly below |
| Swap | **unchanged** (Standard 63px own header, top bar hidden; Advanced keeps the top bar controls) |
| Send Assets, Bridge, Billing, Balance, Schedule, Queue, Treasury, Unified Balance, Circle Agent (Smart Wallet), Templates, Reports | existing header adopted, actions grouped |
| Batch | new identity header; the workflow stepper lives in the same bar |
| Liquidity (pool), Recipients | ad-hoc header replaced by the standard structure (same buttons, ids and handlers) |
| Autonoma, Autonoma 2, RWA, Tax | own header adopted (`data-ph`) |
| xchain, xcdashboard, settings | adopted, but not reachable (redirected or permission gated) |

## 4. Evidence (real headless Chromium, no wallet)

`scripts/ui-verify/header-single-bar.mjs` checks every page: exactly one top bar, controls inside it with unique ids, visible and inside the viewport, no horizontal overflow, bar height, identity, overflow menu, handler survival (theme toggle, network pill, wallet chip called through the original globals), rapid navigation, listener count, form preservation, Capital Hub six sub tabs, Swap Standard/Advanced.

Matrix run: 320, 375, 390, 430, 768, 1024, 1440, 1920 px, Light and Dark, sidebar expanded and collapsed (20 configurations): **0 failures, 0 JS errors, 0 listeners added by navigation**. The two configurations that failed during development (1024 wide Batch/RWA/Send, 320 wide Autonoma/Tax) were fixed and re-run.

Vertical space (1440x900, before = topbar + header, after = single bar):

| Page | Before | After | Recovered |
|---|---|---|---|
| Send Assets | 108 | 56 | 52 |
| Billing / Balance / Capital Hub / Schedule / Queue / Bridge / Smart Wallet / Treasury / Tax / Templates / Reports | 112 | 56 | 56 |
| Liquidity | 194 | 56 | 138 |
| Autonoma | 93 | 56 | 37 |
| RWA | 105 | 56 | 49 |
| Recipients | 115 | 56 | 59 |
| Batch | 49 | 56 | -7 (it gained a page identity; the stepper moved into the bar) |
| Swap | 63 | 63 | 0 (unchanged by design) |

Average over the 18 pages: 52px. On mobile (390px) the bar is 51px (RWA 56px) instead of topbar + header (about 44 + 60).

Performance: `activate()` 0.018 ms average; 60 `showPage()` calls 18.7 ms with the registry vs 11.6 ms without (about 0.1 ms per navigation); layout shift 0.

Screenshots: `docs/screenshots/ui-1.0.1-*.png` (Capital Hub 1440 dark/light and 390, Batch 1440/1024, Treasury with collapsed sidebar, Schedule 390 with the overflow menu open, RWA, Swap Standard unchanged).

## 5. Tests

* New: `tests/page-header-registry.test.js` (13, real registry on a fake DOM: move semantics, idempotency, listeners registered once, park for Swap, fail-safe, overflow menu, no business logic) and `tests/page-header-structure.test.js` (33: one header root per page, direct-child action groups, control ids unique and untouched handlers, script order, single hook, CSS contract, Swap rules preserved, financial freeze).
* Changed: `tests/rwa-terminal-layout.test.js` anchors on `<div class="rwa-header"` (the root gained `data-ph`); every assertion is kept.
* Full suite: baseline of this branch 141 failures / 5905 passed; now 141 failures / 5951 passed. **The failing set is identical** (diff of failing test names is empty). Build passes; inline script syntax passes. `shared/` to `public/shared/` sync reports only the known `moduleLoader.js` drift (the build patches the public copy by design).
* The 141 pre-existing failures include the 5 source-slicing tests noted in the previous sync. Not touched.

## 6. Limitations and pending

* Cloudflare Preview validation (health, persistence, environment, rpc-ready Arc 5042) is pending by agreement; nothing was deployed.
* The app uses `history.replaceState` path routing only. Direct access and refresh restore the page; Back/Forward do not step through pages (existing behaviour, not changed).
* Swap on mobile keeps its original two-row layout (top bar plus its own header) because the original design shows its own wallet there. Desktop Swap is a single bar.
* Batch grew 7px (49 to 56) because it now shows its identity.
* Light/dark contrast was checked visually on the screenshots, not with an automated contrast tool.
* `settings`, `xchain`, `xcdashboard` could not be exercised in the browser (not reachable).

## 7. Rollback (non-destructive)

`git revert` the commit(s) of this branch, or simply remove the one hook line in `showPage()` and the `<script src="/shared/pageHeader.js">` tag: the controls then stay in the original `.topbar` and every page keeps its own header. No data, storage or financial state is involved.
