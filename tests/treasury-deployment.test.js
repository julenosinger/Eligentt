import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {ethers} from 'ethers';
import {T,hex} from './treasury-fixtures.js';
import {inspect,mandatory,coordinator,requireVerified} from '../functions/lib/treasury-deployment.mjs';
import {journal} from '../functions/lib/treasury-relay.mjs';
import {RELAYER_CONFIG as R} from '../functions/api/shared-config.mjs';

const code='0x6012',chain='0x13b2',word=n=>ethers.toBeHex(n,32);
const profile={...T.profile,runtimeHash:ethers.keccak256(code)};
function mock(replace={},env={},p=profile){
  const head={number:'0x12',hash:hex('2'),timestamp:ethers.toQuantity(Math.floor(Date.now()/1000))};
  return inspect(env,{profile:p,request:async(url,calls)=>{
    const backup=url!==R.ARC_RPC_URL;
    if(calls.length===2)return [chain,{...head,...replace.head}];
    expect(calls.every(c=>c.length===1||c.includes(head.number))).toBe(true);
    if(calls.length===3){
      if(replace.pruned)throw Error('Historical block unavailable');
      return [replace.chain??chain,backup?{...head,...replace.secondary}:head,
        backup&&replace.other!==undefined?replace.other:replace.code??code];
    }
    return [replace.owner??p.owner,p.tokens.usdc,p.tokens.eurc,replace.btc??p.tokens.cirbtc]
      .map(a=>ethers.zeroPadValue(a,32)).concat(word(replace.bps??100),word(replace.paused??0),
        ethers.concat([1,1,0,0,0].map(word)),word(replace.free??1),head,chain);
  }});
}
const watcher=(row,options={})=>T.watchDeployment({reference:profile,session:()=>1,read:async()=>row,...options});
describe('Vault identity and RPC consensus',()=>{
  it.each([
    ['empty',{code:'0x'},'NO_CONTRACT_CODE'],['zero byte',{code:'0x00'},'INCOMPATIBLE'],
    ['code',{code:'0x6011'},'INCOMPATIBLE'],['owner',{owner:hex('5',20)},'INCOMPATIBLE'],
    ['token',{btc:hex('4',20)},'INCOMPATIBLE'],['fee',{bps:200},'INCOMPATIBLE'],
    ['contradictory availability',{free:2},'INCOMPATIBLE'],['network',{chain:'0x4cef52'},'WRONG_NETWORK'],
    ['incomplete data',{code:'0xa'},'RPC_UNAVAILABLE'],['pruned',{pruned:true},'RPC_UNAVAILABLE'],
    ['disagreement',{other:'0x'},'RPC_UNAVAILABLE'],['fork',{secondary:{hash:hex('3')}},'RPC_UNAVAILABLE'],
    ['old header',{head:{timestamp:'0x1'}},'VERIFICATION_STALE']
  ])('%s never authorizes a deposit',async(_,over,status)=>{
    const row=await mock(over);
    expect(row.status).toBe(status);
    await expect(T.requireDeployment(watcher(row),'deposit')).rejects.toThrow('Treasury Vault');
  });
  it('does not infer legitimacy from callable methods without a pinned runtime',async()=>{
    expect((await mock({},{},T.profile)).status).toBe('CONTRACT_DETECTED');
    expect((await mock({},{},{...profile,vault:hex('0',20)})).status).toBe('NOT_CONFIGURED');
    expect((await watcher(await mock(),{reference:T.profile}).refresh()).status).toBe('RPC_UNAVAILABLE');
  });
  it('terminates a hung RPC and aborts its signal',async()=>{
    let signal;
    const row=await inspect({},{timeout:10,request:(_,__,s)=>{signal=s;return new Promise(()=>{});}});
    expect(signal.aborted).toBe(true);
    expect(row.status).toBe('RPC_UNAVAILABLE');
  });
  it('prevents relayer execution when the public RPC is down',async()=>{
    const spy=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('unavailable'));
    try{await expect(requireVerified({})).rejects.toThrow('Vault verification required');}
    finally{spy.mockRestore();}
  });
  it.each(['network','wallet','vault'])('rejects a late result after changing %s',async field=>{
    const key={network:5042,wallet:'one',vault:profile.vault};
    let resolve;
    const waiting=new Promise(r=>{resolve=r;});
    const w=watcher(null,{session:()=>JSON.stringify(key),read:vi.fn().mockReturnValueOnce(waiting).mockResolvedValue(await mock({code:'0x'}))});
    const late=w.refresh();
    expect(w.state().status).toBe('CHECKING');
    key[field]='changed';
    expect((await w.refresh()).status).toBe('NO_CONTRACT_CODE');
    resolve(await mock());
    expect((await late).status).toBe('VERIFICATION_STALE');
    expect(w.state().status).toBe('NO_CONTRACT_CODE');
  });
  it('deduplicates in flight, expires and forces recovery before execution',async()=>{
    let time=Date.now();
    const read=vi.fn().mockResolvedValueOnce(await mock()).mockResolvedValueOnce(await mock({code:'0x'})).mockResolvedValue(await mock());
    const w=watcher(null,{read,now:()=>time});
    await Promise.all([w.refresh(),w.refresh()]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(w.state().status).toBe('VERIFIED');
    time+=30000;
    expect(w.state().status).toBe('VERIFICATION_STALE');
    time=Date.now();
    await expect(T.requireDeployment(w,'turbo')).rejects.toThrow('No contract');
    await T.requireDeployment(w,'turbo');
    expect(read).toHaveBeenCalledTimes(3);
    await expect(T.requireDeployment(watcher(await mock({paused:1})),'deposit')).rejects.toThrow('paused');
  });
});

