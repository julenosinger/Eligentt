import { describe,it,expect,vi } from 'vitest';
import { ethers as eth } from 'ethers';
import { T,config,fixture,hex } from './treasury-fixtures.js';
import { TreasuryCoordinator } from '../workers/treasury/coordinator.mjs';
import { journal,replay } from '../functions/lib/treasury-relay.mjs';
import { marketFeed } from '../functions/api/treasury/quotes.js';
import { RELAYER_CONFIG as R } from '../functions/api/shared-config.mjs';

// Isolated serializable transaction fixture. Independent caller instances,
// shared durable contents, no RPC, network, claim service or signing keys.
function storage(){
  let rows=new Map(),last=Promise.resolve();
  return {transaction(fn){
    const result=last.then(async()=>{
      const next=structuredClone(rows);
      const r=await fn({get:k=>next.get(k),put:(k,v)=>next.set(k,v)});
      rows=next;
      return structuredClone(r);
    });
    last=result.catch(()=>{});
    return result;
  }};
}
const snapshot=(block=20,available='100000000')=>({at:Date.now(),block,blockHash:eth.id(String(block)),available});
const act=(i,n,action='claim')=>({action,kind:'payout',operation:eth.id(i),fingerprint:eth.id(i+n),
  token:config.tokens.usdc,amount:String(BigInt(n)*1000000n),snapshot:snapshot()});
const proof={txHash:hex('7'),block:21,blockHash:eth.id('21'),status:1};
const session=db=>cmd=>new TreasuryCoordinator({storage:db}).apply(cmd);

describe('isolated Treasury reservation and replay',()=>{
  for(const [amounts,count] of [[[80,70],1],[[50,50],2],[[60,25,30],2],[[100,1],1]]){
    it('isolates simultaneous sessions '+amounts.join('+'),async()=>{
      const db=storage();
      const results=await Promise.allSettled(amounts.map((n,i)=>session(db)(act(String(i),n))));
      const accepted=results.filter(x=>x.status==='fulfilled');
      expect(accepted).toHaveLength(count);
      expect(accepted.reduce((sum,x)=>sum+BigInt(x.value.record.amount),0n)).toBeLessThanOrEqual(100000000n);
      for(const x of results.filter(x=>x.status==='rejected'))expect(x.reason.message).toBe('Insufficient liquidity');
    });
  }
  it('keeps different tokens independent and operation IDs unique across tokens',async()=>{
    const call=session(storage());
    await call(act('a',100));
    await call({...act('b',100),token:config.tokens.eurc});
    await expect(call({...act('a',100),token:config.tokens.eurc})).rejects.toThrow('Conflicting');
  });
  it('keeps submitting funds after interrupted requests and restart; identical requests do not acquire again',async()=>{
    const db=storage(),a=act('a',80);
    expect((await session(db)(a)).acquired).toBe(true);
    expect((await session(db)(a)).acquired).toBeUndefined();
    await expect(session(db)(act('a',70))).rejects.toThrow('Conflicting');
    await expect(session(db)({...a,action:'cancel'})).rejects.toThrow('Cannot expire');
    await expect(session(db)({...act('b',70),snapshot:snapshot(21)})).rejects.toThrow('Insufficient');
  });
  it('expires only unused leases and cannot release twice',async()=>{
    const call=session(storage()),clock=vi.spyOn(Date,'now').mockReturnValue(9000);
    try{
      const a=act('a',80,'reserve');
      await call(a);
      clock.mockReturnValue(15000);
      await call(act('b',80,'reserve'));
      expect((await call({...a,action:'lookup'})).record.status).toBe('expired');
      await call(act('b',80,'cancel'));await call(act('b',80,'cancel'));
      await expect(call(act('c',101))).rejects.toThrow('Insufficient');
      await call(act('d',100));
    }finally{clock.mockRestore();}
  });
  for(const status of [0,1]){
    it('reconciles delayed receipts once, status '+status,async()=>{
      const db=storage(),call=session(db),a=act('a',80);
      await call(a);
      await call({...a,action:'submitted',txHash:proof.txHash});
      await expect(call(act('b',70))).rejects.toThrow();
      const receipt={...a,action:'resolve',txHash:proof.txHash,proof:{...proof,status}};
      const r=await session(db)(receipt);
      expect(r.record.status).toBe(status?'confirmed':'reverted');
      expect(await call(receipt)).toEqual(r);
      await expect(call(act('b',70))).rejects.toThrow('Obsolete');
      const snap=snapshot(21,status?'20000000':'100000000');
      await call({...act('b',20),snapshot:snap});
      await expect(call({...act('b',20),action:'submitted',txHash:proof.txHash})).rejects.toThrow('Duplicate receipt');
      await expect(call({...act('c',81),snapshot:snap})).rejects.toThrow('Insufficient');
    });
  }
  it('rejects changed blocks and expired observations',async()=>{
    const call=session(storage());await call(act('a',1));
    await expect(call({...act('b',1),snapshot:{...snapshot(),blockHash:hex('d')}})).rejects.toThrow('Conflicting');
    await expect(call({...act('b',1),snapshot:{...snapshot(),at:Date.now()-5001}})).rejects.toThrow('Obsolete');
  });
  it('uses one private vault for relayer clients and rejects conflicting payloads',async()=>{
    const db=storage(),names=new Set();
    const env={TREASURY_COORDINATOR:{idFromName:n=>{names.add(n);return n;},
      get:()=>({fetch:(url,options)=>new TreasuryCoordinator({storage:db}).fetch(new Request(url,options))})}};
    const make=(key,n)=>journal(env,'payout',key,'usdc',n,['100',hex('4',20)]);
    const a=make(hex('a'),'80000000');
    await a('claim',{snapshot:snapshot()});
    await expect(make(hex('b'),'70000000')('claim',{snapshot:snapshot()})).rejects.toThrow();
    await expect(make(hex('a'),'90000000')('lookup')).rejects.toThrow();
    expect(names.size).toBe(1);
    expect((await a('lookup')).record.status).toBe('submitting');
    await expect(journal({TREASURY_COORDINATOR_REQUIRED:'true'},'mint',hex('b'),'usdc','1',[])('lookup')).rejects.toThrow();
  });
  it('a nonce cannot credit twice or accept another payload',async()=>{
    const call=session(storage()),mint={...act('mint',1000),kind:'mint'};
    const claims=await Promise.all([call(mint),call(mint)]);
    expect(claims.filter(c=>c.acquired)).toHaveLength(1);
    await expect(call({...mint,fingerprint:hex('1')})).rejects.toThrow();
    await call(act('a',100));
  });
});

