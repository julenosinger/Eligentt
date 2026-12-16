import {it,expect,beforeEach,afterEach,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {AgentStatePreview} from '../workers/agent-state-preview/index.mjs';
import {onRequestPost as permissions} from '../functions/api/agent-state.js';
import {onRequestPost as authorize} from '../functions/api/agent-signer/authorize.js';
import {onRequestPost as broadcast} from '../functions/api/agent-signer/broadcast.js';
import {onRequestPost as reconcile} from '../functions/api/agent-signer/status.js';
import {matchesReceipt,transferTerms} from '../functions/lib/agent-ledger.mjs';
import * as provider from '../functions/api/agent-signer/_circle.js';
vi.mock('../functions/api/agent-signer/_circle.js',async original=>({
  ...await original(),createContractExecution:vi.fn(),getReceipt:vi.fn(),fetchNonce:vi.fn(),
  getTransaction:vi.fn()
}));
const origin='https://mock.elligentttest.pages.dev',chainId=5042;
const wallet='0x'+'3'.repeat(40),dest='0x'+'4'.repeat(40);
const token='0x3600000000000000000000000000000000000000';
const txHash='0x'+'a'.repeat(64),pad=a=>'0x'+a.slice(2).padStart(64,'0');
const log={address:token,topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  pad(wallet),pad(dest)],data:pad('0x2710')};
const receipt={blockNumber:'0x30',transactionHash:txHash,from:wallet,to:token,status:'0x1',logs:[log]};
const grantId='srv-'+crypto.randomUUID(),executionId='simulated-occurrence';
const terms={chainId,operation:'payment',executionId,grantId,destination:dest,amount:'0.01',
  request:{type:'transfer',tokenAddress:token,to:dest,amount:'10000'}};
const change={action:'configure',confirm:true,id:grantId,revision:0,rules:{mode:'custom',maxSpending:'1',
  expiresAt:Date.now()+86400000,allowedTokens:['USDC'],allowedRecipients:[dest],allowedOperations:['payment'],
  allowedNetworks:['Arc Mainnet']}};
