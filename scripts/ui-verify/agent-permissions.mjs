import {DatabaseSync} from 'node:sqlite';
import {AgentStatePreview} from '../../workers/agent-state-preview/index.mjs';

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
async function init(page){
  await page.evaluate(()=>{
    if(window.SettingsStore)SettingsStore.getTimezone=()=>'America/Sao_Paulo';
    walletAddress='0x'+'5'.repeat(40);
    AuthManager.isAuthenticated=()=>true;
    AuthManager.getProfile=()=>({id:'fixture-A'}); AuthManager.getSessionToken=()=> 'synthetic-local';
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
    const receipts={};window.sends=[];SecureSignerProvider.broadcast=async()=>{sends.push(1);throw Error('No live transactions')};
    dispatchEvent(new Event('autonoma:identity'));
    showPage('autonoma');autonomaInit();
  });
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

// Independent SQLite coordinator in memory. The browser can only use local
// assets and the test transport, never a signer, an OTP or a live account.
function coordinator(){
  const db=new DatabaseSync(':memory:');
  return new AgentStatePreview({storage:{
    sql:{exec:(sql,...values)=>({toArray:()=>db.prepare(sql).all(...values)})},
    transactionSync:fn=>{db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result}
      catch(e){db.exec('ROLLBACK');throw e;}}
  }});
}
async function open(){
  const context=await browser.newContext({viewport:{width:1440,height:900},timezoneId:'America/Sao_Paulo',serviceWorkers:'block'});
  const page=await context.newPage();
  const transport={},state=coordinator(),actor={session:'local-test',tab:'fixture',device:'fixture'};
  const grant=(id,rules)=>state.run({action:'configure',id,revision:0,rules:{mode:'custom',allowedTokens:['USDC'],
    allowedNetworks:['Arc Mainnet'],allowedOperations:['payment','scheduled'],allowedRecipients:['*'],
    expiresAt:Date.now()+86400000,maxSpending:'1',...rules}},actor,Date.now()).grant;
  grant('srv-pay',{allowedOperations:['payment']});
  for(const n of [1,2,3])grant('srv-doc-'+n,{mode:'automation',automationId:'doc1.'+String(n).repeat(64),
    allowedRecipients:[addresses[n]],maxUses:5});
  const partial=state.get('grant','srv-doc-1');
  state.put('grant',partial.id,{...partial,usedSpending:'0.02',useCount:1});
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  await context.routeWebSocket('**/*',ws=>ws.close());
  await context.route('**/*',async r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.pathname==='/api/agent-state'&&req.method()==='POST'){
      const a=req.postDataJSON();
      if(a.action==='capabilities')return r.fulfill({json:{memory:true,distributed:true}});
      if(!['permissions','changes','save','configure','revoke'].includes(a.action))return r.abort();
      if(a.action==='configure'||a.action==='revoke')writes.push(a.action);
      const response=await state.fetch(new Request('http://mock/',{method:'POST',body:JSON.stringify({command:a,actor})}));
      if(a.action==='configure'&&transport.drop){transport.drop=false;return r.abort('timedout');}
      return r.fulfill({status:response.status,json:await response.json()});
    }
    if(/\/api\/(agent-signer\/(authorize|broadcast)|agent\/provision|payments|gateway\/execute)/.test(req.url()))writes.push(req.method());
    if(req.isNavigationRequest()&&['/autonoma','/aiwallet'].includes(u.pathname))return r.fulfill({path:path.join(root,'index.html')});
    return serveOffline(r,root,missing);
  });
  await context.addInitScript(()=>{
    localStorage.setItem('elligente_owner_mode','1');
    const write=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){
      if(window.dropReference&&k.startsWith('aiw_grant_request_'))return;
      if(window.quota&&k.startsWith('elligentt_agent_auth_v1'))throw new DOMException('Synthetic quota failure','QuotaExceededError');
      return write.call(this,k,v);
    };
  });
  await page.goto('http://localhost/autonoma',{timeout:110000});await init(page);
  await page.waitForFunction(()=>AgentSync.remote()&&AgentAuthorization.getActive().length===4);
  return {page,state,transport};
}
async function wallet(p){
  await p.locator('#nav-aiwallet').click();
  await p.locator('#aiw-tab-permissions').click();
}
const submit=p=>p.locator('button[onclick="AIWallet.grantPermission()"]');
const fill=async(p,limits)=>{
  for(const [name,v] of Object.entries(limits))await p.locator('#aiw-grant-'+name).fill(v);
};
const records=p=>p.evaluate(()=>ScheduleEngine.getAll());
const grants=p=>p.evaluate(()=>AgentAuthorization.getActive());
const unchanged=async x=>{
  assert.equal(await x.locator('.aut-document-preview:visible tr').count(),5);
  assert.equal(await x.locator('.aut-document-actions').count(),0);
  assert.match(await x.innerText(),/five\.csv/);
  assert.equal(await x.locator('.aut-rc').first().evaluate(n=>n===window.analysis),true);
};
async function execute(p){
  const x=await upload(p);
  await x.locator('.aut-rc').first().evaluate(n=>window.analysis=n);
  await capture(p,'analysis');
  await click(x,'execute');
  await x.locator('[data-pay=permissions]:visible').waitFor();
  await unchanged(x);
  assert.match(await x.innerText(),/Permission restricted to another document/);
  await capture(p,'execute');
  return x;
}
async function submitAndReview(p,phrase){
  let confirmed;
  p.once('dialog',async d=>{confirmed=d.message();await d.accept()});
  await submit(p).click();
  await p.locator('#aiw-grant-status').filter({hasText:'Permission saved'}).waitFor();
  assert.match(confirmed,phrase);
  assert.equal(await p.locator('#wallet-permissions').isVisible(),false);
}
async function walletFirst(){
  const {page:p,state}=await open();
  const x=await execute(p);
  await wallet(p);await capture(p,'wallet');
  await p.locator('[data-aiw-grant=allowSwap]').click();
  await fill(p,{max:'1.25',daily:'0.5',maxtx:'1.26',hours:'48'});
  await submit(p).click();
  await p.locator('#aiw-grant-status').filter({hasText:'Max Tx exceeds Total Cap'}).waitFor();
  assert.equal(await p.locator('#aiw-grant-maxtx').inputValue(),'1.26');
  assert.deepEqual(writes,[]);
  await capture(p,'invalid');
  await fill(p,{maxtx:'0.1'});await capture(p,'filled');
  await submitAndReview(p,/Circle account · payment, scheduled/);
  const [g]=state.all('grant').filter(a=>!a.automationId&&a.allowedOperations.includes('scheduled'));
  assert.deepEqual(g.allowedOperations,['payment','scheduled']);
  assert.deepEqual(g.allowedTokens,['USDC','EURC']);
  assert.deepEqual([g.maxSpending,g.dailyLimit,g.maxPerTx],['1.25','0.5','0.1']);
  assert.ok(Math.abs(g.expiresAt-g.createdAt-48*3600000)<5000);
  assert.deepEqual(writes,['configure']);
  assert.equal(await p.locator('#aiw-grant-hours').inputValue(),'48');
  assert.match(await p.locator('#aiw-permissions-body').innerText(),/Document only/);
  await capture(p,'grant');
  await p.locator('#nav-autonoma').click();
  await x.locator('[data-pay=confirm]:visible').waitFor();
  await unchanged(x);
  assert.equal(await x.locator('[data-pay=permissions]').count(),0);
  assert.equal((await records(p)).length,0);
  await capture(p,'recognized');
  await x.locator('[data-pay=confirm]:visible').dblclick();
  await x.locator('[data-pay=schedules]:visible').waitFor();
  await unchanged(x);
  assert.match(await x.innerText(),/Schedule Summary/);
  await capture(p,'created');
  const rows=await records(p);
  assert.equal(rows.length,5);
  assert.equal(new Set(rows.map(s=>s.id)).size,5);
  assert.deepEqual(rows.map(s=>s.address).sort(),addresses.slice().sort());
  assert.ok(rows.every(s=>s.authId===g.id&&s.token==='USDC'&&s.amount==='0.02'&&
    s.network==='Arc_Mainnet'&&s.freq==='once'&&s.execCount===0&&
    !s.documentPayment.terms.documentScope&&Date.parse(s.nextRun)-Date.parse(s.created)===60000));
  assert.equal(await p.evaluate(()=>sends.length),0);
  await click(x,'schedules');
  await p.locator('#page-schedule.active').waitFor();
  assert.equal(await p.locator('#sch-tbody tr').filter({hasText:'Doc Payment to'}).count(),5);
  await capture(p,'schedules');
  console.log('Wallet → CSV',JSON.stringify(rows.map(({id,amount,created,nextRun})=>({id,amount,created,nextRun}))));
  await p.context().close();
}
async function chatFirst(){
  const {page:p,state}=await open(),x=await execute(p);
  await click(x,'back');await click(x,'schedule');await click(x,'m30');
  await click(x,'permissions');
  const panel=p.locator('#aut-messages>#aut-permissions');
  await panel.locator('[data-action=new]').click();
  assert.ok(await panel.evaluate(n=>n.previousElementSibling.contains(window.analysis)));
  await unchanged(x);await capture(p,'context');
  await panel.locator('button[type=submit]').click();
  await x.locator('[data-pay=confirm]:visible').waitFor();
  await unchanged(x);
  assert.equal(await panel.count(),0);
  assert.equal((await records(p)).length,0);
  const grant=state.all('grant').find(g=>g.id.length===40);
  assert.equal(grant.maxUses,5);
  assert.deepEqual(grant.allowedRecipients,addresses);
  assert.match(grant.automationId,/^doc1\.[a-f0-9]{64}$/);
  assert.equal(grant.usedSpending,'0');
  await capture(p,'resume');
  await wallet(p);
  const box=p.locator('#aiw-permissions-body>div').filter({hasText:grant.id});
  await box.waitFor();
  assert.match(await box.innerText(),/Document only/);
  assert.match(await box.innerText(),/0\.1 total/);
  await capture(p,'chat-grant');
  await box.getByRole('button',{name:'Revoke'}).click();
  await box.waitFor({state:'detached'});
  assert.equal(state.get('grant',grant.id).status,'revoked');
  await p.locator('#nav-autonoma').click();
  await x.locator('[data-pay=permissions]:visible').waitFor();
  assert.equal(await x.locator('[data-pay=confirm]').count(),0);
  await unchanged(x);
  console.log('Chat → wallet · scoped create, recheck, revocation · 0 payments, 0 schedules');
  await p.context().close();
}
async function mixed(){
  const {page:p,state,transport}=await open();
  await wallet(p);
  await fill(p,{max:'0.35',maxtx:'0.02',daily:'0.20',hours:'72'});
  const before=await grants(p);
  await submit(p).click();
  await p.locator('#aiw-share-maxSpending').fill('0.25');
  await p.locator('#aiw-share-dailyLimit').fill('0.12');
  p.once('dialog',d=>d.dismiss());
  await submit(p).click();
  await p.locator('#aiw-grant-submit:enabled').waitFor();
  assert.equal(state.all('grant').length,4);
  assert.equal((await grants(p)).length,before.length);
  // Deliver the change to SQLite and drop the acknowledgement once.
  // An explicit retry must recover that ID and only then save the local share.
  transport.drop=true;
  p.once('dialog',d=>d.accept());
  await submit(p).dblclick();
  await p.locator('#aiw-grant-submit:enabled').waitFor();
  assert.equal(state.all('grant').length,5);
  assert.equal((await grants(p)).filter(g=>!g.remote).length,0);
  await submitAndReview(p,/Circle account · payment, scheduled[\s\S]+Total 0.25 · Daily 0.12[\s\S]+Local · swap[\s\S]+Total 0.1 · Daily 0.08/);
  const created=(await grants(p)).filter(x=>!before.some(a=>a.id===x.id));
  assert.equal(created.length,2);
  const local=created.find(g=>!g.remote),account=created.find(g=>g.remote);
  assert.deepEqual([account.maxSpending,local.maxSpending,account.dailyLimit,local.dailyLimit],['0.25','0.1','0.12','0.08']);
  assert.deepEqual(local.allowedOperations,['swap']);
  assert.deepEqual(account.allowedOperations,['payment','scheduled']);
  assert.equal(local.expiresAt,account.expiresAt);
  assert.equal(local.allowPayments,false);
  const elig=await p.evaluate(()=>{
    const preview=operation=>AgentAuthorization.preview({operation,amount:'0.02',asset:'USDC',
      network:'Arc Mainnet',destination:'0x'+'1'.repeat(40),scheduled:operation==='payment'}).auth?.id;
    return [preview('payment'),preview('swap')];
  });
  assert.deepEqual(elig,[account.id,local.id]);
  await capture(p,'mixed');
  await p.goto('http://localhost/autonoma',{timeout:110000});await init(p);
  await p.waitForFunction(()=>AgentSync.remote()&&AgentAuthorization.getActive().length===6);
  await wallet(p);
  const list=await p.locator('#aiw-permissions-body').innerText();
  for(const a of created)assert.ok(list.includes(a.id));
  assert.equal(await p.evaluate(id=>Object.keys(localStorage).filter(k=>k.includes('agent_auth')).some(k=>localStorage[k].includes(id)),account.id),false);
  await capture(p,'reloaded');
  assert.equal((await records(p)).length,0);
  console.log('Mixed grant · explicit split, cancellation, lost response, retry, reload, no copied account limit');
  await p.context().close();
}
async function concurrentCreation(){
  const {page:p,state}=await open();
  const other=await p.context().newPage();
  other.on('pageerror',e=>errors.push(e.message));
  other.setDefaultTimeout(6500);
  await other.goto('http://localhost/autonoma',{timeout:110000});
  await init(other);
  await other.waitForFunction(()=>AgentSync.remote()&&AgentAuthorization.getActive().length===4);
  const tabs=[p,other];
  await Promise.all(tabs.map(async tab=>{
    await wallet(tab);
    for(const op of ['allowSwap','allowScheduled'])await tab.locator('[data-aiw-grant='+op+']').click();
    await fill(tab,{max:'1',maxtx:'0.1',daily:'1',hours:'24'});
    tab.once('dialog',d=>d.accept());
  }));
  // Both approvals read the same pre-write state before either can commit.
  await p.evaluate(()=>{
    navigator.locks.request('aiw-grant:'+AgentFinance.scope(),()=>new Promise(resolve=>{window.releaseGrant=resolve}));
  });
  await p.waitForFunction(()=>!!window.releaseGrant);
  await Promise.all(tabs.map(tab=>submit(tab).click()));
  await p.waitForFunction(async()=>(await navigator.locks.query()).pending.filter(l=>l.name==='aiw-grant:'+AgentFinance.scope()).length===2);
  await p.evaluate(()=>window.releaseGrant());
  await Promise.all(tabs.map(tab=>tab.locator('#aiw-grant-submit:enabled').waitFor()));
  const notices=await Promise.all(tabs.map(tab=>tab.locator('#aiw-grant-status').innerText()));
  assert.equal(notices.filter(n=>n.includes('Permission already saved')).length,1);
  const created=state.all('grant').filter(g=>g.id.length===40);
  assert.equal(created.length,1);
  assert.equal(created[0].maxSpending,'1');
  for(const tab of tabs)assert.equal((await grants(tab)).filter(g=>g.id===created[0].id).length,1);
  await p.context().close();
  console.log('Two wallet tabs, one creation and one shared account allowance');
}
async function onlyPayment(){
  const {page:p,state}=await open();
  await wallet(p);
  for(const op of ['allowSwap','allowScheduled'])await p.locator('[data-aiw-grant='+op+']').click();
  await fill(p,{max:'0.100001',maxtx:'0.000001',daily:'0.05',hours:'2'});
  await submitAndReview(p,/Circle account · payment\nTotal/);
  const [created]=state.all('grant').filter(g=>g.id.length===40);
  assert.deepEqual(created.allowedOperations,['payment']);
  assert.equal(created.maxPerTx,'0.000001');
  assert.equal(created.maxSpending,'0.100001');
  assert.equal(created.dailyLimit,'0.05');
  const panel=p.locator('#aiw-panel-permissions');
  assert.equal(await panel.getByRole('button',{name:'Permission Center'}).count(),0);
  assert.equal(await p.locator('#wallet-permissions').count(),0);
  const advanced=panel.locator('#aiw-grant-advanced summary');
  await advanced.click();
  assert.equal(await panel.locator('#aiw-grant-recipients').inputValue(),'*');
  assert.equal(await panel.locator('#aiw-grant-mode').isVisible(),true);
  await advanced.click();
  assert.equal(await p.locator('#aiw-grant-card').isVisible(),true);
  assert.equal(await p.locator('#aiw-grant-maxtx').inputValue(),'0.000001');
  assert.equal((await records(p)).length,0);
  console.log('Payment only · exact 0.000001, no implicit scheduled, swap or multisend scope');
  await p.context().close();
}