const account=hex('5',20),token=config.tokens.usdc,amount='90071992547409931234';
const receipt={hash:proof.txHash,blockHash:proof.blockHash,blockNumber:21,status:1,logs:[
  {address:token,topics:[eth.id('Transfer(address,address,uint256)'),eth.zeroPadValue(account,32),eth.zeroPadValue(config.vault,32)],data:eth.toBeHex(amount,32),index:2},
  {address:config.vault,topics:[eth.id('Deposited(address,address,uint256)'),eth.zeroPadValue(token,32),eth.zeroPadValue(account,32)],data:eth.toBeHex(amount,32),index:3}
]};
const tx={hash:proof.txHash,chainId:5042,from:account,to:config.vault,blockHash:proof.blockHash,
  data:new eth.Interface(['function depositUSDC(uint256)']).encodeFunctionData('depositUSDC',[amount])};
const provider={getTransaction:async()=>tx,getTransactionReceipt:async()=>receipt,getNetwork:async()=>({chainId:5042}),
  getBlock:async()=>({number:21,hash:proof.blockHash})};
function request(){
  const {s}=fixture({rebalConfig:{target:'100'},rebalHistory:[]});
  const r=T.rebalance(s,config,'usdc','Manual','arc','id',1);
  expect(T.rebalance(s,config,'usdc','Auto','arc','second',2)).toBe(r);
  T.attachDeposit(s,config,r.id,account,amount);
  r.txHash=proof.txHash;
  return s;
}
const confirm=(s,p=provider)=>T.reconcileDeposit(eth,p,s,config,s.rebalHistory[0],()=>4);
describe('proof-bound rebalancing and recovery',()=>{
  it('rejects an empty Vault runtime before approval or burn',async()=>{
    await expect(T.requireVault({...provider,getCode:async()=>'0x'},config.vault)).rejects.toThrow('runtime');
    await T.requireVault({...provider,getCode:async()=>'0x6000'},config.vault);
  });
  it('recovers an interrupted deposit after reload with exact quantity and unique logs',async()=>{
    const s=request();
    expect(await confirm(s,{...provider,getTransactionReceipt:async()=>null})).toBe(false);
    expect(s.rebalHistory[0].status).toBe('Awaiting receipt');
    const copy=T.migrate(JSON.parse(JSON.stringify(s)),config);
    expect(await confirm(copy)).toBe(true);
    expect(await confirm(copy)).toBe(false);
    expect(copy.rebalHistory[0]).toMatchObject({status:'Completed',proof:{atomic:amount},completedAt:4});
    expect(Object.values(copy.receipts)).toEqual(['id']);
    expect(copy.snapshots).toEqual({});
  });
  it('does not count the same evidence for a second request',async()=>{
    const s=request();s.receipts[proof.txHash+':2']='another';
    await expect(confirm(s)).rejects.toThrow('already attributed');
  });
  it('records an explicit canonical revert as failed',async()=>{
    const s=request();
    await confirm(s,{...provider,getTransactionReceipt:async()=>({...receipt,status:0})});
    expect(s.rebalHistory[0].status).toBe('Failed');
  });
  for(const [name,patch] of Object.entries({
    reorg:{getBlock:async()=>({number:21,hash:hex('2')})},
    replacement:{getTransaction:async()=>({...tx,hash:hex('1')})},
    sender:{getTransaction:async()=>({...tx,from:token})},
    destination:{getTransaction:async()=>({...tx,to:token})},
    chain:{getNetwork:async()=>({chainId:5042002})},
    event:{getTransactionReceipt:async()=>({...receipt,logs:receipt.logs.slice(0,1)})},
    amount:{getTransactionReceipt:async()=>({...receipt,logs:[{...receipt.logs[0],data:hex('1')},receipt.logs[1]]})}
  }))it('rejects inconsistent '+name,async()=>{
    const s=request();await expect(confirm(s,{...provider,...patch})).rejects.toThrow();
    expect(s.rebalHistory[0].completedAt).toBeNull();
  });
  it('only recovers a relayer receipt after live canonical and payload checks',async()=>{
    const log=vi.fn(),verify=vi.fn(),record={txHash:proof.txHash};
    expect((await replay({...provider,getTransactionReceipt:async()=>null},log,record,verify)).success).toBe(false);
    expect(log).not.toHaveBeenCalled();
    expect((await replay(provider,log,record,verify)).verified).toBe(true);
    expect(verify).toHaveBeenCalledWith(receipt,tx);
    expect(log).toHaveBeenCalledOnce();
    await expect(replay(provider,log,{...record,proof:{blockHash:hex('3')}},verify)).rejects.toThrow('changed');
  });
});

