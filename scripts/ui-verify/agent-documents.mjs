import {scheduleManagement} from "./agent-schedule-management.mjs";
import {workbook} from './document-workbook.mjs';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {serveOffline} from '../offline-assets.mjs';

const out=process.argv[2],root=path.resolve(process.argv[3]||'public');
if(out)fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
const errors=[],writes=[],missing=[];
const addresses=[1,2,3,6,7].map(n=>'0x'+String(n).repeat(40));
const csv=(amount='0.02')=>'address,amount,token,network,name\n'+addresses.map((a,i)=>a+','+amount+',USDC,Arc Mainnet,Recipient '+(i+1)).join('\n');
async function setup(width,context,withGrant=true){
  const page=context?await context.newPage():await browser.newPage({viewport:{width,height:940},timezoneId:'America/Sao_Paulo',serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*',ws=>ws.close());
  await page.route('**/*',r=>{
    const q=r.request();
    if(q.isNavigationRequest()&&q.url()==="http://localhost/autonoma")return r.fulfill({path:path.join(root,"index.html")});
    if(/\/api\/(agent-signer\/(authorize|broadcast)|agent\/provision|payments|gateway\/execute)/.test(q.url()))writes.push(q.method());
    return serveOffline(r,root,missing);
  });
  await page.addInitScript(()=>localStorage.setItem('elligente_owner_mode','1'));
  await at(page,base);
  // Boot on the route under test. The root may restore /send before
  // the deferred history update, which this isolated server does not serve.
  await page.goto('http://localhost/autonoma');
  await init(page,withGrant);
  return page;
}
async function init(page,withGrant=true){
  await page.evaluate(({addresses,withGrant})=>{
    if(window.SettingsStore)SettingsStore.getTimezone=()=>'America/Sao_Paulo';
    walletAddress='0x'+'5'.repeat(40);
    AuthManager.isAuthenticated=()=>true;
    AuthManager.getProfile=()=>({id:'fixture-A'});
    AgentScheduleExecutor.stop();
    CircleAgent.peekAddress=CircleAgent.getCachedAddress=()=>'0x'+'4'.repeat(40);
    CircleAgent.getStatus=async()=>({ok:true,ready:true,userId:'fixture-A',walletId:'synthetic',isPerUser:true,chainId:5042,
      walletAddress:CircleAgent.peekAddress()});
    CircleAgent.refreshCard=async()=>{};
    CircleAgent.getTransactions=async()=>({ok:true,transactions:[]});
    const rpc={getNetwork:async()=>({chainId:5042n}),send:async m=>{if(m==='eth_chainId')return '0x13b2';throw Error('No live RPC');},
      getBalance:async()=>10000000000000000000n,call:async tx=>ethers.toBeHex(tx.data.startsWith('0x70a08231')?10000000n:1n,32),
      estimateGas:async()=>50000n,getFeeData:async()=>({maxFeePerGas:2000000000n}),
      waitForTransaction:async h=>receipts[h],getTransactionReceipt:async h=>receipts[h]};
    getCachedProvider=()=>rpc;
    if(typeof RPCManager!=='undefined')RPCManager.getCurrentProvider=()=>rpc;
    AgentWalletManager.getAgentProvider=()=>rpc;
    const receipts={},ops={};
    window.sends=[];
    SecureSignerProvider.getSigner=async()=>({address:CircleAgent.peekAddress()});
    SecureSignerProvider.nextNonce=async()=>0;
    SecureSignerProvider.getOperationStatus=async key=>ops[key]||{ok:true,status:'unknown'};
    SecureSignerProvider.broadcast=async(_,p,t,opts)=>{
      if(!opts.checkPermission()||p!==rpc)throw Error('Permission or RPC');
      const i=sends.push({key:opts.executionId,to:opts.destination,amount:opts.circle.amount});
      const hash=ethers.id(opts.executionId),from=CircleAgent.peekAddress();
      receipts[hash]={status:1,hash,blockNumber:100+i,gasUsed:42000n,from,to:t.to,logs:[
        {address:t.to,topics:[ethers.id('Transfer(address,address,uint256)'),ethers.zeroPadValue(from,32),
          ethers.zeroPadValue(opts.destination,32)],data:ethers.toBeHex(BigInt(opts.circle.amount),32)}]};
      ops[opts.executionId]={ok:true,txHash:hash,status:'confirmed',circleOperationId:'synthetic-'+i};
      return hash;
    };
    dispatchEvent(new Event('autonoma:identity'));
    showPage('autonoma');autonomaInit();
    if(withGrant&&!AgentAuthorization.getActive().length)AgentAuthorization.configure({
      mode:'custom',allowedTokens:['USDC'],allowedOperations:['payment','scheduled','recurring'],
      allowedNetworks:['Arc Mainnet'],allowedRecipients:addresses,maxSpending:'8',expiresAt:Date.now()+86400000*20
    });
  },{addresses,withGrant});
  await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important}'});
}
async function upload(p,body=csv(),name='five.csv'){
  const choose=p.waitForEvent('filechooser');
  const all=p.locator('#aut-messages .aut-doc'),before=await all.count();
  await p.locator('button[onclick*="aut-csv-input"]').first().click();
  await (await choose).setFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(body)});
  await all.nth(before).waitFor({state:'attached'});
  return all.nth(before).locator('..');
}
const click=(el,k)=>el.locator('button[data-pay="'+k+'"]:visible').click();
const capture=async(p,label)=>{if(out)await p.screenshot({path:path.join(out,label+'.png')});};

