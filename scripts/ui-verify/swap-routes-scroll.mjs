// Headless check: Swap Standard "Available Routes" never grows past the swap card; only the list scrolls.
// No wallet, no funds: route cards are rendered by the real SwapUiModes builder from fake quotes; handlers are stubbed.
// Usage: PW_DIR=/tmp/pw bun scripts/ui-verify/swap-routes-scroll.mjs [baseUrl]
import path from 'node:path';
const PW = process.env.PW_DIR || '/tmp/pw';
const { chromium } = await import(path.join(PW, 'node_modules/playwright-core/index.mjs'));
const base = process.argv[2] || 'http://localhost:5173/';
const exe = process.env.CHROME || '/tmp/pw/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'], ignoreDefaultArgs: ['--hide-scrollbars'] });
const fails = []; const ok = (c, m) => { if (!c) fails.push(m); };
const BENIGN = /quickSend|import statement|already been declared/;
for (const theme of ['dark', 'light']) for (const [w, h] of [[1920, 1080], [1440, 900], [1366, 768], [1024, 768], [800, 900], [390, 844]]) {
  const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
  const errs = []; p.on('pageerror', e => { if (!BENIGN.test(String(e))) errs.push(String(e).slice(0, 120)); });
  await p.goto(base, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2600);
  const T = `${theme} ${w}x${h}`;
  const run = n => p.evaluate(async ({ theme, n }) => {
    document.documentElement.setAttribute('data-theme', theme); showPage('swap'); await new Promise(r => setTimeout(r, 400));
    const pg = document.getElementById('page-swap'); pg.classList.add('swp-routes');
    const quotes = []; for (let i = 0; i < n; i++) quotes.push({ source: 'lifi-' + i, ok: true, executable: true, expectedOutRaw: String(497092421 - i * 1500), minOutRaw: String(494000000 - i * 1500), feeBps: i % 3 ? 0 : 25, feeCostUSD: 1.245, gasCostUSD: 0.01 + i * 0.002, steps: 1 });
    quotes.push({ source: 'tower', ok: false });
    const list = document.getElementById('swap-route-list');
    window.__sel = []; window.swpSelectRoute = s => window.__sel.push(s);
    list.innerHTML = SwapUiModes.buildRouteListHtml({ quotes }, 'lifi-1', { tokenOut: 'USDC', tokenOutDecimals: 6 });
    await new Promise(r => setTimeout(r, 250));
    const rc = e => e.getBoundingClientRect(); const q = s => document.querySelector(s);
    const card = rc(q('#page-swap .st-swap-panel')), sel = rc(q('#swap-route-selector')), side = rc(q('.swp-side-col')), head = q('#swap-route-selector .swap-route-head');
    const info = q('.swp-info-col') ? rc(q('.swp-info-col')) : null;
    const before = rc(head).top; list.scrollTop = 200; const afterTop = rc(head).top; const st1 = list.scrollTop;
    // re-render (quote refresh) keeps the scroll position
    list.innerHTML = SwapUiModes.buildRouteListHtml({ quotes }, 'lifi-1', { tokenOut: 'USDC', tokenOutDecimals: 6 }); const st2 = list.scrollTop;
    // card-body and Select button still select
    list.scrollTop = 0; const row = list.querySelector('.brs-route[data-source="lifi-2"]'); if (row) row.click(); const sb = list.querySelector('.brs-route[data-source="lifi-3"] .brs-select-btn'); if (sb) sb.click();
    const cs = getComputedStyle(list);
    return { card: card.height, sel: sel.height, selBottom: sel.bottom, side: side.height, sideBottom: side.bottom, cardBottom: card.bottom, infoBottom: info && info.bottom, client: list.clientHeight, scroll: list.scrollHeight, sbw: list.offsetWidth - list.clientWidth, headMoved: Math.round(afterTop - before), st1, st2, picks: window.__sel.join(','), ovX: document.documentElement.scrollWidth - innerWidth, maxH: getComputedStyle(q('#swap-route-selector')).maxHeight, routes: list.querySelectorAll('.brs-route').length, overflowY: cs.overflowY };
  }, { theme, n });
  const many = await run(14);
  if (w > 960) {
    ok(Math.abs(many.side - many.card) <= 1, T + ': routes column is as tall as the swap card (' + many.side + ' vs ' + many.card + ')');
    ok(many.sel + 1 < many.card, T + ': the selector does not grow past the card (' + many.sel + ')');
    ok(many.infoBottom == null || many.infoBottom <= many.cardBottom + 1, T + ': the summary stays inside the card height');
    ok(many.scroll > many.client, T + ': the list scrolls (' + many.scroll + ' > ' + many.client + ')');
    ok(many.sbw === 12, T + ': thin scrollbar track present (' + many.sbw + ')');
    ok(many.headMoved === 0, T + ': header stays pinned while the list scrolls');
    ok(many.st1 > 0 && many.st2 === many.st1, T + ': a quote refresh does not jump the scroll position (' + many.st1 + ' -> ' + many.st2 + ')');
    const few = await run(2); ok(few.sel < many.sel && few.scroll <= few.client + 1, T + ': few routes keep their natural height, no scrollbar needed');
  } else {
    ok(many.maxH === 'none', T + ': stacked layout keeps its existing natural page scrolling, no capped inner scroll (' + many.maxH + ')');
  }
  ok(many.picks === 'lifi-2,lifi-3', T + ': card-body click and Select button still select (' + many.picks + ')');
  ok(many.ovX <= 0, T + ': no horizontal overflow');
  // Advanced mode and Standard without quotes are untouched
  const adv = await p.evaluate(async () => { document.getElementById('swp-mode-advanced').click(); await new Promise(r => setTimeout(r, 300)); const s = document.querySelector('.swp-side-col'); const cs = s ? getComputedStyle(s) : null; const out = { sideHidden: !s || cs.display === 'none', contain: cs && cs.contain }; document.getElementById('swp-mode-standard').click(); return out; });
  ok(adv.sideHidden, T + ': Advanced does not show the routes column');
  if (errs.length) fails.push(T + ': js errors ' + errs.join(' | '));
  await p.context().close();
}
console.log(JSON.stringify({ fails }, null, 1));
await b.close(); process.exit(fails.length ? 1 : 0);
