import {describe,it,expect,vi} from 'vitest';
import * as ethers from 'ethers';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const address=i=>ethers.toBeHex(i,20);
const grant={mode:'custom',allowedOperations:['payment','scheduled','recurring'],allowedTokens:['USDC','EURC','cirBTC'],
  allowedNetworks:['Arc Mainnet'],allowedRecipients:Array.from({length:100},(_,i)=>address(100+i)),maxSpending:'50'};
const memory=m=>({getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)});
function instance(n=5,overrides={},db={records:[],storage:new Map(),clock:Date.parse('2026-12-16T15:00Z'),calls:[],ops:{},receipts:{}}){
  const circle=address(5);
  const provider={
    send:async m=>{if(m!=='eth_chainId')throw Error('Unexpected RPC');return 5042;},
    getBalance:async()=>ethers.parseUnits('20',18),estimateGas:async()=>50000n,getFeeData:async()=>({gasPrice:2_000_000_000n}),
    call:async()=>ethers.toBeHex(1,32),getTransactionReceipt:async h=>db.receipts[h],waitForTransaction:async h=>db.receipts[h]
  };
  const signer={getSigner:async()=>({address:circle}),isCircleMode:()=>true,nextNonce:async()=>0,
    getOperationStatus:vi.fn(async k=>db.ops[k]||{ok:true,status:'unknown'}),
    broadcast:vi.fn(async (unused,p,tx,o)=>{
      if(!o.checkPermission())throw Object.assign(Error('Denied'),{beforeSubmission:true});
      const i=db.calls.push(o);
      const hash=ethers.toBeHex(i,32);
      db.ops[o.executionId]={ok:true,status:'confirmed',txHash:hash,circleOperationId:'synthetic-'+i};
      db.receipts[hash]={status:1,hash,blockNumber:70+i,from:circle,to:tx.to,gasUsed:41000n,
        logs:[{address:tx.to,topics:[ethers.id('Transfer(address,address,uint256)'),ethers.zeroPadValue(circle,32),
          ethers.zeroPadValue(o.destination,32)],data:ethers.toBeHex(BigInt(o.circle.amount),32)}]};
      return hash;
    })};
  const events={},se={getById:id=>db.records.find(r=>r.id===id),getAll:()=>db.records,reload(){},
    create:r=>{db.records.push(structuredClone(r));return r;},update:(id,p)=>Object.assign(se.getById(id),structuredClone(p))};
  const s={
    Date:class extends Date{constructor(...args){super(...(args.length?args:[db.clock]));}static now(){return db.clock;}},crypto,TextEncoder,URL,AbortController,structuredClone,
    setTimeout,clearTimeout,setInterval:()=>1,addEventListener(){},console,toast(){},navigator:{},location:{origin:'https://fixture.invalid'},
    document:{readyState:'loading',addEventListener:(k,fn)=>{events[k]=fn;},getElementById:()=>null,querySelectorAll:()=>[]},
    activeChainId:5042,walletAddress:'',user:'fixture',session:'session-a',
    AuthManager:{isAuthenticated:()=>!!s.session,getSessionToken:()=>s.session,getProfile:()=>({id:s.user})},
    CircleAgent:{peekAddress:()=>circle,getCachedAddress:()=>circle,getStatus:async()=>({ok:true,isPerUser:true,ready:true,
      walletAddress:circle,walletId:'wallet-a',chainId:5042,userId:'fixture'}),getTransactions:async()=>[],refreshCard:async()=>{}},
    getCachedProvider:()=>provider,ethers:{...ethers,Contract:class{async balanceOf(){return ethers.parseUnits('20',6);}}},
    localStorage:memory(db.storage),sessionStorage:memory(new Map()),SecureSignerProvider:signer,ScheduleEngine:se,
    AgentWalletManager:{isPaused:()=>false,getSupportedChains:()=>['Arc Mainnet'],getAgentProvider:()=>provider,
      validatePreExecution:()=>({ok:true}),recordExecution(){},recordOperationSuccess(){}}
  };
  s.window=s;
  vm.createContext(s);
  for(const mod of ['agentFinance','agentAuthorization','policyEngine','agentScheduleExecutor','aiSmartWallet',
    'autonomaConversation','executionQueue','agentDocumentBatch','autonomaDocumentIntelligence'])
    vm.runInContext(readFileSync('shared/'+mod+'.js','utf8'),s,{filename:mod+'.js'});
  events.DOMContentLoaded();
  const az=s.AgentAuthorization,b=s.AgentDocumentBatch,ex=s.AgentScheduleExecutor;
  const auth=db.grant||=az.configure({...grant,expiresAt:db.clock+30*86400000,...overrides});
  const d={chatId:'chat-1',documentId:'file-1',scope:s.AgentFinance.scope(),mode:'execute',
    zone:'America/Sao_Paulo',wall:'2026-12-18T14:00',freq:'once',
    rows:Array.from({length:n},(_,i)=>({addr:address(100+i),amount:'0.02',token:'USDC'}))};
  const submit=async()=>{
    const r=await b.review(d);
    expect(r.issue).toBeFalsy();
    return b.commit(d,r,()=>true);
  };
  return {db,s,b,se,az,d,auth,provider,signer,ex,submit,run:()=>ex.runDocumentBatch(db.records[0].id),record:()=>db.records[0]};
}