const fields=(x,key)=>x.locator('[data-field="'+key+'"]');
async function talk(p,text,match){
  const x=p.locator('#aut-input'),answers=p.locator('#aut-messages .aut-msg.ai:not(#aut-typing)');
  const n=await answers.count();
  await x.fill(text);await x.press('Enter');
  await answers.nth(n).waitFor();
  assert.match(await answers.nth(n).innerText(),match);
}
const base=Date.parse('2026-12-18T12:53:00Z');
const at=(p,t)=>p.clock.setFixedTime(new Date(t));
const records=p=>p.evaluate(()=>ScheduleEngine.getAll());
async function ready(x){
  await x.locator('[data-pay="confirm"]:visible').waitFor().catch(async e=>{
    console.error((await x.innerText()).slice(-365));throw e;
  });
}
async function confirm(x){
  await ready(x);
  await click(x,'confirm');
  await x.locator('[data-pay="schedules"]:visible').waitFor().catch(async e=>{
    console.error((await x.innerText()).slice(-365));throw e;
  });
  assert.match((await x.innerText()).replace(/\s+/g,' '),/Payments scheduled\. Scheduled Complete Created 5 Failed 0 Skipped 0 For/);
}
async function fit(p,x){
  await x.scrollIntoViewIfNeeded();
  const info=await x.evaluate(el=>{
    const card=el.querySelector('.aut-rc:not([hidden])'),r=card.getBoundingClientRect();
    return [r.left>=-1,r.right<=innerWidth+1,card.scrollWidth<=card.clientWidth+1,document.body.scrollWidth<=innerWidth+1];
  });
  assert.deepEqual(info,[true,true,true,true]);
  assert.ok(await p.locator('#aut-input').isVisible());
}
async function check(p,width,theme){
  await p.evaluate(t=>{
    if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();
    autonomaNewChat();
  },theme);
  const x=await upload(p);
  const shot=async(n,el=x)=>{
    if(el===x)await fit(p,x);
    const stem=width+'-'+theme+'-'+n;
    await capture(p,stem);
    if(out)await el.screenshot({path:path.join(out,stem+'-card.png')});
  };
  const before=(await records(p)).length;
  assert.match(await x.innerText(),/Financial Document Analysis/i);
  assert.match(await x.innerText(),/0\.1 USDC/);
  assert.match(await x.innerText(),/5 payments/);
  assert.equal(await x.locator('tr').count(),5);
  assert.deepEqual(await x.locator('[data-pay]').allTextContents(),['Review batch in chat','Execute Now','Schedule','Recurring','Payroll']);
  await shot(1);
  for(const key of ['review','execute','recurring','payroll']){
    await click(x,key);
    if(key==='execute')await ready(x);
    await fit(p,x);
    if(key==='review')for(const a of addresses)assert.ok((await x.innerText()).includes(a));
    if(key==='execute')assert.match(await x.innerText(),/60 seconds after confirmation/);
    await capture(p,width+'-'+theme+'-'+key);
    await click(x,'back');await x.locator('[data-pay="review"]').waitFor();
  }
  await click(x,'schedule');
  assert.match(await x.innerText(),/When should I schedule these 5 payments\?/);
  assert.deepEqual(await x.locator('.aut-doc [data-pay]').allTextContents(),['Execute Now','In 30 minutes','In 1 hour','In 1 day','Custom date and time','Back']);
  await shot(2);
  await click(x,'back');await click(x,'schedule');
  await click(x,'m30');await ready(x);
  assert.match(await x.innerText(),/Confirm the one-time schedule:/);
  assert.match(await x.innerText(),/12\/18\/2026 10:23/);
  assert.match(await x.locator('details').textContent(),/0\.10065 USDC/);
  await shot(3);
  await click(x,'back');await click(x,'m30');
  assert.equal((await records(p)).length,before);
  await confirm(x);
  await shot(4);
  await click(x,'schedules');
  await p.locator('#page-schedule.active').waitFor();
  const rows=p.locator('#sch-tbody tr').filter({hasText:'Doc Payment to'});
  assert.equal(await rows.count(),before+5);
  const current=(await records(p)).slice(0,5);
  assert.equal(new Set(current.map(s=>s.intentId)).size,5);
  assert.deepEqual(current.map(s=>s.address).sort(),addresses);
  for(const r of current){
    assert.ok(!r.batch&&r.documentPayment&&r.type==='payment'&&r.freq==='once'&&r.execCount===0&&r.token==='USDC'&&
      r.amount==='0.02'&&r.network==='Arc_Mainnet'&&r.recipients.length===1&&r.address===r.recipients[0].addr);
    assert.equal(Date.parse(r.nextRun),base+1800000);
  }
  assert.match(await rows.first().innerText(),/13:23 UTC/);
  assert.equal(await p.evaluate(()=>sends.length),0);
  await shot(5,p.locator('#sch-tbody'));
  console.log(width,theme,'5/0/0',current.map(x=>x.id.slice(-8)).join(','),'0.02 USDC each · 10:23 local = 13:23 UTC · 0 sends');
  await p.evaluate(()=>showPage('autonoma'));
}
async function timing(source){
  const p=await setup(1280);
  const x=await upload(p);
  if(source==='now')await click(x,'schedule');
  await click(x,source);await ready(x);
  assert.match(await x.innerText(),/60 seconds after confirmation/);
  const confirmed=base+73123,due=confirmed+60000;
  await at(p,confirmed);
  await x.locator('[data-pay="confirm"]:visible').dblclick();
  await x.locator('[data-pay="schedules"]:visible').waitFor();
  const saved=await records(p);
  assert.equal(saved.length,5);
  for(const s of saved)assert.equal(Date.parse(s.nextRun),due);
  assert.equal(await p.evaluate(()=>sends.length),0);
  await capture(p,source+'-scheduled');
  await click(x,'schedules');
  await p.evaluate(()=>showPage('queue'));
  await p.locator('#queue-tbody [data-doc-payment]').nth(4).waitFor();
  assert.equal(await p.locator('#queue-tbody [data-doc-payment]').count(),5);
  await capture(p,source+'-queue');
  await p.locator('#queue-tbody [data-doc-payment] button').first().click();
  await p.locator('#page-schedule.active').waitFor();
  await at(p,due-1);
  assert.equal(await p.evaluate(async()=>(await AgentScheduleExecutor.tickNow()).processed),0);
  assert.equal(await p.evaluate(()=>sends.length),0);
  await at(p,due);
  const tick=await p.evaluate(()=>AgentScheduleExecutor.tickNow());
  assert.equal(tick.executed,5,JSON.stringify(tick));
  await p.evaluate(()=>AgentScheduleExecutor.tickNow());
  const sends=await p.evaluate(()=>window.sends);
  assert.deepEqual(sends.map(r=>r.to).sort(),addresses);
  assert.ok(sends.every(r=>r.amount==='20000'));
  assert.equal(new Set(sends.map(r=>r.key)).size,5);
  assert.equal(await p.evaluate(()=>AIWallet.getHistory().filter(x=>x.kind==='execution').length),5);
  const finished=await records(p);
  assert.ok(finished.every(r=>r.status==='Completed'&&r.execCount===1&&r.executionHistory.length===1&&r.executionHistory[0].txHash));
  assert.equal(new Set(finished.map(s=>s.documentPayment.items[0].receipt.block)).size,5);
  await p.evaluate(()=>renderSchedules());
  await capture(p,source+'-receipts');
  if(out)fs.writeFileSync(path.join(out,source+'-synthetic.json'),JSON.stringify({confirmed,due,sends,rows:finished.map(s=>
    ({id:s.id,amount:s.amount,address:s.address,token:s.token,network:s.network,status:s.status,history:s.executionHistory}))},null,2));
  await p.evaluate(()=>showPage('autonoma'));
  await talk(p,'Quantas pessoas já receberam?',/5\/5/);
  await talk(p,'Show receipts',/Check the records/);
  await p.waitForTimeout(220);
  await p.reload();await init(p);
  await p.locator('#aut-messages [data-pay="schedules"]').waitFor();
  assert.equal((await records(p)).length,5);
  assert.equal(await p.evaluate(()=>sends.length),0);
  const repeat=await upload(p);
  await click(repeat,'execute');await ready(repeat);
  assert.equal((await records(p)).length,5);
  await click(repeat,'back');
  console.log(source,'confirm',new Date(confirmed).toISOString(),'due',new Date(due).toISOString(),'5 unique verified synthetic receipts, 0 early sends, 0 replay');
  await p.close();
}
async function exercises(){
  const p=await setup(1440);
  const first=await upload(p),second=await upload(p,csv('0.03'));
  await click(first,'review');
  assert.match(await second.innerText(),/0\.15 USDC/);
  await click(first,'edit');await click(first,'add');
  assert.equal(await first.locator('[data-line]').count(),6);
  await click(first.locator('[data-line="5"]'),'remove');
  await fields(first,'amount').first().fill('0.04');
  await fields(first,'addr').first().fill(addresses[1]);
  await fields(first,'selected').last().uncheck();
  await click(first,'apply');
  assert.match(await first.innerText(),/Repeated address/);
  await click(first,'execute');await ready(first);
  assert.match(await first.locator('details').textContent(),/0\.10052 USDC/);
  await click(first,'back');await click(first,'back');
  assert.equal(await first.locator('.aut-doc tr').count(),4);
  assert.equal(await first.locator('tr').count(),9); // five original rows and four edited payments
  assert.equal(await first.locator('.aut-rc').first().isVisible(),true);
  assert.equal(await first.locator('.aut-document-actions').count(),1);
  assert.match(await first.innerText(),/4 payments/);
  await click(first,'review');await click(first,'discard');await click(first,'back');
  await talk(p,'Não execute, apenas me mostre o total.',/0\.10 USDC/);
  await talk(p,'Schedule these payments for tomorrow at 9 AM.',/Review the date/);
  assert.equal(await fields(first,'time').inputValue(),'09:00');
  await talk(p,'Agende para amanhã às 14 horas.',/Revise a data/);
  assert.equal(await fields(first,'time').inputValue(),'14:00');
  await click(first,'calculate');await ready(first);
  await click(first,'back');
  assert.equal(await fields(first,'time').inputValue(),'14:00');
  await click(first,'calculate');await confirm(first);
  const earlier=await records(p);
  assert.ok(earlier.every(s=>s.nextRun==='2026-12-19T17:00:00.000Z'&&s.amount==='0.02'));
  await click(second,'schedule');await click(second,'custom');await click(second,'back');
  await click(second,'custom');
  await fields(second,'date').fill('2026-12-19');await fields(second,'time').fill('10:23');
  await fields(second,'zone').fill('Europe/London');
  await click(second,'calculate');await ready(second);await capture(p,'custom-zone');
  await confirm(second);
  assert.deepEqual((await records(p)).slice(5),earlier);
  assert.ok((await records(p)).slice(0,5).every(r=>r.amount==='0.03'&&r.nextRun==='2026-12-19T10:23:00.000Z'));
  await click(second,'schedules');
  const id=earlier[0].id;
  await p.evaluate(id=>schedulePause(id),id);
  assert.equal((await records(p)).find(r=>r.id===id).status,'Paused');
  await p.evaluate(id=>schedulePause(id),id);
  assert.equal((await records(p)).find(r=>r.id===id).status,'Active');
  const prior=await records(p);
  await p.locator('button[onclick="scheduleCreateNew()"]:visible').first().click();
  await p.locator('#sch-name').fill('Manual fixture');
  await p.locator('#sch-address').fill(addresses[2]);
  await p.locator('#sch-amount').fill('0.012');
  await p.locator('button[onclick="scheduleSubmit()"]').click();
  await p.evaluate(()=>ScheduleEngine.reload());
  const after=await records(p);
  assert.equal(after.length,11);
  assert.equal(after[0].name,'Manual fixture');
  assert.deepEqual(after.slice(1),prior);
  await capture(p,'manual');
  await p.evaluate(()=>showPage('autonoma'));
  for(const mode of ['recurring','payroll']){
    await p.evaluate(()=>autonomaNewChat());
    const x=await upload(p);
    await click(x,mode);
    await fields(x,'date').fill('2026-12-20');await fields(x,'time').fill('14:15');
    if(mode==='recurring'){
      await fields(x,'freq').selectOption('biweekly');await fields(x,'max').fill('3');
      await fields(x,'end').fill('2027-01-19');
    }else{
      await fields(x,'period').fill('2026-12');await fields(x,'reference').fill('Review');
    }
    await capture(p,mode+'-before');
    await click(x,'calculate');await ready(x);
    assert.match(await x.locator('details').textContent(),mode==='recurring'?/0\.30195 USDC/:/Review · 2026-12/);
    await capture(p,mode+'-summary');
    await confirm(x);
    const rows=(await records(p)).slice(0,5);
    assert.ok(rows.every(s=>s.documentPayment.terms.mode===mode&&s.nextRun==='2026-12-20T17:15:00.000Z'&&
      s.freq===(mode==='recurring'?'biweekly':'once')&&s.maxEx===(mode==='recurring'?3:1)));
  }
  assert.deepEqual((await records(p)).slice(-11),after);
  assert.equal(await p.evaluate(()=>sends.length),0);
  await p.evaluate(()=>autonomaNewChat());
  const xc=await upload(p,csv().replace('Arc Mainnet','Base'));
  await click(xc,'crosschain');assert.match(await xc.innerText(),/Destination networks/);await click(xc,'back');
  const multi=await upload(p,csv().replace('USDC','EURC'));
  await click(multi,'swap_pay');assert.match(await multi.innerText(),/No conversion/);
  await click(multi,'legacy');await p.locator('#page-swap.active').waitFor();
  console.log('Verified edit, PT/EN, custom time, manual creation, 2 documents, preserving prior rows, recurring, payroll, crosschain and swap');
  await p.close();
}

