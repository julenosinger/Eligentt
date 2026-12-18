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
async function setup(width,context){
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
  await page.goto('http://localhost/');
  await init(page);
  return page;
}
async function init(page){
  await page.evaluate(addresses=>{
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
    if(!AgentAuthorization.getActive().length)AgentAuthorization.configure({
      mode:'custom',allowedTokens:['USDC'],allowedOperations:['payment','scheduled','recurring'],
      allowedNetworks:['Arc Mainnet'],allowedRecipients:addresses,maxSpending:'8',expiresAt:Date.now()+86400000*20
    });
  },addresses);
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
  assert.equal(await first.locator('tr').count(),4);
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

let page;
try{
  for(const width of (process.env.DOC_QUICK?[1280]:[320,360,390,430,768,1024,1440,1920])){
    page=await setup(width);
    for(const t of ['dark','light'])await check(page,width,t);

    await page.close();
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
