import {it,expect,vi} from 'vitest';
import {ethers} from 'ethers';
import {setup,step,log,diamond,txHash} from './fixtures/agent-route-context.mjs';
import {addr} from './fixtures/financial-turns.mjs';
import {examples,start} from './fixtures/reliability-turns.mjs';
import {ticketRoutes,reviewStep,verifyTicket} from '../functions/lib/lifi-step.mjs';
import {reviewedDescriptor} from '../functions/api/agent-signer/_route.mjs';

it('verifies distinct language scenarios and coverage for all three flows',()=>{
  expect(examples.length).toBeGreaterThanOrEqual(150);
  expect(new Set(examples.map(x=>x.text.toLowerCase().replace(/[.?!]+$/,''))).size).toBe(examples.length);
  for(const key of ['swap','bridge','batch'])expect(new Set(examples.filter(x=>x.scope===key).map(x=>x.lang)).size).toBe(2);
});

const fixture=setup();
for(const {scope,lang,text,action,expected} of examples)it(lang+' '+scope+' · '+text,()=>{
  const {A,parse,w,external,submit}=fixture;
  const draft=parse(start[scope]);
  const original=JSON.stringify(draft);
  expect(A.classify(text,draft)).toBe(action);
  if(['edit','refresh'].includes(action)){
    const n=parse(text,draft);
    expect(n).toMatchObject({id:draft.id,op:draft.op,rev:2});
    const {excluded,keep,last,repeated,amountAt,...rest}=expected;
    if(Object.keys(rest).length)expect(n).toMatchObject(rest);
    if(excluded){
      expect(n.rows.map(x=>x.addr)).toEqual([1,2,3,4,5].filter(i=>i!==excluded).map(addr));
      expect(n.rows.every(x=>x.amount==='2.5')).toBe(true);
    }
    if(keep){expect(n.rows.map(r=>r.addr)).toEqual(keep.map(addr));expect(n.amount).toBe('4');}
    if(last)expect(n.rows.at(-1).addr).toBe(addr(last));
    if(repeated)expect(n.duplicates.length).toBeGreaterThan(0);
    if(amountAt){
      const [pos,value]=amountAt;
      expect(n.rows.map(x=>x.amount)).toEqual(draft.rows.map((x,i)=>i===pos-1?value:x.amount));
    }
    expect(n.review).toBeUndefined();expect(n.submitted).toBeUndefined();
  }
  expect(JSON.stringify(draft)).toBe(original);
  expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();expect(external).not.toHaveBeenCalled();
});


