import { executeReadTool } from '../functions/api/autonoma2/readTools.js';
import { afterAll, beforeAll, beforeEach, afterEach, it, expect, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { localCircle } from './circle-provider-fixture.mjs';
import { onRequest as provision } from '../functions/api/agent/provision.js';
import { onRequest as agent } from '../functions/api/agent/[[path]].js';
import { onRequestDelete as logout } from '../functions/api/auth/session.js';
import { RELAYER_CONFIG } from '../functions/api/shared-config.mjs';
import { onRequestGet as config } from '../functions/api/agent-signer/config.js';
const userId='USR-1',email='person@example.invalid',sid='a'.repeat(64);
const wallet = {id:'personal',address:'0x'+'7'.repeat(40),state:'LIVE',blockchain:'ARC',refId:userId};
const linked = {circleWalletId:wallet.id,circleWalletAddress:wallet.address};
const profile = {id:userId,email,wallet:{address:null},auth:{verified:true},circleNeedsProvision:true};
const session={userId,email,createdAt:Date.now()};
const cookie={Cookie:'elligente_sid='+sid};
const request=(path,headers=cookie,method='GET')=>new Request('https://app.invalid/api/'+path,{headers,method});
let env, provider, kv;
const read=async(action='status',headers=cookie)=>agent({env,request:request('agent/'+action,headers)});
const post=(e=env,suffix='')=>provision({env:e,request:request('agent/provision'+suffix,cookie,'POST')});
const save=(k,v)=>kv.set(k,JSON.stringify(v));
const user=()=>JSON.parse(kv.get('user:'+email));
const attach=()=>{save('user:'+email,{...profile,...linked});provider.wallets.push(wallet);};
const status=async()=> (await read()).json();
let keys;
beforeAll(async()=>{
  // Real RSA-OAEP of a synthetic entity value. No signing, network or live keys.
  keys={};
  provider=await localCircle(keys);
});
beforeEach(()=>{
  kv=new Map();
  save('user:'+email,profile);
  save('session:'+sid,session);
  env={...keys,GATEWAY_ENV:'preview',AUTH_KV:{get:async k=>kv.get(k)??null,put:async(k,v)=>kv.set(k,v),delete:vi.fn(async k=>kv.delete(k))}};
  provider.wallets=[];provider.posts=[];provider.sets=[];provider.lookups=[];provider.effects.clear();
  Object.assign(provider,{unavailable:false,lost:false,malformed:false,patch:null,beforeRead:null,beforeEffect:null,balances:[],history:[]});
});
afterEach(()=>{vi.restoreAllMocks();});
afterAll(()=>vi.unstubAllGlobals());

it.each([2,10,50,100])('coalesces %i authenticated provisioning attempts for one account',async n=>{
  const responses=await Promise.all(Array.from({length:n},()=>post()));
  expect(responses.filter(r=>r.status===200)).toHaveLength(1);
  expect(responses.filter(r=>r.status===409)).toHaveLength(n-1);
  expect(provider.posts).toHaveLength(1);
  expect(provider.sets).toHaveLength(1);
  expect(provider.effects.size).toBe(1);
  expect(provider.posts[0]).toMatchObject({count:1,accountType:'EOA',blockchains:['ARC'],metadata:[{refId:userId}]});
  expect(provider.posts[0].entitySecretCiphertext).not.toBe(provider.sets[0].entitySecretCiphertext);
  expect(user()).toMatchObject({id:userId,circleWalletId:'wallet-0',circleNeedsProvision:false});
  expect(await status()).toMatchObject({ownershipVerified:true,ready:true,userId,walletId:'wallet-0'});
  expect((await (await post()).json()).alreadyProvisioned).toBe(true);
  expect(provider.posts).toHaveLength(1);
});
it('independent isolates with stale KV snapshots converge on the same provider effect',async()=>{
  let release;
  const wait=new Promise(done=>{release=done;});
  provider.beforeEffect=async()=>{if(provider.posts.length===2)release();await wait;};
  const copies=[new Map(kv),new Map(kv)];
  const rows=await Promise.all(copies.map(data=>post({...env,AUTH_KV:{get:async k=>data.get(k)??null,put:async(k,v)=>data.set(k,v)}})));
  expect(rows.map(r=>r.status)).toEqual([200,200]);
  expect(provider.posts).toHaveLength(2);
  expect(new Set(provider.sets.map(p=>p.idempotencyKey)).size).toBe(1);
  expect(new Set(provider.posts.map(p=>p.idempotencyKey)).size).toBe(1);
  expect(provider.effects.size).toBe(1);
  expect(copies.map(c=>JSON.parse(c.get('user:'+email)).circleWalletId)).toEqual(['wallet-0','wallet-0']);
});
it.each(['lost','malformed'])('reconciles a %s POST by refId plus exact id, never a replacement',async fault=>{
  provider[fault]=true;
  expect((await post()).status).toBe(502);
  expect(user()).toEqual(profile);
  expect(kv.has('provision_state:'+userId)).toBe(false);
  expect(await status()).toMatchObject({associationRecovered:true,walletId:'wallet-0'});
  expect(user()).toEqual(profile);
  expect(await (await post(env,'?mode=restore')).json()).toMatchObject({alreadyProvisioned:true,walletId:'wallet-0'});
  expect(provider.posts).toHaveLength(1);
  expect(user().circleNeedsProvision).toBe(false);
});
it('retains the durable candidate when writing the profile is interrupted',async()=>{
  const put=env.AUTH_KV.put;
  env.AUTH_KV.put=async(k,v)=>{if(k==='user:'+email)throw Error('write unavailable');await put(k,v);};
  expect((await post()).status).toBe(503);
  expect(kv.has('circle_link:'+userId)).toBe(true);
  expect(kv.has('provision_state:'+userId)).toBe(false);
  expect(user()).toEqual(profile);
  env.AUTH_KV.put=put;
  expect(await (await post()).json()).toMatchObject({ok:true,alreadyProvisioned:true});
  expect(user().circleWalletId).toBe('wallet-0');
  expect(provider.posts).toHaveLength(1);
});
it.each(['provisioning','ambiguous'])('never retries a stale %s record when no provider evidence is visible',async state=>{
  save('provision_state:'+userId,{status:state,startedAt:1});
  expect((await post()).status).toBe(409);
  expect((await status()).error).toBe('wallet_reconciliation_required');
  expect(provider.posts).toHaveLength(0);
  expect(user()).toEqual(profile);
});
it.each([{refId:'stranger'},{refId:undefined},{blockchain:'ARC-TESTNET'},{address:wallet.address},{custodyType:'ENDUSER'}])(
  'cannot mark provisioning done when the independent GET differs %#',async patch=>{
    provider.patch=patch;
    expect((await post()).status).toBe(409);
    expect((await post()).status).toBe(409);
    expect(user()).toEqual(profile);
    expect(kv.has('provision_state:'+userId)).toBe(false);
    expect(provider.posts).toHaveLength(1);
  });
it('never overwrites a changed account during the provider call',async()=>{
  provider.beforeRead=async()=>save('user:'+email,{...profile,id:'different',...linked});
  expect((await post()).ok).toBe(false);
  expect(user()).toMatchObject({id:'different',...linked});
  expect(kv.has('provision_state:'+userId)).toBe(false);
});
it('does not import a remote reference without local evidence',async()=>{
  provider.wallets=[wallet];
  expect((await post()).status).toBe(409);
  expect(user()).toEqual(profile);
  expect(provider.posts).toHaveLength(0);
});
it('rejects multiple remote matches during recovery',async()=>{
  save('provision_state:'+userId,{status:'ambiguous'});
  provider.wallets=[wallet,{...wallet,id:'second'}];
  expect((await post()).status).toBe(409);
  expect(user()).toEqual(profile);
  expect(provider.posts).toHaveLength(0);
});
it('address-only repair matches a unique independent refId and provider record',async()=>{
  save('user:'+email,{...profile,circleWalletAddress:wallet.address});
  provider.wallets=[wallet];
  expect((await post(env,'?mode=restore')).ok).toBe(true);
  expect(user()).toMatchObject(linked);
  expect(provider.posts).toHaveLength(0);
});
it('never uses an association from another environment',async()=>{
  save('circle_link:'+userId,{userId,environment:'production',walletId:wallet.id,address:wallet.address});
  expect((await post()).status).toBe(409);
  expect(user()).toEqual(profile);
  expect(provider.lookups).toHaveLength(0);
});
it('cannot bypass verification by POST or by supplying another address',async()=>{
  save('user:'+email,{...profile,auth:{verified:false}});
  expect((await post()).status).toBe(403);
  expect(provider.posts).toHaveLength(0);
});
it.each([401,403,503])('refId query returns %i, no creation or deletion',async code=>{
  provider.unavailable=code;
  expect((await post()).status).toBe(502);
  expect(kv.size).toBe(2);
  expect(provider.posts).toHaveLength(0);
});
it.each(['CIRCLE_API_KEY','CIRCLE_ENTITY_SECRET'])('preserves the account without %s',async k=>{
  delete env[k];
  expect((await post()).status).toBe(503);
  expect(await status()).toMatchObject({provisioningConfigured:false,ready:false});
  expect(user()).toEqual(profile);
});
it('allows lookup independently of global wallet and proof credentials',async()=>{
  attach();
  delete env.AGENT_SIGNER_PROOF_SECRET;
  expect(await status()).toMatchObject({ready:false,proofConfigured:false,ownershipVerified:true,credentialsAccepted:true,apiReachable:true,historyAvailable:null});
  expect(await (await read('transactions')).json()).toMatchObject({historyAvailable:true,transactions:[]});
  expect((await (await config({env,request:request('agent-signer/config')})).json()).available).toBe(false);
});
it('reports inaccurate pause storage as unavailable instead of Ready',async()=>{
  attach();
  env.RATE_LIMIT_KV={get:async()=>{throw Error('offline');}};
  expect(await status()).toMatchObject({paused:true,ready:false});
});
it('does not combine native gas and token balances or round atomic minima',async()=>{
  attach();
  provider.balances=[['USDC',18,'0.000000000000000001'],['USDC',6,'0.000001'],['EURC',6,'9007199254740993.000001'],['cirBTC',8,'0.00000001']]
    .map(([symbol,decimals,amount])=>({amount,token:{symbol,decimals,blockchain:'ARC',isNative:decimals===18,
      tokenAddress:decimals===18?null:RELAYER_CONFIG.ASSETS[symbol.toLowerCase()]}}));
  expect(await status()).toMatchObject({ready:true,balancesAvailable:true,balances:provider.balances});
});
it.each([{decimals:18},{tokenAddress:wallet.address},{isNative:true,decimals:6},{blockchain:'ARC-TESTNET'}])(
  'does not treat a mismatched token as spendable %#',async bad=>{
    attach();
    provider.balances=[{token:{symbol:'USDC',...bad},amount:'0.01'}];
    expect(await status()).toMatchObject({ready:false,balances:null,balancesAvailable:false});
    expect((await read('balance')).status).toBe(502);
  });
it('distinguishes an absent account, expiration, anonymous and conflicting credentials',async()=>{
  expect((await (await read('status',{})).json()).sessionState).toBe('anonymous');
  expect((await (await read('status',{...cookie,Authorization:'Bearer '+'b'.repeat(64)})).json()).sessionState).toBe('invalid');
  kv.delete('user:'+email);
  expect((await status()).sessionState).toBe('account_missing');
  save('session:'+sid,{...session,expiresAt:1});
  expect((await status()).sessionState).toBe('expired');
});
it('does not revoke the wrong account from a delayed logout',async()=>{
  const r=await logout({env,request:request('auth/session',{...cookie,Authorization:'Bearer '+'b'.repeat(64)},'DELETE')});
  expect(r.status).toBe(409);
  expect(env.AUTH_KV.delete).not.toHaveBeenCalled();
  expect(r.headers.has('Set-Cookie')).toBe(false);
});

function browser(language,transport,auth) {
  const window={navigator:{language},AuthManager:auth || {getProfile:()=>null,canRestoreSession:()=>false}};
  const document={readyState:'loading',addEventListener:vi.fn(),querySelectorAll:()=>[]};
  runInNewContext(readFileSync('shared/circleAgentWallet.js','utf8'),{window,fetch:transport,document,
    setTimeout:vi.fn(),clearTimeout:vi.fn()});
  return window.CircleAgent;
}
it.each([['en-US','Session expired','Sign in / Create Account'],['pt-BR','Sessão expirada','Entrar / Criar conta']])(
  'expired session shows actionable %s text, never a raw code',async (lang,label,button)=>{
    const app=browser(lang,async()=>Response.json({error:'invalid_session',sessionState:'expired'},{status:401}));
    const html=await app.statusHTML();
    expect(html).toContain(label);
    expect(html).toContain(button);
    expect(html).not.toMatch(/invalid_session|Online|data-circle="create"/);
  });
it('shares status, balances and in-flight history between both modules and preserves exact strings',async()=>{
  attach();
  provider.balances=[{amount:'0.000000000000000001',token:{symbol:'USDC',isNative:true,decimals:18}}];
  const transport=vi.fn(path=>read(path.split('/').pop()));
  const app=browser('pt-BR',transport,{getProfile:()=>profile});
  const [a,b,amounts,h1,h2]=await Promise.all([app.statusHTML(),app.statusHTML(),app.getBalance(),app.getTransactions(),app.getTransactions()]);
  expect(a).toBe(b);
  expect(a).toContain('Pronta');
  expect(a).toContain('0.000000000000000001');
  expect(a).toContain('Gas');
  expect(amounts.balances).toEqual(provider.balances);
  expect(h1).toEqual(h2);
  expect(transport.mock.calls.map(c=>c[0])).toEqual(['/api/agent/status','/api/agent/transactions']);
});
it('drops a delayed status for a different account before caching or rendering',async()=>{
  attach();
  let resolve;
  const answer=await read();
  let current=profile;
  const app=browser('en',()=>new Promise(done=>{resolve=done;}),{getProfile:()=>current});
  const pending=app.getStatus();
  current={id:'someone-else'};
  resolve(answer);
  expect(await pending).toMatchObject({ok:false,error:'session_changed'});
  expect(app.peekAddress()).toBeNull();
});

it.each([['pt-BR','Verificação por e-mail indisponível'],['en','Email verification is unavailable']])(
  'converts the actual middleware mail_unavailable response to a %s message',async(lang,expected)=>{
    const window={navigator:{language:lang},addEventListener:vi.fn()};
    const fetch=async()=>Response.json({error:'mail_unavailable'},{status:503});
    const auth=runInNewContext(readFileSync('shared/auth.js','utf8')+';AuthManager',{window,fetch,AbortSignal});
    await expect(auth.requestCode(email)).rejects.toThrow(expected);
  });

it('keeps native Arc gas separately without duplicating USDC in Capital Hub or Autonoma', async()=>{
  attach();
  const token={token:{symbol:'USDC',decimals:6},amount:'1.234567'};
  const gas={token:{symbol:'USDC',isNative:true,decimals:18},amount:'1.234567000000000001'};
  provider.balances=[token,gas];
  const app=browser('en',()=>read(),{getProfile:()=>profile});
  const sums=await app.getBalance();
  expect(sums.nativeGas).toEqual(gas);
  expect(sums.balances).toEqual([token]);
  expect(app.formatBalance(await app.getStatus()).USDC).toBe('1.234567');
  expect(await app.statusHTML()).toContain(gas.amount);
});
it('stops before submission when logout happens while resolving the wallet set',async()=>{
  const transport=globalThis.fetch;
  vi.stubGlobal('fetch',async (url,opts)=>{
    if (url.endsWith('walletSets')) kv.delete('session:'+sid);
    return transport(url,opts);
  });
  try {
    expect((await post()).ok).toBe(false);
    expect(provider.posts).toHaveLength(0);
    expect(user()).toEqual(profile);
  } finally { vi.stubGlobal('fetch',transport); }
});

const tool=(name,batch=new Map(),owner={userId,email})=>executeReadTool(name,{walletId:'untrusted'},owner,env,
  request('autonoma2/chat',cookie,'POST'),batch);

it('a failure marker without an attempt is ambiguous and cannot cause another creation',async()=>{
  save('circle_failure:'+userId,{userId,environment:'preview',status:'ambiguous'});
  expect((await post()).status).toBe(409);
  expect((await status()).error).toBe('wallet_reconciliation_required');
  expect((await tool('wallet_info')).ok).toBe(false);
  expect(provider.posts.length+provider.sets.length).toBe(0);
  expect(user()).toEqual(profile);
  provider.wallets=[wallet];
  expect((await tool('wallet_info')).data).toEqual({walletId:wallet.id,address:wallet.address,needsProvision:false});
  expect(user()).toEqual(profile);
  expect((await post(env,'?mode=restore')).ok).toBe(true);
  expect(user()).toMatchObject(linked);
  expect(provider.effects.size).toBe(0);
});
it.each([{userId:'another'},{environment:'production'},{walletId:'different'},{address:'0x'+'3'.repeat(40)}])(
  'conflicting provisioning evidence cannot override the stored wallet %#',async delta=>{
    attach();
    save('provision_state:'+userId,{userId,environment:'preview',status:'done',walletId:wallet.id,address:wallet.address,...delta});
    expect((await status()).error).toBe('wallet_reconciliation_required');
    expect((await tool('balance')).ok).toBe(false);
    expect((await post()).status).toBe(409);
    expect(user()).toMatchObject(linked);
    expect(provider.posts).toHaveLength(0);
  });
it.each([{refId:'another'},{blockchain:'ARC-TESTNET'},{address:'0x'+'1'.repeat(40)}])(
  'both modules and explicit recovery reject conflicting Circle identity %#',async patch=>{
    attach();
    provider.patch=patch;
    const expected=(await status()).error;
    expect(expected).toMatch(/wallet_(identity_conflict|network_mismatch)/);
    for (const name of ['history','balance','wallet_info']) expect(await tool(name)).toEqual({ok:false,error:expected});
    expect((await post(env,'?mode=restore')).status).toBe(409);
    expect(await (await post()).json()).toMatchObject({alreadyProvisioned:true,ownershipVerified:false});
    expect(user()).toMatchObject(linked);
    expect(provider.posts.length+provider.sets.length).toBe(0);
  });
it('Autonoma uses one validated status per batch and identical exact balances and history to AI Wallet',async()=>{
  attach();
  provider.balances=[{amount:'0.000001',token:{symbol:'USDC',decimals:6,blockchain:'ARC'}}];
  provider.history=[{walletId:wallet.id,blockchain:'ARC',state:'PENDING'}];
  const card=await status();
  const start=fetch.mock.calls.length;
  const batch=new Map();
  const [first,balance,again]=await Promise.all(['wallet_info','balance','balance'].map(name=>tool(name,batch)));
  expect(first.data).toEqual({address:card.address,walletId:card.walletId,needsProvision:false});
  expect(balance.data.balances).toEqual(card.balances);
  expect(again).toEqual(balance);
  expect(fetch.mock.calls.slice(start).filter(([url])=>url.endsWith('/balances'))).toHaveLength(1);
  expect((await tool('history')).data.transactions).toEqual(provider.history);
  provider.history[0].walletId='other';
  expect(await tool('history')).toEqual({ok:false,error:'wallet_history_unverified'});
});
it('does not send delayed wallet data to the model after logout or after a change of caller',async()=>{
  attach();
  expect((await tool('balance',new Map(),{userId:'different',email})).ok).toBe(false);
  provider.beforeRead=async()=>kv.delete('session:'+sid);
  expect(await tool('balance')).toEqual({ok:false,error:'invalid_session'});
  expect((await tool('wallet_info')).ok).toBe(false);
});
it.each(['timeout','denied','malformed'])('never reports a successful empty balance for a Circle %s',async kind=>{
  attach();
  const original=globalThis.fetch;
  const replacement=vi.fn((url,opts)=>{
    if(!url.endsWith('/balances'))return original(url,opts);
    if(kind==='timeout') throw new DOMException('unavailable','TimeoutError');
    if(kind==='denied')return Response.json({message:'filtered'},{status:401});
    return Response.json({data:{tokenBalances:[{amount:'-2',token:{symbol:'USDC'}}]}});
  });
  globalThis.fetch=replacement;
  try {
    const result=await tool('balance');
    expect(result).toEqual({ok:false,error:{timeout:'circle_unavailable',denied:'circle_credentials_rejected',
      malformed:'wallet_balances_unverified'}[kind]});
    expect(await status()).toMatchObject({ready:false,balances:null,balanceError:result.error});
  } finally {globalThis.fetch=original;}
});
