import { describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';
import fs from 'node:fs';
import * as ethers from 'ethers';
import {verifySession,resolveUserWallet} from '../functions/api/agent-signer/_session.mjs';
import {getUserCredentials} from '../functions/api/agent-signer/_circle.js';
import {bindOccurrence} from '../functions/api/agent-signer/broadcast.js';
import {onRequestPost as authorize} from '../functions/api/agent-signer/authorize.js';

const text = path=>fs.readFileSync(path,'utf8');
const html = text('index.html');
const addr = n=>'0x'+String(n).repeat(40);
const raw = {op:'payment',token:'USDC',amount:'1',to:addr(3)};
const tick = ()=>new Promise(r=>setImmediate(r));
const initial = 1800000000000;
function browser(store=new Map(),who=1,records=[]) {
  const clock = {ms:initial};
  const provider = {getNetwork:async()=>({chainId:5042n}),send:async()=>'0x13b2',
    getBalance:vi.fn(async()=>600n*10n**18n),
    estimateGas:vi.fn(async()=>50000n),getFeeData:vi.fn(async()=>({maxFeePerGas:2000000000n}))};
  const tag = (...args)=>args.join(' ');
  const events = {};
  const s = {
    Date:class extends Date {static now(){return clock.ms;}},
    console,crypto,TextEncoder,AbortController,URL,walletAddress:addr(who),agent:addr(who),activeChainId:5042,authId:'user'+who,
    AuthManager:{getProfile:()=>({id:s.authId})},CircleAgent:{getCachedAddress:()=>s.agent},
    document:{getElementById:()=>null,addEventListener(){},querySelectorAll:()=>[],readyState:'loading'},
    localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    getCachedProvider:()=>provider,ethers:{...ethers,Contract:class {async balanceOf(){return 600000000n;}}},
    ScheduleEngine:{
      create:data=>{records.push(data);return data;},getAll:()=>records,update:(id,data)=>Object.assign(records.find(x=>x.id===id),data)
    },
    addEventListener:(key,cb)=>{events[key]=cb;},_agentCanExecute:()=>true,_requirePermit:()=>true,
    R:{intro:tag,row:tag,card:tag,head:tag,actions:tag,sep:tag},esc:String,autUI(){},setTimeout,clearTimeout,toast(){},navigator:{},
  };
  s.window=s;vm.createContext(s);
  const load=name=>vm.runInContext(text('shared/'+name+'.js'),s);
  load('agentFinance');load('aiSmartWallet');load('autonomaDocumentIntelligence');
  vm.runInContext(html.slice(html.indexOf('  async function _handleBatchSwap('),html.indexOf('  function autShowContacts(')),s);
  return {s,w:s.AIWallet,f:s.AgentFinance,clock,events,provider,records,store,load};
}
async function approve(b,data={}) {
  const id=b.w.submitIntent({...raw,...data});
  expect((await b.w.whenValidated(id)).status).toBe('approved');
  return id;
}
describe('One intent per obligation',()=>{
  it('renders and prefills exact scheduler strings and legacy numbers without rounding to zero',()=>{
    const {f}=browser();
    expect([1,'1','0.000001','0.00000001','12345678901234567890.1'].map(f.scheduleAmount))
      .toEqual(['1.00','1.00','0.000001','0.00000001','12345678901234567890.10']);
    expect(html).toContain('amount: AgentFinance.scheduleAmount(r.amount || sch.amount)');
    expect(html).toContain('AgentFinance.scheduleAmount(s.amount || 0)');
  });
  it.each([2,10,50,100])('%i concurrent clicks claim one schedule',async n=>{
    const b=browser(),id=await approve(b);
    const accepted=await Promise.all(Array.from({length:n},()=>b.w.executeIntent(id)));
    expect(accepted.filter(Boolean)).toHaveLength(1);
    expect(b.records).toHaveLength(1);
    expect(b.records[0]).toMatchObject({intentId:id,id:'SCH-'+id,amount:'1',token:'USDC'});
  });
  it('two tabs and refresh after dispatch',async()=>{
    const a=browser(),id=await approve(a),b=browser(a.store,1,a.records);
    await Promise.all([a.w.executeIntent(id),b.w.executeIntent(id)]);
    expect(a.records).toHaveLength(1);
    const reloaded=browser(a.store,1,a.records);
    expect(await reloaded.w.executeIntent(id)).toBe(false);
    expect(reloaded.w.getIntents()[0].schedId).toBe(a.records[0].id);
  });
  it('recovers an interrupted response after storage accepted the schedule',async()=>{
    const b=browser(),id=await approve(b);
    b.s.ScheduleEngine.create=data=>{b.records.push(data);throw Error('connection lost');};
    expect(await b.w.executeIntent(id)).toBe(true);
    expect(await b.w.executeIntent(id)).toBe(false);
    expect(b.records).toHaveLength(1);
    b.w.cancelIntent(id);
    expect(b.records[0].status).toBe('Paused');
    expect(b.w.getIntents()[0].status).toBe('reconciliation_pending');
  });
  it('retries the tool call without merging independent identical obligations',async()=>{
    const b=browser(),input={...raw,toolCallId:'independent'};
    const id=await approve(b,input);
    expect(b.w.submitIntent(input)).toBe(id);
    expect(b.w.submitIntent({...input,amount:'2'})).toBeNull();
    expect(await approve(b)).not.toBe(id);
    expect(b.w.getIntents()).toHaveLength(2);
  });
  it.each([899999,900000,900001])('15 minute boundary at +%i ms',async ms=>{
    const b=browser(),id=await approve(b);
    const intent=b.w.getIntents()[0];
    expect(intent.deadline-intent.createdAt).toBe(900000);
    b.clock.ms+=ms;
    expect(await b.w.executeIntent(id)).toBe(ms<900000);
    if (ms>=900000) expect(b.w.getIntents()[0].status).toBe('expired');
  });
  it('malformed deadline restored without silently extending it',async()=>{
    const a=browser(),id=await approve(a);
    const key=a.f.key('elligentt_aiw_intents_v1');
    const rows=JSON.parse(a.store.get(key));rows[0].deadline+=initial*1000;
    a.store.set(key,JSON.stringify(rows));
    const b=browser(a.store);
    expect(b.w.getIntents()[0].status).toBe('expired');
    expect(await b.w.executeIntent(id)).toBe(false);
  });
  it.each(['once','monthly'])('scheduled %s is not cut off by intent TTL',async freq=>{
    const a=browser(),startAt=new Date(initial+86400000).toISOString();
    const id=await approve(a,{freq,startAt});
    expect(await a.w.executeIntent(id)).toBe(true);
    expect(a.records[0]).toMatchObject({nextRun:startAt,freq,status:'Active'});
    expect(a.records[0].nextRun).not.toBe(a.w.getIntents()[0].deadline);
  });
  it.each(['cancel','stop','wallet','chain','expire','logout'])('late validation cannot authorize after %s',async action=>{
    const b=browser();let finish;
    b.provider.getBalance.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
    const id=b.w.submitIntent(raw);
    await tick();
    if(action==='cancel') b.w.cancelIntent(id);
    if(action==='stop') b.w.setEmergencyStop(true);
    if(action==='expire') b.clock.ms+=900000;
    if(action==='wallet') b.s.agent=addr(6);
    if(action==='chain') b.s.activeChainId=1;
    if(action==='logout') {b.s.authId='';b.events['autonoma:identity']();}
    finish(300n*10n**18n);
    await tick();
    const status=b.w.getIntents()[0]?.status;
    expect(status).not.toBe('approved');
    if(action==='cancel')expect(status).toBe('cancelled');
    if(action==='expire')expect(status).toBe('expired');
    expect(b.records).toHaveLength(0);
  });
  it('cancel during fresh execution RPC never dispatches',async()=>{
    const b=browser(),id=await approve(b);
    const dispatched=b.w.executeIntent(id);b.w.cancelIntent(id);
    expect(await dispatched).toBe(false);
    expect(b.records).toHaveLength(0);
  });
});
describe('Exact amounts and owner isolation',()=>{
  it.each(['0','0.000001','0.01','0.10','1','10','100','1000','0.999999999999999999'])('Arc native %s with one USDC reserve',async n=>{
    const b=browser(),raw=ethers.parseUnits(n,18); b.w._getGasCfg().minReserve=1;
    b.provider.getBalance.mockResolvedValue(raw);
    const gas=await b.w._getGasStatus();
    expect(gas.bal).toBe(Number(n));
    expect(gas.status==='healthy').toBe(raw>=10n**18n);
  });
  it('does not double count the native interface or spend the gas reserve',async()=>{
    const b=browser();b.w._getGasCfg().minReserve=1;b.provider.getBalance.mockResolvedValue(1999999999999999999n);
    expect((await b.w.whenValidated(b.w.submitIntent(raw))).status).toBe('rejected');
  });
  it('changes agent address and RPC provider, invalidating both caches',async()=>{
    const b=browser();await b.w._getGasStatus();await b.w._getGasStatus();
    expect(b.provider.getBalance).toHaveBeenCalledTimes(1);
    b.s.agent=addr(4);await b.w._getGasStatus();
    expect(b.provider.getBalance).toHaveBeenLastCalledWith(addr(4));
    b.s.getCachedProvider=()=>({...b.provider,send:async()=>'0x1'});
    expect((await b.w._getGasStatus()).bal).toBeNull();
  });
  it('keeps ambiguous v1 data untouched across migration and reload',async()=>{
    const old='[{"id":"unknown"}]',key='elligentt_aiw_intents_v1',store=new Map([[key,old]]);
    const a=browser(store),id=await approve(a);
    expect(browser(store,2).w.getIntents()).toHaveLength(0);
    expect(browser(store).w.getIntents().map(i=>i.id)).toEqual([id]);
    expect(store.get(key)).toBe(old);
  });
  it.each(['authId','walletAddress','agent','activeChainId'])('switch and return via %s',async field=>{
    const b=browser(),id=await approve(b),original=b.s[field];
    b.s[field]=field==='activeChainId'?1:addr(6);
    expect(b.w.getIntents()).toHaveLength(0);
    b.w.setEmergencyStop(true);
    b.s[field]=original;
    expect(b.w.getIntents()[0].id).toBe(id);
    expect(b.w.isEmergencyStopped()).toBe(false);
  });
  it('does not cache a delayed personal Circle response after logout',async()=>{
    const b=browser();let resolve;
    b.s.fetch=()=>new Promise(r=>{resolve=r;});
    b.load('circleAgentWallet');
    const read=b.s.CircleAgent.getStatus(true); b.s.authId='changed';
    resolve({ok:true,json:async()=>({walletAddress:addr(1),isPerUser:true})});
    await read;
    expect(b.s.CircleAgent.peekAddress()).toBeNull();
  });
});
describe('Autonoma real handlers',()=>{
  it.each(['0,25','0.25','1.250,50','1,250.50','0,000001','0.000001','10,50','10.50'])('amount %s before/after address',value=>{
    const {f}=browser();
    const expected=value.includes('250')?'1250.5':value.startsWith('10')?'10.5':value.endsWith('1')?'0.000001':'0.25';
    expect(f.payments(value+' USDC '+addr(2))[0].amount).toBe(expected);
    expect(f.payments(addr(2)+' EURC '+value)[0].amount).toBe(expected);
  });
  it('one atomic cirBTC, exact large token balance and JSON round trip',()=>{
    const {f}=browser();
    expect(f.atomic(f.payments('0.00000001 cirBTC '+addr(3))[0].amount,8)).toBe(1n);
    expect(f.atomic(JSON.parse(JSON.stringify('9007199254740993.000001')),6)).toBe(9007199254740993000001n);
  });
  it.each(['','-1','0','0.0000001','1..50','1e9','1.250,5.0'])('does not invent or inflate "%s"',value=>{
    expect(()=>browser().f.payments(value+' USDC '+addr(3))).toThrow();
  });
  it('retains assets and intentionally repeated recipients',async()=>{
    const b=browser();
    const answer=await b.s._handleMassPayment({},'1 USDC '+addr(3)+'\n'+addr(3)+' 2 EURC\n0.0001 cirBTC '+addr(5));
    expect(answer).toContain('1 USDC · 2 EURC · 0.0001 cirBTC');
    expect(b.w.getIntents().map(i=>i.token)).toEqual(['cirBTC','EURC','USDC']);
  });
  it('CSV semicolon, quoted decimal comma and invalid currency',()=>{
    const intel=browser().s.AutonomaDocIntel;
    expect(intel.parseCSV('address;amount;token\n'+addr(1)+';0,25;USDC').rows[0]._rawAmount).toBe(250000n);
    expect(intel.parseCSV('address,amount,token\n'+addr(1)+',"0,00000001",cirBTC').rows[0]._rawAmount).toBe(1n);
    expect(intel.parseCSV('address,amount,token\n'+addr(1)+',1,USDT').rows).toHaveLength(0);
  });
  it('500 exceeds 250; no address-count completion, no fallback',async()=>{
    const b=browser();b.s._agentExecuteOp=vi.fn();
    const reply=await b.s._handleMassPayment({},'500 USDC '+addr(7));
    expect(reply).toContain('Rejected · 0/1 confirmed');
    expect(b.s._agentExecuteOp).not.toHaveBeenCalled();
    expect(b.records).toHaveLength(0);
  });
  it('partial, pending hash, destination evidence and failed amounts',()=>{
    const {f}=browser(),source={...raw,op:'crosschain',txHash:'0x'+'a'.repeat(64),status:'executed',confirmed:true};
    const summary=f.summarize([source,{...source,destinationConfirmed:true},{...raw,status:'failed',token:'EURC'},
      {...raw,status:'submitted'},{...raw,status:'rejected'}]);
    expect(summary.confirmed.amounts).toEqual({USDC:'1'});
    expect(summary.pending.amounts).toEqual({USDC:'2'});
    expect(summary.failed.amounts).toEqual({EURC:'1'});
    expect(summary.rejected.count).toBe(1);
  });
});
describe('Signer identity and distributed occurrence binding',()=>{
  const token='z'.repeat(48),session={email:'test@example.invalid',userId:'test',createdAt:Date.now()};
  const user={id:'test',circleWalletId:'personal',circleWalletAddress:addr(2)};
  const request=()=>new Request('https://test.invalid/',{headers:{Authorization:'Bearer '+token}});
  const env=(sess,profile)=>({CIRCLE_WALLET_ID:'other',CIRCLE_WALLET_ADDRESS:addr(6),
    AUTH_KV:{get:async k=>k.startsWith('session:')?JSON.stringify(sess):k.startsWith('user:')?JSON.stringify(profile):null}});
  it('personal wallet and signer agree and do not use a global fallback',async()=>{
    const e=env(session,user);
    expect((await resolveUserWallet(e,request())).walletAddress).toBe(getUserCredentials(e,user).walletAddress);
    expect(getUserCredentials(e,{id:'test'})).toBeNull();
    expect((await resolveUserWallet(env(session,{id:'test'}),request())).needsProvision).toBe(true);
  });
  it.each([{expiresAt:0},{createdAt:0},{userId:'other'},{circleWalletId:'other'},{walletAddress:addr(8)}])('rejects invalid or mismatched session %j',async patch=>{
    expect((await verifySession(env({...session,...patch},user),request())).status).toBe(401);
  });
  it('storage failure does not select platform credentials',async()=>{
    const e=env(session,user);e.AUTH_KV.get=async()=>{throw Error('offline');};
    expect((await resolveUserWallet(e,request())).status).toBe(503);
    expect((await authorize({env:{...e,CIRCLE_API_KEY:'test',CIRCLE_ENTITY_SECRET:'test',AGENT_SIGNER_PROOF_SECRET:token},request:request()})).status).toBe(503);
  });
  it('two independent clients and a lost response retain one provider key per occurrence',async()=>{
    const records=new Map(),effects=new Set();
    const locks={idFromName:k=>k,get:k=>({async fetch(url,options){
      const record=JSON.parse(options.body),prior=records.get(k);
      if(!prior) records.set(k,record);
      return Response.json(prior?{error:'already_reserved',record:prior}:{reserved:true,record},{status:prior?409:200});
    }})};
    const invoke=async(id,hash)=>{
      const result=await bindOccurrence({GATEWAY_OP_LOCK:locks,DO_INTERNAL_SECRET:token},{wallet:addr(4),chainId:5042,
        executionId:id,operation:'payment',requestHash:hash});
      if(result.ok) effects.add(result.idempotencyKey);
      return result;
    };
    const calls=await Promise.all(Array.from({length:100},()=>invoke('SCH-1|2026-01','same')));
    expect(calls.every(r=>r.ok)).toBe(true);
    expect(effects.size).toBe(1);
    expect((await invoke('SCH-1|2026-01','different')).status).toBe(409);
    await invoke('SCH-1|2026-02','same');
    expect(effects.size).toBe(2);
  });
});

describe('Preview dashboard, assistant and internal approvals',()=>{
  function screen(){
    const b=browser(),input={value:''},box={innerHTML:''};
    b.s.document.getElementById=k=>k==='aiw-asst-input'?input:k==='aiw-portfolio-body'?box:null;
    return {...b,box,list:()=>JSON.parse([...b.store].find(([k])=>k.includes('aiw_approvals_v1:v2'))?.[1]||'[]')};
  }
  it('simultaneous wallet cards share the same status and network error',async()=>{
    const b=browser();b.load('circleAgentWallet');
    b.s.fetch=vi.fn(async()=>({ok:false,status:503,json:async()=>({error:'Network unavailable'})}));
    const cards=await Promise.all([b.s.CircleAgent.statusHTML(),b.s.CircleAgent.statusHTML()]);
    expect(cards[0]).toContain('Network unavailable');
    expect(cards[0]).toBe(cards[1]);expect(b.s.fetch).toHaveBeenCalledTimes(1);
  });
  it('does not report an empty, wrong-chain or partial portfolio as $0',async()=>{
    const b=screen();
    expect(b.w._portfolioData().totalUsd).toBeNull();
    b.provider.getNetwork=async()=>({chainId:1n});b.provider.send=async()=>'0x1';
    await b.w.refreshPortfolio();
    expect(b.w._portfolioData().totalUsd).toBeNull();
    expect(b.box.innerHTML).not.toContain('$0');
    b.provider.getNetwork=async()=>({chainId:5042n});b.provider.send=async()=>'0x13b2';
    b.s.Multicall={batchBalances:async(_provider,_addr,ts)=>ts.map((t,i)=>({...t,balance:0n,formatted:0,error:i===1}))};
    await b.w.refreshPortfolio(); expect(b.w._portfolioData().totalUsd).toBeNull();
    b.s.Multicall.batchBalances=async(_provider,_addr,ts)=>ts.map(t=>({...t,balance:0n,formatted:0,error:false}));
    await b.w.refreshPortfolio();expect(b.w._portfolioData().totalUsd).toBe(0);
  });
  it('counts a wallet with both roles only once and discards a superseded read',async()=>{
    const b=screen();let finish;
    const response=(ts,n)=>ts.map((t,i)=>({...t,balance:i?0n:BigInt(n)*1000000n,formatted:i?0:n,error:false}));
    b.s.Multicall={batchBalances:vi.fn(async(p,a,ts)=>response(ts,4)).mockImplementationOnce((p,a,ts)=>new Promise(r=>{finish=()=>r(response(ts,9));}))};
    const delayed=b.w.refreshPortfolio();await tick();await b.w.refreshPortfolio();finish();await delayed;
    expect(b.w._portfolioData().totalUsd).toBe(4);
    expect(b.s.Multicall.batchBalances).toHaveBeenCalledTimes(2);
  });
  it('parses a destination before the amount in AI Wallet and requires the asset',async()=>{
    const b=screen();
    b.w.asstQuick('pagar '+addr(2)+' 0,25 EURC');await tick();
    b.w.asstQuick('pay 12 '+addr(3));await tick();
    expect(b.w.getIntents().map(({amount,token})=>[amount,token])).toEqual([['0.25','EURC']]);
  });
  it('never dispatches an intent from a simulation',async()=>{
    const b=screen();b.w.asstQuick('simulate payment 1 USDC to '+addr(2));await tick();
    expect(b.w.getIntents()).toEqual([]);expect(b.records).toEqual([]);
  });
  it('waits for the allocation check, preserves fractions and rejects an unverified change',async()=>{
    const b=screen();
    for(const amount of ['0,25','0,05']){
      b.w.asstQuick('move '+amount+' USDC to locked');
      const id=b.list()[0].id;
      await Promise.all([b.w.approveRequest(id),b.w.approveRequest(id)]);
      expect(b.list()[0].status).toBe('approved');
    }
    expect(b.w._vaultView('USDC').locked).toBe(0.3);
    b.provider.send=async()=>'0x1';
    b.w.asstQuick('move 1 USDC to locked');await b.w.approveRequest(b.list()[0].id);
    expect(b.list()[0].status).toBe('pending');
    expect(b.w._vaultView('USDC').locked).toBe(0.3);
  });
});