const env={AGENT_SIGNER_PROOF_SECRET:crypto.randomUUID()+crypto.randomUUID()};
async function provider(dst=5042,now=Date.now(),recipient=addr(8)){
  const s=step(addr(8),dst,recipient),before=structuredClone(s);
  delete before.transactionRequest;
  const request={...s.action,fromTokenAddress:addr(1),toTokenAddress:addr(2),options:{integrator:'elligentt',simulate:true}};
  const route={...s.action,id:'route',steps:[before],toAmount:s.estimate.toAmount,toAmountMin:s.estimate.toAmountMin};
  const [signed]=await ticketRoutes(env,request,[route],now),ticket=signed.reviewTicket;
  return {s,before,request,route,signed,ticket};
}
it('proves provider source independently of consent and binds the final calldata to the individual account',async()=>{
  const {s,before,ticket}=await provider(8453,5);
  expect(await verifyTicket(env,before,ticket,5)).toBe(true);
  const {review}=await reviewStep(env,before,ticket,s,60000);
  expect(review.expires).toBe(60005);
  const body={amount:'10',operation:'bridge',destination:addr(8),chainId:5042,request:{quote:{...review,data:s.transactionRequest.data}}};
  const result=await reviewedDescriptor(env,body,addr(8),60001);
  expect(result.abiFunctionSignature).toBe('@reviewed-li.fi');
  await expect(reviewedDescriptor(env,body,addr(7),60001)).rejects.toThrow();
  await expect(reviewedDescriptor(env,body,addr(8),60005)).rejects.toThrow();
  body.request.quote.data+='42';
  await expect(reviewedDescriptor(env,body,addr(8),60001)).rejects.toThrow();
});
it('refuses unverified, composite, substituted or expired route tickets',async()=>{
  const {s,before,request,route,ticket}=await provider(5042,10);
  for(const r of [{...route,steps:[s]},{...route,steps:[before,before]},{...route,toAddress:addr(2)},{...route,toAmountMin:'4'}]){
    expect((await ticketRoutes(env,request,[r]))[0].reviewTicket).toBeUndefined();
  }
  expect((await ticketRoutes({},request,[route]))[0].reviewTicket).toBeUndefined();
  expect(await verifyTicket(env,before,ticket,60010)).toBe(false);
  expect(await verifyTicket(env,{...before,transactionRequest:s.transactionRequest},ticket,11)).toBe(false);
  expect(await verifyTicket(env,before,{...ticket,expires:60011},11)).toBe(false);
});
for(const [key,field,value] of [
  ['action','toAddress',addr(3)],['action','fromAddress',addr(9)],['action','fromAmount','999'],
  ['action','toChainId',1],['action','toToken',{address:addr(2),decimals:8}],['estimate','toAmountMin','9089999'],
  ['estimate','approvalAddress',addr(4)],['transactionRequest','chainId',8453],['transactionRequest','value','0x1']
])it('rejects changed provider '+key+'.'+field,async()=>{
  const {s,before,ticket}=await provider();
  s[key][field]=value;
  expect(await reviewStep(env,before,ticket,s)).toBeNull();
});
for(const dst of [5042,8453])it('hydrates only a proven single step after 429 for '+dst+' without reserving funds',async()=>{
  // Arc-only Circle address is not a verified self-destination on Base.
  // Keep the same signed LI.FI step, but bind it to the proved connected EOA.
  const {w,make,submit,p}=setup(),target=dst===5042?addr(8):addr(9);
  const {s,before,signed,ticket}=await provider(dst,Date.now(),target);
  if(dst===8453){
    w.CHAIN_REGISTRY[dst].isEvm=true;
    const dest={...p,send:async()=>dst};
    p.getCode=dest.getCode=async address=>address===target?'0x':'0x0102';
    w.getChainProvider=async id=>id===dst?dest:p;
    await expect(make('Bridge 10 USDC from Arc to Base to '+addr(8)+' using Circle')).rejects.toThrow('ownership');
  }
  const unit={ok:false,code:'RATE_LIMIT',source:'lifi'};
  const route={ok:true,expiresAt:ticket.expires,toAmountRaw:9100000n,toAmountMinRaw:9090000n,_rawRoute:signed};
  w.LiFiAdapter.getQuote=async()=>unit;
  w.LiFiAdapter.getRoutes=async()=>({ok:true,routes:[route]});
  w.SwapAggregator.getBestQuote=async opts=>({quotes:[unit,{...opts,ok:true,source:'lifi-advanced',expiresAt:ticket.expires,
    expectedOutRaw:route.toAmountRaw,minOutRaw:route.toAmountMinRaw,_rawLifiRoute:signed}]});
  w.LiFiAdapter.getStepTransaction=vi.fn(async(b,o)=>({ok:true,step:s,...await reviewStep(env,b,o.ticket,s)}));
  const o=await make(dst===5042?undefined:'Bridge 10 USDC from Arc to Base to '+target+' using Circle');
  if(dst===8453)expect(o.to).toBe(target);
  expect(o).toMatchObject({quoteLimited:true,state:'Ready for review',review:{tool:'synthetic',minimum:'9.09',contract:diamond}});
  expect(w.LiFiAdapter.getStepTransaction).toHaveBeenCalledExactlyOnceWith(before,expect.objectContaining({ticket}));
  expect(submit).not.toHaveBeenCalled();
  expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();
});
const batchText='Multisend 1 USDC to '+addr(12)+'; 2 USDC to '+addr(21)+' using Circle';
it('distinguishes ERC-20 fee recipient from the executable spender and includes the fee in policy',async()=>{
  const {w,p,make}=setup();
  w.TreasuryIntegrity.requireDeployment.mockRejectedValue(Error('NO_CONTRACT_CODE'));
  p.getCode=vi.fn(async target=>target===addr(7)?'0x':'0x0102');
  const o=await make(batchText);
  expect(o).toMatchObject({fee:'0.006',debit:'3.006',feeAddress:addr(7),state:'Ready for review'});
  expect(w.TreasuryIntegrity.validateDestination).toHaveBeenCalledWith(addr(7));
  expect(w.TreasuryIntegrity.requireDeployment).not.toHaveBeenCalled();
  expect(w.AIWallet.validateIntent.mock.calls[0][0].recipients.at(-1)).toEqual({addr:addr(7),amount:'0.006',token:'USDC'});
  p.getCode.mockResolvedValue('0x');
  await expect(make(batchText)).rejects.toThrow('contract');
  w.TreasuryIntegrity.validateDestination.mockImplementation(()=>{throw Error('mismatch')});
  await expect(make(batchText)).rejects.toThrow('receiver');
});
it('withholds batch on fee destination mismatch during commit',async()=>{
  const {w,make,submit,commit}=setup();
  const o=await make(batchText);w.TREASURY_VAULT_ADDRESS=addr(23);
  await Promise.allSettled([commit(o)]);
  expect(submit).not.toHaveBeenCalled();
});
it('100 racing confirmations of the same batch consume one hold, one receipt and one settlement',async()=>{
  const {w,make,commit,check,receipt,submit}=setup(),o=await make(batchText);
  await Promise.allSettled(Array.from({length:100},()=>commit(o)));
  expect(submit).toHaveBeenCalledTimes(1);expect(w.AgentAuthorization.reserve).toHaveBeenCalledTimes(1);
  receipt(o,[log(addr(8),addr(12),1000000n),log(addr(8),addr(21),2000000n),log(addr(8),addr(7),6000n)]);
  await Promise.allSettled(Array.from({length:100},()=>check(o)));
  expect(o.state).toBe('Completed');expect(w.AgentAuthorization.settle).toHaveBeenCalledTimes(1);
});
it('compares atomic units without making missing prices the lowest cost',()=>{
  const {R}=setup();
  const a={seconds:12,cost:null,estimate:'9007199254740999.000002',minimum:'2'};
  const b={seconds:40,cost:'0.01',estimate:'9007199254740999.000001',minimum:'3'};
  expect(R.ranked([b,a],'return',6)).toEqual([a,b]);
  expect(R.ranked([a,b],'recommended',6)).toEqual([b,a]);
  expect(R.ranked([a,b],'cost',6)).toEqual([b]);
  expect(R.ranked([b,a],'fastest',6)).toEqual([a,b]);
});
it('requires the minimum output, then reviews the actual input quoted by the provider',async()=>{
  const {w,quote,R,parse,submit}=setup();
  const next=parse('Swap 10 USDC to EURC using Circle');
  next.exact=true;delete next.amount;next.requestedOutput='9.090001';
  w.LiFiAdapter.getExactOutput=vi.fn(opts=>quote({...opts,amountInRaw:10000000n}));
  await expect(R.prepare(next)).rejects.toThrow('minimum');
  next.requestedOutput='9.09';
  await R.prepare(next);
  expect(next).toMatchObject({state:'Ready for review',amount:'10',review:{minimum:'9.09'}});
  expect(submit).not.toHaveBeenCalled();
});