async function lifecycle(){
  const p=await setup(768);
  await p.evaluate(()=>autonomaNewChat());
  const excel=await upload(p,workbook('<v>0.02</v>'),'one.xlsx');
  await click(excel,'review');
  await click(excel,'execute');await ready(excel);
  assert.ok((await excel.locator('details').textContent()).includes('0.02013 USDC'));await click(excel,'back');
  await click(excel,'discard');
  const json=await upload(p,JSON.stringify([{address:addresses[1],token:'USDC',amount:'0.04',chain:'Arc_Mainnet'}]),'one.json');
  await click(json,'review');await click(json,'execute');await ready(json);
  assert.ok((await json.locator('details').textContent()).includes('0.04013 USDC'));await click(json,'back');
  await click(json,'discard');
  const review=await upload(p);
  await click(review,'schedule');await click(review,'h1');await confirm(review);
  assert.ok((await records(p)).every(s=>Date.parse(s.nextRun)===base+3600000));
  await capture(p,'before-close');
  assert.equal(await p.evaluate(()=>sends.length),0);
  const due=await p.evaluate(()=>Date.parse(ScheduleEngine.getAll()[0].nextRun));
  const state=await p.context().storageState();
  await p.context().close();
  // Resume only the isolated localhost origin. No financial identity or session is exported.
  const context=await browser.newContext({storageState:state,viewport:{width:1280,height:850},serviceWorkers:'block'});
  const tab=await setup(1280,context),other=await setup(1280,context);
  try{
    for(const page of [tab,other]){
      await page.clock.setFixedTime(new Date(due+1000));
      assert.equal(await page.evaluate(()=>sends.length),0);
    }
    await tab.bringToFront();
    await Promise.all([tab,other].map(page=>page.evaluate(()=>AgentScheduleExecutor.start())));
    await tab.waitForFunction(()=>ScheduleEngine.getAll().filter(s=>s.status==='Completed').length===5);
    await other.waitForFunction(()=>ScheduleEngine.getAll().filter(s=>s.status==='Completed').length===5);
    const keys=(await Promise.all([tab,other].map(page=>page.evaluate(()=>sends.map(x=>x.key))))).flat();
    assert.equal(keys.length,5);assert.equal(new Set(keys).size,5);
    await capture(tab,'after-restart');
    await tab.evaluate(()=>{
      AuthManager.getProfile=()=>({id:'fixture-B'});
      walletAddress='0x'+'8'.repeat(40);
      dispatchEvent(new Event('autonoma:identity'));
    });
    await tab.waitForFunction(()=>!document.querySelector('#aut-messages .aut-doc'));
    assert.equal(await tab.evaluate(()=>ScheduleEngine.getAll().length),0);
    assert.equal(await tab.evaluate(()=>ExecutionQueue.getQueue().filter(x=>x.batch||x.documentPayment).length),0);
    console.log('Verified XLSX and JSON file chooser, closed context, restored storage, two tabs, 5 unique mock transfers, user switch');
  }finally{await context.close();}
}

