import {it,expect,vi} from 'vitest';
import {ethers as e} from 'ethers';
import {readFileSync} from 'node:fs';
import {setup,log,txHash} from './fixtures/agent-route-context.mjs';
import {addr} from './fixtures/financial-turns.mjs';
import {reviewedDescriptor} from '../functions/api/agent-signer/_route.mjs';

const user=addr(9),agent=addr(8),payee=addr(123),nonce=e.id('isolated nonce');
const blockHash=e.id('canonical block'),dstHash=e.id('destination');
const pad=v=>e.zeroPadValue(v,32),num=(v,len=32)=>e.toBeHex(v,len);
const chains={Base:8453,Ethereum:1,Arbitrum:42161,Optimism:10,Polygon:137};
function fixture(chain=5042){
  const f=setup(),{w,ctx,p}=f;
  ctx.chain=chain;
  for(const file of ['config/cctp','shared/bridgeKitRouter','shared/BridgeRecoveryEngine','shared/agentCctp']){
    new Function('window','localStorage',readFileSync(file+'.js','utf8'))(w,w.localStorage);
  }
  const config=w.ElligenteCCTP.CCTP_CONFIG;
  // Fixture chain selection is isolated to this instance.
  if(chain!==5042){
    new Function('window','getActiveChain',readFileSync('shared/agentFinance.js','utf8'))(w,()=>({chainId:ctx.chain}));
    for(const name of ['agentRouteReview','agentOrchestration','agentCctp'])
      new Function('window',readFileSync('shared/'+name+'.js','utf8'))(w);
    f.R=w.AgentRouteReview;f.A=w.AgentOrchestration;
  }
  const readers={};
  for(const [key,row] of Object.entries(config)){
    const id=Number(key);
    w.CHAIN_REGISTRY[id]={chainId:id,shortName:key,testnet:false,isEvm:true,
      ...(id===5042?{cctp:config[id]}:{}),nativeCurrency:{symbol:id===5042?'USDC':'ETH'},
      tokens:{USDC:{address:row.usdc,decimals:6},EURC:{address:addr(2),decimals:6}}};
    readers[key]={...p,id,getCode:async x=>x===user?'0x':'0x0102',
      send:async method=>method==='eth_gasPrice'?'0x02':id,
      getBlock:async()=>({hash:blockHash}),getBlockNumber:async()=>123,getLogs:vi.fn(async()=>[]),
      getTransaction:vi.fn(),getTransactionReceipt:vi.fn(),call:async()=>num(1)};
  }
  w.ethers.Contract=class extends w.ethers.Contract{
    constructor(a,b,provider){super();this.provider=provider;}
    localDomain(){return BigInt(config[this.provider.id].domain);}
    remoteTokenMessengers(){return pad(config[5042].tokenMessenger);}
    localMessageTransmitter(){return config[5042].messageTransmitter;}
    usedNonces(){return ctx.used||0n;}
  };
  w.getChainProvider=async id=>readers[id];
  w.getCachedProvider=()=>readers[8453];
  w.__App.provider=readers[chain];
  w.ensureNetwork=vi.fn(async id=>{w.__App.provider=readers[id]});
  w.fetch=vi.fn(async url=>{
    const path=url.pathname;
    return Response.json(path.includes('/messages/')?{messages:ctx.messages||[]}:
      path.includes('allowance')?{allowance:ctx.fast??'123.012345',lastUpdated:new Date().toISOString()}:
      [1000,2000].map(t=>({finalityThreshold:t,minimumFee:t===1000?0.325:0,forwardFee:{med:ctx.forward??'52500'}})));
  });
  w.RecipientRegistry.list=()=>[{name:'John',addr:payee,chainId:42161}];
  w.LiFiAdapter.getQuote=vi.fn(async()=>({source:'lifi',code:'RATE_LIMIT'}));
  const prepare=async text=>{
    const op=f.A.draft(text,f.A.classify(text),null,w.AgentFinance.scope(),'en',w.RecipientRegistry.list());
    op.op=op.operation||op.op;
    await f.R.prepare(op);return op;
  };
  const track=o=>f.R.track(o,()=>true,async()=>{});
  const commit=o=>f.R.commit(o,()=>true,async()=>{});
  return {...f,config,readers,prepare,track,commit};
}