describe('one Schedule entry · Circle direct · no batch contract',()=>{
  it.each([1,2,5,10,25,50,100])('checks all %i rows and confirms each before the next',async n=>{
    const x=instance(n),{db,s,az,signer}=x;
    const send=signer.broadcast.getMockImplementation();
    let overlap=false;
    signer.broadcast.mockImplementation(async(...args)=>{
      if(db.calls.length!==x.record().batch.items.filter(i=>i.status==='confirmed').length)overlap=true;
      return send(...args);
    });
    const record=await x.submit();
    expect(record.amount).toBe(ethers.formatUnits(BigInt(n)*20000n,6).replace(/\.0$/,''));
    expect(az.getActive()[0].useCount).toBe(0);
    expect(db.calls).toHaveLength(0);
    await x.run();
    expect(x.record().batch.phase).toBe('Confirmed');
    expect(x.record().status).toBe('Completed');
    expect(overlap).toBe(false);
    expect(db.records).toHaveLength(1);
    expect(new Set(db.calls.map(c=>c.executionId)).size).toBe(n);
    expect(db.calls.map(c=>c.destination)).toEqual(x.d.rows.map(r=>r.addr));
    expect(db.calls.every(c=>c.operation==='payment'&&c.circle.amount==='20000'&&c.circle.type==='transfer')).toBe(true);
    expect(s.ExecutionQueue.getTask(record.id).rows.every(i=>i.receipt.block&&i.providerId)).toBe(true);
    expect(s.AIWallet.getHistory().filter(r=>r.kind==='execution')).toHaveLength(n);
    expect(az.getActive()[0].useCount).toBe(n);
  });
  it('100 concurrent confirms, 100 concurrent starts, tick and re-import have one effect',async()=>{
    const x=instance(),r=await x.b.review(x.d);
    await Promise.all(Array.from({length:100},()=>x.b.commit(x.d,r,()=>true)));
    await Promise.all([...Array.from({length:100},()=>x.run()),x.ex.tickNow()]);
    const other=instance(5,{},x.db);
    other.d.documentId='second-upload';
    expect((await other.b.review(other.d)).existing).toBe(x.record().id);
    await other.run();
    expect(x.db.calls).toHaveLength(5);
    expect(x.db.records).toHaveLength(1);
    expect(x.record().executionHistory).toHaveLength(1);
  });
  it('distinct keys even when a payee and amount legitimately repeat',async()=>{
    const x=instance(2);x.d.rows[1].addr=x.d.rows[0].addr;
    await x.submit();await x.run();
    expect(new Set(x.db.calls.map(c=>c.executionId)).size).toBe(2);
  });
  it('five transfers, gas in native 18, token in six, no V4 or additional fee leg',async()=>{
    const x=instance(),r=await x.b.review(x.d);
    expect(r.money).toMatchObject({amounts:{USDC:'0.1'},gas:'650000000000000',available:{USDC:'20'},
      remaining:{USDC:'19.89935'},required:{USDC:'0.10065'}});
    expect(x.db.calls).toEqual([]);expect(x.db.records).toEqual([]);
  });
  it('no aggregation across tokens or duplicate USDC capacity',()=>{
    const x=instance(),reviews=[0,1,2].map(()=>({funds:{raw:100000000n,native:10n**18n,reserve:0n,allocated:0n},estimate:{cost:1n}}));
    const amounts=x.b.fundsFor([{token:'USDC',amount:'0.000001'},{token:'EURC',amount:'0.000001'},
      {token:'cirBTC',amount:'0.00000001'}],reviews);
    expect(amounts.required).toEqual({USDC:'0.000001000000000003',EURC:'0.000001',cirBTC:'0.00000001'});
    expect(amounts.available.USDC).toBe('1');
  });
  it('cannot overspend the shared native balance across individually valid rows',async()=>{
    const x=instance();x.provider.getBalance=async()=>10n**17n;
    await expect(x.b.review(x.d)).rejects.toThrow(/Insufficient/);
  });
  it('keeps exact amounts well beyond JS precision and rejects additional decimal places',()=>{
    const x=instance(1),r=x.d.rows[0];r.amount='9007199254740993.123456';
    expect(x.b.rowsOf([r])[0].amount).toBe(r.amount);
    expect(()=>x.b.rowsOf([{...r,amount:'0.0000001'}])).toThrow(/decimal/);
  });
  it.each(['addr','amount','mode','network'])('changing %s requires a new review',async field=>{
    const x=instance(),r=await x.b.review(x.d);
    if(field==='mode')x.d.mode='schedule';
    else x.d.rows[0][field]=({addr:address(109),amount:'0.03',network:'Base'})[field];
    await expect(x.b.commit(x.d,r,()=>true)).rejects.toThrow();
    expect(x.db.records).toHaveLength(0);
  });
});