describe('CCTP V2 immutable source binding',()=>{
  for(const source of [1,8453,42161,10,137]){
    it('checks source receipt, standard finality, hook and Iris message from '+source,()=>{
      const domain=R.CCTP_DOMAINS[source].domain,messenger=R.TOKEN_MESSENGER,transmitter=R.MESSAGE_TRANSMITTER;
      const vault=R.TREASURY_VAULT,burnToken=R.CHAIN_REGISTRY[source].tokens.USDC.address;
      const recipient=hex('3',20),hook=T.recipientHook(eth,recipient),pad=v=>eth.zeroPadValue(v,32);
      const b=Buffer.alloc(376);
      for(const [pos,n] of [[0,1],[4,domain],[8,26],[140,2000],[148,1]])b.writeUInt32BE(n,pos);
      for(const [pos,v] of [[44,pad(messenger)],[76,pad(messenger)],[152,pad(burnToken)],[184,pad(vault)],[216,eth.toBeHex(amount,32)],[248,pad(account)],[280,eth.toBeHex(500000,32)]])b.set(eth.getBytes(v),pos);
      const payload=eth.concat([b,hook]),txHash=hex('a'),intent=T.burnId(eth,source,txHash);
      const fields={source,domain,messenger,transmitter,vault,amount,recipient,token:burnToken,intent,sender:account,txHash};
      const input=new eth.Interface(T.burnABI).encodeFunctionData('depositForBurnWithHook',[amount,26,pad(vault),burnToken,eth.ZeroHash,500000,2000,hook]);
      const origin={...fields,tx:{...tx,chainId:source,hash:txHash,to:messenger,data:input},receipt:{...receipt,hash:txHash,from:account,to:messenger,
        logs:[{address:transmitter,topics:[eth.id('MessageSent(bytes)')],data:eth.AbiCoder.defaultAbiCoder().encode(['bytes'],[payload])}]}};
      expect(T.verifyBurn(eth,origin)).toBe(payload);
      expect(()=>T.verifyBurn(eth,{...origin,sender:recipient})).toThrow();
      b.set(eth.getBytes(hex('9')),12);b.writeUInt32BE(2000,144);
      expect(T.bindMessage(eth,payload,eth.concat([b,hook]),fields).net).toBe(BigInt(amount));
      for(const index of [4,8,49,86,135,140,152,187,218,250,290,380]){
        const altered=eth.getBytes(eth.concat([b,hook]));altered[index]^=1;
        expect(()=>T.bindMessage(eth,payload,eth.hexlify(altered),fields)).toThrow();
      }
      b.writeUInt32BE(1000,144);
      expect(()=>T.bindMessage(eth,payload,eth.concat([b,hook]),fields)).toThrow('Unfinalized');
    });
  }
  it('distinguishes a previous bound operation from legacy and incomplete identities',()=>{
    const txHash=hex('a'),intentBytes32=T.burnId(eth,1,txHash);
    expect(T.operationVersion(eth,{txHash,intentBytes32},1)).toBe('bound');
    expect(T.operationVersion(eth,{txHash,intentBytes32:hex('f')},1)).toBe('legacy');
    expect(T.operationVersion(eth,{txHash},1)).toBe('reconcile');
    expect(T.operationVersion(eth,{txHash,intentBytes32,operationVersion:3},1)).toBe('reconcile');
  });
});
describe('display market feeds',()=>{
  const time=1800000000;
  const market=()=>Response.json(Object.fromEntries(Object.values(T.ids).map(id=>[id,{usd:'1.002',last_updated_at:time}])));
  it('deduplicates slow calls, handles HTTP 429, and restores after cooldown',async()=>{
    let now=time*1000;
    const fn=vi.fn(async()=>Response.json({},{status:429,headers:{'Retry-After':'40'}}));
    const read=marketFeed(fn,()=>now);
    const [a,b]=await Promise.all([read(),read()]);
    expect(a).toEqual(b);expect(a.quotes).toEqual([]);expect(fn).toHaveBeenCalledTimes(2);
    now+=30000;await read();expect(fn).toHaveBeenCalledTimes(2);
    fn.mockImplementation(async()=>market());now+=11000;
    expect((await read()).partial).toBe(false);
    expect((await read()).quotes[2].proxy).toBe(true);
    expect(fn).toHaveBeenCalledTimes(3);
  });
  it('hedges within the deadline even when the primary never resolves',async()=>{
    const fn=vi.fn().mockImplementationOnce(()=>new Promise(()=>{})).mockResolvedValueOnce(Response.json({
      coins:{'coingecko:bitcoin':{symbol:'BTC',timestamp:time,price:'123'}}}));
    const response=await marketFeed(fn,()=>time*1000,25,1)();
    expect(response.quotes).toMatchObject([{asset:'cirbtc',proxy:true,source:'DefiLlama'}]);
    expect(response.partial).toBe(true);
  });
  it('quarantines conflicts, rejects mismatched symbols and recovers only valid prices',async()=>{
    const fn=vi.fn().mockResolvedValueOnce(Response.json({'usd-coin':{usd:1,last_updated_at:time}}))
      .mockResolvedValueOnce(Response.json({coins:{'coingecko:usd-coin':{price:2,timestamp:time},
        'coingecko:bitcoin':{price:1,symbol:'BCH',timestamp:time},'coingecko:euro-coin':{price:'1.15',timestamp:time}}}));
    const out=await marketFeed(fn,()=>time*1000)();
    expect(out.conflicts).toEqual(['usdc']);expect(out.quotes.map(q=>q.asset)).toEqual(['eurc']);
  });
  for(const [price,t] of [[0,time],[-1,time],['1.2foo',time],[1,time-120],[1,time+5],[1,'bad']]){
    it('rejects invalid price or timestamp '+price+' '+t,async()=>{
      const out=await marketFeed(async()=>Response.json({'usd-coin':{usd:price,last_updated_at:t}}),()=>time*1000)();
      expect(out.quotes).toEqual([]);
    });
  }
});

