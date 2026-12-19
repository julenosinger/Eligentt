// Chromium, local assets and synthetic accounts only. Files use the native
// chooser. No signer, wallet provider, memory service or model can reach the network.
// Pass an output directory for screenshots, Playwright traces and counters.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {serveOffline} from '../offline-assets.mjs';
import {workbook} from './document-workbook.mjs';
import {deflateSync} from 'node:zlib';
const root=path.resolve(process.argv[3]||'public'),out=process.argv[2]||fs.mkdtempSync(path.join(tmpdir(),'autonoma-'));
fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch(),errors=[],missing=[],writes=[],uploads=[];
const addresses=[1,2,3,6,7].map(n=>'0x'+String(n).repeat(40));
const csv=(amount='0.02')=>'address,amount,token,network,name\n'+addresses.map((a,i)=>a+','+amount+',USDC,Arc Mainnet,Recipient '+(i+1)).join('\n');
const pdf=Buffer.concat([Buffer.from('%PDF-1.5\n1 0 obj << /Filter /FlateDecode >>\nstream\n'),deflateSync('BT ('+addresses[0]+' 0.10 USDC) Tj ET'),Buffer.from('\nendstream\nendobj\n%%EOF')]);
const chatId='aut_stability';
const event=(n,at=Date.now()-300000)=>({id:chatId,createdAt:at,key:'history-test-'+n,at:at+10000,title:'Stability review',lang:'en',messages:Array.from({length:n},(_,i)=>({id:'msg-'+i,ts:at+i*10,role:i%2?'ai':'user',text:'Review item '+(i+1)+' · '+(i%2?'Details checked for the previous question.':'How does finality work in this example?')}))});
const tick=p=>p.evaluate(()=>new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(()=>res()))));

