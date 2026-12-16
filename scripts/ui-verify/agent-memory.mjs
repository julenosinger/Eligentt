// Real browser isolation with synthetic accounts. Network egress is denied.
// Two separate login records back the two contexts. No cookie is shared.
import {chromium} from 'playwright';
import {Miniflare} from 'miniflare';
import {serveOffline} from '../offline-assets.mjs';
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
  assert.deepEqual({errors,writes,missing},{errors:[],writes:[],missing:[]});
  assert.ok(activity.filter(([op])=>op==='save').length>=2);
  console.log(JSON.stringify({tabs:3,contexts:2,profiles:2,activity,errors,writes,missing}));
} catch(e){console.error({activity,errors,writes,missing});throw e}
finally{await browser.close();await mf.dispose()}