async function compatibility(){
  const p=await setup(1024);
  // Seed one historical F.2 record. Only this fixture calls the former grouped API.
  await p.evaluate(async recipients=>{
    const b=AgentDocumentBatch;
    const draft={mode:'schedule',scope:AgentFinance.scope(),zone:'America/Sao_Paulo',
      documentId:'old-document',chatId:'previous-chat',wall:'2026-12-20T15:30',freq:'once',
      rows:recipients.map(addr=>({addr,token:'USDC',amount:'0.02'}))};
    const old=await b.commit(draft,await b.review(draft),()=>true);
    autOpenDocumentBatch(old.id);
  },addresses);
  const old=p.locator('#aut-messages .aut-doc').last();
  await old.getByText('SEQUENTIAL PAYMENT BATCH').waitFor();
  await click(old,'schedules');
  await p.locator('#sch-tbody [data-doc-open]').click();
  await click(old,'pause');await click(old,'resume');
  await click(old,'queue');
  await p.locator('#queue-tbody [data-sequential] summary').click();
  assert.equal(await p.locator('#queue-tbody [data-sequential] li').count(),5);
  await p.locator('#queue-tbody [data-doc-open]').click();
  await click(old,'cancel');await click(old,'yesCancel');
  assert.match(await old.innerText(),/Cancelled remaining/);
  const original=await records(p);
  await talk(p,'pague 0,02 USDC para '+addresses[1],/Rascunho · Pagamento/);
  await p.locator('#aut-payment [data-action="confirm"]').waitFor();
  assert.equal(await p.getByRole('button',{name:'Authorize via AI Smart Wallet'}).count(),0);
  assert.equal(await p.evaluate(()=>sends.length),0);
  assert.deepEqual(await records(p),original);
  await p.evaluate(()=>autonomaNewChat());
  const x=await upload(p);
  await click(x,'schedule');await click(x,'m30');await ready(x);
  await at(p,base+1800000);
  await click(x,'confirm');
  await x.getByText(/Time or permission expired/).waitFor();
  assert.deepEqual(await records(p),original);
  await click(x,'d1');await confirm(x);
  const list=await records(p);
  assert.equal(list.length,6);
  assert.deepEqual(list.slice(-1),original);
  assert.ok(list.slice(0,5).every(s=>Date.parse(s.nextRun)===base+1800000+86400000));
  assert.equal(await p.evaluate(()=>sends.length),0);
  console.log('Historical F.2 Schedule and Queue controls, pause, resume and cancel, expired time, one-day retry, previous record unchanged');
  await p.close();
}

