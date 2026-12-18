// Real input, events and renders. No provider or network write is allowed.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { serveOffline } from '../offline-assets.mjs';

const out=process.argv[2];
if(out)fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
const errors=[],missing=[],writes=[];
try{
  for(const width of [320,360,375,390,430,768,1024,1366,1440,1920,2560]){
    const page=await browser.newPage({viewport:{width,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.route('**/*',route=>{
      const r=route.request(),path=new URL(r.url()).pathname;
      if(r.method()!=='GET'&&/^\/api\/(agent-signer|agent\/|payments|gateway\/execute)/.test(path))writes.push(path);
      return serveOffline(route,undefined,missing);
    });
    await page.addInitScript(()=>localStorage.setItem('elligente_owner_mode','1'));
    await page.goto('http://localhost/');
    await page.evaluate(()=>{
      walletAddress='0x'+'5'.repeat(40);
      AgentScheduleExecutor.stop();
      CircleAgent.peekAddress=CircleAgent.getCachedAddress=()=>'0x'+'4'.repeat(40);
      dispatchEvent(new Event('autonoma:identity'));
      showPage('autonoma');autonomaInit();
    });
    await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important}'});
    const input=page.locator('#aut-input'),all=page.locator('#aut-messages .aut-route'),card=all.last();
    const turn=async(text,matcher)=>{
      const n=await page.locator('#aut-messages .aut-msg.ai').count();
      if(text){await input.fill(text);await input.press('Enter');}
      else await card.getByRole('button',{name:'Cancel',exact:true}).click();
      await page.waitForFunction(n=>!document.getElementById('aut-typing')&&
        document.querySelectorAll('#aut-messages .aut-msg.ai').length>n,n);
      const reply=page.locator('#aut-messages .aut-msg.ai').last();
      assert.match(await reply.innerText(),matcher);
      assert.equal(await reply.locator('.aut-route').count(),1);
      assert.equal(await page.getByRole('button',{name:/^Confirm (Swap|Bridge|payments|approval)$/}).count(),0);
    };
    for(const theme of ['dark','light']){
      await page.evaluate(t=>{
        if((document.documentElement.dataset.theme||'dark')!==t)toggleTheme();
        autonomaNewChat();
      },theme);
      const snapshot=async op=>{
        await card.scrollIntoViewIfNeeded();
        const box=await card.boundingBox();
        assert.ok(box&&box.x>=-1&&box.x+box.width<=width+1&&box.height>50,JSON.stringify({op,width,box}));
        assert.ok(await card.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
        const layout=await card.evaluate(e=>{
          const parent=e.closest('.aut-msg-body'),css=getComputedStyle(parent);
          const usable=parent.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);
          const buttons=[...e.querySelectorAll('button')].filter(b=>b.clientWidth);
          return {ratio:e.getBoundingClientRect().width/usable,
            fit:buttons.every(b=>b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1&&
              (innerWidth>768||b.getBoundingClientRect().height>=44))};
        });
        assert.ok(layout.ratio>=.98&&layout.ratio<=1.01&&layout.fit,JSON.stringify({op,width,theme,layout}));
        assert.ok(await input.isVisible());
        if(out)await page.screenshot({path:out+'/'+width+'-'+theme+'-'+op+'.png'});
      };
      await turn('Troque 10 USDC por EURC.',/SWAP REVIEW/);
      await turn('Change amount to 7.5',/7\.5 USDC/);
      assert.equal(await all.count(),1);
      const source=page.locator('#aut-messages .aut-msg.ai').last().getByRole('button',{name:'Source'});
      await source.click();
      assert.match(await page.locator('#aut-messages .aut-msg.ai').last().innerText(),/Local draft/);
      await source.click();
      await snapshot('swap');
      await turn(null,/Cancelled/);
      await turn('Bridge 5 USDC from Arc to Base',/BRIDGE REVIEW/);
      await snapshot('bridge');
      await turn(null,/Cancelled/);
      await turn('Divida 1 USDC entre '+[1,2,3].map(n=>'0x'+String(n).repeat(40)).join(', '),/0\.000001 USDC/);
      await card.locator('summary').click();
      assert.equal(await card.locator('li').count(),3);
      await snapshot('batch');
      await turn('Retire o último e recalcule.',/1 USDC/);
      assert.equal(await card.locator('li').count(),2);
      assert.equal(await all.count(),3);
      await turn(null,/Cancelled/);
      console.log(width,theme,'swap, edit, bridge, split, recalculate, cancel');
    }
    if(width===390){
      // No injected browser wallet. The only signer is a fixture that returns
      // an indeterminate result. A second click or queue visit must not retry it.
      await page.evaluate(()=>{
        autonomaNewChat();
        const account='0x'+'5'.repeat(40),router='0x'+'7'.repeat(40),data='0x0011223344';
        const p={send:async()=>5042,getBalance:async()=>100n*10n**18n,
          estimateGas:async()=>30000n,getFeeData:async()=>({gasPrice:2n}),getCode:async()=>'0x0102'};
        window.fixtureSends=0;
        window.__App={walletAddress:account,activeChainId:5042,provider:p,signer:{
          getAddress:async()=>account,sendTransaction:async()=>{window.fixtureSends++;throw Error('Synthetic disconnect');}}};
        window.getChainProvider=async()=>p;
        window.ethers={...window.ethers,Contract:class{
          decimals(){return 6n;}balanceOf(){return 100000000n;}allowance(){return 100000000n;}
        }};
        window.SwapAggregator={getBestQuote:async opts=>{
          const tokens=getChainById(5042).tokens;
          const action={fromToken:tokens.USDC,toToken:tokens.EURC,fromAmount:String(opts.amountInRaw),
            fromChainId:5042,toChainId:5042,fromAddress:account,toAddress:account};
          const transactionRequest={from:account,to:router,data,value:'0x0',chainId:5042};
          const estimate={approvalAddress:router,toAmount:'9100000',toAmountMin:'9099999'};
          const route={id:'synthetic-step',tool:'fixture',action,transactionRequest,estimate};
          return {quotes:[{...opts,source:'lifi',ok:true,executable:true,expectedOutRaw:9100000n,minOutRaw:9099999n,
            spender:router,to:router,calldata:data,route,expiresAt:Date.now()+30000}]};
        }};
      });
      await turn('Swap 10 USDC to EURC using my connected wallet',/Ready for review/);
      await card.getByRole('button',{name:'Review Swap'}).click();
      const confirm=card.getByRole('button',{name:'Confirm Swap'});
      assert.equal(await page.evaluate(()=>window.fixtureSends),0);
      await confirm.click();
      await page.waitForFunction(()=>window.fixtureSends===1&&window.autRouteQueue().length===1);
      await page.waitForFunction(()=>document.querySelector('.aut-route')?.innerText.includes('Pending verification'));
      await page.evaluate(()=>{showPage('queue');renderQueue();});
      const view=page.locator('#queue-tbody').getByRole('button',{name:'View in chat'});
      assert.equal(await view.count(),1);
      await view.click();
      assert.equal(await confirm.count(),0);
      assert.equal(await page.evaluate(()=>window.fixtureSends),1);
      console.log('Offline signer disconnect, scoped Queue, no replay');
    }
    await page.close();
  }
  assert.deepEqual({errors,missing,writes},{errors:[],missing:[],writes:[]});
}finally{await browser.close();}
