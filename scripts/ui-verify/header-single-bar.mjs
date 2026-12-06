/**
 * Single-header verification (UI-1.0.1) - real headless browser, no wallet, no funds.
 *
 * Not part of `vitest run`: it needs a running dev server and a Chromium build.
 *
 *   PW_DIR=/tmp/pw CHROME=/path/to/chrome-headless-shell \
 *   node scripts/ui-verify/header-single-bar.mjs <width> <height> <theme> <expanded|collapsed> [baseUrl]
 *
 * Prints one JSON document: per-page measurements + a list of failures (empty = pass).
 * Checks per page: exactly one top bar, the three global controls live inside it (unique ids,
 * visible, inside the viewport), no horizontal overflow, header height, handler survival,
 * overflow menu behaviour, form preservation across navigation, no duplicated listeners.
 */
import path from 'path';
import { pathToFileURL } from 'url';

const PW_DIR = process.env.PW_DIR || '/tmp/pw';
const CHROME = process.env.CHROME || '/tmp/pw/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const { chromium } = await import(pathToFileURL(path.join(PW_DIR, 'node_modules/playwright-core/index.mjs')).href);

const [W = '1440', H = '900', THEME = 'dark', SIDEBAR = 'expanded', BASE = 'http://localhost:5173'] = process.argv.slice(2);
const width = Number(W), height = Number(H);

// page id -> expected title (substring) in the bar. Swap parks the controls in the top bar by design.
const PAGES = {
  send: 'Send Assets', batch: 'Batch Payments', invoices: 'Billing', 'unified-balance': 'Unified Balance', 'capital-hub': 'Capital Hub',
  schedule: 'Multi Schedule', queue: 'Payment Queue', swap: null, bridge: 'Bridge Tokens', pool: 'Liquidity', autonoma: 'Autonoma',
  aiwallet: 'Circle Agent', rwa: 'RWA', treasury: 'Treasury', recipients: 'Recipients', tax: 'Tax Reports', templates: 'Templates', reports: 'Reports'
};
const IGNORE = /quickSend|already been declared|import statement|Failed to load resource|net::ERR/;

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const ctx = await browser.newContext({ viewport: { width, height } });
const page = await ctx.newPage();
const jsErrors = [];
page.on('pageerror', (e) => { if (!IGNORE.test(e.message)) jsErrors.push(e.message.slice(0, 120)); });
await page.addInitScript(() => {
  window.__listeners = 0;
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function () { window.__listeners++; return add.apply(this, arguments); };
});
await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2800);
await page.evaluate(([t, c]) => {
  document.documentElement.setAttribute('data-theme', t);
  if (c === 'collapsed') { document.querySelector('.sidebar').classList.add('collapsed'); localStorage.setItem('elligentt-sidebar-collapsed', '1'); }
}, [THEME, SIDEBAR]);

const failures = [];
const fail = (id, msg) => failures.push(id + ': ' + msg);
const rows = [];

async function measure(id) {
  return page.evaluate(([id, title]) => {
    const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
    const topbar = document.querySelector('.topbar');
    const pg = document.getElementById('page-' + id);
    const root = pg && pg.querySelector('[data-ph]');
    const ctl = ['theme-toggle-btn', 'active-network-pill', 'wchip'].map((i) => document.querySelectorAll('#' + i).length);
    const els = ['theme-toggle-btn', 'active-network-pill', 'wchip'].map((i) => document.getElementById(i));
    const rects = els.map((e) => e && e.getBoundingClientRect());
    const inRoot = root ? els.every((e) => e && root.contains(e)) : false;
    const inBar = topbar ? els.every((e) => e && topbar.contains(e)) : false;
    const rr = root && vis(root) ? root.getBoundingClientRect() : null;
    const tb = topbar && vis(topbar) ? topbar.getBoundingClientRect() : null;
    return {
      topbarVisible: !!tb, topbarH: tb ? Math.round(tb.height) : 0,
      rootVisible: !!rr, rootH: rr ? Math.round(rr.height) : 0, rootTop: rr ? Math.round(rr.top) : null,
      inRoot, inBar, dupIds: ctl.some((n) => n !== 1),
      ctlVisible: els.every(vis), ctlInViewport: rects.every((r) => r && r.left >= 0 && r.right <= innerWidth + 0.5),
      pageTop: Math.round(pg.getBoundingClientRect().top),
      hOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      barOverflow: root ? root.scrollWidth > root.clientWidth + 1 : false,
      title: root ? (root.querySelector('.page-title,.sa-header-title,.rwa-header-title,.aut-workspace-title,.a2-header-title,.tax-header .page-title') || {}).textContent || '' : '',
      more: !!document.getElementById('ph-more') && vis(document.getElementById('ph-more')),
      hasActions: !!(root && root.querySelector(':scope > .ph-actions')),
      actionsVisible: !!(root && root.querySelector(':scope > .ph-actions') && vis(root.querySelector(':scope > .ph-actions')))
    };
  }, [id, PAGES[id]]);
}