for(const [text,amount,destination] of [
  ['Send 1 USDC to '+payee+' on Base.','1',8453],
  ['Send 5 USDC from Arc to '+payee+' on Ethereum.','5',1],
  ['Pay John 2 USDC on Arbitrum.','2',42161],
  ['Transfer 0.05 USDC to '+payee+' on Optimism.','0.05',10],
  ['Envie 1 USDC para '+payee+' na Base.','1',8453],
  ['Pague 0,02 USDC para '+payee+' na Ethereum.','0.02',1],
  ['Envie 10 USDC da Arc para '+payee+' na Base.','10',8453],
])it(text,async()=>{
  const {say,chat,submit}=fixture();
  await say(text);
  expect(chat.operations[0]).toMatchObject({op:'crosschain',wallet:'choose',amount,destination,to:payee,source:5042});
  await say('Use my Circle wallet');
  const o=chat.operations[0];
  expect(o.review?.cctp?.dst.chain,o.reason).toBe(destination);
  expect(o.review.minimum).toBe(amount);
  expect(submit).not.toHaveBeenCalled();
});
for(const [name,id] of Object.entries(chains)){
  it('Arc → '+name+' native alongside LI.FI 429',async()=>{
    const {prepare,config,R}=fixture();
    const o=await prepare('Bridge 1 USDC to '+name+' with my connected wallet');
    expect(R.valid(o)).toBe(true);
    expect(o.routes.map(x=>x.key)).toEqual(['cctp:2000:manual','cctp:2000:forward']);
    expect(o.review.cctp.dst.domain).toBe(config[id].domain);
    expect(o.review.cctp.dst.tm).toBe(config[5042].tokenMessenger);
    expect(o.to).toBe(user);
  });
  it(name+' → Arc uses the connected source and checks fast eligibility',async()=>{
    const {prepare,commit,external,w}=fixture(id);
    const fast=id!==137;
    const o=await prepare('Bridge 0.02 USDC to Arc via connected wallet using CCTP '+(fast?'Fast':'Standard'));
    expect(o.review.cctp.threshold).toBe(fast?1000:2000);
    expect(o.review.cctp.maxFee).toBe(fast?'1':'0');
    expect(o.routes.some(x=>x.key==='cctp:1000:manual')).toBe(fast);
    await commit(o);
    expect(external).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({from:user,chainId:id,to:w.CHAIN_REGISTRY[5042].cctp.tokenMessenger}));
  });
}
it('keeps the active source, target, protocol, amount and destination across edits',async()=>{
  const {say,chat,R}=fixture();
  for(const s of ['bridge 1 usdc to base','Use my Circle wallet','Send it to my connected wallet.','Actually make it 0.5 USDC.',
    'Use CCTP V2.','How much will I receive?','Change destination to Arbitrum.'])await say(s);
  expect(chat.operations).toHaveLength(1);
  const [o]=chat.operations;
  expect(o).toMatchObject({op:'bridge',amount:'0.5',token:'USDC',protocol:'cctp',destination:42161,to:user,wallet:'circle'});
  expect(R.valid(o),o.reason).toBe(true);
  await say('Use this address '+payee);
  expect(R.valid(o)).toBe(false);
  expect(chat.operations[0]).toMatchObject({op:'crosschain',to:payee,wallet:'circle'});
});
it('only selects a compatible unique saved contact and never silently reuses an unverified smart account',async()=>{
  const {say,chat,w}=fixture();
  await say('Bridge 1 USDC to Arbitrum using Circle');
  await say('Use my saved recipient John.');
  expect(chat.operations[0]).toMatchObject({op:'crosschain',contact:'John',to:payee});
  w.RecipientRegistry.list=()=>[{name:'John',addr:payee},{name:'John',addr:addr(79)}];
  await say('Use my saved recipient John');
  expect(chat.operations[0].missing).toBe('contact');
  expect(chat.operations[0].to).toBeUndefined();
  await say('Use this address '+agent);
  expect(chat.operations[0].to).toBeUndefined();
});
for(const [label,mutate,reason] of [
  ['balance',f=>f.ctx.available=0n,'funds'],['gas',f=>f.ctx.native=0n,'gas'],
  ['allowance policy',f=>f.ctx.valid=false,'permission'],
  ['unsupported fast',()=>{},'cctp'],
  ['code',f=>f.readers[8453].getCode=async()=>'0x','cctp'],
  ['stale scope',f=>f.w.__App.signer.getAddress=async()=>agent,'identity']
])it('fail closed for '+label,async()=>{
  const f=fixture();mutate(f);
  const text='Bridge 1 USDC to Base using CCTP '+(label==='unsupported fast'?'Fast ':'')+
    (label==='stale scope'?'with my connected wallet':'with my Circle wallet to '+payee);
  await expect(f.prepare(text)).rejects.toThrow(reason);
  expect(f.submit).not.toHaveBeenCalled();
});
it('does not confuse local or bridge permission with a third party grant',async()=>{
  const f=fixture(),calls=[];
  f.w.AgentAuthorization.preview=r=>{calls.push(r);return {valid:r.operation==='bridge'||r.operation==='payment'};};
  await expect(f.prepare('Send 1 USDC to '+payee+' on Base using Circle')).rejects.toThrow('permission');
  expect(calls[0]).toMatchObject({destination:payee,operation:'crosschain',destinationChainId:8453});
});
it('explicit CCTP fails closed with a LI.FI alternative, and LI.FI continues independently',async()=>{
  const {say,chat,R}=setup();
  await say('Bridge 10 USDC to Base with my connected wallet using CCTP');
  expect(chat.operations[0].reason).toBe('cctp');
  expect(chat.operations[0].routes).toHaveLength(1);
  await say('Use LI.FI');
  expect(R.valid(chat.operations[0])).toBe(true);
  expect(chat.operations[0].review.provider).toContain('LI.FI');
});