describe('stops, restoration and authority',()=>{
  it('reload after 3 of 5 and an ambiguous fourth queries the original key before sending the fifth',async()=>{
    const x=instance(),orig=x.signer.broadcast.getMockImplementation();
    x.signer.broadcast.mockImplementation(async(...args)=>{
      const result=await orig(...args);
      if(x.db.calls.length===4)throw Error('connection lost');
      return result;
    });
    await x.submit();await x.run();
    expect(x.record().batch.items.map(r=>r.status)).toEqual(['confirmed','confirmed','confirmed','unknown','waiting']);
    const y=instance(5,{},x.db),key=x.db.calls[3].executionId;
    y.signer.getOperationStatus.mockResolvedValueOnce({ok:true,status:'unknown'});
    await y.run();
    expect(y.signer.getOperationStatus).toHaveBeenCalledWith(key);
    expect(x.db.calls).toHaveLength(4);
    await y.run();
    expect(y.record().status).toBe('Completed');
    expect(y.db.calls.map(c=>c.destination)).toEqual(y.d.rows.map(r=>r.addr));
    expect(y.az.getActive()[0].useCount).toBe(5);
  });
  it('a cancellation during an unknown outcome reconciles only the submitted row',async()=>{
    const x=instance();
    x.signer.getOperationStatus.mockResolvedValueOnce({ok:true,status:'pending'});
    await x.submit();await x.run();
    x.b.control(x.record().id,'cancel');await x.run();
    expect(x.record().status).toBe('Cancelled');
    expect(x.record().batch.items.map(i=>i.status)).toEqual(['confirmed','cancelled','cancelled','cancelled','cancelled']);
    expect(x.db.calls).toHaveLength(1);
  });
  it('recovers from an RPC outage without sending the first transfer again',async()=>{
    const x=instance(2);await x.submit();
    const fn=x.provider.getTransactionReceipt;
    x.provider.getTransactionReceipt=async()=>{throw Error('offline');};
    await x.run();await x.run();expect(x.db.calls).toHaveLength(1);
    x.provider.getTransactionReceipt=fn;
    await x.run();expect(x.db.calls).toHaveLength(2);expect(x.record().status).toBe('Completed');
  });
  it.each(['amount','token','recipient','sender','status','removed','hash'])('rejects an unverified provider receipt (%s)',async k=>{
    const x=instance(2);await x.submit();
    x.provider.getTransactionReceipt=async h=>{
      const r=structuredClone(x.db.receipts[h]);
      if(k==='amount')r.logs[0].data=ethers.toBeHex(21,32);
      if(k==='token')r.logs[0].address=address(9);
      if(k==='recipient')r.logs[0].topics[2]=ethers.zeroPadValue(address(8),32);
      if(k==='sender')r.from=address(8);
      if(k==='status')r.status=0;
      if(k==='removed')r.logs[0].removed=true;
      if(k==='hash')r.hash=ethers.toBeHex(24,32);
      return r;
    };
    await x.run();await x.run();
    expect(x.db.calls).toHaveLength(1);
    expect(x.record().batch.items[0].status).toBe('submitted');
    expect(x.az.getActive()[0].useCount).toBe(0);
  });
  it('a definitive failure releases only that hold, stops the batch and never retries',async()=>{
    const x=instance(2);
    x.signer.getOperationStatus.mockResolvedValue({ok:true,status:'failed'});
    await x.submit();await x.run();await x.run();
    expect(x.record().status).toBe('Failed');
    expect(x.az.getActive()[0].holds).toEqual({});
    expect(x.db.calls).toHaveLength(1);
  });
  it.each(['paused','network','account','session','personal','agent','signer','revoked','contract','changed','gas','web3','storage'])(
    'does not submit after %s changes',async k=>{
      const x=instance(2);const r=await x.submit();
      if(k==='paused')x.b.control(r.id,'pause');
      if(k==='network')x.s.activeChainId=5042002;
      if(k==='account')x.s.user='other';
      if(k==='session')x.s.session=null;
      if(k==='personal')x.s.walletAddress=address(7);
      if(k==='agent')x.s.CircleAgent.peekAddress=()=>address(7);
      if(k==='signer')x.signer.getSigner=async()=>({address:address(7)});
      if(k==='revoked')x.az.revokeAuthorization(x.auth.id);
      if(k==='contract')x.record().batch.terms.contracts[0]=address(7);
      if(k==='changed')x.record().batch.terms.rows[0].amount='0.21';
      if(k==='gas')x.provider.estimateGas=async()=>81000n;
      if(k==='web3')x.signer.isCircleMode=()=>false;
      if(k==='storage')x.se.update=()=>null;
      await x.run().catch(e=>expect(e.message).toMatch(/schedule|saved/));
      expect(x.db.calls).toHaveLength(0);
    });
  it('changing account during balance review discards the result',async()=>{
    const x=instance(2);
    x.provider.getBalance=async()=>{x.s.user='other';return 10n**18n;};
    await expect(x.b.review(x.d)).rejects.toThrow(/changed/);
    expect(x.db.records).toHaveLength(0);
  });
  it('re-checks authorization before the next transfer',async()=>{
    const x=instance(),fn=x.provider.getTransactionReceipt;
    x.provider.getTransactionReceipt=async h=>{
      if(x.db.calls.length===2)x.az.revokeAuthorization(x.auth.id);
      return fn(h);
    };
    await x.submit();await x.run();
    expect(x.db.calls).toHaveLength(2);
    expect(x.record().status).toBe('Paused');
  });
  it.each([{mode:'once'},{maxSpending:'0.09'},{maxUses:4},{allowedRecipients:[address(100)]}])(
    'does not broaden %j during review',async config=>{
      const x=instance(5,config),r=await x.b.review(x.d);
      expect(r.issue).toBeTruthy();
      await expect(x.b.commit(x.d,r,()=>true)).rejects.toThrow(/Review/);
      expect(x.db.calls).toHaveLength(0);
    });
  it('scheduled is not recurring permission',async()=>{
    const x=instance(1,{allowedOperations:['payment','scheduled']});
    Object.assign(x.d,{mode:'recurring',freq:'daily'});
    expect((await x.b.review(x.d)).issue).toMatch(/recurring/);
  });
  it('a future payment survives restart, cannot run early and requires a live session',async()=>{
    const x=instance(2);x.d.mode='schedule';await x.submit();
    await x.ex.tickNow();expect(x.db.calls).toHaveLength(0);
    const y=instance(2,{},x.db);
    y.db.clock=Date.parse(y.record().nextRun);y.s.session=null;
    await y.ex.tickNow();expect(y.db.calls).toHaveLength(0);expect(y.record().status).toBe('Paused');
    y.s.session='restored';y.b.control(y.record().id,'resume');await y.ex.tickNow();
    expect(y.db.calls).toHaveLength(2);
    expect(y.db.calls.every(o=>o.scheduled&&!o.recurring)).toBe(true);
    expect(y.record().status).toBe('Completed');
  });
  it('weekly payroll uses distinct occurrences, respects a maximum and stops on time',async()=>{
    const x=instance(2);Object.assign(x.d,{mode:'payroll',freq:'weekly',max:'2',period:'2026-12',reference:'December'});
    await x.submit();
    x.db.clock=Date.parse(x.record().nextRun);
    await x.ex.tickNow();
    expect(x.record().nextRun).toBe('2026-12-25T17:00:00.000Z');
    x.db.clock+=7*86400000;
    await x.ex.tickNow();await x.ex.tickNow();
    expect(x.record().status).toBe('Completed');
    expect(x.record().executionHistory).toHaveLength(2);
    expect(x.db.calls.every(o=>o.recurring&&o.scheduled)).toBe(true);
    expect(new Set(x.db.calls.map(o=>o.executionId)).size).toBe(4);
  });
});
describe('file input and local time',()=>{
  it.each([
    ['Agende para amanhã às 14 horas.','2026-12-17T14:00','once'],
    ['Schedule these payments for tomorrow at 9 AM.','2026-12-17T09:00','once'],
    ['Agende para sexta-feira às 10h.','2026-12-18T10:00','once'],
    ['Agende para toda sexta-feira.','2026-12-18','weekly'],
    ['Execute daqui a 30 minutos.','2026-12-16T12:30','once'],
    ['Deixe agendado para o próximo dia útil.','2026-12-17','once']
  ])('interprets %s in the selected zone without writing a schedule',(text,wall,freq)=>{
    const x=instance();
    expect(x.b.when(text,x.d.zone)).toMatchObject({wall,freq});
    expect(x.db.records).toEqual([]);
  });
  it.each([['daily',15],['weekly',3],['biweekly',2],['monthly',1],['custom',5]])('counts %s through an inclusive end date',(freq,count)=>{
    const x=instance();
    const c=x.b.calendar({...x.d,mode:'recurring',freq,end:'2027-01-01',interval:3});
    expect(x.b.count(c)).toBe(count);
  });
  it.each(['2027-03-14T02:30','2027-11-07T01:30'])('rejects skipped or ambiguous wall time %s',wall=>{
    const x=instance();
    expect(()=>x.b.calendar({...x.d,mode:'schedule',wall,zone:'America/New_York'})).toThrow();
  });
  it('parses the five-row CSV and the JSON equivalent without attaching financial authority',()=>{
    const x=instance(),intel=x.s.AutonomaDocIntel,rows=x.d.rows.map(r=>({address:r.addr,amount:r.amount,token:r.token,chain:'Arc_Mainnet'}));
    const csv=Object.keys(rows[0]).join(',')+'\n'+rows.map(r=>Object.values(r).join(',')).join('\n');
    for(const [name,data] of [['a.csv',csv],['b.json',JSON.stringify(rows)]]){
      const file=intel.parseFile(name,data,false,'');
      expect(file.success).toBe(true);
      expect(file.rows.map(r=>r._amount)).toEqual(Array(5).fill('0.02'));
      expect(file.summary.totalPayments).toBe(5);
      expect(x.db.calls).toHaveLength(0);
    }
  });
});

