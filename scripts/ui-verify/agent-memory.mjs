// Real browser isolation with synthetic accounts. Network egress is denied.
// Two separate login records back the two contexts. No cookie is shared.
import {chromium} from 'playwright';
import {Miniflare} from 'miniflare';
import {serveOffline} from '../offline-assets.mjs';
import {observe} from '../../functions/lib/agent-trace.mjs';
import {onRequestPost} from '../../functions/api/agent-state.js';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
const path=process.argv[2];
if(path)mkdirSync(path,{recursive:true});
const mf=new Miniflare({modules:true,script:'export default {}',kvNamespaces:['MEM']});
const kv=await mf.getKVNamespace('MEM');
const env={GATEWAY_ENV:'preview',AUTH_SECRET:crypto.randomUUID(),AUTH_KV:kv};
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
const errors=[],writes=[],missing=[],activity=[];
const account=async id=>{
  const token=crypto.randomUUID(),email='account'+id+'@fixture.invalid',userId='fixture'+id;
  const address='0x'+id.repeat(40);
  await kv.put('session:'+token,JSON.stringify({userId,email,createdAt:Date.now()}));
  await kv.put('user:'+email,JSON.stringify({id:userId,email,circleWalletAddress:address,circleWalletId:userId}));
  return {userId,token,address};
};
async function setup(page,profile){
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*',ws=>ws.close());
  await page.route('**/*',async r=>{
    const q=r.request(),u=new URL(q.url());
    if(u.pathname==='/autonoma'&&q.isNavigationRequest())return r.fulfill({path:'public/index.html'});
    if(u.pathname==='/api/autonoma2/chat'&&q.method()==='POST'){
      const id=crypto.randomUUID();
      const msg=q.postDataJSON().messages.at(-1).content;
      const reads=msg.includes('movement')||msg.includes('eclipse');
      const delta=reads?{tool_calls:['balance','history','invoices_list'].map((name,index)=>({
        index,id:'call'+index,function:{name,arguments:'{}'}}))}:{content:msg.includes('sobre o apelido')?'consensus quorum':'Block finality under consensus.'};
      const body='data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n';
      await observe(new Response(body).body,env,profile.userId,id,'deepseek','fixture',Date.now(),
        ['balance','history','invoices.list'].map(name=>({function:{name}})));
      return r.fulfill({contentType:'text/event-stream',headers:{'X-AI-Provider':'deepseek','X-AI-Request-ID':id},body});
    }
    if(u.pathname==='/api/agent-state'&&q.method()==='POST'){
      const request=new Request(q.url(),{method:'POST',headers:await q.allHeaders(),body:q.postData()});
      const res=await onRequestPost({request,env});
      const body=await res.text();
      activity.push([q.postDataJSON().action,res.status]);
      if(!res.ok)errors.push(JSON.parse(body).error);
      return r.fulfill({body,status:res.status,contentType:'application/json'});
    }
    if(q.method()!=='GET'&&/^\/api\/(agent|payments|auth|gateway\/execute)/.test(u.pathname))writes.push(u.pathname);
    return serveOffline(r,undefined,missing);
  });
  await page.addInitScript(()=>localStorage.setItem('elligente_owner_mode','1'));
  await page.goto('http://localhost/');
  await login(page,profile);
}
async function login(page,profile){
  await page.evaluate(({userId,token,address})=>{
    AgentScheduleExecutor.stop();
    walletAddress='0x'+'7'.repeat(40);
    AuthManager.getSessionToken=()=>token;
    AuthManager.isAuthenticated=()=>true;
    AuthManager.getProfile=()=>({id:userId});
    CircleAgent.peekAddress=CircleAgent.getCachedAddress=()=>address;
    CircleAgent.getStatus=async()=>({ok:true,isPerUser:true,ready:true,chainId:5042,walletAddress:address});
    dispatchEvent(new Event('autonoma:identity'));
    showPage('autonoma');autonomaInit();
  },profile);
  await page.waitForFunction(()=>document.querySelector('#aut-memory summary')?.textContent.includes('Synced'));
}
try{
  const [a,b]=await Promise.all([browser.newContext({locale:'pt-BR',viewport:{width:1440,height:900},serviceWorkers:'block'}),
    browser.newContext({locale:'en-US',viewport:{width:390,height:866},serviceWorkers:'block'})]);
  const first=await a.newPage(),tab=await a.newPage(),second=await b.newPage();
  const u=await account('4'),secondLogin=await account('4'),different=await account('6');
  await setup(first,u);
  await first.evaluate(()=>{autonomaNewChat();autonomaSendQuick('Guarde nesta conversa a expressão farol de âmbar.')});
  await first.waitForFunction(()=>document.querySelectorAll('#aut-messages .aut-intro').length>0);
  await first.evaluate(()=>AgentSync.savePreferences({asset:'EURC',language:'pt'}));
  await first.waitForTimeout(850);
  await setup(second,secondLogin);
  await second.waitForFunction(()=>!!document.querySelector('.aut-hist-item'));
  assert.deepEqual(await second.evaluate(()=>AgentSync.preferences()),{asset:'EURC',language:'pt'});
  await second.evaluate(()=>{
    document.querySelector('.aut-hist-item').click();
    autonomaSendQuick('Which expression did I ask you to remember?');
  });
  await second.waitForFunction(()=>[...document.querySelectorAll('#aut-messages .aut-intro')].at(-1)?.textContent==='farol de âmbar');
  assert.ok(await second.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  if(path)await second.screenshot({path:path+'/session2.png'});
  await second.waitForTimeout(850);
  await setup(tab,u);
  await tab.evaluate(()=>document.querySelector('.aut-hist-item').click());
  await tab.waitForFunction(()=>document.querySelector('#aut-messages')?.textContent.includes('Which expression'));
  await login(tab,different);
  assert.equal(await tab.locator('.aut-hist-item').count(),0);
  assert.deepEqual(await tab.evaluate(()=>AgentSync.preferences()),{});
  assert.ok(!/farol de âmbar/.test(await tab.locator('#aut-messages').innerText()));
  await second.reload();
  await login(second,secondLogin);
  assert.equal(await second.locator('.aut-hist-item').count(),1);
  if(path)await first.screenshot({path:path+'/session1.png'});
  await second.evaluate(()=>{
    document.querySelector('.aut-hist-item').click();
    window.readCounts={balances:0,history:0};
    CircleAgent.getBalance=async()=>{readCounts.balances++;throw Error('Unexpected balance read')};
    CircleAgent.getTransactions=async()=>{
      readCounts.history++;
      return {ok:true,isPerUser:true,chainId:5042,walletId:'fixture4',walletAddress:CircleAgent.peekAddress(),transactions:[]};
    };
  });
  async function query(text){
    const replies=second.locator('#aut-messages .aut-msg.ai');
    const count=await replies.count();
    await second.locator('#aut-input').fill(text);
    await second.locator('#aut-input').press('Enter');
    await second.waitForFunction(n=>!document.querySelector('#aut-typing') &&
      document.querySelectorAll('#aut-messages .aut-msg.ai').length>n,count);
    return replies.last();
  }
  const discussion=await query('The observatory is called “Bridge 731”. Explain block finality.');
  assert.match(await discussion.innerText(),/Block finality under consensus/);
  await discussion.getByRole('button',{name:'Source',exact:true}).click();
  await discussion.getByText(/Model text/).waitFor();
  const recalled=await query('Naquela pergunta em inglês sobre o apelido e o consenso, qual era o termo de duas palavras em inglês? Repita apenas esse termo.');
  assert.match(await recalled.innerText(),/consensus quorum/);
  assert.equal(await recalled.getByRole('button',{name:'Source',exact:true}).count(),1);
  assert.equal(await recalled.getByRole('button').count(),1);
  assert.deepEqual(await second.evaluate(()=>readCounts),{balances:0,history:0});
  const unrelated=await query('Explain a lunar eclipse in a sentence.');
  assert.match(await unrelated.innerText(),/specify which records/i);
  assert.deepEqual(await second.evaluate(()=>readCounts),{balances:0,history:0});
  const recent=await query('What was my most recent outgoing movement on Arc?');
  assert.deepEqual(await second.evaluate(()=>readCounts),{balances:0,history:1});
  assert.doesNotMatch(await recent.innerText(),/invoices|0\.19617/i);
  await recent.getByRole('button',{name:'Source',exact:true}).click();
  await recent.getByText(/Model selected balance, history, invoices\.list/).waitFor();
  assert.match(await recent.innerText(),/Called history · result shown/);
  assert.doesNotMatch(await recent.innerText(),/Called (?:balance|invoices)/);
  assert.match(await recent.innerText(),/No financial execution evidence/);
  if(path)await second.screenshot({path:path+'/source.png'});
  assert.equal(activity.filter(([op])=>op==='trace').length,2);
  assert.ok(await second.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.deepEqual({errors,writes,missing},{errors:[],writes:[],missing:[]});
  assert.ok(activity.filter(([op])=>op==='save').length>=2);
  console.log(JSON.stringify({tabs:3,contexts:2,profiles:2,activity,errors,writes,missing}));
} catch(e){console.error({activity,errors,writes,missing});throw e}
finally{await browser.close();await mf.dispose()}