async function permissionFlow(p,width,theme){
  const label=width+'-'+theme+'-permission-';
  await p.evaluate(t=>{
    if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();
    autonomaNewChat();
  },theme);
  const x=await upload(p);
  await click(x,'schedule');await click(x,'m30');
  await click(x,'permissions');
  const panel=p.locator('#aut-messages > #aut-permissions');
  const scroll=async()=>{
    await p.waitForFunction(()=>{
      const panel=document.getElementById('aut-permissions'),chat=document.getElementById('aut-messages');
      return panel.offsetHeight&&panel.getBoundingClientRect().top>=chat.getBoundingClientRect().top-1&&
        panel.getBoundingClientRect().top<chat.getBoundingClientRect().bottom-30;
    });
    await p.waitForTimeout(380);
    const box=await panel.evaluate(el=>{
      const s=el.parentElement,b=el.getBoundingClientRect(),above=el.previousElementSibling;
      return [document.querySelectorAll('#aut-permissions').length,!!above?.querySelector('.aut-doc'),
        getComputedStyle(el).position,document.documentElement.scrollWidth-innerWidth,el.scrollWidth-el.clientWidth,
        Math.round(above.getBoundingClientRect().bottom)<=Math.round(b.top),
        Math.round(s.getBoundingClientRect().bottom)<=Math.round(document.querySelector('#aut-input').getBoundingClientRect().top),
        b.top>=s.getBoundingClientRect().top-1&&b.top<s.getBoundingClientRect().bottom];
    });
    assert.deepEqual(box,[1,true,'static',0,0,true,true,true]);
  };
  const create=panel.locator('[data-action=new]');
  await create.waitFor();await scroll();await capture(p,label+'list');
  await create.click();
  await scroll();await capture(p,label+'form');
  const values=await panel.evaluate(e=>{
    const value=k=>e.querySelector('[name="'+k+'"]').value;
    const checked=k=>Array.from(e.querySelectorAll('[name="'+k+'"]:checked'),v=>v.value);
    return [value('mode'),value('maxUses'),value('maxPerTx'),value('maxSpending'),value('networks'),
      value('recipients'),checked('Tokens'),checked('Operations'),e.querySelector('[value=scheduled]').offsetWidth>0];
  });
  assert.deepEqual(values,['automation','5','0.02','0.1','Arc Mainnet',addresses.join(', '),['USDC'],['payment','scheduled'],true]);
  const submit=panel.locator('button[type=submit]');
  await submit.scrollIntoViewIfNeeded();
  assert.ok(await submit.evaluate(e=>{
    const b=e.getBoundingClientRect(),s=document.getElementById('aut-messages').getBoundingClientRect();
    return b.top>=s.top-1&&b.bottom<=s.bottom+1&&document.elementFromPoint(b.x+6,b.y+6)===e;
  }));
  await capture(p,label+'save');
  assert.equal(await panel.locator('button[type=submit]').count(),1);
  await submit.click();
  await ready(x);
  await p.waitForTimeout(370);
  assert.match(await x.innerText(),/Permission saved\./);
  assert.match(await x.innerText(),/12\/18\/2026 10:23/);
  assert.equal(await panel.count(),0);
  assert.deepEqual(await p.evaluate(()=>[AgentAuthorization.getActive().length,ScheduleEngine.getAll().length,
    sends.length,AgentAuthorization.getActive()[0].useCount]),[1,0,0,0]);
  await capture(p,label+'resumed');
  await confirm(x);await capture(p,label+'created');
  await click(x,'schedules');
  const rows=await records(p);
  assert.equal(rows.length,5);assert.equal(new Set(rows.map(s=>s.id)).size,5);
  assert.equal(new Set(rows.map(s=>s.authId)).size,1);
  assert.deepEqual(rows.map(s=>s.address).sort(),addresses);
  assert.ok(rows.every(s=>s.documentPayment?.terms.documentProof&&s.amount==='0.02'&&s.token==='USDC'&&
    s.type==='payment'&&s.freq==='once'&&s.network==='Arc_Mainnet'&&Date.parse(s.nextRun)===base+1800000));
  assert.deepEqual(await p.evaluate(()=>[sends.length,AgentAuthorization.getActive()[0].useCount]),[0,0]);
  await capture(p,label+'schedule');
  console.log(JSON.stringify({width,theme,inline:true,afterPermission:{created:0,sends:0},created:rows.length,
    grantCount:new Set(rows.map(s=>s.authId)).size,lines:rows.map(s=>s.id.slice(-8)),principal:'0.1',due:rows[0].nextRun}));
}


