import {it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {ethers} from 'ethers';
import {addr,turns} from './fixtures/financial-turns.mjs';
import {reviewQuote,reviewedDescriptor} from '../functions/api/agent-signer/_route.mjs';
import {reviewedBatch,matchesReceipt} from '../functions/lib/agent-ledger.mjs';

const list=['agentFinance','swapMath','agentIntelligence','autonomaConversation','agentRouteReview','agentOrchestration','autonomaDocumentIntelligence'];
const modules=list.map(name=>new Function('window',readFileSync('shared/'+name+'.js','utf8')));
const contacts=[{name:'João',addr:addr(12)},{name:'Maria',addr:addr(21)},{name:'Pedro',addr:addr(30)}];
const diamond='0xa4072583658fae592a3506a42431cb6316a8d40b';
const batchExecutor='0x0a127252248ded4499c910e7e187e77c804cf19a';
const txHash=ethers.id('synthetic transaction');
function step(from=addr(8),dst=5042,to=from,raw='10000000'){
  const action={fromChainId:5042,toChainId:dst,fromAddress:from,toAddress:to,fromAmount:raw,
    fromToken:{address:addr(1),decimals:6},toToken:{address:addr(2),decimals:6}};
  const estimate={toAmount:'9100000',toAmountMin:'9090000',approvalAddress:diamond,executionDuration:50};
  const transactionRequest={from,to:diamond,data:'0x11223344abcd',value:'0x0',chainId:5042};
  return {id:'quote-one',tool:'synthetic',action,estimate,transactionRequest};
}
function setup(){
  const ctx={session:'a',account:'ada',chain:5042,available:100000000n,native:10n**20n,
    allowance:1000000000n,valid:true,gas:100n};
  const kv=new Map(), agent=addr(8),evm=addr(9);
  const network=(chainId)=>({chainId,id:'Arc_Mainnet',testnet:false,shortName:'Arc',tokens:{
    USDC:{address:addr(chainId===5042?1:2),decimals:6},EURC:{address:addr(2),decimals:6},
    cirBTC:{address:addr(3),decimals:8}},nativeCurrency:{symbol:'USDC'}});
  const p={send:async()=>ctx.chain,getBalance:async()=>ctx.native,estimateGas:async()=>ctx.gas,
    getFeeData:async()=>({maxFeePerGas:2n,maxPriorityFeePerGas:1n}),getCode:async()=>'0x0102',
    getTransactionReceipt:vi.fn(),getTransaction:vi.fn()};
  const grant=()=>({valid:ctx.valid,auth:{id:'test-scope',expiresAt:Date.now()+60000}});
  const external=vi.fn(async tx=>{ctx.tx=tx;return {hash:txHash};});
  const submit=vi.fn(async(_,__,tx)=>{ctx.tx=tx;return txHash;});
  const quote=vi.fn(async opts=>{
    const route=step(opts.fromAddress||opts.userAddress,opts.toChainId,opts.toAddress||opts.userAddress,String(opts.amountInRaw));
    const review={from:route.action.fromAddress,to:opts.toChainId,router:diamond,raw:String(opts.amountInRaw),
      recipient:route.action.toAddress,chain:5042,asset:addr(1),output:addr(2),digits:6,minimum:'9090000',expires:Date.now()+30000,seal:'a'.repeat(64)};
    return {...opts,ok:true,source:'lifi',route,expectedOutRaw:9100000n,minOutRaw:9090000n,
      calldata:route.transactionRequest.data,spender:diamond,to:diamond,expiresAt:Date.now()+30000,review};
  });
  const w={location:{origin:'https://fixture.invalid'},ethers:{...ethers,Contract:class{
    decimals(){return 6n}balanceOf(){return ctx.available}allowance(){return ctx.allowance}
  }},localStorage:{setItem:(k,v)=>kv.set(k,v),getItem:k=>kv.get(k)??null},addEventListener:vi.fn(),
  AuthManager:{getSessionToken:()=>ctx.session,getProfile:()=>({id:ctx.account})},
  CircleAgent:{getStatus:vi.fn(async()=>({ready:true,isPerUser:true,chainId:5042,walletAddress:agent})),peekAddress:()=>agent},
  __App:{walletAddress:evm,provider:p,signer:{getAddress:async()=>evm,sendTransaction:external}},
  getChainProvider:async()=>p,CHAIN_REGISTRY:{5042:network(5042),8453:network(8453)},
  ElligenteFees:{MULTISEND_FEE_BPS:20},TREASURY_VAULT_ADDRESS:addr(7),EXECUTOR_V4_ADDRESS:batchExecutor,
  TreasurySync:{deployment:{}},TreasuryIntegrity:{validateDestination:vi.fn(),requireDeployment:vi.fn(async()=>true)},
  AIWallet:{isEmergencyStopped:()=>false,readOperational:async()=>({available:ctx.available}),
    validateIntent:vi.fn(async()=>({valid:ctx.valid,permission:grant()})),recordReviewedOperation:vi.fn()},
  AgentAuthorization:{preview:grant,reserve:vi.fn(()=>true),checkHold:()=>ctx.valid,settle:vi.fn()},
  AgentScheduleExecutor:{broadcast:submit,nextNonce:vi.fn(async()=>11)},
  AutonomaExecutionGate:{authorizeAutonomaExecution:vi.fn(async()=>({ok:true,auth:grant().auth,claimKey:'synthetic',agentWallet:agent}))},
  SecureSignerProvider:{isCircleMode:()=>true,getSigner:async()=>({address:agent,isRemote:true}),getOperationStatus:vi.fn()},
  SwapAggregator:{getBestQuote:vi.fn(async opts=>({quotes:[await quote(opts)]}))},
  LiFiAdapter:{getStatus:vi.fn(),getQuote:quote,getRoutes:vi.fn(async()=>({routes:[]})),validateRoute:()=>({ok:true})},
  RecipientRegistry:{list:()=>contacts,refresh:vi.fn()}};
  for(const m of modules)m(w);
  const F=w.AgentFinance,A=w.AgentOrchestration,R=w.AgentRouteReview,chat={lang:'en',messages:[]};
  function parse(text,prev){return A.draft(text,A.classify(text,prev),prev,F.scope(),'en',contacts);}
  const say=text=>w.AutonomaConversation.respond(text,{current:()=>true,chat});
  const valid=()=>true,save=async()=>{};
  async function make(text='Swap 10 USDC to EURC using Circle'){
    const o=parse(text);await R.prepare(o);return o;
  }
  async function check(o){return R.track(o,valid,save);}
  async function commit(o){return R.commit(o,valid,save);}
  function receipt(o,logs=[],status=1){
    p.getTransactionReceipt.mockResolvedValue({hash:txHash,blockNumber:12,status,logs});
    p.getTransaction.mockResolvedValue({...ctx.tx,hash:txHash,from:o.owner});
  }
  return {w,F,A,R,ctx,p,kv,submit,external,quote,parse,say,chat,make,check,commit,receipt};
}
function log(from,to,raw,token=addr(1)){
  return {address:token,topics:[ethers.id('Transfer(address,address,uint256)'),ethers.zeroPadValue(from,32),ethers.zeroPadValue(to,32)],
    data:ethers.zeroPadValue(ethers.toBeHex(raw),32)};
}
const matrix=setup();
it('covers 300 distinct bilingual financial turns and preserves group floors',()=>{
  expect(new Set(turns.map(x=>x.text)).size).toBe(300);
  for(const [key,n] of Object.entries({swap:70,bridge:70,batch:70,compound:30,recovery:30,language:30})){
    const set=turns.filter(x=>x.category===key);
    expect(set.length).toBe(n);expect(new Set(set.map(x=>x.lang)).size).toBe(2);
  }
});
for(const {id,category,text,expect:e} of turns)it(category+' '+id+' '+text,()=>{
  const {A,F,parse,submit,external}=matrix;
  if(e.action)expect(A.classify(text,e.previous?{op:e.previous,state:'Draft'}:null)).toBe(e.action);
  else if(e.error)expect(()=>parse(text)).toThrow(e.error);
  else{
    const o=parse(text);
    const {rows,first,next,total,...rest}=e;
    expect(o).toMatchObject(rest);
    if(next)expect(o.plan).toMatchObject({next,status:'Awaiting actual settlement'});
    if(rows)expect(o.rows.map(r=>r.addr)).toEqual(rows);
    if(first)expect(o.rows[0].amount).toBe(first);
    if(total)expect(F.atomic(o.amount,F.units[o.token])+F.atomic(o.remainder,F.units[o.token])).toBe(F.atomic(total,F.units[o.token]));
  }
  expect(submit).not.toHaveBeenCalled();expect(external).not.toHaveBeenCalled();
});
it('updates the same operation across Portuguese and English, keeps gas read-only and revokes cancelled drafts',async()=>{
  const {chat,say,submit,quote}=setup();
  await say('Quero trocar 100 USDC.');
  expect(chat.operations[0].missing).toBe('output');
  await say('EURC.');await say('Use my Circle wallet');await say('Na verdade, faça com 50.');
  expect(chat.operations).toHaveLength(1);expect(chat.operations[0]).toMatchObject({amount:'50',output:'EURC'});
  const count=quote.mock.calls.length;
  await say('Quanto vou gastar de gás?');expect(quote.mock.calls.length).toBe(count);
  await say('Não quero mais.');expect(chat.operations[0].state).toBe('Cancelled');expect(submit).not.toHaveBeenCalled();
});
it('does not confuse reflective questions with a request for authorization',async()=>{
  const {say,chat,w,submit}=setup();
  for(const t of ['Como funciona uma Bridge?','What is slippage?','É seguro fazer um swap?','Como funciona o Multisend?'])await say(t);
  expect(chat.operations).toBeUndefined();expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();expect(submit).not.toHaveBeenCalled();
});
it('separates unit dust and recalculates shares after removing the last person',()=>{
  const {parse}=setup();
  const o=parse('Divida 1 USDC entre '+[addr(1),addr(2),addr(3)].join(' e '));
  expect(o.remainder).toBe('0.000001');expect(o.amount).toBe('0.999999');
  const n=parse('Retire o último e recalcule.',o);
  expect(n.rows.map(r=>r.amount)).toEqual(['0.5','0.5']);expect(n.remainder).toBe('0');
});
it('keeps groups and repeated lines distinct; rejects ambiguous contact names',()=>{
  const {A,F}=setup();
  expect(()=>A.draft('Pague 1 USDC para João e 2 para Maria','batch',null,F.scope(),'pt',[...contacts,{name:'João',addr:addr(55)}])).toThrow('rows');
  expect(A.distribute(100n,[2n,3n,5n])).toEqual({values:[20n,30n,50n],remainder:0n});
});
for(const key of ['session','account','chain','revoked','expired','gas','wallet','scope','amount','calldata','contract','recipient','emergency','balance','allowance','other signer']){
  it('prevents a changed '+key+' from reaching the signer',async()=>{
    const {w,make,ctx,commit,submit}=setup(),o=await make();
    const change={session:()=>ctx.session='b',account:()=>ctx.account='lin',chain:()=>ctx.chain=1,revoked:()=>ctx.valid=false,
      expired:()=>o.review.expires=0,gas:()=>ctx.gas++,wallet:()=>w.CircleAgent.peekAddress=()=>addr(6),scope:()=>o.scope='other',
      amount:()=>o.amount='11',calldata:()=>o.review.stepHash='0x1234',contract:()=>o.review.contract=addr(3),
      recipient:()=>o.to=addr(17),emergency:()=>w.AIWallet.isEmergencyStopped=()=>true,balance:()=>ctx.available=0n,
      allowance:()=>ctx.allowance=0n,'other signer':()=>w.SecureSignerProvider.getSigner=async()=>({address:addr(6),isRemote:true})};
    change[key]();await commit(o);expect(submit).not.toHaveBeenCalled();
  });
}
it('serializes 100 clicks and verifies the exact swap output before showing a receipt',async()=>{
  const {make,commit,check,submit,receipt,w}=setup(),o=await make();
  await Promise.all(Array.from({length:100},()=>commit(o)));
  expect(submit).toHaveBeenCalledTimes(1);expect(o.state).toBe('Submitted');
  receipt(o,[log(o.owner,diamond,10000000n)]);await check(o);expect(o.state).toBe('Pending verification');
  receipt(o,[log(o.owner,diamond,10000000n),log(diamond,o.owner,9100000n,addr(2))]);await check(o);await check(o);
  expect(o.state).toBe('Completed');expect(o.received).toBe('9.1');expect(w.AgentAuthorization.settle).toHaveBeenCalledTimes(1);
});
it('submits only a bounded approval and requires another review after the allowance changes',async()=>{
  const {make,commit,check,ctx,receipt,submit,w}=setup();ctx.allowance=0n;
  const o=await make();expect(o.review.phase).toBe('approval');await commit(o);
  expect(submit.mock.calls[0][3].circle.abiParameters).toEqual([diamond,'10000000']);
  ctx.allowance=10000000n;receipt(o);await check(o);
  expect(o.state).toBe('Approval confirmed');expect(w.AgentAuthorization.settle).toHaveBeenCalledWith(expect.any(String),false);
  await commit(o);expect(submit).toHaveBeenCalledTimes(1);
});
it('does not require a personal EVM wallet for Circle, and never falls back to it',async()=>{
  const {w,make,commit,submit,external}=setup();w.__App.walletAddress=null;
  await commit(await make());expect(submit).toHaveBeenCalledTimes(1);expect(external).not.toHaveBeenCalled();
});
it('requires full destination confirmation even after DONE, partial, refund and wrong asset reports',async()=>{
  const {w,make,commit,external,receipt,check,p,submit}=setup();
  const o=await make('Bridge 10 USDC from Arc to Base using my connected wallet');
  await commit(o);expect(external).toHaveBeenCalledTimes(1);expect(submit).not.toHaveBeenCalled();
  receipt(o,[log(o.owner,diamond,10000000n)]);
  const h=ethers.id('mint');
  const dst={...p,send:async()=>8453,getTransactionReceipt:async()=>({hash:h,status:1,blockNumber:33,logs:[log(diamond,o.owner,9100000n,addr(2))]})};
  w.getChainProvider=async n=>n===8453?dst:p;
  const data={sending:{txHash,chainId:5042},fromAddress:o.owner,toAddress:o.owner,status:'DONE',
    receiving:{chainId:8453,txHash:h,token:{address:addr(2)},amount:'9100000'}};
  for(const substatus of ['PARTIAL','REFUNDED',null,'COMPLETED']){
    w.LiFiAdapter.getStatus.mockResolvedValue({ok:true,data:{...data,substatus}});
    await check(o);expect(o.state).toBe(substatus==='COMPLETED'?'Completed':'Cross-chain processing');
  }
  expect(o.destinationHash).toBe(h);
});
it('keeps a lost result pending after reload and does not sign again',async()=>{
  const {make,commit,submit,check}=setup(),o=await make();
  submit.mockRejectedValueOnce(Error('timeout'));await commit(o);
  const restored=JSON.parse(JSON.stringify(o));await check(restored);await commit(restored);
  expect(restored.state).toBe('Pending verification');expect(submit).toHaveBeenCalledTimes(1);
});
it('does not debit a permission on quote or simulated execution',async()=>{
  const {w,make,commit,submit}=setup(),o=await make('Simulate swap 10 USDC to EURC via Circle');
  await commit(o);expect(o.state).toBe('Simulation');expect(submit).not.toHaveBeenCalled();
  expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();
});
it('does not accept a reverted batch as paid, includes one exact fee in its real ABI',async()=>{
  const {make,commit,submit,receipt,check}=setup();
  const o=await make('Multisend 1 USDC to '+addr(12)+'; 2 USDC to '+addr(21)+' using Circle');
  await commit(o);expect(submit.mock.calls[0][3].circle.abiParameters[2]).toEqual(['1000000','2000000','6000']);
  receipt(o,[],0);await check(o);expect(o.state).toBe('Failed');expect(o.rows.some(r=>r.state==='Confirmed')).toBe(false);
});
it('matches all lines of an atomic receipt, including repeated transfers',()=>{
  const xs=[addr(13),addr(13)],args=[addr(1),xs,['2','2']];
  const d={abiFunctionSignature:'sendTokenBatch(address,address[],uint256[])',contractAddress:batchExecutor,abiParameters:args};
  const x=reviewedBatch(d,{[addr(1)]:'USDC'},{amount:'0.000004'});
  const rc={from:addr(8),to:batchExecutor,status:1,blockNumber:10,logs:[log(addr(8),xs[0],2n)]};
  expect(matchesReceipt(x,rc,addr(8))).toBe(false);rc.logs.push(log(addr(8),xs[1],2n));
  expect(matchesReceipt(x,rc,addr(8))).toBe(true);
  expect(()=>reviewedBatch(d,{[addr(1)]:'USDC'},{amount:'0.000003'})).toThrow();
});
it('binds the upstream route to the individual account, amount, calldata, expiry, chain and target',async()=>{
  const s=step(),env={AGENT_SIGNER_PROOF_SECRET:crypto.randomUUID()};
  const input={integrator:'elligentt',simulate:true,fromAddress:addr(8),fromChain:5042,toChain:5042,fromAmount:'10000000',fromToken:addr(1),toToken:addr(2)};
  const sealed=await reviewQuote(env,input,s);
  expect(sealed.seal).toMatch(/^[a-f0-9]{64}$/);
  const q={...sealed,data:s.transactionRequest.data};
  const body={amount:'10',destination:addr(8),operation:'swap',chainId:5042,request:{quote:q}};
  expect((await reviewedDescriptor(env,body,addr(8))).abiParameters[0]).toBe(q.data);
  for(const patch of [{router:addr(6)},{chain:1},{minimum:'0'},{raw:'9'},{data:'0x1122334455'},{recipient:addr(7)},{expires:1}]){
    await expect(reviewedDescriptor(env,{...body,request:{quote:{...q,...patch}}},addr(8))).rejects.toThrow();
  }
  await expect(reviewedDescriptor(env,body,addr(7))).rejects.toThrow();
  await expect(reviewedDescriptor(env,{...body,amount:'9'},addr(8))).rejects.toThrow();
});

it('re-quotes a maximum Arc spend for gas and cannot consent to a changed balance',async()=>{
  const {ctx,make,quote,commit,submit}=setup();
  ctx.native=100n*10n**18n;
  const o=await make('Swap max USDC into EURC using Circle');
  expect(o.amount).toBe('99.999999');expect(quote).toHaveBeenCalledTimes(2);
  ctx.available--;await commit(o);
  expect(submit).not.toHaveBeenCalled();
});
it('does not reallocate a partial selection or silently add an excluded row',()=>{
  const {parse}=setup(),xs=[1,2,3].map(addr);
  const o=parse('Split 100 USDC between '+xs.join(' and ')+' 2:3:5');
  expect(o.rows.map(r=>r.amount)).toEqual(['20','30','50']);
  const sub=parse('Select rows 1, 2',o);
  expect(sub.amount).toBe('50');expect(sub.excluded[0].amount).toBe('50');
  expect(sub.rows.map(r=>r.addr)).toEqual(xs.slice(0,2));
});
it('checks saved contacts again before submission',async()=>{
  const {w,make,submit,commit}=setup();
  const o=await make('Pay 1 USDC to João and 2 to Maria using Circle');
  w.RecipientRegistry.list=()=>[...contacts,{name:'Maria',addr:addr(15)}];
  await commit(o);expect(submit).not.toHaveBeenCalled();expect(o.reason).toBe('changed');
});
it('retains an exact output request through unrelated wallet edits without treating it as input',()=>{
  const {parse}=setup();
  const d=parse('Swap USDC to receive exactly 10 EURC');
  expect(d.missing).toBe('exact');expect(parse('Use Circle',d).missing).toBe('exact');
});
it('rejects injected provider selection and only returns an independent read for the explicit keys',async()=>{
  const {A,quote,submit,w,chat}=setup(),mark=vi.fn(),live=()=>true;
  const msg='Quote 10 USDC to EURC using Circle',a={fromToken:'USDC',toToken:'EURC',amount:'10'};
  for(const patch of [{toToken:'ETH'},{fromChain:'Base'},{amount:'1000'},{approved:true},{to:addr(6)}])
    expect(await A.modelQuote(msg,{...a,...patch},live,mark)).toBeNull();
  expect(quote).not.toHaveBeenCalled();
  const result=await A.modelQuote(msg,a,live,mark);
  expect(result).toMatchObject({asset:'EURC',estimated:'9.1',minimum:'9.09'});
  expect(mark.mock.calls).toEqual([['routes','tool called'],['routes','provider response']]);
  expect(chat.operations).toBeUndefined();expect(submit).not.toHaveBeenCalled();expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();
});
it('parses Portuguese pipe-delimited rows exactly and preserves column ambiguity errors',()=>{
  const {w}=setup();
  const doc=w.AutonomaDocIntel.parseCSV('endereço|valor|moeda|rede|referência\n'+addr(6)+'|0,00000001|cirBTC|5042|ref-a');
  expect(doc.errors).toEqual([]);expect(doc.rows[0]).toMatchObject({_amount:'0.00000001',_chain:'Arc_Mainnet',note:'ref-a'});
  expect(w.AutonomaDocIntel.parseCSV('address|amount|valor|token\n'+addr(6)+'|1|2|USDC').errors).toHaveLength(1);
});
for(const [status,code,expected] of [[400,'QUOTE_FAILED','provider'],[401,'AUTH','providerAuth'],[403,'AUTH','providerAuth'],
  [404,'NO_ROUTE','liquidity'],[429,'RATE_LIMIT','rate'],[500,'QUOTE_FAILED','provider']]){
  it('maps upstream HTTP '+status+' to a non-executable provider result',async()=>{
    const {onRequestPost}=await import('../functions/api/lifi/quote.js');
    const request=new Request('https://example.invalid/api/lifi/quote',{method:'POST',body:JSON.stringify({
      fromChain:5042,toChain:5042,fromToken:addr(1),toToken:addr(2),fromAmount:'10000000',fromAddress:addr(8)})});
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({message:'fixture'},{status})));
    try{
      const r=await (await onRequestPost({request,env:{}})).json();
      expect(r).toMatchObject({ok:false,code});
      const {quote,submit,make}=setup();
      quote.mockResolvedValue({...r,source:'lifi'});
      await expect(make()).rejects.toThrow(expected);
      expect(submit).not.toHaveBeenCalled();
    }finally{vi.unstubAllGlobals();}
  });
}