const iface=new e.Interface(['event MessageSent(bytes message)',
  'event MessageReceived(address indexed caller,uint32 sourceDomain,bytes32 indexed nonce,bytes32 sender,uint32 indexed finalityThresholdExecuted,bytes messageBody)']);
function cctpFixture(f,o){
  const {src,dst,threshold,maxFee,delivery}=o.review.cctp,raw=e.parseUnits(o.amount,6);
  const {readers,ctx}=f;
  const srcRpc=readers[o.source],dstRpc=readers[o.destination];
  const bytes=signed=>e.concat([num(1,4),num(src.domain,4),num(dst.domain,4),signed?nonce:e.ZeroHash,
    pad(src.tm),pad(dst.tm),e.ZeroHash,num(threshold,4),num(signed?threshold:0,4),
    num(1,4),pad(src.usdc),pad(o.to),num(raw),pad(o.owner),num(BigInt(maxFee)),
    num(signed?BigInt(maxFee):0n),num(signed?89000n:0n),delivery==='forward'?e.hexlify(e.concat([e.toUtf8Bytes('cctp-forward'),num(0,12),num(1,4),num(0,4)])):'0x']);
  const source={hash:txHash,blockNumber:42,status:1,blockHash,logs:[
    log(o.owner,src.tm,raw,src.usdc),{address:src.mt,...iface.encodeEventLog('MessageSent',[bytes(false)])}]};
  srcRpc.getTransactionReceipt.mockResolvedValue(source);
  srcRpc.getTransaction.mockResolvedValue({...ctx.tx,hash:txHash});
  const item={message:bytes(true),attestation:'0x'+'11'.repeat(65),status:'complete',eventNonce:nonce};
  const destination={hash:dstHash,status:1,blockNumber:51,blockHash,logs:[
    log(e.ZeroAddress,o.to,raw-BigInt(maxFee),dst.usdc),
    {address:dst.mt,...iface.encodeEventLog('MessageReceived',[user,src.domain,nonce,pad(src.tm),threshold,e.dataSlice(item.message,148)])}]};
  function minted(){
    ctx.used=1n;
    dstRpc.getLogs.mockResolvedValue([{transactionHash:dstHash}]);
    dstRpc.getTransaction.mockResolvedValue({hash:dstHash,chainId:o.destination,to:dst.mt});
    dstRpc.getTransactionReceipt.mockResolvedValue(destination);
  }
  return {item,source,destination,minted};
}
const request='Send 1 USDC to '+payee+' on Base using my Circle wallet via CCTP';
it('100 competing confirmations, one authorization and burn, reload, single claim, nonce and recipient reconciliation',async()=>{
  const f=fixture(),{ctx,w,track,commit,R}=f;
  const o=await f.prepare(request),az=w.AgentAuthorization;
  expect((await Promise.all(Array.from({length:100},()=>commit(o)))).filter(Boolean)).toHaveLength(1);
  expect(az.reserve).toHaveBeenCalledTimes(1);
  expect(w.AutonomaExecutionGate.authorizeAutonomaExecution).toHaveBeenCalledTimes(1);
  expect(f.submit).toHaveBeenCalledTimes(1);
  const call=f.submit.mock.calls[0][3];
  expect(call).toMatchObject({operation:'crosschain',destination:payee,circle:{amount:'1000000',finality:2000,mintRecipient:payee}});
  expect(call.circle.maxFee).toBe('0');
  const descriptor=await reviewedDescriptor({}, {...call,chainId:5042,request:call.circle},agent);
  expect(new e.Interface(['function '+descriptor.abiFunctionSignature]).encodeFunctionData(descriptor.abiFunctionSignature,descriptor.abiParameters)).toBe(ctx.tx.data);
  const evidence=cctpFixture(f,o);
  await track(o);
  expect(o.state).toBe('Cross-chain processing');
  expect(o.bridgeStatus).toMatch(/attestation/);
  const restored=structuredClone(o);
  expect(await commit(restored)).toBe(false);
  ctx.messages=[evidence.item];await track(restored);
  expect(restored.claimable).toBe(true);
  expect(restored.state).not.toBe('Completed');
  expect(f.external).not.toHaveBeenCalled();
  f.external.mockResolvedValue({hash:dstHash});
  await R.reviewClaim(restored,()=>true);
  await Promise.all(Array.from({length:100},()=>R.claim(restored,()=>true,async()=>{})));
  expect(f.external).toHaveBeenCalledTimes(1);
  expect(f.external.mock.calls[0][0]).toMatchObject({from:user,to:o.review.cctp.dst.mt,chainId:8453});
  expect(restored.state).not.toBe('Completed');
  evidence.minted();await track(restored);await track(o);
  expect(restored).toMatchObject({state:'Completed',destinationHash:dstHash,received:'1',nonce});
  expect(az.settle).toHaveBeenCalledExactlyOnceWith(call.executionId,true);
  expect(f.submit).toHaveBeenCalledTimes(1);
});
it('matches Circle forwarding terms and receipt without requesting a second claim',async()=>{
  const f=fixture(),o=await f.prepare(request+' forwarding');
  expect(o.review.minimum).toBe('0.9475');
  expect(await f.commit(o)).toBe(true);
  const m=cctpFixture(f,o);
  const r=f.submit.mock.calls[0][3];
  const d=await reviewedDescriptor({}, {...r,chainId:5042,request:r.circle},agent);
  expect(new e.Interface(['function '+d.abiFunctionSignature]).encodeFunctionData(d.abiFunctionSignature,d.abiParameters)).toBe(f.ctx.tx.data);
  f.ctx.messages=[{...m.item,forwardTxHash:dstHash,forwardState:'PENDING'}];
  await f.track(o);expect(o.claimable).toBe(false);
  m.minted();await f.track(o);
  expect(o).toMatchObject({state:'Completed',received:'0.9475',feeExecuted:'0.0525'});
  expect(f.external).not.toHaveBeenCalled();
});
for(const [name,offset] of Object.entries({version:3,source:7,destination:11,nonce:42,sender:75,messenger:107,caller:139,threshold:143,
  executed:147,bodyVersion:151,token:183,recipient:215,amount:247,depositor:279,maximumFee:311,fee:343})){
  it('rejects altered attestation '+name,async()=>{
    const f=fixture(),o=await f.prepare(request);
    await f.commit(o);const m=cctpFixture(f,o);
    const data=e.getBytes(m.item.message);data[offset]^=1;
    f.ctx.messages=[{...m.item,message:e.hexlify(data)}];m.minted();
    await f.track(o);
    expect(o.state).toBe('Pending verification');expect(o.received).toBeUndefined();
    expect(f.external).not.toHaveBeenCalled();
  });
}
for(const name of ['bad mint','removed event','wrong nonce','wrong asset','reverted','missing hash','reorg','different block']){
  it('reconciles instead of completing on '+name,async()=>{
    const f=fixture(),o=await f.prepare(request);
    await f.commit(o);const m=cctpFixture(f,o);
    const rc=m.destination;
    if(name==='bad mint')rc.logs[0].data=num(9);
    if(name==='removed event')rc.logs[1].removed=true;
    if(name==='wrong nonce')rc.logs[1].topics[2]=e.ZeroHash;
    if(name==='wrong asset')rc.logs[0].address=addr(82);
    if(name==='reverted')rc.status=0;
    if(name==='missing hash')rc.hash='';
    if(name==='reorg')m.source.blockHash=nonce;
    if(name==='different block')rc.blockHash=nonce;
    f.ctx.messages=[m.item];m.minted();await f.track(o);
    expect(o.state).not.toBe('Completed');expect(o.received).toBeUndefined();
    expect(f.external).not.toHaveBeenCalled();
  });
}
for(const name of ['operation','amount','recipient','domain','burn token','caller','fee','mode','delivery']){
  it('does not issue a descriptor for conflicting '+name,async()=>{
    const f=fixture(),o=await f.prepare(request);
    await f.commit(o);
    const r=f.submit.mock.calls[0][3],q={...r,chainId:5042,request:{...r.circle}};
    if(name==='operation')q.operation='payment';
    if(name==='amount')q.amount='9';
    if(name==='recipient')q.destination=addr(17);
    if(name==='domain')q.request.destinationDomain=8453;
    if(name==='burn token')q.request.burnToken=addr(1);
    if(name==='caller')q.request.destinationCaller=pad(user);
    if(name==='fee')q.request.maxFee='1000000';
    if(name==='mode')q.request.finality=1000;
    if(name==='delivery')q.request.delivery='invalid';
    await expect(reviewedDescriptor({},q,agent)).rejects.toThrow();
  });
}
it('rechecks live fees, idempotency, session and recipient after review',async()=>{
  for(const name of ['session','account','address','increase','timeout']){
    const f=fixture(),o=await f.prepare(request+' forwarding');
    if(name==='session')f.ctx.session='stale';
    if(name==='account')f.ctx.account='another';
    if(name==='address')o.to=agent;
    if(name==='increase')f.ctx.forward='52501';
    if(name==='timeout')f.submit.mockRejectedValue(Error('timeout'));
    await f.commit(o);await f.commit(o);
    expect(f.submit).toHaveBeenCalledTimes(name==='timeout'?1:0);
    if(name==='timeout'){
      expect(o.state).toBe('Pending verification');
      await f.track(o);
      expect(o.state).toBe('Pending verification');
    }
  }
});
it('verifies ERC-20 approval independently and requires a renewed explicit review before burn',async()=>{
  const f=fixture();f.ctx.allowance=0n;
  const o=await f.prepare(request);
  expect(o.review.phase).toBe('approval');
  await f.commit(o);
  expect(f.submit.mock.calls[0][3].circle.abiFunctionSignature).toBe('approve(address,uint256)');
  cctpFixture(f,o);f.ctx.allowance=1000000n;
  await f.track(o);
  expect(o.state).toBe('Approval confirmed');
  expect(f.w.AgentAuthorization.settle).toHaveBeenCalledWith(expect.any(String),false);
  expect(await f.commit(o)).toBe(false);
  await f.R.prepare(o);expect(o.review.phase).toBe('transfer');
  expect(f.submit).toHaveBeenCalledTimes(1);
  await f.commit(o);expect(f.submit).toHaveBeenCalledTimes(2);
});
it('does not advertise Fast above remaining capacity or when the quote expired',async()=>{
  const f=fixture(8453);f.ctx.fast='0.999999';
  const o=await f.prepare('Bridge 1 USDC to Arc with connected wallet');
  expect(o.routes.every(x=>!x.key.includes('1000'))).toBe(true);
  o.review.expires=Date.now()-1;
  expect(await f.commit(o)).toBe(false);
});
it('coalesces Iris requests, backs off on 429 and never bursts retries',async()=>{
  const f=fixture();f.w.fetch.mockResolvedValue(new Response('',{status:429,headers:{'Retry-After':'40'}}));
  const read=()=>f.w.BridgeRecoveryEngine.readIris('fastBurn/USDC/allowance');
  const calls=await Promise.allSettled(Array.from({length:40},read));
  expect(calls.every(x=>x.status==='rejected')).toBe(true);
  await expect(read()).rejects.toThrow('rate');expect(f.w.fetch).toHaveBeenCalledTimes(1);
});

