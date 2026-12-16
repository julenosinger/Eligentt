// Synthetic identity and RPC at the application edge. No provider, wallet,
// signer or API request is allowed to leave this browser fixture.
import {chromium} from 'playwright';
import {serveOffline} from '../offline-assets.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {crc32,deflateRawSync} from 'node:zlib';

// One genuine ZIP/Deflate worksheet and a shared string table, offline.
function workbook(cell){
  const xml='<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1">'+cell+'</c>'+
    '<c r="C1" t="inlineStr"><is><t>USDC</t></is></c></row></sheetData></worksheet>';
  const files=[['xl/worksheets/sheet1.xml',xml],['xl/sharedStrings.xml','<sst><si><t>0x'+'3'.repeat(40)+'</t></si></sst>']];
  const parts=[],index=[];
  let offset=0;
  for(const [name,data] of files){
    const body=deflateRawSync(data),head=Buffer.alloc(30),dir=Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50);head.writeUInt16LE(20,4);head.writeUInt16LE(8,8);
    head.writeUInt32LE(crc32(data),14);head.writeUInt32LE(body.length,18);head.writeUInt32LE(data.length,22);
    head.writeUInt16LE(name.length,26);
    dir.writeUInt32LE(0x02014b50);dir.writeUInt16LE(20,4);head.copy(dir,6,4);
    dir.writeUInt32LE(offset,42);
    parts.push(head,Buffer.from(name),body);index.push(dir,Buffer.from(name));
    offset+=head.length+name.length+body.length;
  }
  const end=Buffer.alloc(22),central=Buffer.concat(index);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(2,8);end.writeUInt16LE(2,10);
  end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
  return [...Buffer.concat([...parts,central,end])];
}
import path from 'node:path';