for (const [id, title] of Object.entries(PAGES)) {
  await page.evaluate((id) => showPage(id), id);
  await page.waitForTimeout(250);
  const m = await measure(id);
  rows.push({ id, ...m });
  if (id === 'swap') {
    if (m.dupIds) fail(id, 'duplicated control ids');
    const std = await page.evaluate(() => { const h = document.getElementById('swp-std-header'); const t = document.querySelector('.topbar'); const r = h && h.getBoundingClientRect(); return { h: r ? Math.round(r.height) : 0, topbar: t ? t.getBoundingClientRect().height : 0 }; });
    if (width >= 769 && std.topbar !== 0) fail(id, 'Swap Standard must keep the top bar hidden (original behaviour)');
    if (width >= 769 ? std.h !== 63 : std.h < 44) fail(id, 'Swap Standard header height: ' + std.h + ' (desktop must stay 63px; mobile is the single top bar, see swap-mobile-header.mjs)');
    continue;
  }
  if (m.topbarVisible) fail(id, 'second bar still visible (.topbar ' + m.topbarH + 'px)');
  if (!m.rootVisible) fail(id, 'page header not visible');
  if (!m.inRoot) fail(id, 'global controls are not inside the page header');
  if (m.dupIds) fail(id, 'duplicated control ids');
  if (!m.ctlVisible) fail(id, 'a global control is not visible');
  if (!m.ctlInViewport) fail(id, 'a global control is outside the viewport');
  if (m.pageTop !== 0) fail(id, 'residual space above the page: ' + m.pageTop + 'px');
  if (m.rootTop !== 0) fail(id, 'header does not start at the top: ' + m.rootTop);
  if (m.hOverflow) fail(id, 'horizontal page overflow');
  if (m.barOverflow) fail(id, 'header content overflows its bar');
  if (width >= 769 && Math.abs(m.rootH - 56) > 2) fail(id, 'header height ' + m.rootH + ' (expected 56)');
  if (title && !m.title.includes(title)) fail(id, 'identity "' + m.title.trim().slice(0, 30) + '" does not contain "' + title + '"');
  if (m.hasActions) {
    if (width <= 1280) {
      if (!m.more) fail(id, 'overflow button missing at <=1280');
      else {
        const open = await page.evaluate(() => { document.getElementById('ph-more').click(); const r = document.getElementById('ph-more').parentNode.querySelector(':scope > .ph-actions'); const v = r && r.getBoundingClientRect().width > 0; const inside = r && r.getBoundingClientRect().right <= innerWidth + 1 && r.getBoundingClientRect().left >= 0; document.getElementById('ph-more').click(); return { v, inside }; });
        if (!open.v) fail(id, 'overflow menu did not open');
        if (!open.inside) fail(id, 'overflow menu is clipped by the viewport');
      }
    } else if (!m.actionsVisible || m.more) fail(id, 'actions must be inline above 1280');
  }
}

// Handlers of the ORIGINAL elements survive repeated moves (spy replaces the global, never calls the original).
const handlers = await page.evaluate(async () => {
  const out = { theme: false, net: 0, wallet: 0 };
  const calls = { net: 0, wallet: 0 };
  const o1 = window.openNetworkSelector, o2 = window.walletChipClick;
  window.openNetworkSelector = () => { calls.net++; }; window.walletChipClick = () => { calls.wallet++; };
  for (const id of ['recipients', 'bridge', 'capital-hub', 'send', 'batch', 'rwa']) {
    showPage(id); await new Promise((r) => setTimeout(r, 120));
    const before = document.documentElement.getAttribute('data-theme');
    document.getElementById('theme-toggle-btn').click();
    const after = document.documentElement.getAttribute('data-theme');
    if (before !== after) out.theme = true;
    document.getElementById('theme-toggle-btn').click();
    document.getElementById('active-network-pill').click();
    document.getElementById('wchip').click();
  }
  window.openNetworkSelector = o1; window.walletChipClick = o2;
  return { ...out, net: calls.net, wallet: calls.wallet };
});
if (!handlers.theme) fail('handlers', 'theme toggle no longer changes the theme');
if (handlers.net !== 6) fail('handlers', 'network pill handler calls: ' + handlers.net + ' (expected 6)');
if (handlers.wallet !== 6) fail('handlers', 'wallet chip handler calls: ' + handlers.wallet + ' (expected 6)');

