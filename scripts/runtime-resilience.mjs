// Real browser, built entry points, no upstream access or signing provider.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { serveOffline } from './offline-assets.mjs';

const browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
const context = await browser.newContext({serviceWorkers:'block'});
const errors = [], missing = [], attempts = [];
const origin = 'http://localhost';
const payment = '/pay/pl_test_resilience';
let release,started;
const stalled = new Promise(done=>{started=done;});
const resume = new Promise(done=>{release=done;});
let interrupt = true;
context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
await context.routeWebSocket('**/*',ws=>ws.close());
await context.route('**/*',async route=>{
  const req=route.request(), u=new URL(req.url());
  if(u.origin!==origin) return route.abort('internetdisconnected');
  if(u.pathname===payment) return route.fulfill({path:'public/pay.html'});
  if(u.pathname.startsWith('/read/')) {
    const mode=u.pathname.split('/').pop(), {method,id}=req.postDataJSON();
    attempts.push([mode,method]);
    if(mode==='disconnect') return route.abort('internetdisconnected');
    if(mode==='slow') {
      await new Promise(done=>setTimeout(done,250));
      return route.fulfill({status:503});
    }
    if(['429','500','503'].includes(mode)) return route.fulfill({status:Number(mode)});
    if(mode==='html') return route.fulfill({contentType:'text/html',body:'<html>unavailable</html>'});
    const balance=mode==='zero'?0n:9007199254740993123456n;
    const result=method==='eth_chainId' ? (mode==='wrong'?'0x1':'0x13b2') :
      mode==='malformed' ? '0x' : '0x'+balance.toString(16).padStart(64,'0');
    return route.fulfill({json:{jsonrpc:'2.0',id:mode==='id'?99:id,result}});
  }
  if(interrupt && u.pathname.includes('/ethers@6.13.5/')) {
    interrupt=false;
    started();
    await resume;
    return route.abort('aborted');
  }
  if(u.pathname.startsWith('/bundles/inline-1.')) {
    // The contacts script executes before the deferred application bundle.
    await new Promise(done=>setTimeout(done,400));
  }
  if(u.pathname==='/favicon-main.svg') return route.abort('failed');
  return serveOffline(route,undefined,missing);
});
try {
  const page=await context.newPage();
  // Replace a still-loading document. No part of the abandoned page may
  // register a second copy of the new document's application.
  await page.goto(origin,{waitUntil:'commit'});
  await stalled;
  const restarted=page.waitForEvent("request",r=>r.isNavigationRequest());
  const navigation=page.reload({waitUntil:'load'});
  await restarted;
  release();
  await navigation;
  const result=await page.evaluate(()=>{
    const iface = new ethers.Interface(['function transfer(address,uint256) returns (bool)']);
    const recipient='0x'+'1'.repeat(40);
    const amount=ethers.parseUnits('9007199254740993.000001',6);
    const data=iface.encodeFunctionData('transfer',[recipient,amount]);
    const decoded=iface.decodeFunctionData('transfer',data);
    const files=window.__ELLIGENTT_BUNDLE.files;
    return {
      version:ethers.version,qr:typeof QRCode,sanitizer:DOMPurify.version,
      icons:[...document.fonts].some(f=>f.family.includes('tabler-icons')),
      count:[...document.scripts].filter(s=>s.src.includes('ethers@')).length,
      duplicateModules:files.length-new Set(files).size,
      address:ethers.isAddress(decoded[0])&&!ethers.isAddress('0x123'),
      transfer:data.slice(0,10),amount:ethers.formatUnits(decoded[1],6),
      minima:[6,6,8,18].map(n=>ethers.parseUnits('0.'+'0'.repeat(n-1)+'1',n).toString()),
      ready:typeof showPage
    };
  });
  assert.deepEqual(result,{version:'6.13.5',qr:'function',sanitizer:'3.2.4',icons:true,count:1,duplicateModules:0,
    address:true,transfer:'0xa9059cbb',amount:'9007199254740993.000001',minima:['1','1','1','1'],ready:'function'});
  const outcomes=await page.evaluate(async()=>{
    const read=(routes,ms=2000)=>_balanceOfWithFallback('0x'+'2'.repeat(40),'0x'+'1'.repeat(40),
      routes.map(r=>'/read/'+r),ms,5042);
    const failed=[];
    for(const mode of ['disconnect','429','500','503','wrong','id','html','malformed','slow']){
      const pending=read([mode],mode==='slow'?60:2000);
      showPage(mode==='slow'?'bridge':'send');
      try { await pending; } catch(e) {failed.push(mode);}
    }
    const recovered=await read(['503','good']);
    showPage('capital-hub');
    return {failed,recovered:recovered.toString(),zero:(await read(['zero'])).toString()};
  });
  assert.deepEqual(outcomes,{failed:['disconnect','429','500','503','wrong','id','html','malformed','slow'],
    recovered:'9007199254740993123456',zero:'0'});
  assert.equal(attempts.length,15);
  assert(attempts.every(([,method])=>['eth_call','eth_chainId'].includes(method)));
  await page.locator('#page-capital-hub.active').waitFor();
  // Statistics are replaced on entry. A slow first load used to put the
  // filters inside that transient container and lose them on re-render.
  await page.waitForFunction(()=>typeof window.renderContactsV2==='function',null,{timeout:3000});
  const recipients = await page.evaluate(()=>{
    ContactsHub.injectV2UI();
    showPage('recipients');
    _rcpUpdateStats();
    const toolbar=document.getElementById('rcp-chain-filter').parentElement;
    const group=toolbar.querySelector('#rcp-group-filter');
    const toggle=toolbar.querySelector('#rcp-v2-toggle');
    if(!group||!toggle) return {missing:true};
    group.dispatchEvent(new Event('change'));
    toggle.click();
    const expanded=document.getElementById('rcp-analytics').style.display!=='none';
    toggle.click();
    return {expanded,collapsed:document.getElementById('rcp-analytics').style.display==='none',
      controls:document.querySelectorAll('#rcp-group-filter,#rcp-v2-toggle').length};
  });
  assert.deepEqual(recipients,{expanded:true,collapsed:true,controls:2});
  const checkout=await context.newPage();
  await checkout.goto(origin+payment);
  assert.deepEqual(await checkout.evaluate(()=>[ethers.version,typeof QRCode]),['6.7.1','function']);
  await checkout.locator('#state-error.show').waitFor({timeout:4000});
  assert.equal(await checkout.locator('#state-loading.show').count(),0);
  assert.equal(await page.evaluate(()=>ethers.version),'6.13.5');
  assert.deepEqual(missing,[]);
  assert.deepEqual(errors,[]);
  console.log('Browser resilience verified',JSON.stringify({result,outcomes,attempts,errors,missing}));
} finally {
  release();
  await browser.close();
}