describe('coordinator availability independent of code identity',()=>{
  const binding=fetch=>({idFromName:s=>s,get:()=>({fetch})});
  const open=env=>journal(env,'payout',hex('5'),'usdc','1000',[])('lookup');
  it.each([true,'TRUE','1','required'])('rejects absent mandatory binding %s',async value=>{
    const env={TREASURY_COORDINATOR_REQUIRED:value};
    expect(mandatory(env)).toBe(true);
    await expect(open(env)).rejects.toThrow('Missing Treasury coordinator');
    const row=await mock({},env);
    expect(row.coordinationAvailable).toBe(false);
    await expect(T.requireDeployment(watcher(row),'direct')).rejects.toThrow('coordination required');
    await expect(T.requireDeployment(watcher(row),'turbo')).rejects.toThrow('coordinator unavailable');
    await T.requireDeployment(watcher(row),'deposit');
  });
  it('distinguishes optional unbound from broken namespace',async()=>{
    expect(coordinator({})).toBe(null);
    await expect(open({TREASURY_COORDINATOR:binding(null)})).rejects.toThrow('Invalid Treasury coordinator');
  });
  it.each([true,false])('does not bypass an unavailable configured binding, required=%s',async required=>{
    const env={TREASURY_COORDINATOR_REQUIRED:required,TREASURY_COORDINATOR:binding(async()=>{throw Error('down');})};
    await expect(open(env)).rejects.toThrow('down');
    expect((await mock({},env)).coordinationAvailable).toBe(false);
  });
  it('requires a private ready response and rejects unrelated reservation records',async()=>{
    const env={TREASURY_COORDINATOR_REQUIRED:true,TREASURY_COORDINATOR:binding(async url=>
      Response.json(url.endsWith('/ready')?{ready:true}:{record:{operation:hex('8')}}))};
    const row=await mock({},env);
    expect(row.coordinationAvailable).toBe(true);
    await T.requireDeployment(watcher(row),'turbo');
    await expect(T.requireDeployment(watcher(row),'direct')).rejects.toThrow('coordination required');
    await expect(open(env)).rejects.toThrow('Journal response mismatch');
  });
});

describe('fee and network registry',()=>{
  it.each(['config/runtime.js','config/system.js','config/contracts.js','index.html'])('aligns %s to relayer',file=>{
    const code=readFileSync(file,'utf8');
    const addr=code.match(/(?:const )?TREASURY_VAULT_ADDRESS\s*[:=]\s*['"](0x\w+)/)[1];
    T.validateRegistry({...T.profile,vault:addr,chainId:R.ARC_CHAIN_ID,tokens:R.ASSETS});
    expect(addr).toBe(R.TREASURY_VAULT);
    expect(R.ARC_CHAIN_ID).toBe(5042);
  });
  it('rejects wrong route and precision, never supplies a replacement recipient',()=>{
    expect(()=>T.validateDestination(hex('9',20))).toThrow('destination');
    expect(()=>T.validateRegistry({...profile,chainId:5042002})).toThrow('registry');
    expect(()=>T.validateRegistry({...profile,decimals:{...profile.decimals,usdc:18}})).toThrow('registry');
    expect(T.decimals).toEqual({usdc:6,eurc:6,cirbtc:8,native:18});
    expect(T.parse('0.523795',18)).toBe(T.parse('0.523795',6)*10n**12n);
    expect([R.PAYLINK_FEE_BPS,R.INVOICE_FEE_BPS,R.SEND_ASSETS_FEE_BPS,R.MULTISEND_FEE_BPS,R.TURBO_FEE_BPS,R.SETTLE_FEE_BPS]).toEqual([200,200,20,20,100,5]);
  });
});

it.each([
  ['shared/treasuryGuard.js',/TREASURY_VAULT\s*=\s*'(\w+)'/],
  ['shared/bridgeInboundFix.js',/TREASURY_VAULT\s*=\s*'(\w+)'/],
  ['shared/treasuryIndexer.js',/TREASURY_VAULT\s*=\s*'(\w+)'/],
  ['shared/invariantEngine.js',/const vault\s*=\s*'(\w+)'/],
  ['shared/contractRegistryFix.js',/'(\w+)':\s*{\s*name: 'Treasury Vault'/],
  ['functions/api/agent-signer/_circle.js',/'(\w+)',\s*\/\/ TreasuryVault/],
  ['functions/api/shared-config.mjs',/'(\w+)',\s*\/\/ TreasuryVault/],
])('legacy destination in %s matches the versioned configuration',(file,pattern)=>{
  T.validateDestination(readFileSync(file,'utf8').match(pattern)?.[1]);
});

it('uses Pages-compatible uncached JSON-RPC POSTs and verifies empty code with both providers',async()=>{
  const head={number:'0x12',hash:hex('2'),timestamp:ethers.toQuantity(Math.floor(Date.now()/1000))};
  const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(_,init)=>{
    if('cache' in init)throw Error('Unsupported RequestInit.cache');
    const calls=JSON.parse(init.body);
    return Response.json(calls.map(({id,method})=>({jsonrpc:'2.0',id,
      result:({eth_chainId:chain,eth_getBlockByNumber:head,eth_getCode:'0x'})[method]})));
  });
  try{
    expect((await inspect({TREASURY_COORDINATOR_REQUIRED:'true'})).status).toBe('NO_CONTRACT_CODE');
    expect(spy).toHaveBeenCalledTimes(3);
    expect(new Set(spy.mock.calls.slice(1).map(([url])=>new URL(url).hostname)).size).toBe(2);
    for(const [,init] of spy.mock.calls){
      expect(init.method).toBe('POST');
      expect(init.headers['Cache-Control']).toBe('no-store');
      expect(init).not.toHaveProperty('cache');
    }
  }finally{spy.mockRestore();}
});