import vm from 'node:vm';
import fs from 'node:fs';
describe('Bridge offline counterparts to live-only scenarios',()=>{
  const html=fs.readFileSync('index.html','utf8');
  const ctx={window:{}};
  vm.runInNewContext(fs.readFileSync('shared/bridgeKitRouter.js','utf8'),ctx);
  for(const [to,route] of [[8453,'cctp'],[1,'lifi']]){
    it('selects EURC Arc to '+to+' without a quote or a broadcast',()=>{
      expect(ctx.window.BridgeKitRouter.route(5042,to,'EURC').provider).toBe(route);
    });
  }
  it('persists the EURC label through pending and confirmed updates',()=>{
    const m=new Map();
    const app={localStorage:{getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)}};
    vm.runInNewContext(html.slice(html.indexOf('const BRIDGE_HISTORY_KEY'),html.indexOf('function loadMetrics()',html.indexOf('const BRIDGE_HISTORY_KEY'))),app);
    app.saveBridgeHistory({intentId:'e',label:'1 EURC: Arc → Base',status:'pending'});
    app.updateBridgeHistory('e',{status:'confirmed'});
    expect(app.loadBridgeHistory()).toMatchObject([{label:'1 EURC: Arc → Base',status:'confirmed'}]);
  });
  it('uses only the source token and quote spender for the exact atomic approval',async()=>{
    const start=html.indexOf('    const spender = quote.spender;',html.indexOf('async function executeBridgeViaLiFi()'));
    const code=html.slice(start,html.indexOf("    renderBridgeStep(1, 'success'",start));
    const calls=[];
    class Contract {
      constructor(address){this.address=address;}
      async allowance(){return 0n;}
      async approve(spender,n){
        calls.push([this.address,spender,n]);return {hash:hex('a'),wait:async()=>({status:1})};
      }
    }
    await vm.runInNewContext('(async()=>{'+code+'})()',{
      quote:{spender:account},ethers:{Contract},srcToken:config.tokens.eurc,amountInRaw:1234567n,btn:null,
      walletAddress:token,srcSigner:{},fromChain:{},getCachedProvider:()=>({}),USDC_ABI:[],renderBridgeStep:()=>{}
    });
    expect(calls).toEqual([[config.tokens.eurc,account,1234567n]]);
  });
});

