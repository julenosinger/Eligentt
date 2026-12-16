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
  const page=context?await context.newPage():await browser.newPage({viewport:{width,height:890},serviceWorkers:'block'});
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
  await page.goto('http://localhost/');
  await init(page);
  return page;
}
async function init(page){
  await page.evaluate(addresses=>{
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
      const hash=ethers.toBeHex(i,32),from=CircleAgent.peekAddress();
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
async function fillSchedule(x,mode){
  await fields(x,'date').fill(new Date(Date.now()+86400000*2).toISOString().slice(0,10));
  await fields(x,'time').fill('14:15');
  if(mode==='recurring'){
    await fields(x,'freq').selectOption('biweekly');
    await fields(x,'max').fill('3');
  }
  if(mode==='payroll'){
    await fields(x,'period').fill(new Date().toISOString().slice(0,7));
    await fields(x,'reference').fill('Review');
  }
  await click(x,'calculate');
  await x.locator('[data-pay="confirm"]').waitFor();
  if(mode==='recurring')assert.match(await x.innerText(),/0\.30195 USDC/);
  if(mode==='payroll')assert.match(await x.innerText(),/Review · \d{4}-\d\d/);
}
async function inspect(p,x){
  await x.locator('.aut-doc').scrollIntoViewIfNeeded();
  const fits=await x.evaluate(el=>{
    const doc=el.querySelector('.aut-doc'),rect=doc.getBoundingClientRect();
    return [rect.left>=-1&&rect.right<=innerWidth+1,doc.scrollWidth<=doc.clientWidth+1,document.body.scrollWidth<=innerWidth+1];
  });
  assert.deepEqual(fits,[true,true,true]);
  assert.ok(await p.locator('#aut-input').isVisible());
  assert.match(await x.innerText(),/0\.10 USDC/);
  for(const a of addresses)assert.ok((await x.innerText()).includes(a));
}
async function talk(p,text,match){
  const x=p.locator('#aut-input'),answers=p.locator('#aut-messages .aut-msg.ai:not(#aut-typing)');
  const n=await answers.count();
  await x.fill(text);await x.press('Enter');
  await answers.nth(n).waitFor();
  assert.match(await answers.nth(n).innerText(),match);
}
async function check(p,width,theme){
  await p.evaluate(t=>{
    if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();
    autonomaNewChat();
  },theme);
  const x=await upload(p);
  const shot=async tag=>capture(p,width+'-'+theme+'-'+tag);
  assert.match(await x.innerText(),/5 payments/);
  await shot('analysis');
  for(const k of ['review','execute','schedule','recurring','payroll']){
    await click(x,k);
    if(['schedule','recurring','payroll'].includes(k))await fillSchedule(x,k);
    else await x.getByText('0.10065 USDC',{exact:true}).waitFor();
    await inspect(p,x);
    assert.match(await x.innerText(),/Sequential Circle Wallet Payments/);
    assert.equal(await p.evaluate(()=>sends.length+ScheduleEngine.getAll().length),0);
    await shot(k);
    await click(x,'back');
    if(k!=='review')await click(x,'back');
    await x.locator('[data-pay="review"]').waitFor();
    await click(x,k);
    await click(x,'discard');
    assert.match(await x.innerText(),/Draft cancelled/);
    await click(x,'back');
  }
  console.log(width,theme,'five buttons · 5 rows · 0.10 USDC · review, return, cancel, no writes');
}
async function exercises(p){
  await p.evaluate(()=>autonomaNewChat());
  const first=await upload(p),second=await upload(p,csv('0.03'));
  await click(first,'review');
  await first.getByText('0.10065 USDC').waitFor();
  assert.match(await second.innerText(),/0\.15 USDC/);
  await click(first,'edit');
  await click(first,'add');
  assert.equal(await first.locator('[data-line]').count(),6);
  await click(first.locator('[data-line="5"]'),'remove');
  await fields(first,'amount').first().fill('0.04');
  await fields(first,'selected').last().uncheck();
  await click(first,'apply');
  await first.getByText('0.10052 USDC').waitFor();
  await click(first,'discard');await click(first,'back');
  await talk(p,'Não execute, apenas me mostre o total.',/0\.10 USDC/);
  await talk(p,'Schedule these payments for tomorrow at 9 AM.',/Review the date/);
  assert.equal(await fields(first,'time').inputValue(),'09:00');
  await talk(p,'Agende para amanhã às 14 horas.',/Revise a data/);
  assert.equal(await fields(first,'time').inputValue(),'14:00');
  await click(first,'calculate');await click(first,'confirm');
  await first.getByText('SEQUENTIAL PAYMENT BATCH').waitFor();
  await click(first,'schedules');await p.locator('#sch-tbody [data-sequential]').waitFor();
  await capture(p,'schedule-list');
  await p.locator('#sch-tbody [data-doc-open]').click();
  await click(first,'pause');await click(first,'resume');
  await click(first,'queue');
  await p.locator('#queue-tbody [data-sequential] summary').click();
  assert.equal(await p.locator('#queue-tbody [data-sequential] li').count(),5);
  await capture(p,'queue');
  await p.locator('#queue-tbody [data-doc-open]').click();
  await click(first,'cancel');await click(first,'yesCancel');
  assert.match(await first.innerText(),/Cancelled remaining/);
  assert.equal(await p.evaluate(()=>sends.length),0);
  for(const mode of ['recurring','payroll']){
    await p.evaluate(()=>autonomaNewChat());
    const row=await upload(p);
    await click(row,mode);await fillSchedule(row,mode);await click(row,'confirm');
    await row.getByText('SEQUENTIAL PAYMENT BATCH').waitFor();
    await click(row,'details');
    assert.match(await row.innerText(),mode==='recurring'?/recurring · biweekly/:/payroll · once/);
    await click(row,'cancel');await click(row,'yesCancel');
    assert.equal(await p.evaluate(()=>sends.length),0);
  }
  await p.evaluate(()=>autonomaNewChat());
  const batch=await upload(p);
  await click(batch,'execute');await click(batch,'confirm');
  await batch.getByText('5 of 5 confirmed',{exact:true}).waitFor();
  const sends=await p.evaluate(()=>window.sends);
  assert.deepEqual(sends.map(r=>r.to),addresses);
  assert.ok(sends.every(r=>r.amount==='20000'));
  assert.equal(new Set(sends.map(r=>r.key)).size,5);
  await capture(p,'completed');
  await click(batch,'receipts');
  assert.match(await batch.innerText(),/Block 105/);
  await capture(p,'receipts');
  await talk(p,'Quantas pessoas já receberam?',/5\/5/);
  await talk(p,'Show receipts',/batch receipts/);
  await p.waitForTimeout(220);
  await p.reload();await init(p);
  await p.locator('#aut-messages').getByText('5 of 5 confirmed').waitFor();
  assert.equal(await p.evaluate(()=>window.sends.length),0);
  const replay=await upload(p);
  await click(replay,'execute');
  await replay.getByText('5 of 5 confirmed',{exact:true}).waitFor();
  assert.equal(await p.evaluate(()=>window.sends.length),0);
  await p.evaluate(()=>autonomaNewChat());
  const xc=await upload(p,csv().replace('Arc Mainnet','Base'));
  await click(xc,'crosschain');assert.match(await xc.innerText(),/Destination networks/);await click(xc,'back');
  const multi=await upload(p,csv().replace('USDC','EURC'));
  await click(multi,'swap_pay');assert.match(await multi.innerText(),/No conversion/);
  await click(multi,'legacy');await p.locator('#page-swap.active').waitFor();
  console.log('Verified edit, PT/EN, schedule, recurring, payroll, queue, cancel, five mock receipts, reload, duplicate, crosschain and swap');
}
async function lifecycle(){
  const p=await setup(768);
  await p.evaluate(()=>autonomaNewChat());
  const excel=await upload(p,workbook('<v>0.02</v>'),'one.xlsx');
  await click(excel,'review');
  await excel.getByText('0.02013 USDC',{exact:true}).waitFor();
  await click(excel,'discard');
  const json=await upload(p,JSON.stringify([{address:addresses[1],token:'USDC',amount:'0.04',chain:'Arc_Mainnet'}]),'one.json');
  await click(json,'review');await json.getByText('0.04013 USDC',{exact:true}).waitFor();
  await click(json,'discard');
  const review=await upload(p);
  await click(review,'schedule');await fillSchedule(review,'schedule');await click(review,'confirm');
  await review.getByText('SEQUENTIAL PAYMENT BATCH').waitFor();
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
    await tab.waitForFunction(()=>ScheduleEngine.getAll()[0]?.status==='Completed');
    await other.waitForFunction(()=>ScheduleEngine.getAll()[0]?.status==='Completed');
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
    assert.equal(await tab.evaluate(()=>ExecutionQueue.getQueue().filter(x=>x.batch).length),0);
    console.log('Verified XLSX and JSON file chooser, closed context, restored storage, two tabs, 5 unique mock transfers, user switch');
  }finally{await context.close();}
}

let page;
try{
  for(const width of (process.env.DOC_QUICK?[1280]:[320,360,390,430,768,1024,1440,1920])){
    page=await setup(width);
    for(const t of ['dark','light'])await check(page,width,t);
    if(width===(process.env.DOC_QUICK?1280:1440))await exercises(page);
    await page.close();
  }
  await lifecycle();
  assert.deepEqual({errors,writes,missing},{errors:[],writes:[],missing:[]});
  console.log('No uncaught exceptions, missing resources or financial network writes.');
}catch(e){
  if(page&&!page.isClosed()){
    await capture(page,'failure');
    console.error((await page.locator('body').innerText()).slice(-780),errors);
  }
  throw e;
}finally{await browser.close();}