const click=(el,k)=>el.locator('button[data-pay="'+k+'"]:visible').click();
const snap=(p,name)=>p.screenshot({path:path.join(out,name+'.png')});
const save=(name,obj)=>fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(obj,null,1));
async function openPage(n=0,width=1440,context){
 const c=context||await browser.newContext({viewport:{width,height:900},timezoneId:'America/Sao_Paulo',serviceWorkers:'block'});
 const page=await c.newPage();
 const state={items:n?[event(n)]:[],count:0,actions:[],code:200};
 page.state=state;
 page.setDefaultTimeout(6500);
 page.on('pageerror',e=>{errors.push(e.message);console.warn('error',e.message.slice(0,101))});
 await page.routeWebSocket('**/*',ws=>ws.close());
 await page.route('**/*',async r=>{
   const q=r.request(),url=new URL(q.url());
   if(url.pathname==='/api/agent-state'&&q.method()==='POST'){
     const a=q.postDataJSON();state.actions.push(a.action);
     if(a.action==='changes'){state.count++;if(state.onRead)await state.onRead();
       if(state.code===0)return r.abort('timedout');
       if(state.code!==200)return r.fulfill({status:state.code,json:{error:'offline'}});
       const items=state.items.splice(0);return r.fulfill({json:{items,more:false}});
     }
     if(a.action==='save'){uploads.push(a);if(state.onSave)await state.onSave(a);return r.fulfill({json:{at:Date.now(),key:'echo-'+a.changeId}})}
     if(a.action==='capabilities')return r.fulfill({json:{memory:true,distributed:false}});
     if(a.action==='trace')return r.fulfill({json:{status:'unavailable'}});
     writes.push(a.action);return r.abort();
   }
   if(url.pathname==='/api/autonoma2/chat'&&q.method()==='POST'){
    if(state.onModel)await state.onModel(q.postDataJSON());
    return r.fulfill({contentType:'text/event-stream',headers:{'X-AI-Provider':'deepseek'},body:'data: '+JSON.stringify({choices:[{delta:{content:'Block finality follows the network consensus rules.'}}]})+'\n\ndata: [DONE]\n\n'});
   }
   if(/\/api\/(agent-signer\/(authorize|broadcast)|agent\/provision|payments|gateway\/execute)/.test(q.url()))writes.push(q.method());
   if(q.isNavigationRequest()&&url.pathname==='/autonoma')return r.fulfill({path:path.join(root,'index.html')});
   return serveOffline(r,root,missing);
 });
 await page.addInitScript(()=>{
   localStorage.setItem('elligente_owner_mode','1');
   const desc=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop');
   window.probe={scrolls:0,rebuilds:0,removed:0,mutations:0,writes:0,timers:new Set()};
   Object.defineProperty(Element.prototype,'scrollTop',{...desc,set(v){if(this.id==='aut-messages')probe.scrolls++;return desc.set.call(this,v)}});
   const st=Storage.prototype.setItem;Storage.prototype.setItem=function(k,s){if(k.includes(':v3:')){probe.writes++;if(probe.block)throw new DOMException('Storage full','QuotaExceededError');}return st.call(this,k,s)};
   const interval=window.setInterval,ci=window.clearInterval;
   window.setInterval=(...a)=>{const i=interval(...a);probe.timers.add(i);return i};
   window.clearInterval=i=>{probe.timers.delete(i);return ci(i)};
   document.addEventListener('DOMContentLoaded',()=>{
    const c=document.getElementById('aut-messages');
    new MutationObserver(v=>{
     probe.mutations+=v.length;
     for(const m of v)if(m.target===c&&m.removedNodes.length){
       const nodes=[...m.removedNodes].filter(el=>el.matches?.('.aut-msg:not(#aut-typing)'));
       if(nodes.length>=10)probe.rebuilds++;probe.removed+=nodes.length;
     }
    }).observe(c,{subtree:true,childList:true,characterData:true,attributes:true});
   });
 });
 await page.goto('http://localhost/',{timeout:110000});await init(page);
 await page.waitForFunction(()=>document.querySelector('#aut-memory summary')?.textContent.includes('Synced'));
 if(n)await page.locator('.aut-hist-item').first().click();
 await tick(page);
 return page;
}
async function sync(p,signal='queue'){
 const done=p.waitForResponse(r=>r.url().endsWith('/api/agent-state')&&r.request().postDataJSON().action==='changes');
 await p.evaluate(signal=>{if(signal==='queue')AgentSync.queue(true,0);else window.dispatchEvent(new Event(signal))},signal);
 await (await done).finished();await tick(p);
}
async function upload(p,body=csv(),name='five.csv'){
 const choose=p.waitForEvent('filechooser');
 await p.locator('button[onclick*="aut-csv-input"]').first().click();
 await (await choose).setFiles({name,mimeType:'application/octet-stream',buffer:Buffer.from(body)});
}
const stat=p=>p.evaluate(()=>{const c=document.querySelector('#aut-messages');return {scrolls:probe.scrolls,rebuilds:probe.rebuilds,removed:probe.removed,mutations:probe.mutations,writes:probe.writes,timers:probe.timers.size,top:c.scrollTop,height:c.scrollHeight,count:c.querySelectorAll('.aut-msg:not(#aut-typing)').length,docs:c.querySelectorAll('.aut-doc').length,offset:window.anchor?.getBoundingClientRect().top}});
async function middle(p){
 await p.evaluate(()=>{const c=document.querySelector('#aut-messages');c.scrollTop=Math.floor((c.scrollHeight-c.clientHeight)*0.48);});
 await tick(p);await p.evaluate(()=>{const c=document.querySelector('#aut-messages');window.anchor=[...c.querySelectorAll('.aut-msg')].find(a=>a.getBoundingClientRect().top>=c.getBoundingClientRect().top);window.firstDoc=c.querySelector('.aut-doc')});
}
const diff=(a,b)=>Object.fromEntries(['scrolls','removed','mutations','writes','rebuilds','top'].map(k=>[k,b[k]-a[k]]));
async function performanceTest(p,n,times){
 const cdp=await p.context().newCDPSession(p);
 const measure=async()=>{await cdp.send('HeapProfiler.collectGarbage');const {jsEventListeners,documents,nodes}=await cdp.send('Memory.getDOMCounters');return {jsEventListeners,documents,nodes,heap:(await cdp.send('Runtime.getHeapUsage')).usedSize}};
 const memory=await measure();await middle(p);const before=await stat(p);const durations=[];
 for(let i=0;i<times;i++){let start=Date.now();await sync(p);durations.push(Date.now()-start)}
 const after=await stat(p);const retained=await p.evaluate(()=>({anchor:!!window.anchor?.isConnected,document:!!window.firstDoc?.isConnected}));
 const result={n,times,before,after,delta:diff(before,after),retained,memory,final:await measure(),durations};await cdp.detach();
 console.log(n,times,result.delta,result.retained);return result;
}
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
const report={passed:[],errors,missing,writes};
const doc=p=>p.locator('#aut-messages .aut-doc').last().locator('..');
const stack=p=>p.locator('#aut-messages .aut-msg:not(#aut-typing)');
const history=p=>p.locator('.aut-hist-item').filter({hasText:'Stability review'}).first();
const done=key=>{report.passed.push(key);console.log('OK',key);save('stability',report)};
const typed=async(p,text)=>{
 const prev=await stack(p).count();
 await p.locator('#aut-input').fill(text);await p.locator('#aut-input').press('Enter');
 await p.waitForFunction(prev=>document.querySelectorAll('#aut-messages .aut-msg:not(#aut-typing)').length>prev+1&&!document.querySelector('#aut-typing'),prev);
};
const add=async(p,body,name)=>{
 const i=await p.locator('.aut-doc').count();
 await upload(p,body,name);await p.locator('.aut-doc').nth(i).waitFor({state:'attached'});
 return doc(p);
};
const persistent=async p=>{
 await p.evaluate(async()=>{await navigator.locks.request('elligentt:chat-storage',()=>{});});
 await tick(p);
};
const again=async p=>{
 await persistent(p);await p.reload();await init(p);
 await p.waitForFunction(()=>document.querySelector('#aut-memory summary')?.textContent.includes('Synced'));
 await history(p).click();await tick(p);
};
const stable=async(p,loc,signal='focus')=>{
 await loc.evaluate(n=>window.held=n);
 const before=await stat(p);await sync(p,signal);const after=await stat(p);
 assert(await loc.evaluate(n=>window.held===n));
 assert.equal(after.rebuilds,before.rebuilds);assert.equal(after.scrolls,before.scrolls);
 assert.equal(after.top,before.top);
};
const remote=(id,text,ts=Date.now())=>({...event(0),key:'new-'+id,messages:[{id,ts,role:'ai',text}]});
const safe=async p=>assert.deepEqual(await p.evaluate(()=>[sends.length,ScheduleEngine.getAll().length,AgentAuthorization.getAll().length]),[0,0,0]);
let page;
try{
 const p=page=await openPage(100);
 const x=await add(p);
 assert.equal(await x.locator('tr').count(),5);assert.match(await x.innerText(),/0\.1 USDC/);
 await sync(p);await persistent(p);
 const z=report.static=await performanceTest(p,100,100);
 assert.deepEqual(z.delta,{scrolls:0,removed:0,mutations:0,writes:0,rebuilds:0,top:0});
 assert.deepEqual(z.retained,{anchor:true,document:true});
 done('100 messages + CSV, 100 no-change pulls');
 if(process.argv[2])await p.context().tracing.start({screenshots:true,snapshots:false,sources:false});
 const before=await stat(p);
 const record=remote('above','Earlier entry',Date.now()-900000);
 p.state.items.push(record,record,remote('latest','<button onclick="window.remoteRan=1">Run</button>'));
 await sync(p);
 const after=await stat(p);
 assert.equal(after.count,103);assert.equal(after.removed,before.removed);
 assert(Math.abs(after.offset-before.offset)<1,JSON.stringify([before.offset,after.offset]));
 assert.equal(await stack(p).first().getByText('Earlier entry').count(),1);
 assert.equal(await stack(p).last().locator('button').count(),0);
 assert.match(await stack(p).last().innerText(),/<button/);
 p.state.items.push(record);await stable(p,x);
 done('chronological delta, duplicate delivery, inert HTML, reading anchor');
 await click(x,'review');await click(x,'edit');
 const row=x.locator('[data-line="2"]'),recipient=row.locator('[data-field=addr]'),amount=row.locator('[data-field=amount]');
 const replacement='0x'+'a'.repeat(40);
 await recipient.fill(replacement);await amount.fill('0.015');
 await amount.evaluate(f=>{f.setSelectionRange(2,3);window.savedList=f.closest('.doc-lines');savedList.scrollTop=120;});
 const position=await amount.evaluate(()=>savedList.scrollTop);
 for(let i=0;i<4;i++){
   await p.evaluate(()=>{dispatchEvent(new Event('blur'));dispatchEvent(new Event('agent:payment-status'));});
   await stable(p,amount);
 }
 assert.equal(await recipient.inputValue(),replacement);assert.equal(await amount.inputValue(),'0.015');
 assert.deepEqual(await amount.evaluate(f=>[f===document.activeElement,f.selectionStart,f.selectionEnd,savedList.scrollTop]),[true,2,3,position]);
 await snap(p,'edit-retained');
 const b=await openPage(0,1440,p.context());
 await history(b).click();await doc(b).locator('[data-field=amount]').first().waitFor();
 await amount.fill('0.017');
 await typed(b,'show the total of this file');await sync(b);
 const change=uploads.filter(x=>x.messages.some(m=>m.text==='show the total of this file')).at(-1);
 assert(change);
 p.state.items.push({...event(0),key:'tab-B',messages:change.messages});
 await p.bringToFront();await stable(p,amount);
 assert.equal(await amount.inputValue(),'0.017');
 assert.equal(await stack(p).filter({hasText:'show the total of this file'}).count(),1);
 await snap(p,'second-tab');await b.close();
 await again(p);assert.equal(await amount.inputValue(),'0.017');assert.equal(await recipient.inputValue(),replacement);
 await click(x,'back');await click(x,'back');
 await x.locator('[data-pay=schedule]:visible').waitFor();
 done('focus, selection, inner scroll, two tabs, encrypted edit restore');
 await click(x,'schedule');await stable(p,x.locator('[data-pay=m30]'));
 await p.evaluate(()=>{const read=CircleAgent.getStatus;CircleAgent.getStatus=async()=>{
   CircleAgent.getStatus=read;await new Promise(resolve=>window.finishCheck=resolve);return read();
 }});
 await click(x,'m30');await p.waitForFunction(()=>window.finishCheck!==undefined);
 await stable(p,x.locator('[role=status]'));await snap(p,'checking-wallet');
 await p.evaluate(()=>window.finishCheck());
 const permissions=x.locator('button[data-pay=permissions]');await permissions.waitFor();
 const details=x.locator('details');await details.locator('summary').click();
 const timing=await details.locator('summary').innerText();
 await stable(p,details);assert(await details.evaluate(el=>el.open));
 await permissions.click();
 const panel=p.locator('#aut-messages > #aut-permissions');
 await panel.locator('[data-action=new]').click();
 const cap=panel.locator('[name=dailyLimit]');
 await cap.fill('0.100001');
 await cap.scrollIntoViewIfNeeded();await tick(p);assert(await cap.evaluate(f=>{const box=f.getBoundingClientRect(),s=f.closest("#aut-messages").getBoundingClientRect();return box.top>=s.top&&box.bottom<=s.bottom+1}));
 await p.evaluate(()=>{window.savedPanel=document.getElementById('aut-permissions');});
 for(const event of ['focus','online','focus'])await stable(p,cap,event);
 p.state.items.push(remote('permission','Background message'));await stable(p,cap);
 assert.equal(await cap.inputValue(),'0.100001');
 assert.equal(await panel.locator('[name=recipients]').inputValue(),addresses.join(', '));
 assert.deepEqual(await panel.evaluate(el=>[el===savedPanel,!!el.previousElementSibling.querySelector('.aut-doc'),!!el.querySelector('[value=USDC]:checked')]),[true,true,true]);
 await snap(p,'permission-sync');
 await p.evaluate(()=>{window.readAddress=CircleAgent.peekAddress;CircleAgent.peekAddress=()=>null;dispatchEvent(new Event('agent:identity'));});
 await p.locator('#aut-wallet-pending').waitFor();
 assert.equal(await cap.inputValue(),'0.100001');
 await p.evaluate(()=>{CircleAgent.peekAddress=readAddress;dispatchEvent(new Event('agent:identity'));});
 await p.locator('#aut-wallet-pending').waitFor({state:'detached'});
 assert.equal(await cap.inputValue(),'0.100001');await panel.locator('[data-action=close]').click();
 await permissions.waitFor();assert.equal(await details.locator('summary').innerText(),timing);
 await again(p);await permissions.waitFor();
 assert.equal(await details.locator('summary').innerText(),timing);await safe(p);await snap(p,'review-after-reload');
 done('pending review, permission fields through wallet interruption, timestamp revalidated');
 if(process.argv[2])await p.context().tracing.stop({path:path.join(out,'edit-sync.zip')});
 await p.context().close();
{
 const p=page=await openPage(15);
 if(process.argv[2])await p.context().tracing.start({screenshots:true,snapshots:false,sources:false});
 await p.evaluate(()=>{
   const read=FileReader.prototype.readAsText;
   window.queueReads=[];
   FileReader.prototype.readAsText=function(f,...args){
     if(f.name.startsWith('delay-'))return queueReads.push(()=>read.call(this,f,...args));
     if(f.name==='fail.txt')return this.onerror();
     return read.call(this,f,...args);
   };
 });
 await upload(p,csv('0.01'),'delay-a.csv');
 await upload(p,JSON.stringify([{address:addresses[1],token:'USDC',amount:'0.04',chain:'Arc_Mainnet'}]),'delay-b.json');
 await add(p,workbook('<v>0.02</v>'),'unique-fixture.xlsx');
 await snap(p,'pending-files');
 await p.evaluate(()=>queueReads[1]());await p.locator('.aut-doc').nth(1).waitFor({state:'attached'});
 await sync(p);await p.evaluate(()=>queueReads[0]());await p.locator('.aut-doc').nth(2).waitFor({state:'attached'});
 const ids=await p.locator('.aut-doc').evaluateAll(d=>d.map(x=>x.dataset.documentId));
 assert.equal(new Set(ids).size,3);
 const bodies=await p.locator('.aut-doc').evaluateAll(d=>d.map(x=>x.parentElement.innerText));
 ['0.05','0.04','0.02'].forEach((expected,i)=>assert(bodies[i].includes(expected)));
 await typed(p,'show the total of this file');
 assert.match(await stack(p).last().innerText(),/0\.02 USDC/);
 await snap(p,'out-of-order');
 await upload(p,addresses[0]+' 0.03 USDC','delay-c.txt');
 await p.locator('button[onclick="autonomaNewChat()"]').click();await p.evaluate(()=>queueReads[2]());
 await sync(p);assert.equal(await p.locator('.aut-doc').count(),0);
 await history(p).click();await p.locator('.aut-doc').nth(3).waitFor({state:'attached'});
 await click(doc(p),'review');await stable(p,doc(p));await click(doc(p),'back');
 const xml='<sheetData><row><c r="A1"><v>'+addresses[0]+'</v></c><c r="B1"><v>0.06</v></c><c r="C1"><v>USDC</v></c></row></sheetData>';
 await add(p,xml,'legacy.xls');
 await upload(p,pdf,'extract.pdf');const pdfInfo=p.getByText(/PDF · Read only/).last();
 await pdfInfo.waitFor();assert.match(await pdfInfo.innerText(),/1 candidate lines.*0\.1 USDC/);
 await stable(p,pdfInfo);await snap(p,'pdf');
 await upload(p,'bad file','invalid.csv');await p.getByText(/Parse Error/).last().waitFor();
 await upload(p,'invalid','fail.txt');await p.getByText(/Failed to read/).last().waitFor();
 await upload(p,Buffer.alloc(5*1024*1024+1),'large.csv');await p.getByText(/File too large/).last().waitFor();
 await upload(p,'not a real pdf','encrypted.pdf');await p.getByText(/unencrypted document/).last().waitFor();
 await sync(p);await again(p);
 assert.equal(await p.locator('.aut-doc').count(),5);
 assert.deepEqual(await p.locator('.aut-doc').evaluateAll(d=>d.slice(0,3).map(x=>x.dataset.documentId)),ids);
 assert.match(await pdfInfo.innerText(),/1 candidate lines.*0\.1 USDC/);
 assert.equal(await pdfInfo.locator('..').locator('[data-pay]').count(),0);
 assert.equal(await p.getByText('Reimport document',{exact:true}).count(),4);
 assert(!/unique-fixture|large\.csv|Recipient 1|0x11111111111111111111|<sheetData|0\.06 USDC/.test(JSON.stringify(uploads)));
 await snap(p,'local-errors-reopened');await safe(p);
 done('reordered uploads, inactive chat, CSV/JSON/XLSX/TXT/legacy XML, PDF and four errors');
 const area=p.locator('#aut-messages');
 for(const code of [429,502,503,0]){
   p.state.code=code;
   await p.evaluate(()=>{dispatchEvent(new Event('offline'));AgentSync.queue(true,0);});
   await p.locator('#aut-memory summary').filter({hasText:'Sync pending'}).waitFor();
   assert.equal(await area.locator('.aut-doc').count(),5);
   p.state.code=200;await sync(p,'online');
   assert.match(await p.locator('#aut-memory summary').innerText(),/Synced/);
 }
 await p.evaluate(()=>{
   probe.block=true;window.allowWrites=()=>probe.block=false;
 });
 await add(p,csv('0.08'),'space.csv');await p.locator('#aut-storage-warning').waitFor();
 await snap(p,'storage-retry');await p.evaluate(()=>allowWrites());
 await p.locator('#aut-storage-warning button').click();await p.locator('#aut-storage-warning').waitFor({state:'detached'});
 await again(p);assert.equal(await area.locator('.aut-doc').count(),6);
 done('offline, HTTP 429/502/503, timeout, online, quota alert and retry');
 if(process.argv[2])await p.context().tracing.stop({path:path.join(out,'uploads.zip')});
 await p.context().close();
}
{
 const p=page=await openPage(15);
 if(process.argv[2])await p.context().tracing.start({screenshots:true,snapshots:false,sources:false});
 let reply;const pending=new Promise(resolve=>reply=resolve);

 p.state.onModel=async()=>{await pending;};
 const modelRequest=p.waitForRequest(q=>q.url().endsWith('/api/autonoma2/chat')&&q.method()==='POST');
 await p.locator('#aut-input').fill('Explain block finality in a distributed consensus protocol.');
 await p.locator('#aut-input').press('Enter');
 await modelRequest;
 const local=await add(p);await click(local,'schedule');
 await stable(p,local);reply();
 await p.getByText('Block finality follows the network consensus rules.',{exact:false}).last().waitFor();
 await local.locator('[data-pay=m30]').waitFor();
 await snap(p,'answer-and-document');done('model response during file processing');
 await p.locator('button[onclick="autonomaNewChat()"]').click();
 // Exercise the real local renderer with a changed balance projection.
 await p.evaluate(()=>{
   const routing=AgentOrchestration;
   window.AgentOrchestration={...routing,render:(el,operation,ui)=>{
     el.isolatedProjection=operation;
     return routing.render(el,operation,ui);
   }};
 });
 for(const [key,text] of [['swap','Troque 10 USDC por EURC.'],['bridge','Bridge 5 USDC from Arc to Base']]){
   await typed(p,text);const card=p.locator('.aut-route').last();
   await card.locator('summary').click();const origin=card.locator('../..');
   const source=origin.getByRole('button',{name:'Source'});await source.click();
   await card.evaluate(c=>{window.liveCard=c;window.routeDetail=c.querySelector('details')});
   for(let i=0;i<3;i++){
     await p.evaluate(i=>{
       liveCard.isolatedProjection.updatedBalance=String(9-i);
       dispatchEvent(new Event('agent:payment-status'));
     },i);
     assert.match(await card.innerText(),/Available after refresh/);
     await stable(p,card);
   }
   assert(await card.evaluate(c=>c===liveCard&&c.querySelector('details')===routeDetail&&routeDetail.open));
   assert.equal(await source.getAttribute('aria-expanded'),'true');
   await snap(p,key+'-expanded');await card.getByRole('button',{name:'Cancel',exact:true}).click();
   await p.waitForFunction(()=>!document.getElementById('aut-typing'));
 }
 await history(p).click();await p.locator('.aut-doc').waitFor({state:'attached'});
 await p.evaluate(()=>{window.walletReader=CircleAgent.peekAddress;});
 for(const part of ['account','circle','personal','network']){
   await p.evaluate(k=>{
     if(k==='account')AuthManager.getProfile=()=>({id:'fixture-B'});
     if(k==='circle')CircleAgent.peekAddress=()=>'0x'+'9'.repeat(40);
     if(k==='personal')walletAddress='0x'+'8'.repeat(40);
     if(k==='network')activeChainId=8453;
     dispatchEvent(new Event(k==='network'?'chainChanged':'autonoma:identity'));
   },part);
   await p.waitForFunction(()=>document.getElementById('aut-memory')?.textContent.includes('Synced'));
   if(part==='network')assert.equal(await p.evaluate(()=>AgentFinance.chain()),8453);
   assert.equal(await stack(p).count(),0);
   await p.evaluate(()=>{
     AuthManager.getProfile=()=>({id:'fixture-A'});CircleAgent.peekAddress=walletReader;
     walletAddress='0x'+'5'.repeat(40);activeChainId=5042;dispatchEvent(new Event('autonoma:identity'));
   });
   await history(p).click();await doc(p).locator('[data-pay=m30]').waitFor();
 }
 await safe(p);done('route and source preservation, four identity changes');
 if(process.argv[2])await p.context().tracing.stop({path:path.join(out,'cards.zip')});await p.context().close();
}
 assert.deepEqual({errors,missing,writes},{errors:[],missing:[],writes:[]});
 save('stability',report);
}catch(e){
 if(page&&!page.isClosed()){await snap(page,'unexpected');console.error((await page.locator('#aut-messages').innerText()).slice(-380));}
 console.error(report.passed,errors,missing.slice(-3));throw e;
}finally{await browser.close()}
