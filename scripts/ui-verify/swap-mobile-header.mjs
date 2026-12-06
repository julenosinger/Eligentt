// Headless check: Swap on mobile Standard shows ONE top bar (hamburger, title, overflow menu, theme, network, wallet).
// Desktop and Advanced stay as before. No wallet, no funds, stubs only for click handlers.
// Usage: PW_DIR=/tmp/pw bun scripts/ui-verify/swap-mobile-header.mjs [baseUrl]
import path from 'node:path';
const PW = process.env.PW_DIR || '/tmp/pw';
const { chromium } = await import(path.join(PW, 'node_modules/playwright-core/index.mjs'));
const base = process.argv[2] || 'http://localhost:5173/';
const exe = process.env.CHROME || '/tmp/pw/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const fails = []; const ok = (c, m) => { if (!c) fails.push(m); };
const BENIGN = /quickSend|import statement|already been declared/;
for (const theme of ['dark', 'light']) for (const w of [320, 375, 390, 430, 768]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 800 } })).newPage();
  const errs = []; p.on('pageerror', e => { if (!BENIGN.test(String(e))) errs.push(String(e).slice(0, 120)); });
  await p.goto(base, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2600);
  const T = `${theme} ${w}px`;
  const st = () => p.evaluate(() => {
    const r = id => { const e = document.getElementById(id); if (!e) return null; const b = e.getBoundingClientRect(); return { in: e.closest('#swp-std-header') ? 'swapHeader' : (e.closest('.topbar') ? 'topbar' : 'other'), vis: b.width > 0 && b.height > 0, right: b.right, top: b.top }; };
    const vis = s => { const e = document.querySelector(s); if (!e) return false; const b = e.getBoundingClientRect(); return getComputedStyle(e).display !== 'none' && b.height > 0; };
    return { ham: r('mobile-hamburger'), theme: r('theme-toggle-btn'), net: r('active-network-pill'), wallet: r('wchip'), more: r('ph-more'), topbar: vis('.topbar'), stHeader: vis('#page-swap .st-header'), hdr: vis('#swp-std-header'), bar: document.getElementById('swp-std-header').classList.contains('ph-bar'),
      hdrH: Math.round(document.getElementById('swp-std-header').getBoundingClientRect().height), overflowX: document.documentElement.scrollWidth - innerWidth, ids: ['theme-toggle-btn', 'active-network-pill', 'wchip', 'mobile-hamburger'].map(i => document.querySelectorAll('#' + i).length).join('') };
  });
  await p.evaluate(th => { document.documentElement.setAttribute('data-theme', th); window.__c = { hist: 0, set: 0, theme: 0 }; window.swpOpenHistory = () => window.__c.hist++; window.swpToggleSettings = () => window.__c.set++; showPage('swap'); }, theme);
  await p.waitForTimeout(500);
  let s = await st();
  ok(s.bar && s.hdr, T + ': swap header is the active bar');
  for (const k of ['ham', 'theme', 'net', 'wallet']) { ok(s[k] && s[k].in === 'swapHeader' && s[k].vis, T + ': ' + k + ' lives in the swap header (' + JSON.stringify(s[k]) + ')'); ok(s[k] && s[k].right <= w + 0.5, T + ': ' + k + ' inside viewport'); }
  ok(!s.topbar, T + ': global topbar not visible'); ok(!s.stHeader, T + ': terminal bar hidden in Standard (no second bar)');
  ok(s.overflowX <= 0, T + ': no horizontal overflow'); ok(s.ids === '1111', T + ': control ids unique (' + s.ids + ')');
  ok(s.more && s.more.vis, T + ': overflow menu present');
  // overflow menu: Slippage + History handlers
  await p.evaluate(() => document.getElementById('ph-more').click()); await p.waitForTimeout(120);
  const menu = await p.evaluate(() => { const a = document.querySelector('#swp-std-header > .ph-actions'); const b = a && a.getBoundingClientRect(); return { open: document.getElementById('swp-std-header').classList.contains('ph-more-open'), w: b ? b.width : 0, right: b ? b.right : 0 }; });
  ok(menu.open && menu.w > 0 && menu.right <= w + 0.5, T + ': overflow menu opens inside the viewport');
  await p.click('.swp-slip-btn'); await p.waitForTimeout(80); ok((await p.evaluate(() => __c.set)) === 1, T + ': gear/Slippage calls swpToggleSettings');
  await p.click('#swp-hist-btn'); await p.waitForTimeout(80); ok((await p.evaluate(() => __c.hist)) === 1, T + ': History calls swpOpenHistory');
  // Advanced: terminal bar is back, header is parked
  await p.evaluate(() => document.getElementById('swp-mode-advanced').click()); await p.waitForTimeout(400);
  s = await st();
  ok(!s.bar, T + ': Advanced releases the header bar styling'); ok(s.stHeader, T + ': Advanced shows its terminal bar'); ok(s.theme && s.theme.in === 'topbar', T + ': controls parked back in the topbar in Advanced');
  await p.evaluate(() => document.getElementById('swp-mode-standard').click()); await p.waitForTimeout(400);
  s = await st();
  ok(s.bar && s.ham && s.ham.in === 'swapHeader' && !s.stHeader, T + ': back to Standard re-mounts into the header');
  // leaving Swap: another page owns the controls
  await p.evaluate(() => showPage('bridge')); await p.waitForTimeout(250);
  s = await st();
  ok(s.theme && s.theme.in === 'other' && !s.bar, T + ': navigating away moves the controls to the next page header and clears the Swap bar class');
  await p.evaluate(() => showPage('swap')); await p.waitForTimeout(250); s = await st(); ok(s.bar && s.theme.in === 'swapHeader', T + ': returning to Swap mounts again');
  if (w === 390 && theme === 'dark') {
    // viewport crossing the breakpoint: desktop must be exactly the original (parked, own 63px header)
    await p.setViewportSize({ width: 1100, height: 800 }); await p.waitForTimeout(400); s = await st();
    ok(!s.bar && s.hdrH === 63 && s.theme.in === 'topbar' && !s.topbar, 'resize to desktop: Swap header back to the original 63px, controls parked (topbar hidden by the existing rule): ' + JSON.stringify({ bar: s.bar, h: s.hdrH, where: s.theme && s.theme.in, topbar: s.topbar }));
    await p.setViewportSize({ width: 390, height: 800 }); await p.waitForTimeout(400); s = await st(); ok(s.bar && s.theme.in === 'swapHeader', 'resize back to mobile: mounts again');
  }
  if (errs.length) fails.push(T + ': js errors ' + errs.join(' | '));
  await p.context().close();
}
console.log(JSON.stringify({ fails }, null, 1));
await b.close();
process.exit(fails.length ? 1 : 0);
