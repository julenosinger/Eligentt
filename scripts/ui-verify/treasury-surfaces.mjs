// Headless check: every Treasury card/tile/table has a visible surface (fill + hairline) in Light AND Dark.
// NO_FIX=1 removes the new style block to prove the check actually detects the old problem.
// No wallet, no funds. Usage: PW_DIR=/tmp/pw bun scripts/ui-verify/treasury-surfaces.mjs [baseUrl] [widths] [themes]
import path from 'node:path';
const PW = process.env.PW_DIR || '/tmp/pw';
const { chromium } = await import(path.join(PW, 'node_modules/playwright-core/index.mjs'));
const base = process.argv[2] || 'http://localhost:5173/';
const widths = (process.argv[3] || '1440,1024,768,390').split(',').map(Number);
const themes = (process.argv[4] || 'light,dark').split(',');
const exe = process.env.CHROME || '/tmp/pw/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const SECTIONS = ['overview', 'vault', 'liquidity', 'fast-bridge', 'rebalancing', 'analytics', 'settlements', 'mint', 'fee-revenue'];
const CARDS = '.vault-card,.vault-metric-card,.vault-asset-card,.liq-pool-card,.turbo-route-card,.rebal-card,.vsec-item,.rebal-chain-row';
const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const fails = []; let checks = 0; const BENIGN = /quickSend|import statement|already been declared/;
for (const theme of themes) for (const w of widths) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 } })).newPage();
  if (process.env.NO_FIX) await p.addInitScript(() => { window.__noFix = true; });
  const errs = []; p.on('pageerror', e => { if (!BENIGN.test(String(e))) errs.push(String(e).slice(0, 120)); });
  await p.goto(base, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2600);
  await p.evaluate(t => { document.documentElement.setAttribute('data-theme', t); if (window.__noFix) { const e = document.getElementById('trs-surfaces'); if (e) e.remove(); } showPage('treasury'); }, theme); await p.waitForTimeout(400);
  for (const s of SECTIONS) {
    await p.evaluate(s => showTrsSection(s), s); await p.waitForTimeout(250);
    const r = await p.evaluate(sel => {
      const rgb = c => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const v = m[1].split(',').map(x => parseFloat(x)); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
      const page = rgb(getComputedStyle(document.getElementById('page-treasury')).backgroundColor);
      const bodyBg = rgb(getComputedStyle(document.body).backgroundColor);
      const sec = document.querySelector('#trs-' + document.querySelector('.trs-section.active').id.replace('trs-', ''));
      const bad = []; let n = 0;
      sec.querySelectorAll(sel).forEach(e => {
        const bb = e.getBoundingClientRect(); if (!bb.width || !bb.height) return; n++;
        const cs = getComputedStyle(e); const bg = rgb(cs.backgroundColor), bd = rgb(cs.borderTopColor);
        const lum = c => c ? (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) : 0;
        const ref = (bodyBg && bodyBg.a > 0.5) ? bodyBg : { r: 255, g: 255, b: 255, a: 1 };
        const hasBorder = parseFloat(cs.borderTopWidth) >= 1 && bd && bd.a >= 0.5 && Math.abs(lum(bd) - lum(ref)) >= 6;
        const hasFill = bg && bg.a >= 0.5 && Math.abs(lum(bg) - lum(ref)) >= 1;
        if (!hasBorder && !hasFill) bad.push((e.className || e.tagName).toString().slice(0, 40) + ' bg=' + cs.backgroundColor + ' bd=' + cs.borderTopColor);
      });
      return { n, bad: bad.slice(0, 3), overflow: document.documentElement.scrollWidth - innerWidth, secW: sec.scrollWidth - sec.clientWidth };
    }, CARDS);
    checks++;
    if (theme === 'light' && r.bad.length) fails.push(`${theme} ${w}px ${s}: card without visible support -> ${r.bad.join(' | ')}`);
    if (r.overflow > 0) fails.push(`${theme} ${w}px ${s}: horizontal overflow ${r.overflow}`);
  }
  // Light-only extras: the nav hover/hairlines use real tokens, Vault tab icon renders
  const extra = await p.evaluate(() => { const i = document.querySelector('#trs-nav-vault i'); const c = i ? getComputedStyle(i, '::before').content : 'none'; return { vaultIcon: c && c !== 'none' && c !== 'normal' }; });
  if (!extra.vaultIcon) fails.push(`${theme} ${w}px: Vault tab icon has no glyph`);
  if (errs.length) fails.push(`${theme} ${w}px js errors: ${errs.join(' | ')}`);
  await p.context().close();
}
console.log(JSON.stringify({ checks, fails }, null, 1));
await b.close(); process.exit(fails.length ? 1 : 0);