const browser=await chromium.launch({executablePath:process.env.CHROME_BIN});
const folder=process.argv[2],root=path.resolve(process.argv[3]||'public');
if(folder)fs.mkdirSync(folder,{recursive:true});
const errors=[],writes=[],missing=[];
try{
  for(const [width,locale] of [[360,'pt-BR'],[768,'en-US'],[1440,'en-US']]){
    const page=await browser.newPage({viewport:{width,height:900},locale,serviceWorkers:'block'});
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(req.method()!=='GET' && /^\/api\/(?:agent|auth|payments|gateway\/execute)/.test(url.pathname))writes.push(url.pathname);
      return serveOffline(route,root,missing);
    });
    await page.addInitScript(()=>localStorage.setItem('elligente_owner_mode','1'));
    await page.goto('http://localhost/');
    await page.evaluate(()=>{
      walletAddress='0x'+'5'.repeat(40);
      AuthManager.isAuthenticated=()=>true;
      AuthManager.getProfile=()=>({id:'fixture-A'});
      AgentScheduleExecutor.stop();
      CircleAgent.peekAddress=CircleAgent.getCachedAddress=()=>'0x'+'4'.repeat(40);
      CircleAgent.getStatus=async()=>({ok:true,isPerUser:true,ready:true,chainId:5042,walletAddress:CircleAgent.peekAddress()});
      CircleAgent.getBalance=async()=>({...await CircleAgent.getStatus(),balances:[{token:{symbol:'USDC'},amount:'0.05'}]});
      CircleAgent.formatBalance=()=>({USDC:'0.05'});
      const rpc={
        getNetwork:async()=>({chainId:5042n}),send:async m=>{if(m==='eth_chainId')return '0x13b2';throw Error('No live RPC');},
        getBalance:async()=>50000000000000000n,
        call:async tx=>ethers.toBeHex(tx.data.startsWith('0x70a08231')?50000n:1n,32),
        estimateGas:async()=>50000n,getFeeData:async()=>({maxFeePerGas:2000000000n})
      };
      getCachedProvider=()=>rpc;
      if(typeof RPCManager!=='undefined')RPCManager.getCurrentProvider=()=>rpc;
      AgentWalletManager.getAgentProvider=()=>rpc;
      window.testCalls=[];
      SecureSignerProvider.getSigner=async()=>({address:CircleAgent.peekAddress()});
      SecureSignerProvider.nextNonce=async()=>0;
      SecureSignerProvider.getOperationStatus=async()=>({ok:true,status:'unknown'});
      SecureSignerProvider.broadcast=async(s,p,t,opts)=>{
        testCalls.push([opts.circle.amount,opts.circle.to,opts.checkPermission()]);
        throw new Error('Isolated lost-response fixture');
      };
      dispatchEvent(new Event('autonoma:identity'));
      showPage('autonoma');autonomaInit();autonomaNewChat();
    });
    const capture=async label=>{
      const bounds=await page.evaluate(()=>{
        const visible=[...document.querySelectorAll('.ap-panel')].filter(e=>e.clientWidth);
        return [document.documentElement.scrollWidth-innerWidth,...visible.map(e=>e.scrollWidth-e.clientWidth)];
      });
      assert.ok(bounds.every(v=>v<=1),'Horizontal overflow '+bounds);
      if(folder)await page.screenshot({path:path.join(folder,width+'-'+label+'.png'),animations:'disabled'});
    };
    const say=async text=>{
      const input=page.locator('#aut-input');
      const count=await page.locator('#aut-messages .aut-msg.ai').count();
      await input.fill(text);await input.press('Enter');
      await page.waitForFunction(n=>!document.getElementById('aut-typing') && document.querySelectorAll('#aut-messages .aut-msg.ai').length>n,count);
      return page.locator('#aut-messages .aut-msg.ai').last();
    };
    const review=page.locator('#aut-payment'), grants=page.locator('#aut-permissions');
    await say('Send');
    assert.match(await (await say('Qual é minha wallet?')).innerText(),/0x4444/);
    assert.match(await (await say('Quanto tenho na carteira Circle?')).innerText(),/0.05 USDC/);
    assert.match(await (await say('Continue o pagamento anterior.')).innerText(),/Qual ativo/);
    const draft=await say('Send 0.02 USDC to 0x'+'3'.repeat(40));
    await draft.getByRole('button',{name:'Authorize via AI Smart Wallet'}).click();
    await review.locator('[data-action="permissions"]').click();
    await grants.locator('[data-action="new"]').click();
    assert.equal(await grants.locator('[name="maxPerTx"]').inputValue(),'0.02');
    await capture('dark-permit');
    await grants.locator('button[type="submit"]').click();
    try{await review.locator('[data-action="confirm"]').waitFor({state:'visible'});}
    catch(e){throw Error((await review.innerText())+(await grants.innerText())+e.message);}
    assert.match(await review.innerText(),/0.04987 USDC/);
    assert.equal(await page.evaluate(()=>AIWallet.getIntents().length),0);
    await capture('dark-review');
    await page.evaluate(()=>toggleTheme());
    await capture('light-review');
    await review.locator('[data-action="reserve"]').click();
    await review.locator('input').fill('1');
    await review.locator('[data-action="save"]').click();
    await review.getByText(/Gas reserve exceeds/).first().waitFor();
    assert.equal(await review.locator('[data-action="confirm"]').count(),0);
    await capture('light-reserve');
    await review.locator('[data-action="reserve"]').click();
    await review.locator('input').fill('');
    await review.locator('[data-action="save"]').click();
    await review.locator('[data-action="confirm"]').evaluate(el=>{el.click();el.click();});
    try{await review.getByText(/Pending confirmation/).first().waitFor();}
    catch(e){throw Error((await review.innerText())+JSON.stringify(await page.evaluate(()=>AgentScheduleExecutor.getExecutionLog().map(x=>x.reason)))+e.message);}
    assert.deepEqual(await page.evaluate(()=>testCalls),[['20000','0x'+'3'.repeat(40),true]]);
    assert.equal(await page.evaluate(()=>AIWallet.getIntents().length),1);
    assert.equal(await page.locator('#aut-messages button[onclick*="autReviewDraft"]').count(),0);
    const card=page.locator('#aut-messages [data-payment-receipt]').last();
    await card.waitFor();
    assert.doesNotMatch(await card.innerText(),/Confirmed|Draft|Rascunho/);
    assert.equal(await card.locator('a').count(),0);
    await capture('light-unknown');
    await review.locator('[data-action="refresh"]').click();
    assert.equal(await page.evaluate(()=>testCalls.length),1);
    await page.evaluate(()=>{showPage('aiwallet');AIWallet.showTab('permissions');});
    await page.locator('#aiw-panel-permissions').getByRole('button',{name:'Permission Center'}).click();
    await page.locator('#wallet-permissions').getByText(/1 pending/).first().waitFor();
    await capture('light-wallet');
    // Replace only the read surface with an isolated receipt. No signer
    // callback, backend write, chain activity or remote permission.
    await page.evaluate(()=>{
      const original=AIWallet.getIntents();
      AIWallet.getIntents=()=>original.map(x=>({...x,status:'executed',confirmed:true,txHash:'0x'+'9'.repeat(64)}));
      CircleAgent.refreshCard=async()=>{};
      CircleAgent.getTransactions=async()=>({ok:true,transactions:[]});
      showPage('autonoma');
      dispatchEvent(new Event('agent:payment-status'));
    });
    const link=card.locator('a');
    await link.waitFor();
    assert.equal(await link.getAttribute('href'),'https://explorer.arc.io/tx/0x'+'9'.repeat(64));
    assert.match(await card.innerText(),/Confirmed/);
    assert.equal(await page.locator('#aut-messages button[onclick*="autReviewDraft"]').count(),0);
    assert.equal(await page.evaluate(()=>testCalls.length),1);
    await page.locator('.aut-hist-item.active').evaluate(el=>el.click());
    await link.waitFor();
    assert.match(await card.innerText(),/Confirmed/);
    assert.equal(await page.locator('#aut-messages button[onclick*="autReviewDraft"]').count(),0);
    await capture('light-fixture-receipt');
    if(width===360){
      const amounts=await page.evaluate(async inputs=>{
        const results=[];
        for(const input of inputs){
          try{
            const parsed=await AutonomaDocIntel.workbook(new Uint8Array(input).buffer);
            results.push(String(parsed.rows[0]._rawAmount));
          }catch(e){results.push(e.message);}
        }
        return results;
      },[workbook('<v>0.000001</v>'),workbook('<f>2+2</f><v>4</v>')]);
      assert.deepEqual(amounts,['1','Use visible literal values']);
    }
    console.log(JSON.stringify({width,locale,confirmed:false,syntheticReceipt:true,simulatedRequests:1}));
    await page.close();
  }
  assert.deepEqual({errors,writes,missing},{errors:[],writes:[],missing:[]});
}finally{await browser.close();}