import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Feed the real deployment and runtime checks an isolated trusted digest.
// No production profile is overridden and no signing provider is available.
function consoleContext(code,context){
  const source=readFileSync('index.html','utf8');
  const reference={...T.profile,runtimeHash:eth.keccak256(code)};
  const deployment=T.watchDeployment({reference,session:()=>1,read:async()=>({
    status:'VERIFIED',chainId:5042,vault:T.profile.vault,version:1,block:10,blockHash:hex('6'),
    codeHash:reference.runtimeHash,checkedAt:Date.now(),paused:false,coordinationRequired:false,coordinationAvailable:true
  })});
  return runInNewContext(source.slice(source.indexOf('async function checkVaultExecution('),source.indexOf('const VAULT_STORE_KEY ='))+
    '\ncheckVaultExecution',{TreasuryIntegrity:T,TreasurySync:{deployment},TREASURY_VAULT_ADDRESS:T.profile.vault,
    ethers:eth,ARC_READ_PROVIDER:context});
}

describe('Mint Console, no broadcast',()=>{
  const src=readFileSync('index.html','utf8');
  function panel(code,send){
    const intent={id:'a',_attestationMsg:hex('5',376),_attestationSig:'0x19'};
    const state={intents:[intent]};
    const signer={};
    const owner=hex('8',20);
    const notices=[];
    const context={RepaymentContract:{getAll:()=>state.intents},walletAddress:owner,signer,
      checkOnChainOperator:async()=>true,TREASURY_OWNER_ADDRESS:owner,activeChainId:5042,
      ARC_MAINNET_ID:5042,ARC_READ_PROVIDER:{getNetwork:async()=>({chainId:5042}),getCode:async()=>code},
      CCTP_CONFIG:{5042:{messageTransmitter:hex('6',20)}},TREASURY_VAULT_ADDRESS:config.vault,
      TreasuryIntegrity:T,VaultStore:{get:()=>state,mutate:fn=>fn(state)},
      ethers:{...eth,Contract:class{usedNonces(){return 0n;}receiveMessage(){return send();}}},
      verifyTreasurySigner:async expected=>expect(expected).toBe(owner),verifiedAttestation:async()=>{},
      _mcLog:()=>{},showToast:(msg,type)=>notices.push({msg,type}),mcRefreshQueue:()=>{},vaultRefreshUI:()=>{}};
    const part=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
    context.checkVaultExecution=consoleContext(code,context.ARC_READ_PROVIDER);
    const execute=runInNewContext(part('function beginTreasurySubmission','async function recheckTreasuryPayout')+
      part('async function mcExecuteMint','function mcToggleAutoMint')+'\nmcExecuteMint',context);
    return {execute,intent,notices};
  }
  it('never requests mint for a Vault without deployed code',async()=>{
    const send=vi.fn();
    const {execute,intent}=panel('0x',send);
    await execute('a');
    expect(send).not.toHaveBeenCalled();
    expect(intent._mintStarted).toBeUndefined();
  });
  it('permits a new manual attempt after explicit rejection and stops on uncertain submission',async()=>{
    const send=vi.fn().mockRejectedValueOnce(Object.assign(Error('Rejected'),{code:'ACTION_REJECTED'}))
      .mockRejectedValue(Error('connection reset'));
    const {execute,intent,notices}=panel('0x6112',send);
    await execute('a');
    expect(intent._mintStarted).toBeUndefined();
    expect(intent._mintDeclined).toBe(true);
    await execute('a');
    expect(intent._mintStarted).toBeGreaterThan(0);
    expect(notices.at(-1).type).toBe('info');
    await execute('a');
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('Rebalance deposit after simulated approval',()=>{
  for(const code of ['ACTION_REJECTED','NETWORK_ERROR']){
    it('distinguishes refusal from uncertain transport '+code,async()=>{
      const src=readFileSync('index.html','utf8');
      const vault={...config,tokens:{...config.tokens,usdc:'0x3600000000000000000000000000000000000000'}};
      const state=T.migrate({rebalConfig:{target:"10"},rebalHistory:[]},vault);
      const entry=T.rebalance(state,vault,'usdc','Manual','arc','one',Date.now());
      const depositUSDC=vi.fn().mockRejectedValue(Object.assign(Error('fixture'),{code}));
      const execute=runInNewContext(src.slice(src.indexOf('async function _executeTreasuryDeposit('),
        src.indexOf('async function _executeTreasuryWithdraw('))+'\n_executeTreasuryDeposit',{
        VaultStore:{get:()=>state,mutate:fn=>fn(state)},TreasuryConfig:vault,TreasuryIntegrity:T,
        walletAddress:hex('a',20),signer:{},TREASURY_VAULT_ADDRESS:vault.vault,
        VaultSecurity:{checkRole:()=>{},requireUnlocked:()=>{}},showToast:()=>{},
        checkVaultExecution:consoleContext('0x6100',{getCode:async()=>'0x6100',getNetwork:async()=>({chainId:5042})}),
        ARC_READ_PROVIDER:{getCode:async()=>'0x6100',getNetwork:async()=>({chainId:5042})},
        verifyTreasurySigner:async()=>{},getTreasuryVaultContract:()=>({depositUSDC}),
        ethers:{Contract:class{approve(){return {wait:async()=>({status:1})};}}}
      });
      await execute('usdc',1000000n,'1','one');
      expect(depositUSDC).toHaveBeenCalledWith(1000000n);
      expect(entry.status).toBe(code==='ACTION_REJECTED'?'Awaiting confirmation':'Awaiting receipt');
      expect(entry.atomic).toBe(code==='ACTION_REJECTED'?undefined:'1000000');
      expect(entry.completedAt).toBeNull();
    });
  }
});