async function permissionBoundaries(){
  const panel=p=>p.locator('#aut-messages > #aut-permissions');
  const open=async(p,x)=>{
    await click(x,'permissions');
    await panel(p).locator('[data-action=new]').click();
    return panel(p);
  };
  const save=async q=>q.locator('button[type=submit]').click();
  const blank=()=>setup(390,undefined,false);
  {
    const context=await browser.newContext({viewport:{width:1280,height:940},timezoneId:'America/Sao_Paulo',serviceWorkers:'block'});
    try{
      const a=await setup(1280,context,false),x=await upload(a);
      await click(x,'schedule');await click(x,'m30');
      const panelA=await open(a,x);
      const b=await setup(1280,context,false);
      const history=b.locator('.aut-hist-item').filter({hasText:'Financial document'}).first();
      await history.click();
      const y=b.locator('#aut-messages .aut-doc').first().locator('..');
      const panelB=await open(b,y);
      await Promise.all([save(panelA),save(panelB)]);
      const pages=[a,b];
      const winner=await Promise.race(pages.map(async p=>{
        await p.locator('.aut-doc [data-pay=confirm]').waitFor();
        return p;
      }));
      const loser=winner===a?b:a;
      await panel(loser).getByText(/already saved|exists/).waitFor();
      await panel(loser).locator('[data-action=close]').click();
      await ready(x);await ready(y);
      for(const page of pages){
        assert.equal(await page.evaluate(()=>AgentAuthorization.getAll().length),1);
        assert.equal((await records(page)).length,0);
      }
      assert.equal(new URL(b.url()).pathname,'/autonoma');
      assert.ok(await b.locator('#page-autonoma.active').isVisible());
      assert.equal((await b.reload()).status(),200);
      await init(b,false);
      await history.click();await ready(y);
      assert.match(await y.innerText(),/12\/18\/2026 10:23/);
      await capture(b,'after-scoped-refresh');
      await Promise.all([click(x,'confirm'),click(y,'confirm')]);
      for(const card of [x,y])await card.locator('[data-pay=schedules]').waitFor();
      for(const page of pages){
        const rows=await page.evaluate(()=>{ScheduleEngine.reload();return ScheduleEngine.getAll();});
        assert.equal(rows.length,5);assert.equal(new Set(rows.map(r=>r.authId)).size,1);
        assert.equal(await page.evaluate(()=>sends.length),0);
      }
      console.log('Two tabs, competing scope saves, reload with live revalidation, concurrent confirmations · one permission, five records');
    }finally{await context.close();}
  }
  for(const scenario of ['session','wallet','chat','delayed']){
    const p=await blank(),x=await upload(p);
    await click(x,'execute');
    const q=await open(p,x);
    if(scenario==='chat'){
      await q.locator('[name=dailyLimit]').fill('0.100001');
      await talk(p,'Não execute, apenas me mostre o total.',/0\.10 USDC/);
      assert.equal(await q.locator('[name=dailyLimit]').inputValue(),'0.100001');
      await save(q);await ready(x);
      assert.equal(await p.evaluate(()=>AgentAuthorization.getActive().length),1);
    }else{
      await p.evaluate(()=>{
        const status=CircleAgent.getStatus;
        CircleAgent.getStatus=()=>new Promise(resolve=>{window.releaseReview=()=>resolve(status());});
      });
      await save(q);await p.waitForFunction(()=>!!window.releaseReview);
      if(scenario==='session'){
        await p.evaluate(()=>{AuthManager.isAuthenticated=()=>false;releaseReview();});
        await q.getByText(/Session expired/).waitFor();
      }else if(scenario==='wallet'){
        await p.evaluate(()=>{CircleAgent.peekAddress=()=>'0x'+'9'.repeat(40);dispatchEvent(new Event('agent:identity'));releaseReview();});
      }else{
        await p.evaluate(()=>autonomaNewChat());
        await p.evaluate(()=>releaseReview());
      }
      if(scenario!=='session')await q.waitFor({state:'detached'});
      assert.equal(await p.evaluate(()=>AgentAuthorization.getAll().length),0);
    }
    assert.equal((await records(p)).length,0);
    assert.equal(await p.evaluate(()=>sends.length),0);
    console.log('Context verified',scenario);
    await p.close();
  }

  {
    const p=await blank(),x=await upload(p);
    await click(x,'execute');
    const q=await open(p,x);
    await at(p,base+91000);await save(q);await ready(x);
    await at(p,base+201000);
    const due=base+261000;
    assert.equal((await records(p)).length,0);
    await confirm(x);
    assert.ok((await records(p)).every(r=>Date.parse(r.nextRun)===due));
    await at(p,due-1);
    assert.equal(await p.evaluate(async()=>(await AgentScheduleExecutor.tickNow()).processed),0);
    await at(p,due);
    const tick=await p.evaluate(()=>AgentScheduleExecutor.tickNow());
    assert.equal(tick.executed,5,JSON.stringify(tick));
    await p.evaluate(()=>AgentScheduleExecutor.tickNow());
    const counters=await p.evaluate(()=>{
      const a=AgentAuthorization.getAll()[0];
      return [sends.length,new Set(sends.map(s=>s.to)).size,a.usedSpending,a.useCount,Object.keys(a.holds||{}).length];
    });
    assert.deepEqual(counters,[5,5,'0.1',5,0]);
    console.log('Scoped Execute Now · 91s in form + 110s on summary + 60s from confirmation',counters);
    await capture(p,'scoped-execute');
    await p.close();
  }
  {
    const p=await blank(),x=await upload(p);
    await click(x,'schedule');await click(x,'m30');
    const q=await open(p,x);
    await q.locator('[data-action=back]').click();
    await q.waitFor({state:'detached'});
    await click(x,'permissions');await q.locator('[data-action=close]').click();
    await q.waitFor({state:'detached'});
    assert.deepEqual(await p.evaluate(()=>[AgentAuthorization.getAll().length,sends.length,ScheduleEngine.getAll().length]),[0,0,0]);
    await open(p,x);
    await q.locator('[name=maxUses]').fill('4');
    await p.evaluate(()=>{dispatchEvent(new Event('agent:permissions'));dispatchEvent(new Event('autonoma:identity'));});
    assert.equal(await q.locator('[name=maxUses]').inputValue(),'4');
    await save(q);
    await x.getByText(/Insufficient transaction allowance/).last().waitFor();
    assert.equal(await x.locator('[data-pay=confirm]').count(),0);
    assert.equal(await p.evaluate(()=>AgentAuthorization.getActive()[0].maxUses),4);
    await capture(p,'four-of-five');
    await click(x,'permissions');await q.locator('[data-action=edit0]').click();
    await q.locator('[name=maxUses]').fill('5');
    await at(p,base+1800001);await save(q);
    await x.getByText(/scheduled time has passed/).waitFor();
    await click(x,'h1');await ready(x);
    assert.deepEqual(await p.evaluate(()=>[AgentAuthorization.getAll().length,sends.length,ScheduleEngine.getAll().length]),[1,0,0]);
    await capture(p,'time-reselected');
    console.log('Close, Cancel, identity refresh, four of five, explicit limit edit, expired time reselected without regrant');
    await p.close();
  }
  {
    const p=await blank(),x=await upload(p);
    await click(x,'execute');
    const q=await open(p,x);
    const y=await upload(p,csv('0.03'),'other.csv');
    await q.waitFor({state:'detached'});
    await click(y,'execute');await open(p,y);
    assert.equal(await q.locator('[name=maxSpending]').inputValue(),'0.15');
    await save(q);await ready(y);
    assert.equal(await x.locator('[data-pay=confirm]').count(),0);
    await click(x,'permissions');await q.locator('[data-action=new]').click();
    assert.equal(await q.locator('[name=maxSpending]').inputValue(),'0.1');
    await p.evaluate(()=>autonomaNewChat());
    assert.equal(await q.count(),0);
    assert.deepEqual(await p.evaluate(()=>[AgentAuthorization.getAll().length,sends.length,ScheduleEngine.getAll().length]),[1,0,0]);
    console.log('Bound to source · no crossover between files or chats');
    await p.close();
  }
  for(const mode of ['recurring','payroll']){
    const p=await blank(),x=await upload(p),repeat=mode==='recurring';
    await click(x,mode);
    await fields(x,'date').fill('2026-12-20');await fields(x,'time').fill('14:15');
    if(repeat)await fields(x,'max').fill('3');
    else{await fields(x,'period').fill('2026-12');await fields(x,'reference').fill('Review');}
    await click(x,'calculate');
    const q=await open(p,x);
    assert.equal(await q.locator('[value=recurring]').isChecked(),repeat);
    assert.equal(await q.locator('[name=maxUses]').inputValue(),repeat?'15':'5');
    assert.equal(await q.locator('[name=maxSpending]').inputValue(),repeat?'0.3':'0.1');
    await save(q);await ready(x);await capture(p,'scoped-'+mode);
    await confirm(x);
    const rows=await records(p);
    assert.equal(rows.length,5);
    assert.ok(rows.every(r=>r.documentPayment.terms.mode===mode&&r.maxEx===(repeat?3:1)));
    assert.equal(await p.evaluate(()=>sends.length),0);
    console.log(mode,'scoped',rows.length,rows[0].maxEx);
    await p.close();
  }
}

