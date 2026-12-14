import fs from 'node:fs';
import vm from 'node:vm';
import { describe,it,expect,vi } from 'vitest';
import { ethers as eth } from 'ethers';
import { config, balances, fixture, hex, proof, event, T } from './treasury-fixtures.js';
import { onRequestGet as prices } from '../functions/api/treasury/quotes.js';
import { onRequestGet as fees } from '../functions/api/treasury/fees.js';
import { getQuote } from '../functions/api/core/quote-engine.mjs';
import { RELAYER_CONFIG as relay } from '../functions/api/shared-config.mjs';

const reload=f=>fixture(JSON.parse(JSON.stringify(f.s)));
async function reserved(){
  const f=fixture();
  await f.engine.refresh('usdc');
  f.engine.reserve('id','usdc','80000000');
  return f;
}
describe('Treasury 1.1',()=>{
  it('01 refreshes independently with pinned metadata',async()=>{
    const f=fixture();
    expect(f.engine.info('usdc').status).toBe('UNKNOWN');
    const pending=f.all();
    expect(f.engine.info('usdc').status).toBe('LOADING');
    await pending;
    for(const a of T.assets)expect(f.engine.info(a)).toMatchObject({status:'FRESH',asset:a,atomic:balances[a],
      decimals:T.decimals[a],block:10,chainId:5042,token:config.tokens[a],vault:config.vault,success:f.time,source:'proxy'});
  });
  it.each([['02','usdc','eurc'],['03','eurc','cirbtc']])('%s %s failure while %s succeeds',async(_,a,b)=>{
    const f=fixture();await f.all();
    const last=f.time;f.time+=2000;f.fail.add(a);
    await f.all();
    expect(f.engine.info(a)).toMatchObject({status:'STALE',success:last,attempt:f.time,atomic:balances[a]});
    expect(f.engine.metrics(a).available).toBeNull();
    expect(f.engine.info(b)).toMatchObject({status:'FRESH',success:f.time});
    await expect(f.engine.requireFresh(b,'1')).resolves.toMatchObject({spendable:true});
  });
  it('04 distinguishes unknown RPC errors and confirmed zero',async()=>{
    const f=fixture();f.fail.add('usdc');
    await f.all();expect(f.engine.metrics('usdc')).toMatchObject({status:'ERROR',available:null,total:null});
    f.fail.clear();await f.all();f.raw.usdc='0';f.block++;await f.all();
    expect(f.engine.metrics('usdc')).toMatchObject({status:'FRESH',availableAtomic:'0',total:0});
  });
  it('05 rejects stale evidence before execution, including from the same clock tick',async()=>{
    const f=fixture();await f.all();f.fail.add('usdc');
    const execute=vi.fn();
    await expect(f.engine.requireFresh('usdc','80000000').then(execute)).rejects.toThrow('RPC');
    expect(execute).not.toHaveBeenCalled();
    expect(f.calls.slice(-2)).toEqual([['usdc','proxy'],['usdc','direct']]);
  });
  it('06 mandatory Turbo 100 → failure → 40 → 100, no stale payment',async()=>{
    const f=fixture(),commit=vi.fn();
    await f.all();expect(f.engine.metrics('usdc').available).toBe(100);
    f.fail.add('usdc');f.time++;await f.all();
    expect(f.engine.info('usdc').status).toBe('STALE');
    for(const a of ['eurc','cirbtc'])expect(f.engine.info(a).status).toBe('FRESH');
    const tryPay=()=>f.engine.requireFresh('usdc','80000000').then(commit);
    await expect(tryPay()).rejects.toThrow('RPC');
    f.fail.clear();f.raw.usdc='40000000';f.block++;
    const request=tryPay();expect(f.engine.info('usdc').status).toBe('RECOVERING');
    await expect(request).rejects.toThrow('INSUFFICIENT_LIQUIDITY');
    expect(commit).not.toHaveBeenCalled();
    f.raw.usdc='100000000';f.block++;await tryPay();
    expect(commit).toHaveBeenCalledTimes(1);
  });
  it.each([['07','newer'],['08','chain'],['09','wallet']])('%s invalidates inflight request on %s change',async(_,kind)=>{
    const f=fixture(),read=f.read;
    let resolve;
    f.read=()=>new Promise(done=>{resolve=done;});
    const p=f.engine.refresh('usdc');
    expect(f.engine.refresh('usdc')).toBe(p);
    f.read=read;
    if(kind==='chain')f.chain=8453;
    if(kind==='wallet')f.wallet='B';
    await f.engine.refresh('usdc',true);
    resolve({...f.response('usdc'),atomic:'1',reported:'1'});
    await expect(p).rejects.toThrow('Obsolete');
    expect(f.engine.metrics('usdc').available).toBe(100);
  });
  it.each([{chainId:5042002},{vault:hex('b',20)},{token:config.tokens.cirbtc},{block:9},{blockHash:hex('b')},{blockTime:0}])('10 rejects incorrect block or identity %j',async patch=>{
    const f=fixture();await f.all();
    f.read=async a=>({...f.response(a),...patch});
    await f.all();expect(f.engine.metrics('usdc').spendable).toBe(false);
  });
  it('11 reload with paid principal awaits settlement without deducting it again',async()=>{
    const f=await reserved();f.engine.transition('id','paid',proof);
    const r=reload(f);expect(r.engine.metrics('usdc').spendable).toBe(false);
    r.raw.usdc='20800000';r.block++;await r.all();
    expect(r.engine.metrics('usdc')).toMatchObject({pendingSettlement:80,availableAtomic:'20800000'});
  });
  it('12 legacy pending repayment survives reload and requires reconciliation only for its asset',async()=>{
    const f=reload(fixture({pendingRepaymentAmounts:{usdc:'5'}}));await f.all();
    expect(f.engine.metrics('usdc')).toMatchObject({pendingRepayment:5,availableAtomic:null,reconciliation:'Unmatched legacy commitments'});
    expect(f.engine.metrics('eurc').available).toBe(10);
  });
  it('13 one fulfillment receipt cannot pay two operations or replay',async()=>{
    const f=await reserved();f.engine.reserve('id2','usdc','1');
    expect(f.engine.transition('id','paid',proof)).toBe(true);
    expect(f.engine.transition('id','paid',proof)).toBe(false);
    expect(()=>f.engine.transition('id2','paid',proof)).toThrow('already attributed');
    expect(f.engine.metrics('usdc').spendable).toBe(false);
  });
  it('14 duplicate fee events across aliases, statuses and reloads',()=>{
    const f=fixture();
    T.addEvent(f.s,config,{...event,status:'pending',txHash:null});
    expect(T.totals(f.s).usdc).toBe('0');
    expect(T.addEvent(f.s,config,event)).toBe(true);
    const r=reload(f);
    expect(T.addEvent(r.s,config,{...event,operation:'alias'})).toBe(false);
    expect(T.totals(r.s).usdc).toBe('1000000');
    expect(()=>T.addEvent(r.s,config,{...event,atomic:'23'})).toThrow();
  });
  it('15 competing reservations cannot overspend or reserve twice',async()=>{
    const f=fixture();await f.all();
    const results=await Promise.allSettled(['a','b'].map(async id=>f.engine.reserve(id,'usdc','80000000')));
    expect(results.map(r=>r.status)).toEqual(['fulfilled','rejected']);
    expect(f.engine.metrics('usdc').available).toBe(20);
    expect(()=>f.engine.reserve('a','usdc','1')).toThrow('Duplicate');
    expect(f.engine.transition('a','released')).toBe(true);
    expect(f.engine.transition('a','released')).toBe(false);
    expect(f.engine.metrics('usdc').available).toBe(100);
  });
  it('16 insufficient by one atom and expired reservation window',async()=>{
    const f=fixture();
    await expect(f.engine.requireFresh('usdc','100000001')).rejects.toThrow('INSUFFICIENT');
    f.time+=5000;expect(()=>f.engine.reserve('id','usdc','1')).toThrow('fresh');
  });
  it.each(Object.entries(T.decimals))('17 one atomic %s at %i decimals',(a,d)=>{
    const text='0.'+'0'.repeat(d-1)+'1';
    expect(T.parse(text,d)).toBe(1n);expect(T.format(1n,d)).toBe(text);
    expect(()=>T.parse(text+'0',d)).toThrow();
  });
  it('18 large quantities, uint256 max, exact repeated sums and JSON',()=>{
    const max=(1n<<256n)-1n;expect(T.parse(T.format(max,18),18)).toBe(max);
    expect(()=>T.uint(max+1n)).toThrow();
    const n=T.parse('9007199254740993.00000001',8);
    let total=n;for(let i=0;i<1000;i++)total+=123n;
    for(let i=0;i<1000;i++)total-=123n;
    expect(T.uint(JSON.parse(JSON.stringify(String(total))))).toBe(n);
    for(const bad of ['-1','1e6','1.','+.1','',NaN,Infinity,2**54,' 2'])expect(()=>T.parse(bad,6)).toThrow();
  });
  it('19 multi-asset categories remain quantities until conversion',async()=>{
    const f=fixture();await f.engine.updatePrices();
    for(const [i,asset] of T.assets.entries())T.addEvent(f.s,config,{...event,asset,index:i,atomic:['1000000','2000000','100000'][i]});
    expect(T.totals(f.s,'turbo')).toEqual({usdc:'1000000',eurc:'2000000',cirbtc:'100000'});
    expect(f.engine.value(T.totals(f.s)).value).toBe('103.20');
    expect(f.engine.value(balances).value).toBe('211.00');
  });
  it('20 price outage does not block validated native liquidity',async()=>{
    const f=fixture();f.prices=async()=>{throw Error('outage');};
    await f.engine.updatePrices();
    expect(f.engine.quoteStatus().error).toBe('outage');
    expect(f.engine.value(balances).value).toBeNull();
    await expect(f.engine.requireFresh('usdc','50')).resolves.toMatchObject({spendable:true});
  });
  it('21 stale prices expire and recover, requests coalesce',async()=>{
    const f=fixture();const p=f.engine.updatePrices();expect(f.engine.updatePrices()).toBe(p);await p;
    f.time+=120000;expect(f.engine.value(balances).complete).toBe(false);
    await f.engine.updatePrices();expect(f.engine.value(balances).complete).toBe(true);
  });
  it('22 partial valuation excludes missing BTC and never imputes stablecoin parity',async()=>{
    const f=fixture();f.prices=async()=>[{...f.list()[0],price:'0.98'},f.list()[1]];
    await f.engine.updatePrices();expect(f.engine.value(balances)).toMatchObject({value:'109.00',complete:false,missing:['cirbtc']});
  });
  it.each([{price:'0'},{price:'-1'},{price:'NaN'},{price:''},{id:'bitcoin'},{currency:'EUR'},{token:config.tokens.eurc},{timestamp:1},{proxy:true}])('23 rejects oracle %j',bad=>{
    const f=fixture();expect(()=>T.quote({...f.list()[0],...bad},config,f.time)).toThrow();
  });
  it('24 duplicate recovery polls share one task and later polls can retry',async()=>{
    const {engine:e}=fixture(),fn=vi.fn(async()=>1);
    await Promise.all([e.once('id',fn),e.once('id',fn)]);expect(fn).toHaveBeenCalledTimes(1);
    await e.once('id',fn);expect(fn).toHaveBeenCalledTimes(2);
  });
  it('25 migration twice, rollback and malformed partial data',()=>{
    const old={cacheVersion:2,intents:[{id:'a',txHash:hex('3')}],fees:{turbo:1.001},chainBalances:{usdc:'100'},rebalConfig:{enabled:true}};
    const original=JSON.stringify(old),store=new Map([['v2',original]]);
    const db=T.storage({getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)},config,'v2');
    const a=db.load();expect(db.load()).toEqual(a);
    expect(a).toMatchObject({legacy:{fees:old.fees,balances:old.chainBalances,classification:'unreconciled'},intents:old.intents,rebalConfig:old.rebalConfig});
    expect(JSON.parse(store.get('v2'))).toEqual(old);
    for(const broken of ['{','{}','null',JSON.stringify({...a,holds:{bad:{}}})]){
      store.set(db.key,broken);expect(()=>db.load()).toThrow();expect(store.get(db.key)).toBe(broken);
    }
    expect(store.get('v2')).toBe(original);
  });
  it('26 chain, contract and token isolation with shared wallet-independent pool',()=>{
    const f=fixture();
    for(const patch of [{environment:'testnet',chainId:5042002},{vault:hex('a',20)},{tokens:{...config.tokens,usdc:hex('b',20)}}]){
      expect(()=>T.migrate(f.s,{...config,...patch})).toThrow();
    }
    expect(T.scope({...config,wallet:'B'})).toBe(f.s.scope);
  });
  it('27 gross versus reported, including impossible negative balances',()=>{
    const totals={total:'100',locked:'10',settlement:'10',repayment:'5'};
    expect(T.available(totals).available).toBe('75');
    expect(T.available({...totals,reported:'75'}).available).toBe('75');
    for(const x of [{total:'1'},{reported:'101'},{local:'76'}])expect(T.available({...totals,...x})).toEqual({reconcile:true,available:null});
  });
  it('28 subtracts only unmatched local holds, detects conflicting views',async()=>{
    const f=fixture();
    const breakdown={locked:'10000000',pending:'15000000',fees:'1',available:'75000000'};
    f.read=async a=>({...f.response(a),reported:'75000000',breakdown:{...breakdown}});
    await f.engine.refresh('usdc');f.engine.reserve('new','usdc','5000000');
    expect(f.engine.metrics('usdc').available).toBe(70);
    breakdown.available='74000000';await f.engine.refresh('usdc');
    expect(f.engine.metrics('usdc').reconciliation).toMatch(/Conflicting/);
  });
  it('29 reverted payout and invalidated fees cannot count as confirmed',async()=>{
    const f=await reserved();
    expect(()=>f.engine.transition('id','paid',{...proof,status:0})).toThrow();
    T.addEvent(f.s,config,event);T.addEvent(f.s,config,{...event,status:'reversed',operation:'alias'});
    expect(T.totals(f.s).usdc).toBe('0');
    expect(T.addEvent(f.s,config,event)).toBe(false);
    expect(T.totals(f.s,null,'reversed').usdc).toBe('1000000');
  });
  it('30 idempotent reconciliation after reload',async()=>{
    const f=await reserved();f.engine.transition('id','paid',proof);
    const mint={...proof,txHash:hex('c'),block:11};
    expect(f.engine.transition('id','settled',mint)).toBe(true);
    const r=reload(f);expect(r.engine.transition('id','settled',mint)).toBe(false);
    await r.all();expect(r.engine.metrics('usdc').spendable).toBe(false);
    r.block=11;await r.all();expect(r.engine.metrics('usdc').available).toBe(100);
  });
  it('uses contract basis point truncation and exact Core amounts',()=>{
    expect(T.fee(99n,100)).toBe(0n);expect(T.fee(100n,100)).toBe(1n);
    expect(T.split('1.000099','usdc',100,5)).toMatchObject({feeAtomic:'10000',netAmount:'0.990099',settleFee:'0.000495'});
    expect(getQuote({amount:'0.000099',token:'usdc'})).toMatchObject({feeAtomic:'0',liquidityConfirmed:false,availableAtomic:null});
    expect(getQuote({amount:'9007199254740993.00000001',token:'cirbtc'}).grossAtomic).toBe('900719925474099300000001');
  });
  it('timeouts abort both attempts and record health',async()=>{
    const f=fixture({}, {timeout:5});const signals=[];
    f.read=(a,p,s)=>{signals.push(s);return new Promise(()=>{});};
    expect((await f.engine.refresh('eurc')).status).toBe('ERROR');
    expect(signals).toHaveLength(2);expect(signals.every(s=>s.aborted)).toBe(true);
    expect(f.engine.health['eurc:direct'].ok).toBe(false);
  });
});

