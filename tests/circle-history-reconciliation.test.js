import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const address=n=>'0x'+String(n).repeat(40);
const word=n=>'0x'+BigInt(n).toString(16).padStart(64,'0');
const event='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const registry={5042:{tokens:{USDC:{address:address(3),decimals:6},EURC:{address:address(4),decimals:6},cirBTC:{address:address(5),decimals:8}}}};
const clock=Date.parse('2026-12-15T12:30:00Z');
const modules=['agentFinance','autonomaConversation','circleAgentWallet'].map(name=>readFileSync('shared/'+name+'.js','utf8'));
let dom,w,A,api,status,rows,receipts,provider,auth,requests;
function add(id,amount,incoming=false,symbol='USDC'){
  const hash=word(id),owner=status.walletAddress,token=registry[5042].tokens[symbol];
  const [from,to]=incoming?[address(1),owner]:[owner,address(1)];
  rows.push({id:String(id),walletId:status.walletId,blockchain:'ARC',txHash:hash,
    transactionType:incoming?'INBOUND':'OUTBOUND',state:'COMPLETE',createDate:new Date(clock-id*60000).toISOString()});
  receipts.set(hash,{hash,from,to:incoming?address(8):token.address,blockNumber:30+id,status:1,
    logs:[{address:token.address,topics:[event,word(from),word(to)],data:word(amount),transactionHash:hash,index:2,removed:false}]});
}
const run=text=>w.AutonomaConversation.respond(text,{chat:{id:'chat'},current:()=>true});
beforeEach(async()=>{
  vi.useFakeTimers();vi.setSystemTime(clock);
  dom=new JSDOM('<div id="aut"></div><div id="aiw"></div>',{url:'https://test.invalid/'});
  w=dom.window;
  auth={id:'account',session:'fixture'};
  w.AuthManager={getProfile:()=>({id:auth.id}),getSessionToken:()=>auth.session,isAuthenticated:()=>true};
  w.SettingsStore={getTimezone:()=> 'America/Sao_Paulo'};
  status={ok:true,userId:auth.id,isPerUser:true,chainId:5042,walletAddress:address(2),expiresAt:clock+600000,
    wallet:{address:address(2),blockchain:'ARC',id:'circle'},walletId:'circle',ready:true,balances:[]};
  rows=[];receipts=new Map();
  add(1,10000);
  provider={send:vi.fn(async()=> '0x13b2'),getTransactionReceipt:vi.fn(async h=>receipts.get(h))};
  w.AgentWalletManager={getAgentProvider:()=>provider};
  requests=[];
  api=vi.fn(async (url,options)=>{
    requests.push([url,options.method]);
    if(url==='/api/agent/status')return Response.json(status);
    if(url==='/api/agent/transactions')return Response.json({...status,transactions:rows});
    throw Error('Unexpected endpoint');
  });
  for(const source of modules)
    new Function('window','document','Event','fetch','CHAIN_REGISTRY',source)(w,w.document,w.Event,api,registry);
  A=w.CircleAgent;
  await A.getStatus();
});
afterEach(()=>{
  expect(requests.every(([url,method])=>method==='GET' && ['/api/agent/status','/api/agent/transactions'].includes(url))).toBe(true);
  expect(provider.send.mock.calls.every(([method])=>method==='eth_chainId')).toBe(true);
  dom.window.close();vi.useRealTimers();
});
it('reconciles two different sends and two inbound batch transfers by hash, not by row position or chat time',async()=>{
  add(2,20000);add(3,50000,true);add(4,200000,true);
  rows.push({...rows[0],id:'replay'});
  expect(await run('Quanto enviei nesta semana?')).toContain('0.03 USDC');
  expect(provider.getTransactionReceipt).toHaveBeenCalledTimes(4);
  expect(await run('How much have I received today?')).toContain('0.25 USDC');
  expect(rows.every(t=>!t.amounts)).toBe(true);
});
it('deduplicates across modules, with exact native token units and a lexical registry',async()=>{
  add(2,1,false,'cirBTC');add(3,9007199254740993n,false,'EURC');
  const [a,b]=await Promise.all([A.getTransactions(),A.getTransactions()]);
  expect(a).toEqual(b);
  expect(a.transactions.map(t=>t.amounts[0])).toEqual(['0.01','0.00000001','9007199254.740993']);
  expect(provider.send).toHaveBeenCalledTimes(1);
  expect(provider.getTransactionReceipt).toHaveBeenCalledTimes(3);
});
it.each(['network','status','hash','owner','contract','recipient','token','log hash','removed','duplicate','index',
  'direction','asset','conflicting value','decimals','pending','lost RPC','provider ID','wrong chain','malformed amount'])(
  'does not infer missing financial data on %s',async fault=>{
    const r=receipts.get(word(1)),l=r.logs[0],t=rows[0];
    switch(fault) {
      case 'network':provider.send.mockResolvedValue('0x1');break;
      case 'status':r.status=0;break;
      case 'hash':r.hash=word(2);break;
      case 'owner':r.from=address(9);break;
      case 'contract':r.to=address(9);break;
      case 'recipient':t.destinationAddress=address(7);break;
      case 'token':l.address=r.to=address(7);break;
      case 'log hash':l.transactionHash=word(2);break;
      case 'removed':l.removed=true;break;
      case 'duplicate':r.logs.push({...l,index:3});break;
      case 'index':t.logIndex=0;break;
      case 'direction':l.topics=[event,word(address(1)),word(address(2))];break;
      case 'asset':t.token={symbol:'EURC'};break;
      case 'conflicting value':t.amounts=['0.02'];break;
      case 'decimals':t.token={symbol:'USDC',decimals:18};break;
      case 'pending':t.state='PENDING';break;
      case 'lost RPC':provider.getTransactionReceipt.mockRejectedValue(Error('offline'));break;
      case 'provider ID':t.tokenId='eur';status.balances=[{token:{id:'eur',symbol:'EURC'}}];await A.getStatus(true);break;
      case 'wrong chain':t.blockchain='OTHER';break;
      case 'malformed amount':l.data='0x12';break;
    }
    expect((await A.getTransactions()).transactions).toEqual(rows);
    expect(await run('Quanto enviei nesta semana?')).not.toContain('0.01 USDC');
  });