// Use the same isolated Circle/RPC fixture as documents. Commands enter via
// the chat input. Only the synthetic signer above can return a receipt.
async function singleSend(){
  const literal='0x01dE545e8Fea5EcAAb78eC2C09E6D98117f7687d';
  const command=(value='0,02',to=literal)=>'send '+value+' usdc to '+to;
  const draft=async(p,text,to,authorized=false)=>{
    await talk(p,text,/Draft · Payment|Rascunho · Pagamento/);
    const reply=p.locator('#aut-messages .aut-msg.ai:not(#aut-typing)').last();
    const body=await reply.innerText();
    assert.ok(body.includes('Circle Agent Wallet · Arc Mainnet')&&body.includes('0.02 USDC')&&body.includes(to),body);
    assert.doesNotMatch(body,/batch|multisend|scheduled?|add recipient|edit payments|choose.*wallet|platform fee/i);
    assert.equal(await reply.locator('.aut-route,[data-pay]').count(),0);
    const button=reply.getByRole('button',{name:'Authorize via AI Smart Wallet',exact:true});
    if(authorized){
      await p.locator('#aut-messages #aut-payment [data-action=confirm]').waitFor();
      assert.equal(await button.count(),0,'no redundant authorization request');
      assert.equal(await p.locator('#aut-messages #aut-permissions').count(),0);
      return;
    }
    await button.waitFor();
    return button;
  };
  const idle=async p=>assert.deepEqual(await p.evaluate(()=>[sends.length,AIWallet.getIntents().length]),[0,0]);
  const p=await setup(1440,null,false);
  try{
    for(const value of ['0,02','0.02']){
      const start=await draft(p,command(value),literal);
      const single=await start.evaluate(el=>{
        const r=el.closest('.aut-msg-body'),css=getComputedStyle(r),draft=r.querySelector('.aut-intro');
        return [draft.clientWidth,r.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)];
      });
      assert.ok(single[0]>=0.98*single[1]&&single[0]<=single[1]+1);
      await capture(p,'single-'+(value.includes(',')?'comma':'dot'));
      await start.click();
      const panel=p.locator('#aut-messages .aut-msg.ai + #aut-payment');
      await panel.locator('[data-action="permissions"]').waitFor();
      const review=await panel.innerText();
      assert.ok(review.includes(literal)&&review.includes('5042 / Immediate')&&review.includes('Direct transfer · network only'));
      assert.equal(await panel.locator('[data-action="confirm"]').count(),0);
      await panel.locator('[data-action="close"]').click();
      await talk(p,'Cancel',/Draft discarded/);
      assert.equal(await p.locator('#aut-messages [onclick^="autReviewDraft"]').count(),0);
      await idle(p);
    }
    assert.equal((await records(p)).length,0);

    // Cancellation must leave a five-row CSV schedulable in this chat.
    await p.evaluate(addresses=>AgentAuthorization.configure({
      mode:'custom',allowedTokens:['USDC'],allowedOperations:['scheduled','payment'],allowedNetworks:['Arc Mainnet'],
      allowedRecipients:addresses,maxSpending:'0.1',expiresAt:Date.now()+86400000
    }),addresses);
    const file=await upload(p);
    await click(file,'execute');await ready(file);
    assert.match(await file.innerText(),/60 seconds after confirmation/);
    const confirmed=await p.evaluate(()=>Date.now());
    await confirm(file);
    const rows=await records(p);
    assert.equal(rows.length,5);
    assert.ok(rows.every(r=>Date.parse(r.nextRun)===confirmed+60000));
    await draft(p,command(),literal);
    assert.equal(await file.locator('[data-pay="schedules"]:visible').count(),1);
    assert.equal(await p.locator('#aut-messages .aut-msg.user').filter({hasText:command()}).count(),2);
    assert.deepEqual(await records(p),rows);
    await idle(p);
  }finally{await p.close()}

  for(const state of ['valid','missing','insufficient','expired','revoked']){
    const p=await setup(390,null,false);
    try{
      if(state!=='missing'){
        await p.evaluate(({state,addr})=>{
          AgentAuthorization.configure({mode:'custom',allowedTokens:['USDC'],allowedOperations:['payment'],
            allowedNetworks:['Arc Mainnet'],allowedRecipients:[addr],maxSpending:state==='insufficient'?'0.01':'0.02',
            expiresAt:Date.now()+3600000});
          const [a]=AgentAuthorization.getActive();
          if(state==='revoked')AgentAuthorization.revokeAuthorization(a.id);
        },{state,addr:addresses[0]});
        if(state==='expired')await at(p,base+3601000);
      }
      const start=await draft(p,command('0,02',addresses[0]),addresses[0],state==='valid');
      if(state!=='valid')await start.click();
      const review=p.locator('#aut-payment');
      await review.locator('[data-action="permissions"]').waitFor();
      const send=review.locator('[data-action="confirm"]');
      assert.equal(await send.count(),state==='valid'?1:0,state);
      await idle(p);
      assert.deepEqual(await records(p),[]);
      if(state==='missing'){
        await review.locator('[data-action="permissions"]').click();
        const form=p.locator('#aut-messages > #aut-payment + #aut-permissions');
        await form.locator('[data-action="new"]').click();
        assert.equal(await form.locator('[name=maxPerTx]').inputValue(),'0.02');
        await form.locator('button[type=submit]').click();
        await send.waitFor();
        assert.equal(await form.count(),0);
        assert.match(await review.innerText(),/Permission saved/);
        await idle(p);
      }
      if(state==='valid'||state==='missing'){
        assert.equal(await send.innerText(),'Confirm & Execute');
        await send.dblclick();
        await p.locator('#aut-messages [data-payment-receipt]').getByText(/Confirmed/).first().waitFor();
        const result=await p.evaluate(()=>{
          const intents=AIWallet.getIntents(),[a]=AgentAuthorization.getAll();
          const history=AIWallet.getHistory().filter(e=>e.kind==='execution');
          return [sends.map(s=>[s.to,s.amount]),intents.length,intents[0].status,history.map(e=>e.status),
            history.every(e=>e.intentId===intents[0].id),a.useCount,a.usedSpending,Object.keys(a.holds||{}).length];
        });
        assert.deepEqual(result,[[[addresses[0],'20000']],1,'executed',['executed','dispatched'],true,1,'0.02',0]);
      }
      // The original immediate executor records its idempotency key in
      // ScheduleEngine. It must complete now and never leave a future job.
      const entries=await records(p);
      if(state==='valid'||state==='missing'){
        assert.equal(entries.length,1);
        const [entry]=entries;
        assert.ok(entry.immediatePayment&&!entry.documentPayment&&!entry.batch&&!entry.calendar);
        assert.equal(entry.status,'Completed');
        assert.equal(entry.nextRun,null);
        assert.equal(entry.executionHistory.length,1);
      }else assert.deepEqual(entries,[]);
      console.log('Individual review',state,'synthetic calls',await p.evaluate(()=>sends.length));
    }finally{await p.close()}
  }
}