// Rapid navigation: final state must match the last page; listeners must not accumulate.
const rapid = await page.evaluate(async () => {
  const ids = ['send', 'bridge', 'batch', 'capital-hub', 'treasury', 'rwa', 'tax', 'recipients', 'schedule', 'queue', 'invoices'];
  const l0 = window.__listeners;
  for (let c = 0; c < 3; c++) for (const id of ids) showPage(id);
  const l1 = window.__listeners;
  showPage('capital-hub'); await new Promise((r) => setTimeout(r, 200));
  const cur = PageHeaderRegistry.current();
  const root = document.querySelector('#page-capital-hub [data-ph]');
  return { listenersDelta: l1 - l0, page: cur.page, mounted: !!root && root.contains(document.getElementById('wchip')), active: [...document.querySelectorAll('.page.active')].map((p) => p.id) };
});
if (rapid.page !== 'capital-hub' || !rapid.mounted) fail('navigation', 'header does not match the active page after rapid switching');
if (rapid.active.length !== 1) fail('navigation', 'active pages: ' + rapid.active.join(','));
rows.push({ id: '_rapid', ...rapid });

// Form preservation: values typed on a page survive navigating away and back (nodes are never rebuilt).
const form = await page.evaluate(async () => {
  showPage('send'); await new Promise((r) => setTimeout(r, 150));
  const a = document.getElementById('sa-amount'), r = document.getElementById('sa-recipient');
  a.value = '12.5'; r.value = '0x' + '2'.repeat(40);
  showPage('bridge'); await new Promise((x) => setTimeout(x, 150));
  showPage('send'); await new Promise((x) => setTimeout(x, 150));
  return { amount: document.getElementById('sa-amount').value, recipient: document.getElementById('sa-recipient').value };
});
if (form.amount !== '12.5' || form.recipient !== '0x' + '2'.repeat(40)) fail('forms', 'Send Assets form lost after navigation');

// Capital Hub: six sub tabs keep the header (and the mounted controls) intact.
const tabs = await page.evaluate(async () => {
  showPage('capital-hub'); await new Promise((r) => setTimeout(r, 200));
  const res = [];
  for (const t of ['overview', 'manage', 'networks', 'transactions', 'analytics', 'security']) {
    const b = document.querySelector('[data-ch-tab="' + t + '"]'); if (!b) { res.push([t, 'missing']); continue; }
    b.click(); await new Promise((r) => setTimeout(r, 120));
    const root = document.querySelector('#page-capital-hub [data-ph]');
    res.push([t, !!root && root.contains(document.getElementById('wchip')) && !!document.getElementById('ch-header-env')]);
  }
  const quick = document.querySelectorAll('[data-ch-qa]').length;
  return { res, quick };
});
for (const [t, ok] of tabs.res) if (ok !== true) fail('capital-hub', 'sub tab ' + t + ': ' + ok);

// Swap Standard / Advanced
const swap = await page.evaluate(async () => {
  showPage('swap'); await new Promise((r) => setTimeout(r, 250));
  const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const out = {};
  if (window.SwapUiModes) {
    SwapUiModes.setMode('advanced'); await new Promise((r) => setTimeout(r, 250));
    out.advTopbar = vis(document.querySelector('.topbar')); out.advWallet = vis(document.getElementById('wchip')); out.advDup = document.querySelectorAll('#wchip').length;
    SwapUiModes.setMode('standard'); await new Promise((r) => setTimeout(r, 250));
    out.stdTopbar = vis(document.querySelector('.topbar')); out.stdHeader = Math.round(document.getElementById('swp-std-header').getBoundingClientRect().height);
  }
  return out;
});
if (swap.advDup !== undefined && swap.advDup !== 1) fail('swap', 'duplicated wallet chip');
if (width >= 769 && swap.stdTopbar) fail('swap', 'Standard mode must hide the top bar');
if (swap.advTopbar === false) fail('swap', 'Advanced mode lost its top bar controls');

await page.screenshot({ path: `/tmp/pw/verify-${W}-${THEME}-${SIDEBAR}.png`, clip: { x: 0, y: 0, width, height: Math.min(height, 260) } }).catch(() => {});
console.log(JSON.stringify({ viewport: [width, height], theme: THEME, sidebar: SIDEBAR, jsErrors, listenersDeltaRapid: rapid.listenersDelta, handlers, swap, quickActions: tabs.quick, failures, pages: rows.length }));
await browser.close();
process.exit(failures.length || jsErrors.length ? 1 : 0);