it('keeps the original history visible on RPC timeout without invented zeros',async()=>{
  provider.send.mockImplementation(()=>new Promise(()=>{}));
  const pending=A.getTransactions();
  await vi.advanceTimersByTimeAsync(8100);
  expect(await pending).toMatchObject({transactions:rows});
});
it('refreshes status during history load without erasing either card and detaches on session change',async()=>{
  await A.mount('#aut');await A.mount('#aiw');
  const click=id=>A.action(w.document.querySelector('#'+id+' [data-circle="history"]'));
  const history=id=>w.document.querySelector('#'+id+' .caw-history');
  await vi.advanceTimersByTimeAsync(16000);
  await click('aut');
  expect(history('aut').textContent).toContain('0.01 USDC');
  expect(history('aut').querySelector('a').href).toBe('https://explorer.arc.io/tx/'+word(1));
  const gate=Promise.withResolvers();
  provider.getTransactionReceipt.mockReturnValue(gate.promise);
  const loading=click('aiw');
  await vi.advanceTimersByTimeAsync(10);
  await A.refreshCard();
  expect(history('aiw').textContent).toContain('Loading history');
  gate.resolve(receipts.get(word(1)));await loading;
  await A.refreshCard();
  expect(history('aiw').textContent).toContain('0.01 USDC');
  await click('aut');
  expect(history('aut').textContent).toBe('');
  auth.session='changed';await A.refreshCard();
  expect(history('aiw').textContent).toBe('');
});
it.each(['account','wallet','session'])('discards late receipts on %s change',async kind=>{
  const gate=Promise.withResolvers();
  provider.getTransactionReceipt.mockReturnValue(gate.promise);
  const result=A.getTransactions();
  await vi.advanceTimersByTimeAsync(10);
  expect(provider.getTransactionReceipt).toHaveBeenCalledOnce();
  if(kind==='account')auth.id='new';
  if(kind==='wallet')status.walletAddress=status.wallet.address=address(9);
  if(kind==='session')auth.session='next';
  await A.refreshCard();
  gate.resolve(receipts.get(word(1)));
  expect(await result).toEqual({ok:false,error:'session_changed'});
});
it('does not rescan history for the latest outgoing receipt',async()=>{
  add(2,20000);
  expect(await run('Was my last transfer confirmed?')).toContain(word(1));
  expect(provider.getTransactionReceipt).toHaveBeenCalledExactlyOnceWith(word(1));
});
function addNative(r) {
  const [contract]=r.logs;
  const mirror={...contract,index:1,address:'0xfffffffffffffffffffffffffffffffffffffffe',
    topics:[...contract.topics],data:word(BigInt(contract.data)*10n**12n)};
  r.logs.unshift(mirror);
  return mirror;
}
it('counts Arc EIP-7708 and ERC-20 USDC once, ignoring the other recipient of an inbound batch',async()=>{
  add(2,20000);add(3,50000,true);add(4,200000,true);
  for (const r of receipts.values()) addNative(r);
  const batch=receipts.get(word(3));
  batch.logs.push(...batch.logs.map(l=>({...l,index:l.index+2,topics:[event,word(address(1)),word(address(9))]})));
  const {transactions}=await A.getTransactions();
  expect(transactions.map(t=>t.logIndex)).toEqual([2,2,2,2]);
  expect(await run('Quanto enviei nesta semana?')).toContain('0.03 USDC');
  expect(await run('How much have I received today?')).toContain('0.25 USDC');
});
it.each(['amount','hash','index','removed','unknown','recipient','asset','triple','native only'])(
  'never collapses mismatched Arc events on %s',async fault=>{
    const r=receipts.get(word(1)),m=addNative(r);
    if (fault==='amount') m.data=word(BigInt(m.data)+1n);
    if (fault==='hash') m.transactionHash=word(9);
    if (fault==='index') m.index=2;
    if (fault==='removed') m.removed=true;
    if (fault==='unknown') m.address=address(7);
    if (fault==='recipient') m.topics[2]=word(address(9));
    if (fault==='asset') r.to=r.logs[1].address=address(4);
    if (fault==='triple') r.logs.push({...m,index:3});
    if (fault==='native only') r.logs.pop();
    expect((await A.getTransactions()).transactions).toEqual(rows);
  });
