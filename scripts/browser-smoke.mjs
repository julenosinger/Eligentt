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
          const agentCard = page.locator('#aut-circle-agent-card');
          await agentCard.getByText('Network unavailable', {exact:true}).waitFor({state:'visible',timeout:3500});
          assert.doesNotMatch(await agentCard.textContent(),/offline fixture|Online|Create My Wallet/);
          assert.equal(await page.evaluate(()=>CircleAgent.peekAddress()),null);
          assert.equal(await agentCard.locator('[data-circle=refresh]').count(),1);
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
    if (initial.modules !== 160) failures.push({width, modules:initial.modules});
    if (initial.modules === 160) {
      const before = scripts.length;
      const loaded = await page.evaluate(async () => {
        const files = window.__ELLIGENTT_BUNDLE.files;
        await window.ModuleLoader.loadList(files.map(name => name.slice(1)));
        return typeof window.AgentChatView?.reconcile==='function' && typeof window.AgentCctp?.quote==='function' && typeof window.AgentCctp?.receive==='function' &&
          typeof window.AgentCctp?.claimTerms==='function' && typeof window.AgentDocumentBatch?.review==='function' && typeof window.AgentDocumentView?.mount==='function' &&
          typeof window.AgentScheduleExecutor?.runDocumentBatch==='function' &&
          typeof window.AgentOrchestration?.respond==='function' && typeof window.AgentRouteReview?.prepare==='function' && typeof window.AgentIntelligence?.respond === 'function' && typeof window.AgentMemory?.select === 'function' && typeof window.AgentSync?.attach === 'function' &&
          ['/shared/agentChatView.js','/shared/agentDocumentBatch.js','/shared/agentDocumentView.js','/shared/agentMemory.js','/shared/agentSync.js','/shared/agentIntelligence.js','/shared/agentRouteReview.js','/shared/agentOrchestration.js'].every(file=>files.filter(f=>f===file).length===1) &&
          typeof window.AgentScheduleManagement?.respond === "function" &&
          files.filter(f=>f === "/shared/agentScheduleManagement.js").length === 1 &&
          files.indexOf("/shared/agentScheduleManagement.js") > files.indexOf("/shared/autonomaConversation.js") &&
          typeof window.AutonomaConversation?.respond === "function" && files.filter(f=>f === "/shared/autonomaConversation.js").length === 1 && typeof window.AgentFinance?.atomic === "function" && files.filter(f=>f === "/shared/agentFinance.js").length === 1 && files.every(name => window.ModuleLoader.isLoaded(name)) && new Set(files).size === files.length;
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
  // Exercise both surfaces with a cookie-only session. No network request
  // can reach a real service, including on an unexpected user action.
  const agent = await browser.newPage({serviceWorkers:'block',viewport:{width:390,height:900}});
  const writes = [];
  const userId='offline-account',walletId='offline-circle',address='0x'+'42'.repeat(20);
  let signedIn=false;
  agent.on('pageerror',e=>errors.push(e.name));
  await agent.routeWebSocket('**/*',ws=>ws.close());
  await agent.route('**/*',r=>{
    const request=r.request();
    const {pathname}=new URL(request.url());
    if (/^\/api\/(agent|auth)/.test(pathname) && request.method()!=='GET') writes.push(pathname);
    if (signedIn && pathname==='/api/agent/transactions') return r.fulfill({json:{
      ok:true,userId,walletId,walletAddress:address,chainId:5042,isPerUser:true,transactions:[
        {walletId,id:'one',txHash:'0x'+'1'.repeat(64),state:'COMPLETE',transactionType:'OUTBOUND',
          createDate:new Date(Date.now()-10000).toISOString(),blockchain:'ARC'}
      ]}});
    if (['/api/agent/status','/api/auth/session'].includes(pathname)) {
      if (!signedIn) return r.fulfill({status:401,json:{ok:false,error:'invalid_session'}});
      if (pathname==='/api/auth/session') return r.fulfill({json:{ok:true,bearerMatched:false,
        profile:{id:userId,email:'test@example.invalid',wallet:{address:null,type:'none'},auth:{createdAt:Date.now()}}}});
      return r.fulfill({json:{ok:true,userId,walletId,walletAddress:address,expiresAt:Date.now()+60000,
        isPerUser:true,needsProvision:false,signerConfigured:true,ready:true,chainId:5042,
        wallet:{id:walletId,address,blockchain:'ARC',state:'LIVE'},
        balances:[{token:{symbol:'cirBTC'},amount:'0.00000001'}]}});
    }
    return serveOffline(r,root);
  });
  await agent.goto('http://localhost/');
  await agent.evaluate(()=>{walletAddress='0x'+'ab'.repeat(20);showPage('autonoma');});
  const welcome=agent.locator('#aut-circle-agent-card');
  await welcome.locator('[data-circle=signin]').click({timeout:3500});
  assert(await agent.locator('#auth-modal').isVisible());
  assert.doesNotMatch(await welcome.innerText(),/invalid_session|Online|Create My Wallet/);
  signedIn=true;
  await agent.evaluate(()=>{authClose();return CircleAgent.refreshCard();});
  await welcome.locator('[data-circle=history]').waitFor({timeout:3500});
  assert((await welcome.innerText()).includes(address));
  await agent.evaluate(()=>showPage('aiwallet'));
  const mission=agent.locator('#aiw-circle-agent-card');
  await mission.locator('[data-circle=transfer]').waitFor({timeout:3500,state:'attached'});
  for (const card of [welcome,mission]) {
    const text=await card.textContent();
    assert(text.includes(address) && text.includes('0.00000001') && text.includes('Ready'));
    assert.equal(await card.locator('a').getAttribute('href'),'https://explorer.arc.io/address/'+address);
    for (const action of ['copy','deposit','withdraw','transfer','history','refresh'])
      assert.equal(await card.locator('[data-circle='+action+']').count(),1);
  }
  // The Circle API may omit amounts for a contract transfer. Read a matching
  // receipt through the real card and the same chain registry used by the app.
  await agent.evaluate(()=>{
    const from=CircleAgent.peekAddress(),to=CHAIN_REGISTRY[5042].tokens.USDC.address;
    const word=h=>'0x'+h.slice(2).padStart(64,'0');
    AgentWalletManager.getAgentProvider=()=>({
      async send(method){if(method!=='eth_chainId')throw Error(method);return '0x13b2';},
      async getTransactionReceipt(hash){
        const topics=['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',word(from),word('0x'+'ab'.repeat(20))];
        return {hash,status:1,from,to,blockNumber:12,logs:[
          {address:'0xfffffffffffffffffffffffffffffffffffffffe',index:0,transactionHash:hash,data:word('0x2386f26fc10000'),topics},
          {address:to,index:1,transactionHash:hash,data:word('0x2710'),topics}
        ]};
      }
    });
  });
  for(const card of [welcome,mission]){
    await card.locator('[data-circle=history]').evaluate(btn=>CircleAgent.action(btn));
    await agent.evaluate(()=>CircleAgent.refreshCard());
    assert.match(await card.locator('.caw-history').textContent(),/0\.01 USDC · Arc receipt/);
  }
  await agent.evaluate(()=>AIWallet.showTab('history'));
  await agent.getByRole('button',{name:'Circle transaction history'}).click({timeout:3500});
  const modal=agent.locator('#circle-agent-details');
  await modal.locator('.caw-history a').waitFor({timeout:3500});
  assert.match(await modal.innerText(),/0\.01 USDC · Arc receipt/);
  assert.equal(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await modal.locator('button[aria-label=Close]').click();
  signedIn=false;
  await agent.evaluate(()=>CircleAgent.refreshCard());
  await mission.locator('[data-circle=signin]').waitFor({state:'attached',timeout:3500});
  assert.equal(await agent.evaluate(()=>CircleAgent.peekAddress()),null);
  assert.equal(await agent.locator('[data-circle=transfer]').count(),0);
  assert.equal(await agent.locator('.caw-history a').count(),0);
  assert.equal(await agent.evaluate(()=>walletAddress),'0x'+'ab'.repeat(20));
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
  await agent.close();
  console.log('Circle sign-in, cookie recovery, personal wallet and expiry verified');
} finally {
  await browser.close();
}
