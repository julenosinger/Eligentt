// Real chat controls, authorization, policy, calldata and receipt checks.
// All identities and external financial adapters are isolated on localhost.
import {chromium} from 'playwright';
import {serveOffline} from '../offline-assets.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
const out=process.argv[2],root=path.resolve(process.argv[3]||'public');
if(out)fs.mkdirSync(out,{recursive:true});
const errors=[],writes=[],missing=[],payee='0x'+'7'.repeat(40);
try{
  for(const width of [1440,320,375,390,768,1024,1366,1920,2560]){
    const page=await browser.newPage({viewport:{width,height:1000},serviceWorkers:'block'});
    page.setDefaultTimeout(6500);
    page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.route('**/*',route=>{
      const r=route.request(),url=new URL(r.url());
      if(url.hostname==='iris-api.circle.com'){
        if(r.method()!=='GET')writes.push(url.pathname);
        return route.fulfill({json:url.pathname.includes('messages')?{messages:[]}:
          [{finalityThreshold:2000,minimumFee:0,forwardFee:{med:52500}}],headers:{'access-control-allow-origin':'*'}});
      }
      if(r.method()!=='GET'&&/^\/api\/(agent-signer|agent\/|payments|gateway\/execute)/.test(url.pathname))writes.push(url.pathname);
      return serveOffline(route,root,missing);
    });
    await page.addInitScript(payee=>{
      localStorage.setItem('elligente_owner_mode','1');
      window.addEventListener('DOMContentLoaded',()=>{
        window.recipientReady=window.ContractRegistry?.isKnown(payee);
      },{once:true});
    },payee);
    await page.goto('http://localhost/');
    assert.equal(await page.evaluate(()=>window.recipientReady),true,'recipient classification at DOM ready');
    await page.evaluate(payee=>{
      walletAddress='0x'+'5'.repeat(40);
      AuthManager.isAuthenticated=()=>true;
      AuthManager.getProfile=()=>({id:'isolated-chat'});
      AgentScheduleExecutor.stop();
      const a='0x'+'4'.repeat(40);
      CircleAgent.peekAddress=CircleAgent.getCachedAddress=()=>a;
      CircleAgent.resolveAddress=async()=>a;
      CircleAgent.getStatus=async()=>({ok:true,isPerUser:true,ready:true,chainId:5042,walletAddress:a});
      CircleAgent.getBalance=async()=>({...await CircleAgent.getStatus(),balances:[{token:{symbol:'USDC'},amount:'20'}]});
      CircleAgent.formatBalance=()=>({USDC:'20'});
      window.calls=[];window.inspections=[];
      const rpc=id=>({
        getNetwork:async()=>({chainId:BigInt(id)}),send:async method=>{
          if(method==='eth_chainId')return ethers.toBeHex(id);
          throw Error('Unexpected '+method);
        },
        getCode:async addr=>addr===walletAddress?'0x':'0x0102',
        getBalance:async()=>20n*10n**18n,
        getTransactionReceipt:async()=>null,getTransaction:async()=>null,
        call:async tx=>{
          const sig=tx.data.slice(0,10),conf=ElligenteCCTP.CCTP_CONFIG[5042];
          if(sig===ethers.id('localDomain()').slice(0,10))return ethers.toBeHex(BridgeKitRouter.getDomain(id),32);
          if(sig===ethers.id('remoteTokenMessengers(uint32)').slice(0,10))return ethers.zeroPadValue(conf.tokenMessenger,32);
          if(sig===ethers.id('localMessageTransmitter()').slice(0,10))return ethers.zeroPadValue(conf.messageTransmitter,32);
          return ethers.toBeHex(sig==='0x313ce567'?6n:20000000n,32);
        },
        estimateGas:async()=>71000n,getFeeData:async()=>({maxFeePerGas:2000000000n})
      });
      getCachedProvider=url=>rpc(url===ElligenteCCTP.CCTP_CONFIG[8453].rpc?8453:5042);
      getChainProvider=async id=>rpc(id);
      provider=rpc(5042);
      signer={getAddress:async()=>walletAddress,sendTransaction:async()=>{calls.push('unexpected personal');throw Error('Isolated');}};
      AgentWalletManager.getAgentProvider=()=>provider;
      if(typeof RPCManager!=='undefined')RPCManager.getCurrentProvider=()=>provider;
      SecureSignerProvider.getSigner=async()=>({address:a,isRemote:true});
      SecureSignerProvider.isCircleMode=()=>true;
      SecureSignerProvider.nextNonce=async()=>0;
      SecureSignerProvider.getOperationStatus=async()=>({ok:true,status:'unknown'});
      SecureSignerProvider.broadcast=async(s,p,t,opts)=>{
        calls.push([opts.operation,opts.circle.type,opts.circle.amount,opts.destination,opts.checkPermission()]);
        throw Error('Isolated missing response');
      };
      for(const [obj,fn] of [[AIWallet,'validateIntent'],[AutonomaExecutionGate,'authorizeAutonomaExecution']]){
        const f=obj[fn];
        if(!Object.isFrozen(obj))obj[fn]=async(...args)=>{
          const r=await f.apply(obj,args);
          inspections.push([fn,r.valid??r.ok,r.reason||'',r.checks?.filter(x=>!x.passed).map(x=>x.name+" "+x.reason)]);return r;
        };
      }
      dispatchEvent(new Event('autonoma:identity'));
      showPage('autonoma');autonomaInit();
    },payee);
    await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}'});
    const input=page.locator('#aut-input'),reply=page.locator('#aut-messages .aut-msg.ai').last();
    const card=reply.locator('.aut-route'),grants=page.locator('#aut-permissions');
    const click=async(name,area=card)=>{
      const button=area.getByRole('button',{name,exact:true});
      await button.evaluate(b=>b.scrollIntoView({block:'center',behavior:'instant'}));
      await button.click();
    };
    const turn=async(text,pattern)=>{
      const count=await page.locator('#aut-messages .aut-msg.ai').count();
      if(typeof text==='function')await text();
      else{await input.fill(text);await input.press('Enter');}
      await page.waitForFunction(n=>!document.getElementById('aut-typing')&&
        document.querySelectorAll('#aut-messages .aut-msg.ai').length>n,count);
      assert.match(await reply.innerText(),pattern);
    };
    for(const theme of ['dark','light']){
      const snap=async(name,el=card)=>{
        await el.scrollIntoViewIfNeeded();
        const metrics=await el.evaluate(e=>{
          const b=e.getBoundingClientRect(),p=e.closest('.aut-msg-body')||e.parentElement;
          const css=getComputedStyle(p),space=p.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);
          const btns=[...e.querySelectorAll('button')].map(x=>x.getBoundingClientRect()).filter(x=>x.width);
          const overlap=btns.some((x,i)=>btns.slice(i+1).some(y=>
            Math.min(x.right,y.right)>Math.max(x.left,y.left)+1&&Math.min(x.bottom,y.bottom)>Math.max(x.top,y.top)+1));
          return {space,width:b.width,height:b.height,overflow:e.scrollWidth-e.clientWidth,
            right:b.right,overlap,lines:new Set(btns.map(x=>x.y)).size};
        });
        console.log(JSON.stringify({width,theme,name,metrics}));
        assert.ok(metrics.width>=metrics.space*.98&&metrics.overflow<=1&&!metrics.overlap&&metrics.right<=width+1,JSON.stringify(metrics));
        if(out)await el.screenshot({path:path.join(out,width+'-'+theme+'-'+name+'.png')});
      };
      try{
        await page.evaluate(theme=>{
          if((document.documentElement.dataset.theme||'dark')!==theme)toggleTheme();
          autonomaNewChat();
        },theme);
        await turn('bridge 1 usdc to base',/BRIDGE REVIEW/);
        await snap('wallet');
        await turn(()=>click('Circle wallet'),/Another Wallet/);
        assert.equal(await card.getByText('My Circle Wallet',{exact:true}).count(),0);
        await snap('target');
        await turn(()=>click('My Connected Wallet'),/Circle CCTP V2/);
        assert.match(await card.innerText(),/Circle AI Smart Wallet/);
        await snap('bridge');
        await turn('Actually make it 0.5 USDC.',/0.5 USDC/);
        await turn('Use CCTP V2.',/Manual claim/);
        await turn('Change destination to Arbitrum.',/Arbitrum/);
        await turn('Envie 1 USDC para '+payee+' na Base.',/CROSS-CHAIN PAYMENT REVIEW/);
        await turn(()=>click('Circle wallet'),/Circle CCTP V2/);
        await snap('cross');
        if(width===1440){
          await click('Source',reply);
          assert.match(await reply.innerText(),/Circle CCTP V2 · quoted/);
          assert.match(await reply.innerText(),/LI\.FI · /);
          await snap('source',card);
          await click('Source',reply);
        }
        await click('Review routes');
        await snap('comparison');
        if(width===1440&&theme==='light'){
          await turn(()=>click('Route 2 · Circle CCTP V2 · Standard · Forwarding'),/0.9475 USDC/);
          await snap('forwarding');
          await turn('Use o CCTP da Circle.',/Manual claim/);
        }else await card.locator('summary').click();
        if(width===1440&&theme==='dark'){
          await click('Review permissions');
          await grants.locator('[data-action=new]').click();
          assert.equal(await page.locator('#aut-messages #aut-permissions').count(),1);
          assert.equal(await grants.locator('[name=recipients]').inputValue(),payee);
          assert.equal(await grants.locator('[name=maxSpending]').inputValue(),'1');
          assert.deepEqual(await grants.locator('[name=Operations]:checked').evaluateAll(xs=>xs.map(x=>x.value)),['crosschain']);
          if(out)await grants.screenshot({path:path.join(out,'permission.png')});
          await turn(()=>grants.locator('button[type=submit]').click(),/Review Cross-chain payment/);
          assert.deepEqual(await page.evaluate(()=>calls),[]);
          await click('Review Cross-chain payment');
          await snap('consent');
          await click('Confirm Cross-chain payment');
          await card.getByText('Pending verification',{exact:true}).first().waitFor();
          await turn('O destinatário recebeu?',/Pending verification/);
          assert.deepEqual(await page.evaluate(()=>calls),[['crosschain','reviewedCctp','1000000',payee,true]]);
          await snap('uncertain');
        }else await turn(()=>click('Cancel'),/Cancelled/);
        for(const amount of ['0,02','0.02']){
          await turn('send '+amount+' usdc to '+payee,/Authorize via AI Smart Wallet/);
          assert.doesNotMatch(await reply.innerText(),/BATCH PAYMENT REVIEW|BRIDGE REVIEW|CROSS-CHAIN PAYMENT REVIEW/);
        }
        await turn('bridge 1 usdc to base',/BRIDGE REVIEW/);
        await turn(()=>click('Connected wallet'),/Circle CCTP V2/);
        await click('Review Bridge');
        assert.equal(await card.getByRole('button',{name:'Confirm Bridge'}).count(),1);
        await turn(()=>click('Cancel'),/Cancelled/);
        if(width===1440){
          await turn('Divida 1 USDC entre '+payee+', 0x'+'2'.repeat(40),/BATCH PAYMENT REVIEW/);
          await turn(()=>click('Cancel'),/Cancelled/);
        }
        await turn('Send 1 USDC to '+payee+' on Base.',/CROSS-CHAIN PAYMENT REVIEW/);
        await turn('Swap 1 USDC to EURC',/SWAP REVIEW/);
        await turn(()=>click('Cancel'),/Cancelled/);
      }catch(error){
        console.error(width,theme,(await reply.innerText()).slice(0,1050),(await grants.innerText()).slice(0,350),
          await page.evaluate(()=>JSON.stringify({inspections,calls})),errors);
        throw error;
      }
    }
    await page.close();
  }
  assert.deepEqual({errors,writes,missing},{errors:[],writes:[],missing:[]});
  console.log('Verified 18 combinations. No live financial requests, page errors or missing assets.');
}finally{await browser.close()}