function permissions(operation='crosschain',limits={}){
  const {w,ctx}=fixture();
  w.AuthManager.isAuthenticated=()=>true;
  const load=()=>new Function('window','localStorage','walletAddress','ScheduleEngine',
    readFileSync('shared/agentAuthorization.js','utf8'))(w,w.localStorage,user,{});
  load();
  const a=w.AgentAuthorization;
  const grant=a.configure({mode:'once',allowedOperations:[operation],allowedNetworks:['Arc Mainnet'],
    allowedTokens:['USDC'],allowedRecipients:[payee],bridgeDestinations:[8453],maxPerTx:'1',
    maxSpending:'1',expiresAt:Date.now()+120000,...limits});
  const req={operation,amount:'1',asset:'USDC',network:'Arc Mainnet',destinationChainId:8453,destination:payee};
  return {w,ctx,a,grant,req,load};
}
for(const operation of ['bridge','crosschain']){
  it(operation+' grant isolates network, asset, account, payee, operation and holds across tabs',()=>{
    const {w,a,grant,req,load,ctx}=permissions(operation);
    expect(a.preview(req)).toMatchObject({valid:true,auth:{id:grant.id}});
    for(const edit of [{destinationChainId:1},{destinationChainId:undefined},{network:'Ethereum'},{asset:'EURC'},
      {destination:user},{amount:'1.000001'},...['payment','bridge','crosschain','swap','multisend'].filter(x=>x!==operation).map(operation=>({operation}))])
      expect(a.preview({...req,...edit}).valid,JSON.stringify(edit)).toBe(false);
    ctx.account='other';
    expect(a.preview(req).valid).toBe(false);
    ctx.account='ada';
    expect(a.reserve(grant.id,'unique',req)).toBe(true);
    load();
    expect(w.AgentAuthorization.preview(req).valid).toBe(false);
    expect(()=>w.AgentAuthorization.reserve(grant.id,'unique',req)).toThrow();
    expect(w.AgentAuthorization.settle('unique',true)).toBe(true);
    expect(a.settle('unique',true)).toBe(false);
    load();
    expect(w.AgentAuthorization.preview(req).valid).toBe(false);
    const [record]=w.AgentAuthorization.getAll();
    expect([record.useCount,String(record.usedSpending)]).toEqual([1,'1']);
  });
}
it('revalidates revocation, expiration and daily allowance on cross-chain review',()=>{
  const {a,grant,req}=permissions();
  a.revokeAuthorization(grant.id,'fixture');
  expect(a.preview(req)).toMatchObject({valid:false,reason:'Authorization revoked'});
  const next=permissions();
  const time=vi.spyOn(Date,'now').mockReturnValue(next.grant.expiresAt+1);
  try{expect(next.a.preview(req).valid).toBe(false);}finally{time.mockRestore();}
  const daily=permissions('crosschain',{dailyLimit:'0.5'});
  expect(daily.a.preview(daily.req).valid).toBe(false);
  expect(daily.a.preview({...daily.req,amount:'0.5'}).valid).toBe(true);
});