it('retains the original budget and explicit addresses after removing a recipient and asking about fees',async()=>{
  const {say,chat,submit}=setup();
  expect(await say('Divida 100 USDC entre cinco destinatários.')).toContain('5 × 20 USDC');
  expect(await say('Retire o segundo.')).toContain('4 × 25 USDC');
  expect(await say('Adicione este endereço.')).toContain('Informe');
  expect(chat.plan.count).toBe(4);
  await say('Adicione este endereço '+addr(5));
  const rev=chat.plan.rev;
  expect(await say('Quanto ficará para cada um?')).toContain('5 × 20 USDC');
  expect(await say('E quanto vou pagar de taxa?')).toContain('0.2 USDC');
  expect(chat.plan).toMatchObject({rev,count:5,assigned:{5:addr(5)}});
  expect(chat.operations).toBeUndefined();expect(submit).not.toHaveBeenCalled();
});
it('distinguishes the desired output from the input across token order and wallet edits',()=>{
  const {parse,w}=setup();
  w.LiFiAdapter.getExactOutput=vi.fn();
  for(const text of ['Swap USDC for exactly 9 EURC using Circle','Buy 9 EURC with USDC','Comprar 9 EURC com USDC','Troque USDC para receber exatamente 9 EURC']){
    const o=parse(text);
    expect(o).toMatchObject({exact:true,requestedOutput:'9',token:'USDC',output:'EURC'});
    expect(o.amount).toBeUndefined();
    expect(parse('Use my Circle wallet',o).requestedOutput).toBe('9');
  }
  expect(parse('Swap exactly 9 USDC into EURC')).toMatchObject({amount:'9',token:'USDC',output:'EURC'});
});
it('asks for a destination rather than assuming Circle controls the same address on another chain',async()=>{
  const {say,chat,submit}=setup();
  for(const t of ['Quero fazer uma Bridge da Arc para a Base.','Use minha carteira Circle.',
    'Vou receber quanto se enviar 20 USDC?','Existe uma opção mais barata?','Agora quero apenas uma simulação.'])await say(t);
  expect(chat.operations).toHaveLength(1);
  expect(chat.operations[0]).toMatchObject({amount:'20',token:'USDC',source:5042,destination:8453,wallet:'circle',simulation:true,missing:'target'});
  expect(submit).not.toHaveBeenCalled();
});
it('leaves EOA versus smart wallet concepts for discussion without reading account identity or preparing a new draft',async()=>{
  const {w,chat,say}=setup();
  for(const t of ['Qual é a diferença entre uma EOA e uma Smart Wallet?','What is the difference between an EOA and a Smart Wallet?'])
    expect(await say(t)).toBeNull();
  expect(chat.operations).toBeUndefined();expect(w.CircleAgent.getStatus).not.toHaveBeenCalled();
});
