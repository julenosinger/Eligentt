// Run against the actual built UI. Every request stays inside the fixture.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { serveOffline } from '../offline-assets.mjs';

const started=Date.now();
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,args:['--disable-gpu']});
console.log('Chromium launch (ms)',Date.now()-started);
const errors=[],missing=[],writes=[],messages=[];
try {
  const page=await browser.newPage({viewport:{width:360,height:866},locale:'pt-BR',timezoneId:'America/Sao_Paulo',serviceWorkers:'block'});
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*',ws=>ws.close());
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(req.method()==='POST' && ['/api/invoice','/api/payment-links'].includes(u.pathname)){
      const data=req.postDataJSON();
      assert.ok(!('chatOwner' in data));
      return route.fulfill({json:{ok:true,link:{...data,id:data.id||'link-fixture',status:'Active'}}});
    }
    if(u.pathname==='/api/autonoma2/chat'){
      const body=req.postDataJSON();
      const text=body.messages.at(-1).content;
      messages.push(body);
      if(text==='Resposta tardia')await new Promise(resolve=>setTimeout(resolve,500));
      if(text==='Sessão de teste')return route.fulfill({status:401,json:{error:'invalid_session'}});
      const content=text==='Resposta tardia'?'STALE_FIXTURE':'Texto de demonstração. '.repeat(140);
      const data='data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n';
      return route.fulfill({contentType:'text/event-stream',body:data}).catch(e=>{
        if(text!=='Resposta tardia')throw e;
      });
    }
    if(req.method()!=='GET' && /^\/api\/(?:agent\/|agent-signer|auth\/|payments|gateway\/execute)/.test(u.pathname))writes.push(u.pathname);
    return serveOffline(route,undefined,missing);
  });
  await page.addInitScript(()=>localStorage.setItem('elligente_owner_mode','1'));
  await page.goto('http://localhost/');
  const firstLineFits=await page.evaluate(()=>{
    // Slow startup can run the first autosize while a different page is active.
    window.autGrowComposer();
    window.fixture={id:'A',submitted:0};
    walletAddress='0x'+'5'.repeat(40);
    AuthManager.isAuthenticated=()=>true;
    AuthManager.getProfile=()=>({id:fixture.id});
    AgentScheduleExecutor.stop();
    // The live draft now opens a read-only preflight, including balanceOf.
    const rpc={
      send:async m=>{if(m==='eth_chainId')return '0x13b2';throw Error('Unexpected RPC method');},
      getNetwork:async()=>({chainId:5042n}),
      call:async tx=>ethers.toBeHex(tx.data.startsWith('0x70a08231')?20000000n:1n,32),
      getBalance:async()=>20000000000000000000n,
      estimateGas:async()=>50000n,getFeeData:async()=>({maxFeePerGas:2000000000n})
    };
    getCachedProvider=()=>rpc;
    if(typeof RPCManager!=='undefined')RPCManager.getCurrentProvider=()=>rpc;
    AgentWalletManager.getAgentProvider=()=>rpc;
    CircleAgent.peekAddress=CircleAgent.getCachedAddress=()=>'0x'+'4'.repeat(40);
    CircleAgent.getStatus=async()=>({ok:true,isPerUser:true,ready:true,chainId:5042,walletAddress:CircleAgent.peekAddress()});
    RecipientRegistry.refresh=()=>{};
    RecipientRegistry.list=()=>[{name:'João',addr:'0x'+'1'.repeat(40),chainId:'Arc_Mainnet'}];
    AIWallet.submitIntent=()=>{fixture.submitted++;throw Error('Unexpected submission');};
    dispatchEvent(new Event('autonoma:identity'));
    showPage('autonoma');
    autonomaInit();
    autonomaNewChat();
    const input=document.getElementById('aut-input');
    const css=getComputedStyle(input);
    return input.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom) >= Math.floor(parseFloat(css.lineHeight)) - 2;
  });
  assert.ok(firstLineFits,'The first English prompt should fit before typing');
  assert.equal(await page.locator('#aut-welcome .aut-cap-chip').count(),7);
  // A Portuguese browser must not silently change Elligentt's English UI.
  const welcome=await page.locator('#aut-welcome').innerText();
  assert.match(welcome,/Hello! I'm Autonoma/);
  assert.match(welcome,/My Balance/);
  assert.match(welcome,/History/);
  assert.equal(await page.locator('#aut-input').getAttribute('placeholder'),'Ask the Agent…');
  assert.equal(await page.evaluate(()=>AutonomaConversation.language()),'en');
  const input=page.locator('#aut-input');
  async function say(text,match) {
    const count=await page.locator('#aut-messages .aut-msg.ai').count();
    await input.fill(text);
    await input.press('Enter');
    await page.waitForFunction(n=>!document.getElementById('aut-typing') &&
      document.querySelectorAll('#aut-messages .aut-msg.ai').length>n,count);
    assert.match(await page.locator('#aut-messages .aut-msg.ai').last().innerText(),match);
  }
  // Exercise the existing Charge serialization and privileged chat reads.
  await page.evaluate(async()=>{
    for(const type of ['link','invoice']){
      const result=await CapitalHubCharge.create({type,recipient:'0x'+'2'.repeat(40),amount:'1.25',label:'Fixture-A'});
      if(!result.ok || result.charge.chatOwner)throw Error('Invalid local charge scope');
    }
    const links=JSON.parse(localStorage.getItem('arcpay_links'));
    links.push({label:'other-owner',recipient:walletAddress,status:'Active'},
      {...links[0],label:'other-network',chain:'Arc Testnet'});
    localStorage.setItem('arcpay_links',JSON.stringify(links));
  });
  await say('Show pending charges',/Fixture-A/);
  const billing=await page.locator('#aut-messages .aut-msg.ai').last().innerText();
  assert.match(billing,/inv_/);
  assert.doesNotMatch(billing,/other-owner|other-network/);
  await page.evaluate(()=>{fixture.id='B';dispatchEvent(new Event('autonoma:identity'));autonomaNewChat();});
  await say('Show pending charges',/No matching records/);
  assert.doesNotMatch(await page.locator('#aut-messages').innerText(),/Fixture-A|inv_/);
  await page.evaluate(()=>{fixture.id='A';dispatchEvent(new Event('autonoma:identity'));autonomaNewChat();});
  await say('Quero enviar 10 USDC.',/Para quem/);
  await say('Para João.',/João/);
  assert.equal(await page.locator('.aut-hist-item .aut-rc-badge').count(),0);
  const controls=page.locator('#aut-messages button[onclick*="autReviewDraft"]');
  const old=await controls.first().elementHandle();
  assert.equal(await old.innerText(),'Authorize via AI Smart Wallet');
  await say('Altere para 15.',/15 USDC/);
  assert.equal(await old.innerText(),'Authorize via AI Smart Wallet');
  assert.equal(await old.evaluate(button=>button.isConnected),false);
  assert.equal(await controls.count(),1);
  assert.notEqual(await controls.first().getAttribute('onclick'),await old.getAttribute('onclick'));
  // A retained handler must still reject the stale revision.
  await old.evaluate(button=>button.click());
  assert.match(await page.locator('#aut-messages .aut-msg.ai').last().innerText(),/current draft/);
  await say('Amanhã às 10 horas.',/10:00/);
  assert.equal(messages.length,0);
  await page.evaluate(()=>autonomaNewChat());
  await say('Send 10 USDC to João.',/Draft/);
  await say('Make it 15.',/15 USDC/);
  await say('Schedule this payment for next Friday at 10.',/Draft · Schedule/);
  const grant=page.locator('#aut-messages > #aut-permissions');
  await grant.getByRole('button',{name:'Authorize Payment',exact:true}).waitFor();
  assert.match(await grant.innerText(),/Payment \+ Scheduled/);
  assert.match(await grant.innerText(),/15 USDC/);
  assert.ok((await grant.innerText()).includes('0x'+'1'.repeat(40)));
  assert.equal(await controls.count(),0);
  assert.equal(await page.locator('#aut-payment [data-action=confirm]').count(),0);
  assert.equal(await page.evaluate(()=>fixture.submitted),0);
  await page.evaluate(()=>autonomaNewChat());
  const savedAt=await page.evaluate(()=>Date.now());
  await page.clock.setFixedTime(savedAt);
  await say('Explique como funcionam as redes.',/demonstração/);
  const times=page.locator('#aut-messages .aut-msg .aut-msg-time');
  const original=await times.allTextContents();
  assert.equal(original.length,2);
  assert.match(original[0],/\d+:\d{2}/);
  await page.clock.setFixedTime(savedAt+3600000);
  await page.locator('.aut-hist-item.active').evaluate(el=>el.click());
  assert.deepEqual(await times.allTextContents(),original,'Reopening the chat must preserve message times');
  await page.clock.setFixedTime(savedAt+1000);
  await say('Sessão de teste',/Sign in again/);
  for(const height of [866,495]){
    await page.setViewportSize({width:360,height});
    await input.focus();
    const dims=await page.evaluate(()=>{
      const rect=document.querySelector('#aut-input').getBoundingClientRect();
      const chat=document.querySelector('#aut-messages');
      const nav=document.querySelector('#mobile-bottom-nav').getBoundingClientRect();
      const controls=[...document.querySelectorAll('#page-autonoma .aut-input-area button, #aut-input')].filter(el=>el.offsetWidth);
      const reachable=controls.every(el=>{
        const r=el.getBoundingClientRect();
        return r.bottom<=nav.top && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      return {reachable,inside:rect.top>0 && rect.bottom<=innerHeight+1,overflow:chat.scrollWidth-chat.clientWidth,
        scroll:chat.scrollHeight>chat.clientHeight,attach:!!document.querySelector('button[onclick*="aut-csv-input"]')};
    });
    assert.deepEqual(dims,{reachable:true,inside:true,overflow:0,scroll:true,attach:true});
  }
  const late=page.waitForRequest(r=>r.url().includes('/api/autonoma2/chat') && r.postData()?.includes('Resposta tardia'));
  await page.evaluate(()=>{autonomaSendQuick('Resposta tardia');autonomaSendQuick('Resposta tardia');});
  await late;
  await page.evaluate(()=>autonomaNewChat());
  await page.waitForTimeout(650);
  assert.equal(messages.length,3);
  assert(messages.every(m=>m.stream && !JSON.stringify(m).includes('João')));
  assert(!(await page.locator('#aut-messages').innerText()).includes('STALE_FIXTURE'));
  assert.equal(await page.evaluate(()=>fixture.submitted),0);
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(missing,[]);
  console.log('Autonoma mobile chat, scoped drafts, expiry and late responses verified');
} finally {
  await browser.close();
}
