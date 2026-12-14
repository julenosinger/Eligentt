import { chromium } from 'playwright';
import { id,keccak256 } from 'ethers';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { serveOffline } from './offline-assets.mjs';

const root = path.resolve(process.argv[2] || 'public');
const out = process.argv[3];
if (out) fs.mkdirSync(out,{recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
const word = n => BigInt(n).toString(16).padStart(64,'0');
const now = Date.parse('2026-12-01T12:00:00Z');
const tokens = {usdc:'0x3600000000000000000000000000000000000000',eurc:'0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1',cirbtc:'0x171a4217b86a807a64eb94757db6849fb4bdbaa0'};
const prices = {usdc:'1',eurc:'1.10',cirbtc:'100000'};
const assets = {usdc:100000000,eurc:10000000,cirbtc:100000};
try {
for (const width of [360,390,768,1280,1440]) {
  const page=await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'});
  const missing=[],errors=[],issues=[],metrics=[];
  let offline=false, calls=0, deploymentCalls=0, mode='VERIFIED',release;
  const code='0x61abcd';
  const reference=keccak256(code);
  const scenarios=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*',w=>w.close());
  await page.clock.setFixedTime(new Date(now));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.pathname==='/api/treasury/deployment'){
      deploymentCalls++;
      const status=mode;
      if(status==='RPC_UNAVAILABLE')return route.fulfill({status:503,json:{}});
      if(status==='CHECKING')return new Promise(resolve=>{
        release=()=>resolve(route.fulfill({status:503,json:{}}));
      });
      return route.fulfill({json:{status,version:1,chainId:5042,
        vault:'0xbfC9E8F79bd30b912081ae88F9ad0A515F08c2F1',block:4660,blockHash:'0x'+word(33),
        checkedAt:now,codeHash:reference,paused:false,coordinationAvailable:true,coordinationRequired:false}});
    }
    if(url.pathname==='/api/treasury/quotes')return route.fulfill({json:{quotes:Object.entries(tokens).map(([asset,token])=>({
      asset,token,chainId:5042,source:'CoinGecko',id:({usdc:'usd-coin',eurc:'euro-coin',cirbtc:'bitcoin'})[asset],
      proxy:asset==='cirbtc',currency:'USD',price:prices[asset],timestamp:now
    }))}});
    if(req.method()==='POST' && req.postData()?.includes('jsonrpc')){
      const body=req.postDataJSON();
      const reply=q=>{
        calls++;
        let result='0x0';
        if(q.method==='eth_chainId') result='0x13b2';
        else if(q.method==='eth_getCode'&&q.params[0].toLowerCase()==='0xbfc9e8f79bd30b912081ae88f9ad0a515f08c2f1')result=code;
        else if(q.method==='eth_blockNumber') result='0x1234';
        else if(q.method==='eth_getLogs')result=[];
        else if(q.method==='eth_getBlockByNumber')result={number:'0x1234',timestamp:'0x'+(now/1000).toString(16),hash:'0x'+word(33)};
        else if(q.method==='eth_call'){
          const {to,data}=q.params[0];
          const asset=Object.keys(tokens).find(k=>tokens[k]===to.toLowerCase()||data.endsWith(tokens[k].slice(2)));
          if(offline&&asset==='usdc')return {id:q.id,jsonrpc:'2.0',error:{code:-32000,message:'offline fixture'}};
          const v=assets[asset]||0;
          result='0x'+(data.startsWith(id('getAssetData(address)').slice(0,10))?[v,v,0,0,0].map(word).join(''):word(v));
        }else if(/sign|sendTransaction|sendRawTransaction/i.test(q.method))issues.push(q.method);
        return {jsonrpc:'2.0',id:q.id,result};
      };
      return route.fulfill({json:Array.isArray(body)?body.map(reply):reply(body),headers:{'Access-Control-Allow-Origin':'*'}});
    }
    return serveOffline(route,root,missing);
  });
  await page.goto('http://localhost/');
  await page.addStyleTag({content:'*,*::after,*::before{transition:none!important;animation:none!important}'});
  const upgraded=await page.evaluate(()=>typeof TreasuryIntegrity!=='undefined');
  if(!upgraded && !process.env.BASELINE_CAPTURE) throw Error('Treasury integrity module missing');
  // The app may schedule vaultInit after DOMContentLoaded. Running a second
  // load during the first observation races its LOADING → FRESH transition.
  if(upgraded)await page.waitForFunction(()=>vaultInit.ready===true,null,{timeout:3000});
  await page.evaluate(async runtimeHash=>{
    // Local test artifact only. Use the actual watcher, API client and renderer.
    TreasurySync.deployment=TreasuryIntegrity.watchDeployment({reference:{runtimeHash},
      session:deploymentSession,read:readVaultDeployment,notify:updateDeployment});
    showPage('treasury');
    await Promise.all([TreasurySync.deployment.refresh(),VaultChain.fetchVaultBalances()]);
    await vaultRefreshUI();await document.fonts.ready;
  },reference);
  assert.equal(await page.locator('#vault-contract-addr').getAttribute('data-verification'),'VERIFIED');
  for (const theme of ['dark','light']) {
    await page.evaluate(t=>{if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();},theme);
    for(const tab of ['overview','vault','liquidity','fast-bridge','rebalancing','settlements','mint','analytics','fee-revenue','bridge']){
      await page.evaluate(async s=>{if(s==='bridge')showPage('bridge');else{showPage('treasury');showTrsSection(s);await vaultRefreshUI()}},tab);
      const panel=page.locator(tab==='bridge'?'#page-bridge':'#trs-'+tab);
      await panel.waitFor({state:'visible',timeout:3000});
      if(upgraded && tab!=='bridge'){
        await page.waitForFunction(()=>TreasuryIntegrity.assets.every(a=>VaultAccounting.getAssetMetrics(a).status==='FRESH'),null,{timeout:3000});
      }
      const m=await panel.evaluate(el=>({overflow:document.documentElement.scrollWidth-innerWidth,empty:!el.innerText.trim(),active:document.querySelectorAll('.page.active').length,tvl:document.querySelector('#ov-tvl')?.textContent,available:document.querySelector('#liq-usdc-avail')?.textContent}));
      metrics.push({theme,tab,...m});
      if(m.overflow>1||m.empty||m.active!==1)issues.push({theme,tab,m});
      if(upgraded && tab==='overview')assert.match(m.tvl,/211/);
      if(upgraded && tab==='liquidity'){
        for(const [id,n] of [['usdc','100'],['eurc','10'],['btc','0.001']]){
          assert.equal(await page.locator('#liq-'+id+'-avail').textContent(),n);
          assert.equal(await page.locator('#liq-'+id+'-total').textContent(),n);
        }
      }
      if(upgraded && tab==='fee-revenue'){
        const box=await page.locator('#fr-total').boundingBox();
        assert(box&&box.x+box.width<=width);
        assert.equal(await page.locator('#fr-total').textContent(),'$0.00');
      }
      if(out)await page.screenshot({path:path.join(out,width+'-'+theme+'-'+tab+'.png'),animations:'disabled',caret:'hide'});
    }
    if(width<768){
      await page.evaluate(()=>{closeMobileSidebar();toggleMobileSidebar()});
      assert(await page.locator('.sidebar.mobile-open').count());
      await page.evaluate(()=>closeMobileSidebar());
    }
  }
  if(upgraded){
    const domains=await page.evaluate(()=>[1,8453,42161,10,137].map(source=>{
      const cfg=treasuryCctp(source);
      if(![cfg.tokenMessenger,cfg.messageTransmitter,cfg.usdc].every(a=>ethers.isAddress(a)))throw Error('Invalid CCTP address');
      return cfg.domain;
    }));
    assert.deepEqual(domains,[0,6,3,2,7]);
    await page.evaluate(async()=>{showPage('treasury');showTrsSection('liquidity');await vaultRefreshUI()});
    offline=true;
    await page.evaluate(async()=>{await VaultChain.fetchVaultBalances();await vaultRefreshUI()});
    assert.equal(await page.locator('#liq-usdc-avail').textContent(),'—');
    assert.match(await page.locator('#liq-eurc-avail').textContent(),/10/);
    assert.equal(await page.locator('#liq-btc-avail').textContent(),'0.001');
    if(out)await page.screenshot({path:path.join(out,width+'-stale.png')});
    const blocked=await page.evaluate(async()=>{
      try{await TurboExecutor.execute('Base','Arc_Mainnet','usdc','80','0x'+'aa'.repeat(20));}
      catch(e){return {message:e.message,status:VaultAccounting.getAssetMetrics('usdc').status};}
    });
    assert.equal(blocked.status,'STALE');
    assert.match(blocked.message,/Missing RPC result/);
    offline=false;
    await page.evaluate(async()=>{
      const pending=VaultChain.fetchVaultBalances();
      walletAddress='0x'+'aa'.repeat(20);activeChainId=8453;await pending;
      if(VaultAccounting.getAssetMetrics('usdc').hasChainData)throw Error('obsolete session');
      walletAddress=null;activeChainId=5042;
      await TreasurySync.deployment.refresh();
      await VaultChain.fetchVaultBalances();await vaultRefreshUI();
    });
    assert.match(await page.locator('#liq-usdc-avail').textContent(),/100/);
    const eligible=await page.evaluate(async()=>{
      const m=await VaultChain.engine.requireFresh('usdc','80000000');
      return m.spendable&&m.availableAtomic==='100000000';
    });
    assert.equal(eligible,true);
    const request=await page.evaluate(async()=>{
      const a=RebalancingEngine.trigger('usdc','Manual — ARC');
      const b=RebalancingEngine.trigger('usdc','Manual — ARC');
      return {idempotent:a===b,status:b.status,count:VaultStore.get().rebalHistory.length};
    });
    assert.deepEqual(request,{idempotent:true,status:'Awaiting confirmation',count:1});
  }
  if(upgraded){
    const checked=await page.evaluate(async()=>{
      showPage('treasury');
      const s=VaultStore.get();
      const data=['1000000','2000000','100000'].map((atomic,i)=>({
        asset:TreasuryIntegrity.assets[i],category:['standard','turbo','settlement'][i],operation:'demo-'+i,
        txHash:'0x'+String(i+1).repeat(64),index:2,atomic,status:'confirmed',timestamp:Date.now()}));
      for(const e of data){VaultStore.recordFee(e);VaultStore.recordFee(e);}
      const fees=data.map((e,i)=>({...e,scope:s.scope,eventKey:e.txHash+':2',module:['Payment Links','Invoices','Send Assets'][i],
        ts:new Date().toISOString(),chainId:5042,token:TREASURY_ASSETS[e.asset],vault:TREASURY_VAULT_ADDRESS,asset:e.asset.toUpperCase(),feeAmount:TreasuryIntegrity.format(e.atomic,TreasuryIntegrity.decimals[e.asset]),amount:'10'}));
      localStorage.setItem('arcpay_fee_history',JSON.stringify([...fees,fees[0]]));
      await vaultRefreshUI();
      return {fees:VaultAccounting.valuation('fees'),tvl:VaultAccounting.valuation('total'),count:Object.keys(s.feeEvents).length};
    });
    assert.equal(checked.fees.value,'103.20');
    assert.equal(checked.tvl.value,'211.00');
    assert.equal(checked.count,3);
    for(const theme of ['dark','light']){
      await page.evaluate(t=>{if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();},theme);
      for(const [tab,selector] of [['overview','#ov-fees'],['analytics','#an-fees'],['fee-revenue','#fr-total']]){
        await page.evaluate(async tab=>{showTrsSection(tab);await vaultRefreshUI()},tab);
        const amount=await page.locator(selector).textContent();
        assert.equal(amount,'≈$103.20');
        const box=await page.locator(selector).boundingBox();
        assert(box&&box.x+box.width<=width);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
        metrics.push({theme,tab,amount,checked});
        if(tab==='fee-revenue'){
          assert.equal(await page.locator('#fr-history-body tr').count(),3);
          assert.equal(await page.locator('#fr-history-body a').count(),3);
          assert.match(await page.locator('#fr-history-body').innerText(),/0[.]001 CIRBTC/);
        }
        if(out)await page.screenshot({path:path.join(out,width+'-'+theme+'-fees-'+tab+'.png'),animations:'disabled',caret:'hide'});
      }
    }
  }
  const standardCalls=calls;
  const initialChecks=deploymentCalls;
  await page.evaluate(async()=>{
    walletAddress="0x"+"aa".repeat(20);
    signer={getAddress:async()=>walletAddress,sendTransaction:async()=>{throw Error("Unexpected write")}};
    await VaultChain.fetchVaultBalances();
  });
  for(const theme of ['dark','light']){
    await page.evaluate(async t=>{
      if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();
      showPage('treasury');showTrsSection('vault');
      // Settle the wallet-change probe before measuring the next independent pair.
      await TreasurySync.deployment.refresh();
    },theme);
    for(mode of ['NO_CONTRACT_CODE','RPC_UNAVAILABLE','WRONG_NETWORK','CHECKING','VERIFIED']){
      const badge=page.locator('#vault-contract-addr');
      const before=deploymentCalls;
      await page.evaluate(()=>{
        TreasurySync.deployment.invalidate();
        window.verifyTask=Promise.all([TreasurySync.deployment.refresh(),TreasurySync.deployment.refresh()]);
      });
      await page.waitForFunction(s=>document.getElementById('vault-contract-addr').dataset.verification===s,mode);
      if(mode==='CHECKING'){
        for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,10));
        assert(release);
      }else await page.evaluate(()=>window.verifyTask);
      assert.equal(deploymentCalls-before,1);
      const label=await badge.innerText();
      assert.equal(label.includes('Verified ✓'),mode==='VERIFIED');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      const spendable=await page.evaluate(()=>VaultAccounting.getAssetMetrics('usdc').spendable);
      assert.equal(spendable,mode==='VERIFIED');
      const fulfiller=await page.locator('#fc-vault-status').innerText();
      const owner=await page.locator('#vault-owner-status').innerText();
      assert.equal(fulfiller,mode==='VERIFIED'?'Vault verified':mode==='CHECKING'?'Checking…':'Check Vault');
      assert.equal(owner,'Configured');
      scenarios.push({theme,mode,label,spendable,fulfiller,owner});
      if(out)await page.screenshot({path:path.join(out,width+'-'+theme+'-deployment-'+mode+'.png'),animations:'disabled',caret:'hide'});
      if(mode==='CHECKING'){
        release();release=null;
        await page.evaluate(()=>window.verifyTask);
      }
      if(mode==='NO_CONTRACT_CODE'){
        const blocked=await page.evaluate(async()=>{
          const before=JSON.stringify(CapitalHub.ops());
          let refusal;
          try{await TurboExecutor.execute('Base','Arc_Mainnet','usdc','80','0x'+'aa'.repeat(20));}
          catch(e){refusal=e.message;}
          showPage('capital-hub');
          return {refusal,unchanged:before===JSON.stringify(CapitalHub.ops())};
        });
        assert.match(blocked.refusal,/No contract/);
        assert(blocked.unchanged);
        await page.locator('#page-capital-hub').waitFor({state:'visible'});
        if(out)await page.screenshot({path:path.join(out,width+'-'+theme+'-independent-hub.png'),animations:'disabled',caret:'hide'});
        await page.evaluate(()=>{showPage('treasury');showTrsSection('vault')});
      }
    }
  }
  console.log(JSON.stringify({width,upgraded,calls:standardCalls,initialChecks,deploymentCalls,scenarios,errors,issues,missing,metrics}));
  assert.deepEqual([errors,issues,missing],[[],[],[]]);
  await page.close();
}
} finally {await browser.close()}