let env,db,call;
const list=async()=>(await call(permissions,{action:'permissions'})).json();
beforeEach(async()=>{
  const session=crypto.randomUUID(),uid='fixture-account',email='owner@fixture.invalid';
  const records=new Map();
  const kv={get:async k=>records.get(k)||null,put:async(k,v)=>records.set(k,v),delete:async k=>records.delete(k)};
  const user={id:uid,email,circleWalletAddress:wallet,circleWalletId:'fixture-wallet'};
  await kv.put('session:'+session,JSON.stringify({userId:uid,email,createdAt:Date.now()}));
  await kv.put('user:'+email,JSON.stringify(user));
  db=new DatabaseSync(':memory:');
  const instance=new AgentStatePreview({storage:{
    sql:{exec:(sql,...values)=>({toArray:()=>db.prepare(sql).all(...values)})},
    transactionSync:fn=>{db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}
  }});
  env={AUTH_KV:kv,CORE_KV:kv,GATEWAY_ENV:'preview',CIRCLE_API_KEY:'fixture',
    CIRCLE_ENTITY_SECRET:'fixture',AGENT_SIGNER_PROOF_SECRET:crypto.randomUUID(),
    AGENT_STATE_PREVIEW:{idFromName:n=>n,get:()=>({fetch:(url,opts)=>instance.fetch(new Request(url,opts))})}};
  call=(fn,body)=>fn({env,request:new Request(origin+'/api/',{method:'POST',headers:{
    'Content-Type':'application/json','X-Agent-Account':uid,'X-Agent-Wallet':wallet,Origin:origin,Authorization:'Bearer '+session
  },body:JSON.stringify({chain:5042,personal:'',...body})})});
  vi.stubGlobal('fetch',vi.fn(async(url,opts)=>{
    if(!url.endsWith('/wallets/fixture-wallet')||opts.method)throw Error('No network');
    return Response.json({data:{wallet:{id:user.circleWalletId,refId:uid,address:wallet,state:'LIVE',blockchain:'ARC'}}});
  }));
  provider.fetchNonce.mockRejectedValue(Error('no provider'));
  provider.createContractExecution.mockResolvedValue({data:{id:'fixture-operation',txHash}});
  provider.getReceipt.mockResolvedValue(receipt);
  const result=await call(permissions,change);
  expect(result.status).toBe(200);
});
afterEach(()=>{db.close();vi.clearAllMocks();vi.unstubAllGlobals()});
async function proof(){
  const res=await call(authorize,terms);
  const body=await res.json();
  expect(body.error).toBeUndefined();
  expect(res.ok).toBe(true);
  return {...terms,authorizationProof:body.authorizationProof};
}
it('reserves, dispatches once and charges 10,000 atomic units on matching receipt only',async()=>{
  const req=await proof();
  expect((await list()).grants[0].holds[executionId].amount).toBe('0.01');
  expect((await call(broadcast,req)).ok).toBe(true);
  expect((await call(broadcast,req)).ok).toBe(false);
  expect(provider.createContractExecution).toHaveBeenCalledOnce();
  provider.getReceipt.mockResolvedValueOnce({...receipt,logs:[{...log,data:pad('0x01')}]});
  expect((await call(reconcile,{executionId})).status).toBe(502);
  expect((await list()).grants[0].useCount).toBe(0);
  for(let i=0;i<2;i++)expect((await (await call(reconcile,{executionId})).json()).status).toBe('confirmed');
  const data=await list();
  expect(data.grants[0]).toMatchObject({useCount:1,usedSpending:'0.01',dailyUsed:'0.01',holds:{}});
  expect(data.audit.filter(x=>x.name==='allowance_consumed')).toHaveLength(1);
});
it('checks revocation after proof and before provider call',async()=>{
  const req=await proof();
  expect((await call(permissions,{...change,action:'revoke',revision:1})).ok).toBe(true);
  expect((await call(broadcast,req)).ok).toBe(false);
  expect(provider.createContractExecution).not.toHaveBeenCalled();
});
it('rejects changed recipient, amount, permission and chain',async()=>{
  for(const patch of [{amount:'0.000001'},{destination:wallet},{grantId:'local'},{chainId:111}])
    expect((await call(authorize,{...terms,...patch})).ok).toBe(false);
  expect((await list()).grants[0].holds).toEqual({});
});
it('uncertain response never releases or redispatches',async()=>{
  provider.createContractExecution.mockRejectedValueOnce(Error('lost response'));
  expect((await call(broadcast,await proof())).status).toBe(502);
  expect((await call(authorize,terms)).ok).toBe(false);
  expect((await (await call(reconcile,{executionId})).json()).status).toBe('pending');
  expect((await list()).pending[0].state).toBe('uncertain');
  expect(provider.createContractExecution).toHaveBeenCalledOnce();
});
it('releases only on an attributable failed receipt',async()=>{
  await call(broadcast,await proof());
  provider.getReceipt.mockResolvedValueOnce({...receipt,status:'0x0',logs:[]});
  expect((await (await call(reconcile,{executionId})).json()).status).toBe('failed');
  expect((await list()).grants[0]).toMatchObject({holds:{},useCount:0,usedSpending:'0'});
});
it('refuses remote grants after binding loss and preserves independent legacy approvals',async()=>{
  delete env.AGENT_STATE_PREVIEW;
  expect((await call(authorize,terms)).status).toBe(503);
  expect((await call(authorize,{...terms,grantId:undefined})).ok).toBe(true);
});
it('verifies large integer precision, recipient and topic identity',()=>{
  const raw='90071992547409930001';
  const row=transferTerms({abiFunctionSignature:'transfer(address,uint256)',contractAddress:token,abiParameters:[dest,raw]},
    {[token]:'USDC'},{...terms,amount:'90071992547409.930001'});
  expect(row.atomic).toBe(raw);
  expect(matchesReceipt(row,receipt,wallet)).toBe(false);
  expect(matchesReceipt({...row,atomic:'10000'},receipt,dest)).toBe(false);
});
it('revoke-all invalidates active scopes atomically and rejects unconfirmed changes',async()=>{
  const second={...change,id:'srv-'+crypto.randomUUID()};
  expect((await call(permissions,second)).ok).toBe(true);
  expect((await call(permissions,{action:'revokeAll'})).status).toBe(403);
  expect((await (await call(permissions,{action:'revokeAll',confirm:true})).json()).revoked).toBe(2);
  expect((await list()).grants.every(g=>g.status==='revoked')).toBe(true);
});
it('manual review is isolated from delegation and cannot fund a different intent',async()=>{
  const key='aiw_withdraw_12345_test';
  const reviewed={...terms,manualReview:true,executionId:key,grantId:null};
  expect((await call(authorize,reviewed)).ok).toBe(true);
  const g=(await list()).grants.find(g=>g.boundIntent);
  expect(g).toMatchObject({boundIntent:key,maxUses:1,maxPerTx:'0.01'});
  expect((await call(authorize,{...terms,grantId:g.id})).ok).toBe(false);
  expect(provider.createContractExecution).not.toHaveBeenCalled();
});
it('a provider UUID is never a receipt or a financial confirmation',async()=>{
  provider.createContractExecution.mockResolvedValueOnce({data:{id:'fixture-operation'}});
  await call(broadcast,await proof());
  provider.getTransaction.mockResolvedValueOnce({id:'fixture-operation',state:'PENDING'});
  expect((await (await call(reconcile,{executionId})).json()).status).toBe('pending');
  provider.getTransaction.mockResolvedValueOnce({id:'fixture-operation',walletId:'not-owner',blockchain:'ARC',state:'FAILED'});
  expect((await call(reconcile,{executionId})).status).toBe(502);
  expect((await list()).grants[0].holds[executionId].amount).toBe('0.01');
});