async function scheduledSingle(){
  const p=await setup(390);
  try{
    await p.evaluate(addresses=>{
      contacts=['João Silva','João Santos'].map((name,i)=>({name,id:'test'+i,addr:addresses[i],chainId:5042}));
      RecipientRegistry.refresh();
    },addresses);
    await talk(p,'Evnie 0,1 USDC para João amanhã às 16h.',/João Silva/);
    const names=p.locator('#aut-messages [onclick^="autPickRecipient"]');
    assert.equal(await names.count(),2);
    await p.evaluate(()=>{if(document.documentElement.dataset.theme!=='light')toggleTheme();});
    await p.waitForFunction(()=>document.documentElement.dataset.theme==='light');
    await names.first().evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const choices=await names.evaluateAll(buttons=>buttons.map(el=>{
      const css=getComputedStyle(el);
      const luminance=color=>{
        // The light conversation bubble is white under the action.
        const [red,green,blue,alpha=1]=color.match(/[\d.]+/g).map(Number);
        const [r,g,b]=[red,green,blue].map(c=>1-alpha+alpha*c/255)
          .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      };
      const a=luminance(css.color),b=luminance(css.backgroundColor);
      return {height:el.getBoundingClientRect().height,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    }));
    assert.ok(choices.every(c=>c.height>=44&&c.contrast>=4.5),JSON.stringify(choices));
    await names.last().click();
    const card=p.locator('#aut-payment'),confirm=card.locator('[data-action="confirm"]');
    await confirm.waitFor();
    assert.equal(await names.count(),0);
    assert.equal(await confirm.innerText(),'Confirm & Schedule');
    assert.ok((await card.innerText()).includes(addresses[1]));
    await talk(p,'Muda para daqui a 15 minutos.',/0.1 USDC/);
    await confirm.waitFor();
    assert.deepEqual(await records(p),[]);
    await confirm.evaluate(el=>{for(let i=0;i<100;i++)el.click();});
    const view=card.locator('[data-action="view"]');
    await view.waitFor();
    const rows=await records(p),due=base+900000;
    assert.equal(rows.length,1);
    assert.equal(rows[0].address,addresses[1]);
    assert.equal(rows[0].amount,'0.1');
    assert.equal(Date.parse(rows[0].nextRun),due);
    assert.equal(rows[0].status,'Active');
    assert.ok(!rows[0].immediatePayment&&!rows[0].documentPayment&&!rows[0].batch);
    await view.click();
    await p.locator('#page-schedule.active #sch-tbody tr').first().waitFor();
    await p.evaluate(()=>{AgentScheduleExecutor.setAutoEnabled(true);AgentScheduleExecutor.stop();});
    const tick=()=>p.evaluate(()=>AgentScheduleExecutor.tickNow());
    const stats=()=>p.evaluate(()=>[sends.length,AgentAuthorization.getAll()[0].useCount]);
    await at(p,due-1);await tick();
    assert.deepEqual(await stats(),[0,0]);
    await at(p,due);await tick();await tick();
    assert.deepEqual(await stats(),[1,1]);
    assert.equal((await records(p))[0].status,'Completed');
    console.log('Single scheduled payment, two contacts, edited date, 100 clicks, one execution at due time');
  }finally{await p.close();}
}


let page;
try{
  await singleSend();
  await scheduledSingle();
  await scheduleManagement({browser,setup,talk,at,records,addresses,init,capture});
  await permissionBoundaries();
  for(const width of (process.env.DOC_QUICK?[1280]:[320,360,390,430,768,1024,1440,1920])){
    page=await setup(width);
    for(const t of ['dark','light'])await check(page,width,t);

    await page.close();
    for(const t of ['dark','light']){
      page=await setup(width,undefined,false);
      await permissionFlow(page,width,t);
      await page.close();
    }
  }

  await timing('execute');await timing('now');
  await exercises();
  await lifecycle();
  await compatibility();
  assert.deepEqual({errors,writes,missing},{errors:[],writes:[],missing:[]});
  console.log('No uncaught exceptions, missing resources or financial network writes.');
}catch(e){
  if(page&&!page.isClosed()){
    await capture(page,'failure');
    console.error((await page.locator('body').innerText()).slice(-780),errors);
  }
  throw e;
}finally{await browser.close();}