describe('Receipt and source binding without a wallet',()=>{
  const token=relay.CHAIN_REGISTRY[8453].tokens.USDC.address, vault=relay.TREASURY_VAULT;
  const messenger=relay.TOKEN_MESSENGER,transmitter=relay.MESSAGE_TRANSMITTER;
  const arcToken=relay.ASSETS.usdc,recipient=hex('b',20),sender=hex('a',20),txHash=hex('3');
  const intent=T.burnId(eth,8453,txHash);
  const abi=eth.AbiCoder.defaultAbiCoder(),pad=a=>eth.zeroPadValue(a,32);
  const amount='80000000', charge='800000';
  const hook=T.recipientHook(eth,recipient);
  function payload(nonce){
    const b=Buffer.alloc(376);
    for(const [i,n] of [[0,1],[4,6],[8,26],[140,2000],[148,1]])b.writeUInt32BE(n,i);
    for(const [i,v] of [[12,nonce],[44,pad(messenger)],[76,pad(messenger)],[248,pad(sender)],[152,pad(token)],[184,pad(vault)],[216,eth.toBeHex(amount,32)],[280,eth.toBeHex(500000,32)]]){
      b.set(eth.getBytes(v),i);
    }
    return eth.concat([b,hook]);
  }
  const data=payload(hex('d'));
  const expected={vault,amount,domain:6,token,transmitter,arcToken,payload:data,memoContract:relay.MEMO_CONTRACT};
  const args=[amount,26,pad(vault),token,eth.ZeroHash,500000,2000];
  const burnTx={blockHash:hex('c'),hash:txHash,to:messenger,from:sender,chainId:8453n,
    data:new eth.Interface(T.burnABI).encodeFunctionData('depositForBurnWithHook',[...args,hook])};
  const receipt={blockHash:hex('c'),hash:txHash,status:1,to:messenger,from:sender,blockNumber:10,logs:[
    {address:transmitter,topics:[eth.id('MessageSent(bytes)')],data:abi.encode(['bytes'],[payload(eth.ZeroHash)])}]};
  const burn={...expected,tx:burnTx,receipt,source:8453,messenger,recipient,intent,txHash};
  it('binds XC recipient, rejects wrong domain, amount, caller substitution, and reverted burn',()=>{
    expect(T.verifyBurn(eth,burn)).toBe(payload(eth.ZeroHash));
    for(const patch of [{domain:0},{recipient:sender},{amount:'1'},{source:1},{intent:hex('5')},{receipt:{...receipt,status:0}},
      {token:arcToken},{vault:sender},{receipt:{...receipt,logs:[]}},{receipt:{...receipt,logs:receipt.logs.concat(receipt.logs)}}])
      expect(()=>T.verifyBurn(eth,{...burn,...patch})).toThrow();
  });
  it('does not replay untagged legacy burns under new IDs',()=>{
    const tx={...burnTx,data:new eth.Interface(T.burnABI).encodeFunctionData('depositForBurn',args)};
    expect(()=>T.verifyBurn(eth,{...burn,tx,recipient:sender})).toThrow();
  });
  function rc(from,to,atomic){
    return {hash:txHash,status:1,blockNumber:10,logs:[{address:arcToken,index:4,data:eth.toBeHex(atomic,32),
      topics:[eth.id('Transfer(address,address,uint256)'),pad(from),pad(to)]}]};
  }
  it('requires exact token, recipient, gross, fee and net transfer in the fulfillment receipt',()=>{
    const tx={hash:txHash,to:vault,chainId:5042n,data:new eth.Interface(relay.VAULT_ABI).encodeFunctionData(
      'fulfillAndPayWithFee',[arcToken,amount,charge,intent,recipient])};
    const params={token:arcToken,vault,recipient,gross:amount,charge,intent};
    const matched=rc(vault,recipient,'79200000');
    expect(T.payout(eth,matched,tx,params).atomic).toBe('79200000');
    for(const bad of [rc(vault,sender,'79200000'),rc(vault,recipient,amount),{...matched,status:0},{...matched,logs:[]}])
      expect(()=>T.payout(eth,bad,tx,params)).toThrow();
    expect(()=>T.payout(eth,matched,tx,{...params,charge:'1'})).toThrow();
  });
  it.each([true,false])('validates receiveMessage via actual ABI (memo wrapper %s)',wrap=>{
    const receive=new eth.Interface(relay.MT_ABI).encodeFunctionData('receiveMessage',[data,'0x1234']);
    const tx={hash:txHash,chainId:5042,to:wrap?relay.MEMO_CONTRACT:transmitter,
      data:wrap?new eth.Interface(relay.MEMO_ABI).encodeFunctionData('memo',[transmitter,receive,intent,'0x']):receive};
    const matched=rc(eth.ZeroAddress,vault,amount);
    expect(T.mint(eth,matched,tx,expected)).toMatchObject({atomic:amount,index:4,txHash});
    expect(()=>T.mint(eth,rc(sender,vault,amount),tx,expected)).toThrow();
    expect(()=>T.mint(eth,matched,tx,{...expected,payload:payload(hex('7'))})).toThrow();
    expect(()=>T.mint(eth,matched,tx,{...expected,transmitter:sender})).toThrow();
    expect(()=>T.mint(eth,matched,tx,{...expected,payload:payload(eth.ZeroHash)})).toThrow();
  });
});
describe('Pages Functions',()=>{
  it('uses a distinct fallback per asset and preserves price lexemes',async()=>{
    const time=Math.floor(Date.now()/1000);
    const fetch=vi.fn().mockResolvedValueOnce(new Response('{"usd-coin":{"usd":0.987654321012345678,"last_updated_at":'+time+'},"bitcoin":{"usd":-1,"last_updated_at":'+time+'}}'))
      .mockResolvedValueOnce(Response.json({coins:{'coingecko:bitcoin':{price:100000,confidence:1,timestamp:time},
        'coingecko:euro-coin':{price:1.10,timestamp:time-200}}}));
    vi.stubGlobal('fetch',fetch);
    try{
      const reply=await (await prices()).json();
      expect(reply.partial).toBe(true);
      expect(reply.quotes).toMatchObject([{asset:'usdc',source:'CoinGecko',price:'0.987654321012345678'},
        {asset:'cirbtc',source:'DefiLlama',proxy:true}]);
      expect(fetch).toHaveBeenCalledTimes(2);
    }finally{vi.unstubAllGlobals();}
  });
  it('returns unavailable, never constant prices, on two offline feeds',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response('',{status:503})));
    try{const r=await prices();expect(r.status).toBe(503);expect((await r.json()).quotes).toEqual([]);}
    finally{vi.unstubAllGlobals();}
  });
  it('paginates and deduplicates pending billing records without valuing them as confirmed revenue',async()=>{
    const a={status:'Paid',feeAmount:'1',txHash:hex('a'),asset:'USDC',chainId:5042};
    const rows=[a,a,{...a,asset:'cirBTC',feeAmount:'0.001',txHash:hex('b')},{status:'Paid',feeAmount:1.001}];
    const kv={list:async({cursor})=>({keys:(cursor?[2,3]:[0,1]).map(name=>({name})),cursor:'next',list_complete:!!cursor}),get:async k=>JSON.stringify(rows[k])};
    const r=await fees({request:new Request('https://local/'),env:{PAYMENT_LINKS:kv}});
    expect(await r.json()).toMatchObject({pendingAtomic:{usdc:'1000000',eurc:'0',cirbtc:'100000'},totalFees:null,unreconciled:1});
  });
});

it('does not manufacture completion after 12 seconds or truncate a previous request',()=>{
  const html=fs.readFileSync('index.html','utf8');
  const start=html.indexOf('const RebalancingEngine =');
  const code=html.slice(start,html.indexOf('})();',start)+5);
  const s={scope:T.scope(config),rebalConfig:{target:'100'},rebalHistory:Array.from({length:100},(_,i)=>({id:String(i)}))};
  const timer=vi.fn(),checkRole=vi.fn();
  const e=vm.runInNewContext(code+'\nRebalancingEngine',{TreasuryIntegrity:T,TreasuryConfig:config,crypto,VaultStore:{get:()=>s,save:vi.fn(),mutate:fn=>fn(s)},VaultSecurity:{checkRole},
    setTimeout:timer,showToast:vi.fn(),vaultRefreshUI:vi.fn()});
  const entry=e.trigger('usdc','Manual');
  expect(e.trigger('usdc','Manual')).toBe(entry);
  expect(checkRole).toHaveBeenCalledWith('REBALANCER');
  expect(timer).not.toHaveBeenCalled();
  expect(s.rebalHistory).toHaveLength(101);
  expect(entry).toMatchObject({completedAt:null,status:'Awaiting confirmation'});
});