describe('secure signer and backend terms',()=>{
  it.each(['execute','schedule','recurring'])('binds %s to the payment ABI and correct existing authorization',async mode=>{
    const {transferTerms}=await import('../functions/lib/agent-ledger.mjs');
    const x=instance(1);
    x.d.mode=mode;
    if(mode==='recurring')x.d.freq='weekly';
    const g={...x.auth,id:'srv-'+crypto.randomUUID(),remote:true,revision:1,holds:{}};
    x.s.AgentSync={remote:()=>true,project:()=>[g],refresh:async()=>true};
    const record=await x.submit();
    x.db.clock=Date.parse(record.nextRun);
    await x.run();
    const send=x.db.calls[0];
    expect(send.grantId).toBe(g.id);
    const seen=[];
    x.s.SecureSignerProvider=undefined;
    x.s.fetch=async(path,req)=>{
      seen.push({path,body:JSON.parse(req.body)});
      return {ok:true,json:async()=>({ok:true,authorizationProof:'synthetic'})};
    };
    vm.runInContext(readFileSync('shared/secureSignerProvider.js','utf8'),x.s);
    await x.s.SecureSignerProvider.broadcast(null,x.provider,{chainId:5042},{...send,checkPermission:()=>true});
    expect(seen.map(o=>o.path)).toEqual(['/api/agent-signer/authorize','/api/agent-signer/broadcast']);
    const body=seen[0].body;
    expect(body.grantId).toBe(g.id);
    const contractAddress=send.circle.tokenAddress;
    const terms=transferTerms({contractAddress,abiFunctionSignature:'transfer(address,uint256)',
      abiParameters:[body.destination,body.request.amount]}, {[contractAddress.toLowerCase()]:'USDC'},body);
    expect(terms).toMatchObject({chain:5042,to:x.d.rows[0].addr,asset:'USDC',amount:'0.02',atomic:'20000',
      operation:'payment',scheduled:mode!=='execute',recurring:mode==='recurring',automationId:record.id});
  });
  it('does not activate a schedule with authorization expiring before its first run',async()=>{
    const x=instance(1,{expiresAt:Date.parse('2026-12-16T21:00Z')});
    x.d.mode='schedule';
    expect((await x.b.review(x.d)).issue).toMatch(/expires before/);
    expect(x.db.records).toHaveLength(0);
  });
});