it('revises the next step without replacing the swap and never carries an estimate as a settled amount',async()=>{
  const {make,parse,A,submit,commit,check,receipt}=setup();
  const o=await make('Swap 10 USDC to EURC using Circle then send to João');
  expect(A.followup(o)).toBeNull();
  const n=parse('Change step 2 to send to Maria',o);
  expect(n.amount).toBe('10');expect(n.plan.next).toBe('send to Maria');expect(n.id).toBe(o.id);
  await commit(o);expect(A.followup(o)).toBeNull();
  receipt(o,[log(o.owner,diamond,10000000n),log(diamond,o.owner,9100001n,addr(2))]);await check(o);
  expect(A.followup(o)).toBe('send 9.100001 EURC to João');
  expect(submit).toHaveBeenCalledTimes(1);
});

// Run the actual proxy in workerd. A Node mock accepts redirect modes that
// Workers reject before any request is sent. No network traffic can leave.
it('contacts LI.FI once per request in workerd and never follows or seals a redirect',async()=>{
  const {Miniflare}=await import('miniflare');
  const {buildSync}=await import('esbuild');
  const bundled=buildSync({bundle:true,format:'esm',write:false,platform:'browser',
    stdin:{contents:"import {onRequestPost} from './functions/api/lifi/quote.js'; export default {fetch(request,env){return onRequestPost({request,env})}}",resolveDir:process.cwd()}});
  const calls=[],s=step();
  let redirect=false;
  const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2024-01-01',
    bindings:{AGENT_SIGNER_PROOF_SECRET:crypto.randomUUID()},
    outboundService:async req=>{
      const url=new URL(req.url);calls.push(url.origin+url.pathname);
      if(redirect)return new Response(null,{status:307,headers:{Location:'https://untrusted.invalid/'}});
      return Response.json(s);
    }});
  const body=JSON.stringify({review:true,simulate:true,integrator:'elligentt',fromChain:5042,toChain:5042,
    fromToken:addr(1),toToken:addr(2),fromAmount:'10000000',fromAddress:addr(8)});
  const run=()=>mf.dispatchFetch('http://localhost/api/lifi/quote',{method:'POST',body});
  try{
    const response=await run();
    expect(response.status).toBe(200);
    expect((await response.json()).review.seal).toMatch(/^[0-9a-f]{64}$/);
    redirect=true;
    const denied=await run();
    expect(denied.status).toBe(502);
    const result=await denied.json();
    expect(result).toMatchObject({ok:false,code:'UPSTREAM_REDIRECT'});
    expect(result.review).toBeUndefined();
    expect(calls).toEqual(['https://li.quest/v1/quote','https://li.quest/v1/quote']);
  }finally{await mf.dispose();}
});
