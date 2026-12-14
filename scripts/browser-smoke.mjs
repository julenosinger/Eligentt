import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const root = path.resolve(process.argv[2] || 'public');
const out = process.argv[3];
if (out) fs.mkdirSync(out, { recursive: true });
import { serveOffline } from './offline-assets.mjs';
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
const failures = [];
try {
  for (const width of [360,390,768,1280,1440]) {
    const page = await browser.newPage({ viewport:{width,height:900}, serviceWorkers:'block' });
    const errors = [], logs = [], missing = [], scripts = [], captures = {};
    let rpc = 0;
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') logs.push(m.text().slice(0,140)); });
    await page.routeWebSocket('**/*', ws => ws.close());
    await page.route('**/*', route => {
      const request = route.request();
      const {pathname} = new URL(request.url());
      if (/jsonrpc/.test(request.postData() || '') || pathname.includes('/api/rpc/')) rpc++;
      return serveOffline(route, root, missing, scripts);
    });
    await page.clock.setFixedTime(new Date('2026-12-01T12:00:00Z'));
    const start = Date.now();
    await page.addInitScript(()=>localStorage.setItem('elligente_owner_mode','1'));
    await page.goto('http://localhost/');
    const initial = await page.evaluate(loadMs => ({
      ready:typeof window.showPage, page:document.querySelector('.page.active')?.id,
      loadMs,
      modules:window.__ELLIGENTT_BUNDLE?.files.length
    }),Date.now()-start);
    await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important}'});
    await page.evaluate(() => document.fonts.ready);
    for (const theme of ['dark','light']) {
      if (await page.evaluate(() => (document.documentElement.dataset.theme || 'dark')) !== theme)
        await page.evaluate(() => toggleTheme());
      for (const id of ['swap','bridge','send','capital-hub','settings','autonoma']) {
        await page.evaluate(id => {showPage(id)},id);
        const panel = page.locator('#page-'+id);
        await panel.waitFor({state:'visible',timeout:3000});
        if (id === 'send' && !(await page.locator('#sa-mtab-bank').isVisible())) failures.push({width, theme, bank:false});
        if (id === 'swap') {
          const scroll = await page.locator('#swap-route-list').evaluate(el => getComputedStyle(el).overflowY);
          if (scroll !== 'auto') failures.push({width, theme, scroll});
        }
        if (id === 'autonoma') {
          await page.locator('#aut-circle-agent-card').getByText('offline fixture', {exact:true}).first().waitFor({state:'attached',timeout:3500});
        }
        const key = [width,theme,id].join('-');
        const checks = await panel.evaluate(el => ({
          blank:!el.innerText.trim(), overflow:document.documentElement.scrollWidth - innerWidth,
          active:document.querySelectorAll('.page.active').length, theme:document.documentElement.dataset.theme || 'dark'
        }));
        if (checks.blank || checks.overflow > 1 || checks.active !== 1 || checks.theme !== theme) failures.push({key,checks});
        if (out) {
          const png = await page.screenshot({path:path.join(out,key+'.png'),animations:'disabled',caret:'hide'});
          captures[key] = createHash('sha256').update(png).digest('hex');
        }
      }
    }
    // Exercise controls after capturing the unchanged initial state.
    await page.evaluate(() => showPage('send'));
    for (const tab of ['bank','x402','send']) {
      const button = page.locator('#sa-mtab-' + tab);
      await button.click({timeout:3000});
      assert(await button.evaluate(el => el.classList.contains('sa-mode-active')),tab);
    }
    await page.evaluate(() => { showPage('swap'); openTokenSelector('in'); });
    assert(await page.locator('#tok-modal-overlay.open').isVisible());
    await page.evaluate(() => closeTokenSelector());
    assert.equal(await page.locator('#tok-modal-overlay.open').count(),0);
    if (initial.modules !== 148) failures.push({width, modules:initial.modules});
    if (initial.modules === 148) {
      const before = scripts.length;
      const loaded = await page.evaluate(async () => {
        const files = window.__ELLIGENTT_BUNDLE.files;
        await window.ModuleLoader.loadList(files.map(name => name.slice(1)));
        return typeof window.AgentFinance?.atomic === "function" && files.filter(f=>f === "/shared/agentFinance.js").length === 1 && files.every(name => window.ModuleLoader.isLoaded(name)) && new Set(files).size === files.length;
      });
      assert(loaded && scripts.length === before, 'Bundled modules must never reload');
    }
    // Exercise the real on-demand wallet SDK without initiating a connection.
    if (width === 1280) {
      assert.equal(await page.evaluate(() => typeof window['@walletconnect/ethereum-provider']), 'undefined');
      await page.addScriptTag({url:'/vendor/walletconnect-2.17.0.js'});
      assert.equal(await page.evaluate(() => typeof window['@walletconnect/ethereum-provider']?.EthereumProvider?.init), 'function');
    }
    const duplicates = scripts.filter((x,i) => scripts.indexOf(x)!==i);
    const stats = {width,initial,rpc,errors,missing,duplicates,consoleErrors:logs.length,logs:[...new Set(logs)],captures};
    console.log(JSON.stringify(stats));
    if (errors.length || missing.length || duplicates.length) failures.push({width,errors,missing,duplicates});
    await page.close();
  }
  assert.deepEqual(failures, []);

  // A queued reply from A cannot be rendered or persisted in B's chat.
  const chat = await browser.newPage({serviceWorkers:'block'});
  const errors = [];
  chat.on('pageerror',e=>errors.push(e.name));
  await chat.routeWebSocket('**/*',ws=>ws.close());
  await chat.route('**/*',r=>serveOffline(r,root));
  const open = async () => {
    await chat.goto('http://localhost/');
    await chat.evaluate(()=>showPage('autonoma'));
    await chat.waitForFunction(()=>typeof autonomaInit==='function');
  };
  const select = digit=>chat.evaluate(digit=>{
    walletAddress='0x'+digit.repeat(40);
    window.dispatchEvent(new Event('autonoma:identity'));
    autonomaInit();
  },digit);
  await open();
  await select('1');
  await chat.evaluate(()=>autonomaSendQuick('fixture-A'));
  const items=chat.locator('.aut-hist-item');
  assert.equal(await items.count(),1);
  await select('2');
  assert.equal(await items.count(),0);
  await chat.waitForTimeout(1250); // exceed the existing 500–1100 ms reply delay
  assert.equal(await items.count(),0);
  assert(!(await chat.locator('#aut-messages').innerText()).includes('fixture-A'));
  await select('1');
  await items.first().waitFor({state:'attached'});
  await open();
  await select('1');
  await items.first().waitFor({state:'attached'});
  assert.equal(await items.count(),1);
  assert.deepEqual(errors,[]);
  await chat.close();
  console.log('Autonoma wallet isolation, delayed reply and reload verified');
} finally {
  await browser.close();
}