async function profileReview(){
  const {page:p,state}=await open();
  await p.locator('#nav-aiwallet').click();
  await p.locator('#aiw-tab-profiles').click();
  await p.locator('button[onclick*="applyProfile"][onclick*="conservative"]').click();
  await p.locator('#aiw-tab-approvals').click();
  await p.locator('button[onclick*="approveRequest"]').first().click();
  await p.locator('#aiw-grant-context:visible').waitFor();
  assert.equal(await p.locator('#wallet-permissions').count(),0);
  assert.equal(await p.locator('#aiw-grant-max').inputValue(),'200');
  assert.equal(await p.locator('#aiw-grant-daily').inputValue(),'100');
  assert.equal(state.all('grant').length,4);
  await capture(p,'profile-review');
  await submitAndReview(p,/Circle account · payment\nTotal 200 · Daily 100/);
  const [g]=state.all('grant').filter(x=>x.id.length===40);
  assert.deepEqual(g.allowedOperations,['payment']);
  await p.locator('[data-review="'+g.id+'"]').click();
  await fill(p,{maxtx:'1.25'});
  await submitAndReview(p,/Update srv-/);
  assert.equal(state.all('grant').length,5);
  assert.equal(state.get('grant',g.id).maxPerTx,'1.25');
  assert.equal(state.get('grant',g.id).revision,2);
  await p.locator('#aiw-tab-approvals').click();
  assert.equal(await p.locator('button[onclick*="approveRequest"]').count(),0);
  await p.context().close();
  console.log('Profile → Approval Center → original form → reviewed grant → same-ID edit');
}
async function recoverSplit(){
  const {page:p,state}=await open();
  const enter=async()=>{
    await wallet(p);
    for(const key of ['allowBridge','allowCrosschain'])await p.locator('[data-aiw-grant='+key+']').click();
    await fill(p,{max:'0.3',maxtx:'0.02'});
    await p.locator('#aiw-grant-advanced summary').click();
    await fill(p,{uses:'6'});
    await submit(p).click();
    await p.locator('#aiw-share-maxSpending').fill('0.2');
    await p.locator('#aiw-share-maxUses').fill('5');
  };
  await enter();
  await p.evaluate(()=>{window.dropReference=true;});
  p.once('dialog',d=>d.accept());await submit(p).click();
  await p.locator('#aiw-grant-status').filter({hasText:'Cannot save the retry reference'}).waitFor();
  assert.equal(state.all('grant').length,4);
  await p.evaluate(()=>{window.dropReference=false;window.quota=true;});
  p.once('dialog',d=>d.accept());await submit(p).click();
  await p.locator('#aiw-grant-status').filter({hasText:'Local permission not saved'}).waitFor();
  const [g]=state.all('grant').filter(x=>x.id.length===40);
  assert.equal(g.maxUses,5);assert.equal(g.maxSpending,'0.2');
  assert.equal((await grants(p)).filter(g=>!g.remote).length,0);
  await capture(p,'partial');
  await p.reload();await init(p);
  await p.waitForFunction(()=>AgentSync.remote()&&AgentAuthorization.getActive().length===5);
  await enter();
  await submitAndReview(p,/Local · swap, bridge, crosschain/);
  const [local]=(await grants(p)).filter(a=>!a.remote);
  assert.equal(local.creation,g.id.slice(4));assert.equal(local.maxSpending,'0.1');
  assert.equal(local.maxUses,1);assert.equal(state.all('grant').length,5);
  assert.equal(await p.locator('#aiw-permissions-body>div').filter({hasText:'Combined permission'}).count(),1);
  await capture(p,'corrected');
  await p.context().close();
  console.log('Local write failure after SQLite commit, reload, explicit recovery, 6 uses split 5+1, 0 duplicate caps');
}
try{
  await walletFirst();await chatFirst();await mixed();await onlyPayment();
  assert.deepEqual(writes,['configure','configure','revoke','configure','configure']);
  await profileReview();await recoverSplit();
  assert.deepEqual(writes.slice(5),['configure','configure','configure']);
  await concurrentCreation();
  assert.deepEqual(writes.slice(8),['configure']);
  assert.deepEqual(errors,[]);assert.deepEqual(missing,[]);
  console.log('No browser errors, missing assets or financial network writes.');
}finally{await browser.close()}