it('uses only an existing registered RPC on transport failure and never retries mismatched evidence',async()=>{
  const {w,readers,config,R}=fixture();
  w.getChainProvider=async()=>{throw Error('503');};
  w.getCachedProvider=vi.fn(()=>readers[8453]);
  expect(await R.provider(8453,true)).toBe(readers[8453]);
  expect(w.getCachedProvider).toHaveBeenCalledExactlyOnceWith(config[8453].rpc);
  w.getChainProvider=async()=>readers[1];
  await expect(R.provider(8453,true)).rejects.toThrow('rpc');
  expect(w.getCachedProvider).toHaveBeenCalledTimes(1);
});
it('binds numbered routes to delivery choice and preserves the recipient and network through explicit changes',async()=>{
  const {say,chat}=fixture();
  await say(request);
  await say('Choose route 2');
  expect(chat.operations[0].review.cctp.delivery).toBe('forward');
  await say('Use o CCTP da Circle.');
  expect(chat.operations[0].review.cctp.delivery).toBe('manual');
  for(const question of ['Compare as taxas.', 'Qual é a mais rápida?', 'Show me the cheapest route.',
    'Compare the available routes.', 'Which route gives me more USDC?', 'Use the safest available route.']){
    await say(question);
    expect(chat.operations[0]).toMatchObject({op:'crosschain',destination:8453,wallet:'circle',to:payee});
  }
  await say('Change source wallet');
  await say('Use my connected wallet');
  expect(chat.operations[0]).toMatchObject({op:'crosschain',destination:8453,wallet:'personal',to:payee});
  await say('Change recipient');
  await say('Envie para minha carteira conectada.');
  expect(chat.operations[0]).toMatchObject({op:'bridge',destination:8453,wallet:'personal',to:user});
});