// F.2 grouped terms above remain executable only for historical automations.
describe('Individual handoff from an imported document',()=>{
  async function prepare(x,key='now'){
    const {b,d}=x;
    d.mode='schedule';
    const seen=await b.review(d,b.shortcut(key,d.zone));
    expect(seen.issue).toBeFalsy();
    return ()=>b.schedule(d,seen,()=>true);
  }
  it.each([['now',60],['m30',1800],['h1',3600],['d1',86400]])('%s preserves the correct anchor through review and retry',async(key,seconds)=>{
    const x=instance(),{db,ex}=x,reviewed=db.clock;
    const confirm=await prepare(x,key);
    db.clock+=27411;
    const due=(key==='now'?db.clock:reviewed)+seconds*1000;
    expect(await confirm()).toMatchObject({created:5,failed:0,skipped:0});
    expect(db.records).toHaveLength(5);
    expect(new Set(db.records.map(s=>s.intentId)).size).toBe(5);
    expect(db.records.map(s=>s.address)).toEqual(x.d.rows.map(r=>r.addr));
    for(const s of db.records){
      expect(s.batch).toBeUndefined();
      expect(s).toMatchObject({type:'payment',token:'USDC',amount:'0.02',freq:'once',network:'Arc_Mainnet',
        agentAddress:address(5),executionHistory:[],nextRun:new Date(due).toISOString(),maxEx:1});
      expect(s.recipients).toHaveLength(1);
    }
    db.clock=due-1;
    expect((await ex.tickNow()).processed).toBe(0);
    expect(db.calls).toHaveLength(0);
    db.clock++;
    expect((await ex.tickNow()).executed).toBe(5);
    expect(db.records.every(s=>s.status==='Completed'&&s.executionHistory.length===1&&s.executionHistory[0].txHash)).toBe(true);
    expect(db.calls.every(c=>c.scheduled&&c.circle.amount==='20000'&&!c.recurring)).toBe(true);
    expect(await confirm()).toMatchObject({created:0,skipped:5,failed:0});
    await ex.tickNow();
    expect(db.calls).toHaveLength(5);
  });
  it('100 concurrent confirmations and restarts have five independent payment effects',async()=>{
    const x=instance(),confirm=await prepare(x);
    const results=await Promise.all(Array.from({length:100},confirm));
    expect(results.reduce((n,r)=>n+r.created,0)).toBe(5);
    expect(results.reduce((n,r)=>n+r.skipped,0)).toBe(495);
    expect(x.db.records).toHaveLength(5);
    expect(x.db.calls).toHaveLength(0);
    x.db.clock+=60001;
    await Promise.all([...Array.from({length:100},()=>x.run()),x.ex.tickNow()]);
    await instance(5,{},x.db).ex.tickNow();
    expect(new Set(x.db.calls.map(o=>o.executionId)).size).toBe(5);
    expect(x.db.calls).toHaveLength(5);
  });
  it('counts verified writes, partial loss and duplicates independently',async()=>{
    const x=instance(),confirm=await prepare(x),write=x.se.create;
    let i=0;
    x.se.create=s=>{if(++i===2)return s;if(i===4)throw Error('full');return write(s);};
    expect(await confirm()).toMatchObject({created:3,failed:2,skipped:0});
    expect(await confirm()).toMatchObject({created:0,failed:2,skipped:3});
    expect(x.db.records).toHaveLength(3);
    expect(x.db.calls).toHaveLength(0);
  });
  it('never reports an unpersisted document as scheduled',async()=>{
    const x=instance(),confirm=await prepare(x);
    x.se.create=r=>r;
    expect(await confirm()).toMatchObject({created:0,failed:5,skipped:0});
    expect(x.db.records).toHaveLength(0);
  });
  it('retains repeated legitimate lines, selections, token precision and separate documents',async()=>{
    const x=instance();
    x.s.AIWallet.toggleToken({getAttribute:()=>'cirBTC'});
    x.d.rows[1]={...x.d.rows[0]};
    x.d.rows[2].selected=false;
    Object.assign(x.d.rows[3],{token:'EURC',amount:'0.000001'});
    Object.assign(x.d.rows[4],{token:'cirBTC',amount:'0.00000001'});
    for(const id of ['first','second']){
      x.d.documentId=id;
      expect(await (await prepare(x))()).toMatchObject({created:4});
    }
    expect(x.db.records.map(s=>s.documentPayment.terms.line)).toEqual([1,2,4,5,1,2,4,5]);
    expect(x.db.records.slice(0,4).map(s=>s.amount)).toEqual(['0.02','0.02','0.000001','0.00000001']);
    expect(new Set(x.db.records.map(r=>r.id)).size).toBe(8);
  });
  it('prevents submission when the reviewed time expires',async()=>{
    const x=instance(),c=await prepare(x,'m30');
    x.db.clock+=1800000;
    await expect(c()).rejects.toThrow(/expired/);
    expect(x.db.records).toHaveLength(0);
  });
  it.each(['session','account','recipient','amount','network','grant'])('rejects changed %s at handoff',async key=>{
    const x=instance(),confirm=await prepare(x);
    if(key==='session')x.s.session='';
    if(key==='account')x.s.user='other';
    if(key==='recipient')x.d.rows[2].addr=address(125);
    if(key==='amount')x.d.rows[1].amount='1';
    if(key==='network')x.s.activeChainId=5042002;
    if(key==='grant')x.az.revokeAuthorization(x.auth.id);
    await expect(confirm()).rejects.toThrow();
    expect(x.db.records).toHaveLength(0);
    expect(x.db.calls).toHaveLength(0);
  });
  it('one compromised row cannot change a recipient or impede independent payments',async()=>{
    const x=instance();await (await prepare(x))();
    x.record().recipients[0].addr=address(108);
    x.db.clock+=60000;
    await x.ex.tickNow();
    expect(x.record().status).toBe('Paused');
    expect(x.db.calls.map(o=>o.destination)).toEqual(x.d.rows.slice(1).map(r=>r.addr));
  });
  it('stops after revocation between scheduling and the due time',async()=>{
    const x=instance();await (await prepare(x))();
    x.az.revokeAuthorization(x.auth.id);x.db.clock+=60000;
    await x.ex.tickNow();
    expect(x.db.calls).toHaveLength(0);
    expect(x.db.records.every(s=>s.status==='Paused')).toBe(true);
  });
  it('preserves recurring permission, calendar boundaries and independent histories',async()=>{
    const x=instance(2),{d,b,db}=x;
    Object.assign(d,{mode:'recurring',freq:'custom',interval:'2',max:'3',end:'2026-12-20'});
    await b.schedule(d,await b.review(d),()=>true);
    for(const day of [18,20,22]){
      db.clock=Date.UTC(2026,11,day,17);await x.ex.tickNow();
    }
    expect(db.calls).toHaveLength(4);
    expect(db.calls.every(c=>c.recurring&&c.scheduled)).toBe(true);
    expect(new Set(db.calls.map(c=>c.executionId)).size).toBe(4);
    for(const s of db.records){
      expect(s.status).toBe('Completed');
      expect(s.executionHistory.map(h=>h.due)).toEqual(['2026-12-20T17:00:00.000Z','2026-12-18T17:00:00.000Z']);
    }
  });
  it('cannot convert payment-only consent into a scheduled or recurring permission',async()=>{
    const {d,b,db}=instance(1,{allowedOperations:['payment']});
    for(const mode of ['schedule','recurring']){
      d.mode=mode;d.freq=mode==='schedule'?'once':'monthly';
      const seen=await b.review(d);
      expect(seen.issue).toBeTruthy();
      await expect(b.schedule(d,seen,()=>true)).rejects.toThrow();
    }
    expect(db.records).toHaveLength(0);
  });
});
