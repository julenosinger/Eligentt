import {describe,it,expect,vi} from 'vitest';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import * as ethers from 'ethers';

const addr=n=>'0x'+String(n).repeat(40);
const hash='0x'+'de'.repeat(32);
function paymentReceipt(){
  const contract='0x3600000000000000000000000000000000000000';
  return {hash,status:1,blockNumber:8,gasUsed:50000n,from:addr(2),to:contract,logs:[
    {address:contract,topics:[ethers.id('Transfer(address,address,uint256)'),ethers.zeroPadValue(addr(2),32),ethers.zeroPadValue(addr(3),32)],data:ethers.toBeHex(20000n,32)}]};
}
const pay={token:'USDC',amount:'0.02',to:addr(3)};
const opts={mode:'custom',allowedTokens:['USDC'],allowedOperations:['payment'],
  allowedNetworks:['Arc Mainnet'],allowedRecipients:[pay.to],maxSpending:'1'};
function fixture(balance='0.05',store=new Map(),session=new Map()){
  const memory=m=>({getItem:key=>m.get(key)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)});
  const events={},records=[], clock={ms:1800000000000};
  const provider={
    send:vi.fn(async m=>{if(m==='eth_chainId')return '0x13b2';if(m==='eth_getTransactionCount')return '0x0';throw Error(m);}),
    getNetwork:async()=>({chainId:5042n}),getBalance:vi.fn(async()=>ethers.parseUnits(balance,18)),
    estimateGas:vi.fn(async()=>50000n),getFeeData:vi.fn(async()=>({maxFeePerGas:2000000000n})),
    call:vi.fn(async()=>ethers.toBeHex(1n,32)),waitForTransaction:vi.fn(async()=>paymentReceipt()),getTransactionReceipt:vi.fn(async()=>paymentReceipt())
  };
  const s={
    Date:class extends Date{static now(){return clock.ms;}},walletAddress:addr(1),agent:addr(2),
    activeChainId:5042,authId:'u1',location:{origin:'https://fixture.invalid'},navigator:{},
    AuthManager:{getProfile:()=>({id:s.authId}),isAuthenticated:()=>true},
    CircleAgent:{getCachedAddress:()=>s.agent,peekAddress:()=>s.agent},
    localStorage:memory(store),sessionStorage:memory(session),
    document:{getElementById:id=>id==='page-aiwallet'?{classList:{contains:()=>false}}:null,addEventListener:(k,f)=>{events[k]=f;},querySelectorAll:()=>[],readyState:'loading'},
    getCachedProvider:()=>provider,ethers:{...ethers,Contract:class{async balanceOf(){return ethers.parseUnits(balance,6);}}},
    ScheduleEngine:{create:data=>{records.push(data);return data;},getAll:()=>records,getById:id=>records.find(x=>x.id===id),
      update:(id,ch)=>{const item=Object.assign(s.ScheduleEngine.getById(id),ch);events.SCHEDULE_UPDATED?.({detail:{item}});return item;}},
    AgentWalletManager:{isPaused:()=>false,getSupportedChains:()=>['Arc Mainnet'],getAgentProvider:()=>provider,validatePreExecution:()=>({ok:true}),recordExecution(){},recordOperationSuccess(){}},
    SecureSignerProvider:{nextNonce:async()=>0,isCircleMode:()=>true,getSigner:async()=>({address:s.agent}),
      broadcast:vi.fn(async(_signer,_provider,_tx,args)=>{
        if(!args.checkPermission())throw Object.assign(Error('revoked'),{beforeSubmission:true});
        return hash;
      })},
    setInterval:()=>1,crypto,console,setTimeout,clearTimeout,TextEncoder,URL,AbortController,addEventListener:(k,f)=>{events[k]=f;},toast(){},
  };
  s.window=s;
  vm.createContext(s);
  for(const name of ['agentFinance','agentAuthorization','policyEngine','agentScheduleExecutor','aiSmartWallet','agentPayment'])
    vm.runInContext(readFileSync('shared/'+name+'.js','utf8'),s,{filename:name+'.js'});
  events.DOMContentLoaded();
  const az=s.AgentAuthorization,w=s.AIWallet,f=s.AgentFinance,ex=s.AgentScheduleExecutor;
  const configure=(data={},id)=>az.configure({...opts,expiresAt:clock.ms+120000,...data},id);
  const validate=(o={})=>az.validateExecution({operation:'payment',asset:'USDC',network:'Arc Mainnet',amount:'0.02',destination:pay.to,...o});
  return {s,az,w,f,ex,provider,configure,validate,records,clock,store,session,events};
}
describe('Explicit Circle review · atomic units',()=>{
  it.each([['0.05','0.02'],['0.10','0.05'],['0.50','0.10'],['1.00','0.50'],['10.00','5.00']])('can cover %s / %s with current gas',async(balance,amount)=>{
    const {w,configure,provider,records}=fixture(balance);
    configure({maxSpending:'5'});
    const r=await w.reviewPayment({...pay,amount});
    expect(r.checks.filter(c=>!c.passed)).toEqual([]);
    expect(r.valid).toBe(true);
    expect(r.estimate).toMatchObject({estimated:100000000000000n,cost:130000000000000n,limit:65000n});
    expect(r.funds.available).toBe(ethers.parseUnits(balance,6)-130n);
    expect(provider.estimateGas.mock.calls[0][0].data).toBe(new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer',[pay.to,ethers.parseUnits(amount,6)]));
    expect(records).toHaveLength(0);
    expect(w.getIntents()).toEqual([]);
  });
  it.each([['0.04987',true],['0.049871',false],['0.06',false],['0.000001',true],['0.0000001',false]])('maximum and precision %s',async(amount,ok)=>{
    const b=fixture();b.configure();expect((await b.w.reviewPayment({...pay,amount})).valid).toBe(ok);
  });
  it('preserves the post-fee floor and supports an explicit switch back to auto',async()=>{
    const b=fixture();b.configure();
    b.w.changeReserve('1');
    const c=fixture('0.05',b.store);
    const r=await c.w.reviewPayment(pay);
    expect(r.valid).toBe(false);expect(r.funds.available).toBe(0n);
    expect(r.checks.some(x=>x.reason.includes('Gas reserve exceeds'))).toBe(true);
    c.w.changeReserve('0.03');
    expect((await c.w.reviewPayment(pay)).valid).toBe(false);
    c.w.changeReserve('');expect((await c.w.reviewPayment(pay)).valid).toBe(true);
  });
  it.each(['estimateGas','getBalance','getFeeData'])('fails closed on %s and recovers with fresh data',async method=>{
    const b=fixture();b.configure();b.provider[method].mockRejectedValueOnce(Error('offline'));
    expect((await b.w.reviewPayment(pay)).valid).toBe(false);
    expect((await b.w.reviewPayment(pay)).valid).toBe(true);
  });
  it('does not accept an increase over the fee budget',async()=>{
    const b=fixture();b.configure();
    expect((await b.w.reviewPayment({...pay,gasCeiling:'129999999999999'})).valid).toBe(false);
  });
  it('never adds the ERC-20 and native views, keeps reserves separate from EURC and cirBTC',()=>{
    const {f}=fixture();
    for(const token of ['USDC','EURC','cirBTC']){
      const raw=9999999999999999999n;
      const x=f.capacity({token,raw,native:10n**18n,allocation:2n,gas:1n});
      expect(x.available).toBe(token==='USDC'?999997n:raw-2n);
    }
  });
  it('rejects wrong chain and late fee responses',async()=>{
    const b=fixture();b.configure();
    b.provider.send.mockResolvedValueOnce('0x1');
    expect((await b.w.reviewPayment(pay)).valid).toBe(false);
    b.provider.estimateGas.mockImplementationOnce(async()=>{b.s.authId='u2';return 1n;});
    expect((await b.w.reviewPayment(pay)).valid).toBe(false);
  });
});
describe('Permission Center',()=>{
  it.each([{operation:'multisend'},{operation:'scheduled'},{operation:'swap'},{asset:'EURC'},
    {destination:addr(4)},{network:'Arc Testnet'},{network:'5042002'},{scheduled:true}])('rejects a different scope %j',override=>{
    const b=fixture();b.configure();
    expect(b.validate(override).valid).toBe(false);
  });
  it.each(['payment','swap','bridge','multisend','recurring','scheduled','crosschain','x402','treasury','vault','contract'])('recognizes an exact %s permission',operation=>{
    const b=fixture();b.configure({allowedOperations:[operation]});
    expect(b.validate({operation}).valid).toBe(true);
    expect(b.az.hasOperationAuth(operation)).toBe(true);
  });
  it('matches recipients case-insensitively and checks every row',()=>{
    const b=fixture();b.configure({allowedOperations:['multisend'],allowedRecipients:[addr('a')]});
    expect(b.validate({destination:'',operation:'multisend',recipients:[{addr:addr('A')}]}).valid).toBe(true);
    expect(b.validate({destination:'',operation:'multisend',recipients:[{addr:addr('A')},{addr:addr(8)}]}).valid).toBe(false);
  });
  it('expires, renews without losing usage and checks revocation',()=>{
    const b=fixture(),a=b.configure();b.az.recordUsage(a.id,'0.000001','payment','success');b.clock.ms+=120000;
    expect(b.validate().reason).toMatch(/expired/);
    b.configure({},a.id);
    expect(b.validate().allowance.remaining).toBe('0.999999');
    b.az.revokeAuthorization(a.id);
    expect(b.validate().reason).toMatch(/revoked/);
  });
  it('holds an exact daily allowance even across reloading, releases and charges only once',()=>{
    const b=fixture(),a=b.configure({dailyLimit:'0.02',maxPerTx:'0.02'});
    const grant={operation:'payment',asset:'USDC',amount:'0.02',destination:pay.to};
    expect(b.validate({amount:'0.020001'}).reason).toMatch(/transaction/);
    b.az.reserve(a.id,'A',grant);
    expect(()=>b.az.reserve(a.id,'B',grant)).toThrow(/Daily/);
    expect(()=>b.configure({},a.id)).toThrow(/pending/);
    const c=fixture('0.05',b.store);
    expect(c.validate().valid).toBe(false);
    expect(c.az.settle('A',false)).toBe(true);expect(c.az.settle('A',true)).toBe(false);
    c.az.reserve(a.id,'B',grant);expect(c.az.settle('B',true)).toBe(true);expect(c.az.settle('B',true)).toBe(false);
    expect(c.validate().valid).toBe(false);c.clock.ms+=86400001;
    c.configure({dailyLimit:'0.02'},a.id);expect(c.validate().allowance.remaining).toBe('0.98');
  });
  it('does not restore session authority after a sign out',()=>{
    const b=fixture();b.configure({mode:'session'});
    expect(fixture('0.05',b.store,b.session).validate().valid).toBe(true);
    b.session.clear();expect(b.validate().valid).toBe(false);
  });
  it.each([['walletAddress',addr(6)],['agent',addr(7)],['activeChainId',5042002],['authId','u2']])('isolates %s', (prop,value)=>{
    const b=fixture(),prev=b.s[prop];b.configure();b.s[prop]=value;
    expect(b.validate().valid).toBe(false);
    b.s[prop]=prev;expect(b.validate().valid).toBe(true);
  });
});

describe('Circle execution boundary · no live requests or signatures',()=>{
  async function dispatch(b,overrides={}){
    const {w,configure,s,ex}=b;
    const grant=configure({mode:'once'});
    const input={...pay,executionMode:'instant',op:'payment',freq:'once',network:'Arc_Mainnet',
      source:'autonoma',idempotencyKey:'confirmed:demo',manualConfirmation:true,authId:grant.id,gasCeiling:'130000000000000',...overrides};
    const id=w.submitIntent(input);
    expect(w.submitIntent(input)).toBe(id);
    const result=await w.whenValidated(id);
    expect(result.status,result.reason).toBe('approved');
    expect(s.SecureSignerProvider.broadcast).not.toHaveBeenCalled();
    let dispatched;
    const original=ex.runConfirmedPayment;
    ex.runConfirmedPayment=key=>(dispatched=original(key));
    expect(await Promise.all([w.executeIntent(id),w.executeIntent(id)])).toEqual([true,false]);
    const res=await dispatched;
    return {id,grant,res};
  }
  it('one reviewed transfer consumes one payment grant, not a scheduled grant',async()=>{
    const b=fixture(),{s,az,w,ex,records,provider}=b;
    expect(ex.hasScheduledAuth()).toBe(false);
    const {id,res}=await dispatch(b);
    expect(res.status,JSON.stringify([res,ex.getExecutionLog()])).toBe('executed');
    expect(s.SecureSignerProvider.broadcast).toHaveBeenCalledTimes(1);
    expect(s.SecureSignerProvider.broadcast.mock.calls[0][3].circle).toMatchObject({amount:'20000',to:pay.to,type:'transfer'});
    expect(w.getIntents()[0]).toMatchObject({id,status:'executed',confirmed:true,txHash:hash});
    expect(az.getAll()[0]).toMatchObject({status:'depleted',usedSpending:'0.02',useCount:1});
    expect(b.validate().valid).toBe(false);
    expect(records).toHaveLength(1);
    expect(await w.executeIntent(id)).toBe(false);
    b.events.SCHEDULE_UPDATED({detail:{item:records[0]}});
    await ex.runConfirmedPayment(records[0].id);
    expect(s.SecureSignerProvider.broadcast).toHaveBeenCalledTimes(1);
    expect(az.getAll()[0].useCount).toBe(1);
    expect(provider.send.mock.calls.every(([m])=>m!=='eth_sendRawTransaction')).toBe(true);
  });
  it.each(['hash','network','from','to','asset','removed','event','recipient','amount','logs','block'])('does not settle on mismatched %s evidence',async key=>{
    const b=fixture(),r=paymentReceipt();
    if(key==='hash')r.hash='0x'+'ef'.repeat(32);
    if(key==='network')b.s.SecureSignerProvider.broadcast.mockImplementationOnce(async()=>{
      b.provider.send.mockResolvedValue('0x1');return hash;
    });
    if(key==='from'||key==='to')r[key]=addr(9);
    if(key==='asset')r.logs[0].address=addr(9);
    if(key==='removed')r.logs[0].removed=true;
    if(key==='event')r.logs[0].topics[0]=ethers.id('Approval(address,address,uint256)');
    if(key==='recipient')r.logs[0].topics[2]=ethers.zeroPadValue(addr(7),32);
    if(key==='amount')r.logs[0].data=ethers.toBeHex(20001n,32);
    if(key==='logs')r.logs=[];
    if(key==='block')r.blockNumber=null;
    b.provider.waitForTransaction.mockResolvedValue(r);
    b.provider.getTransactionReceipt.mockResolvedValue(r);
    const {res,id}=await dispatch(b);
    expect(res.status).toBe('submitted');
    expect(b.w.getIntents()[0].confirmed).not.toBe(true);
    expect(b.az.getAll()[0].useCount).toBe(0);
    expect(Object.values(b.az.getAll()[0].holds)).toHaveLength(1);
    expect(await b.w.executeIntent(id)).toBe(false);
    expect(b.s.SecureSignerProvider.broadcast).toHaveBeenCalledOnce();
  });
  it('leaves the allowance reserved after an unknown submission with no artificial success',async()=>{
    const b=fixture();
    b.s.SecureSignerProvider.broadcast.mockRejectedValueOnce(Error('lost response'));
    const {res,id}=await dispatch(b);
    expect(res.status).toBe('submitted');
    expect(b.w.getIntents()[0].confirmed).not.toBe(true);
    expect(b.validate().valid).toBe(false);
    expect(await b.w.executeIntent(id)).toBe(false);
    expect(b.s.AgentPayment.status(b.w.getIntents()[0],b.ex.getExecutionLog()[0]).state).toMatch(/Pending confirmation/);
    expect(b.az.getAll()[0].useCount).toBe(0);
  });
  it('releases the reservation on a definite proof denial',async()=>{
    const b=fixture();
    b.s.SecureSignerProvider.broadcast.mockRejectedValueOnce(Object.assign(Error('rejected'),{beforeSubmission:true}));
    const {res}=await dispatch(b);
    expect(res.status).toBe('failed');
    expect(b.validate().valid).toBe(true);
    expect(b.w.getIntents()[0].status).toBe('failed');
  });
  it.each(['failed','confirmed'])('resolves a delayed Circle %s without sending twice',async terminal=>{
    const b=fixture(),signer=b.s.SecureSignerProvider;
    signer.broadcast.mockResolvedValueOnce('pending:demo');
    const {res}=await dispatch(b);
    expect(res.status).toBe('submitted');
    const id=b.records[0].id;
    signer.getOperationStatus=vi.fn(async()=>({ok:true,status:'unknown'}));
    await b.ex.checkPaymentStatus(id);
    expect(b.validate().valid).toBe(false);
    signer.getOperationStatus.mockResolvedValue({ok:true,status:terminal,txHash:hash,blockNumber:'0x1234'});
    await Promise.all([b.ex.checkPaymentStatus(id),b.ex.checkPaymentStatus(id)]);
    await b.ex.checkPaymentStatus(id);
    expect(signer.broadcast).toHaveBeenCalledTimes(1);
    expect(signer.getOperationStatus).toHaveBeenCalledTimes(2);
    expect(b.records[0].executionHistory).toHaveLength(1);
    const confirmed=terminal==='confirmed';
    expect(b.az.getAll()[0].useCount).toBe(confirmed?1:0);
    expect(b.w.getIntents()[0].status).toBe(confirmed?'executed':'failed');
    expect(b.s.AgentPayment.status(b.w.getIntents()[0],b.ex.getExecutionLog()[0]).confirmed).toBe(confirmed);
  });
  it('checks fresh permission again after a delayed authorization response',async()=>{
    const b=fixture();
    b.s.SecureSignerProvider.broadcast.mockImplementationOnce(async(s,p,t,args)=>{
      b.az.revokeAuthorization(b.az.getAll()[0].id);
      if(!args.checkPermission())throw Object.assign(Error('revoked'),{beforeSubmission:true});
      throw Error('unexpected');
    });
    const {res}=await dispatch(b);
    expect(res.status).toBe('failed');
    expect(b.az.getAll()[0]).toMatchObject({status:'revoked',useCount:0,holds:{}});
  });
  it('refuses fake schedule provenance',async()=>{
    const b=fixture();b.configure();
    expect(b.w.immediateIntent({...pay,id:'fake',immediatePayment:true})).toBeNull();
    await expect(b.w.recheckPayment({immediatePayment:true})).rejects.toThrow(/changed/);
  });
  it.each(['pending:demo','0xabc',hash,undefined])('does not treat %s alone as a receipt',candidate=>{
    const b=fixture();
    expect(b.s.AgentPayment.status({status:'executing',txHash:candidate},{status:'submitted'}).confirmed).toBe(false);
  });
});