it('can verify a connected Base payee when the Pages proxy reports its chain but rejects eth_getCode',async()=>{
  const {w,readers,R,config,submit}=fixture();
  w.CHAIN_REGISTRY[8453].rpc='/api/rpc/base';
  const proxy={...readers[8453],getCode:vi.fn(async()=>{throw Error('upstream unavailable');})};
  w.getChainProvider=async id=>id===8453?proxy:readers[id];
  w.getCachedProvider=vi.fn(url=>url===config[8453].rpc?readers[8453]:null);
  expect(await R.ownDestination(user,8453)).toBe(true);
  expect(await R.provider(8453,true)).toBe(readers[8453]);
  expect(w.getCachedProvider).toHaveBeenCalledWith(config[8453].rpc);
  expect(await R.provider(8453)).toBe(proxy);
  expect(submit).not.toHaveBeenCalled();
});

it('rejects wrong-chain and contract evidence on the Base CCTP reader without switching to weaker evidence',async()=>{
  const {w,readers,R,submit}=fixture();
  w.CHAIN_REGISTRY[8453].rpc='/api/rpc/base';
  w.getChainProvider=vi.fn(async id=>readers[id]);
  w.getCachedProvider=()=>readers[1];
  await expect(R.provider(8453,true)).rejects.toThrow('rpc');
  expect(w.getChainProvider).not.toHaveBeenCalled();
  w.getCachedProvider=()=>({...readers[8453],getCode:async()=>'0x1234'});
  expect(await R.ownDestination(user,8453)).toBe(false);
  expect(submit).not.toHaveBeenCalled();
});

it('retains the checked Base proxy if the registered CCTP endpoint cannot be reached',async()=>{
  const {w,readers,R}=fixture();
  w.CHAIN_REGISTRY[8453].rpc='/api/rpc/base';
  w.getCachedProvider=vi.fn(()=>({send:async()=>{throw Error('offline');}}));
  expect(await R.provider(8453,true)).toBe(readers[8453]);
  expect(w.getCachedProvider).toHaveBeenCalledTimes(1);
  w.getChainProvider=async()=>readers[1];
  await expect(R.provider(8453,true)).rejects.toThrow('rpc');
});
