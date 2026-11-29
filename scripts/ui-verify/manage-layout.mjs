// Headless layout matrix for Capital Hub > Manage Funds (UI-1.0.2). No wallet, no network, no transactions.
// Usage: PW_DIR=/tmp/pw bun scripts/ui-verify/manage-layout.mjs [baseUrl] [widths=comma] [themes=dark,light]
import path from 'node:path';
const PW = process.env.PW_DIR || '/tmp/pw';
const { chromium } = await import(path.join(PW, 'node_modules/playwright-core/index.mjs'));
const base = process.argv[2] || 'http://localhost:5173/';
const widths = (process.argv[3] || '320,375,390,430,768,1024,1440,1920').split(',').map(Number);
const themes = (process.argv[4] || 'dark,light').split(',');
const exe = process.env.CHROME || '/tmp/pw/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const ACTS = ['deposit', 'send', 'crosschain', 'charge', 'withdraw'];
const PRE = /quickSend|import statement|already been declared/;
const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const fails = []; let checks = 0;
for (const theme of themes) for (const W of widths) {
  const ctx = await b.newContext({ viewport: { width: W, height: W >= 1024 ? 900 : 844 } });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => { const m = String(e).slice(0, 140); if (!PRE.test(m)) errs.push(m); });
  await p.addInitScript(t => { try { localStorage.setItem('theme', t); localStorage.setItem('elligentt_theme', t); } catch (_) {} }, theme);
  await p.goto(base, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2600);
  await p.evaluate(t => {
    document.documentElement.setAttribute('data-theme', t);
    walletAddress = '0x01dE5a1b2c3d4e5f60718293a4b5c6d7e8f9687d';
    _ubGwCache = { status: 'ok', ts: Date.now(), addr: walletAddress.toLowerCase(), data: { USDC: [{ domain: 26, domainName: 'Arc', balance: '24.971748' }], EURC: [], cirBTC: [] } };
    showPage('capital-hub');
  }, theme);
  await p.waitForTimeout(500);
  await p.evaluate(() => document.querySelector('[data-ch-tab="manage"]').click());
  for (const a of ACTS) {
    await p.evaluate(a => document.querySelector('[data-ch-qa="' + a + '"]').click(), a);
    await p.waitForTimeout(450);
    const r = await p.evaluate(({ W, a }) => {
      const out = []; const f = (c, m) => { if (!c) out.push(m); };
      const op = document.querySelector('.ch-op'); const orc = op.getBoundingClientRect();
      f(document.documentElement.scrollWidth <= innerWidth + 1, 'horizontal overflow ' + document.documentElement.scrollWidth + '>' + innerWidth);
      f(op.getAttribute('aria-label') && document.querySelector('.ch-qa.on').dataset.chQa === a, 'selected action mismatch');
      f(document.querySelectorAll('.ch-qa').length === 5, 'five quick actions');
      const tops = [...document.querySelectorAll('.ch-qa')].map(e => Math.round(e.getBoundingClientRect().top));
      if (W >= 1100) f(new Set(tops).size === 1, 'quick actions must share one row at >=1100: ' + tops);
      // nothing escapes the workspace card
      let esc = 0; op.querySelectorAll('*').forEach(e => { const r = e.getBoundingClientRect(); if (r.width && (r.right > orc.right + 1 || r.left < orc.left - 1) && !e.closest('.ch-sr')) esc++; });
      f(esc === 0, esc + ' elements escape the workspace card');
      const form = op.querySelector('.ch-op-form').getBoundingClientRect(), det = op.querySelector('.ch-op-det').getBoundingClientRect(), st = op.querySelector('.ch-op-steps').getBoundingClientRect();
      if (W >= 1281) { f(Math.abs(form.height - det.height) <= 2 && Math.abs(form.height - st.height) <= 2, 'three areas must have equal height: ' + [form.height, det.height, st.height].map(Math.round)); f(form.top === det.top && det.top === st.top, 'three areas aligned'); }
      if (W <= 760) f(det.top >= form.bottom - 1 && st.top >= det.bottom - 1, 'stacked on mobile');
      const btn = op.querySelector('[data-ch-exec]'); f(!!btn, 'primary button exists');
      if (btn) { const r = btn.getBoundingClientRect(); f(r.right <= innerWidth && r.left >= 0 && r.width > 120, 'primary button visible/wide'); f(btn.disabled === (btn.getAttribute('aria-disabled') === 'true'), 'aria-disabled in sync with disabled'); }
      f(op.querySelectorAll('.ch-step').length === (a === 'charge' ? 5 : 4), 'step count');
      f([...op.querySelectorAll('.ch-step')].every(l => l.dataset.st === 'idle'), 'steps must be neutral without an operation');
      f(getComputedStyle(document.querySelector('.topbar')).display === 'none', 'unified header: topbar hidden');
      const bar = document.querySelector('#page-capital-hub .ph-bar'); f(!!bar && bar.querySelector('#wchip'), 'unified header keeps the wallet chip');
      const cs = getComputedStyle(op.querySelector('.ch-sel') || op); f(cs.appearance === 'none' || !op.querySelector('.ch-sel'), 'custom select chrome');
      document.querySelectorAll('.ch-tok img').forEach(i => { if (i.complete && i.naturalWidth === 0) out.push('broken token icon ' + i.src); });
      return out;
    }, { W, a });
    checks++; r.forEach(m => fails.push(`${theme} ${W}px ${a}: ${m}`));
  }
  // six sub tabs still work
  const tabs = await p.evaluate(async () => { const o = []; for (const t of ['overview', 'manage', 'networks', 'transactions', 'analytics', 'security']) { const el = document.querySelector('[data-ch-tab="' + t + '"]'); if (!el) { o.push('missing ' + t); continue; } el.click(); await new Promise(r => setTimeout(r, 150)); const now = document.querySelector('[data-ch-tab="' + t + '"]'); if (!now || (!/\bon\b|active/.test(now.className) && now.getAttribute('aria-selected') !== 'true')) o.push('tab not selected ' + t + ' (' + (now && now.className) + ')'); } return o; });
  tabs.forEach(m => fails.push(`${theme} ${W}px tabs: ${m}`));
  errs.forEach(m => fails.push(`${theme} ${W}px js error: ${m}`));
  await ctx.close();
}
await b.close();
console.log(JSON.stringify({ checks, fails }, null, 1));
process.exit(fails.length ? 1 : 0);
