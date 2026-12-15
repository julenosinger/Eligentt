import {onRequestPost as authorizeEmail} from '../functions/api/agent/exec-otp.js';
import {localCircle} from './circle-provider-fixture.mjs';
import { AuthChallenge } from '../workers/payment-lock-preview/challenge.js';
import { beforeAll, afterAll, afterEach, it, expect, vi } from 'vitest';
import { Miniflare } from 'miniflare';
import { buildSync } from 'esbuild';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ethers } from '../functions/node_modules/ethers/lib.esm/index.js';
import { onRequestGet as status } from '../functions/api/preview/status.js';
import { onRequest } from '../functions/api/_middleware.js';
import { onRequestPost as register } from '../functions/api/auth/register.js';
import { onRequestPost as verify } from '../functions/api/auth/verify.js';
import { onRequestPost as login } from '../functions/api/auth/login.js';
import { onRequestGet as session, onRequestDelete as logout } from '../functions/api/auth/session.js';
import { onRequestPost as create } from '../functions/api/payment-links.js';
import { onRequestPost as invoice } from '../functions/api/invoice.js';
import { onRequestGet as checkout, onRequestPost as confirm, onRequestDelete as cancel } from '../functions/api/payment/[token].js';
import { paymentDecision } from '../functions/lib/payment-coordination.mjs';
import { onRequestGet as circle } from '../functions/api/agent-signer/config.js';
import { generate } from '../functions/api/_ai/orchestrator.js';
import { RELAYER_CONFIG as config } from '../functions/api/shared-config.mjs';

const dir=mkdtempSync(join(tmpdir(),'preview-lock-'));
const script=buildSync({entryPoints:['workers/payment-lock-preview/worker.js'],bundle:true,format:'esm',write:false}).outputFiles[0].text;
const origin='https://isolated.elligentttest.pages.dev';
const hash=i=>'0x'+i.toString(16).padStart(64,'0');
const recipient='0x'+'1'.repeat(40), payer='0x'+'2'.repeat(40);
let runtime, locks, challenges;
async function start(){
  runtime=new Miniflare({modules:true,script,compatibilityDate:'2024-01-01',bindings:{LOCK_ENV:'preview'},
    durableObjectsPersist:dir,durableObjects:{PAYMENT_LOCK:{className:'PaymentLock',useSQLite:true},
      AUTH_CHALLENGE:{className:'AuthChallenge',useSQLite:true}},outboundService:()=>{throw Error('external request')}});
  locks=await runtime.getDurableObjectNamespace('PAYMENT_LOCK');
  challenges=await runtime.getDurableObjectNamespace('AUTH_CHALLENGE');
}
beforeAll(start);
afterAll(async()=>{await runtime.dispose();rmSync(dir,{recursive:true,force:true});});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
function kv(){
  const data=new Map();
  return {data,async get(k){return data.get(k)??null;},async put(k,v){data.set(k,v);},async delete(k){data.delete(k);}};
}
function fixture(){
  const e={GATEWAY_ENV:'preview',ARC_RPC_URL:'http://127.0.0.1:1',AUTH_KV:kv(),PAYMENT_LINKS:kv(),RATE_LIMIT_KV:kv(),
    AUTH_SECRET:'fixture',MAIL_FROM:'test@example.invalid',RESEND_API_KEY:'fixture',AUTH_MODE:'strict',
    PAYMENT_LOCK:locks,AUTH_CHALLENGE:challenges};
  for(const id of ['a','b']){
    const email=id+'@example.invalid',walletAddress=id==='a'?recipient:payer;
    e.AUTH_KV.data.set('user:'+email,JSON.stringify({id,email,wallet:{address:walletAddress}}));
    e.AUTH_KV.data.set('session:'+id.repeat(64),JSON.stringify({email,walletAddress,userId:id,createdAt:Date.now()}));
  }
  return e;
}
function call(env,handler,path,data,cookie='',method=data?'POST':'GET'){
  const request=new Request(origin+'/api/'+path,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},
    body:JSON.stringify(data)});
  const context={env,request,params:{token:path.split('/')[1]}};
  return onRequest({...context,next:()=>handler(context)});
}
const owner='elligente_sid='+'a'.repeat(64), stranger='elligente_sid='+'b'.repeat(64);
const settle=(i,change={})=>paymentDecision(fixture(),{action:'settle',token:'pl_'+i,identity:hash(i),
  chainId:5042,tx:hash(i),fee:hash(10000+i),payer,...change});
it('probes a real Preview DO and rejects a binding that merely exists',async()=>{
  const env=fixture();
  expect(await (await call(env,status,'preview/status')).json()).toMatchObject({paymentLock:true,authChallenge:true,registration:true});
  env.PAYMENT_LOCK={};
  expect((await (await call(env,status,'preview/status')).json()).paymentLock).toBe(false);
  await expect(paymentDecision({...env,GATEWAY_ENV:'production'},{action:'health'})).rejects.toThrow();
});
it('atomically records one obligation even with simultaneous conflicting hashes',async()=>{
  const rows=await Promise.all([settle(1),settle(1,{tx:hash(20),fee:hash(21)})]);
  expect(rows.filter(r=>r.ok)).toHaveLength(1);
  expect(rows.filter(r=>r.conflict)).toHaveLength(1);
});
it('prevents reuse of either leg across obligations, including reversed roles',async()=>{
  expect((await settle(2)).replay).toBe(false);
  for(const change of [{tx:hash(2)},{fee:hash(10002)},{tx:hash(10002)},{fee:hash(2)}])
    expect((await settle(3,change)).conflict).toBe(true);
  expect((await settle(3)).ok).toBe(true);
});
it('only one receipt wins across competing public tokens',async()=>{
  const rows=await Promise.all([4,5,6,7].map(i=>settle(i,{tx:hash(99)})));
  expect(rows.filter(r=>r.ok)).toHaveLength(1);
  expect(rows.filter(r=>r.conflict)).toHaveLength(3);
});
it('permanently preserves the same decision after workerd restart',async()=>{
  const row=await settle(8);
  await runtime.dispose(); await start();
  expect(await settle(8)).toMatchObject({replay:true,record:row.record});
  expect((await settle(8,{payer:recipient})).conflict).toBe(true);
  expect((await settle(8,{identity:hash(199)})).conflict).toBe(true);
});
it('rejects expired commitments and conflicting fee identities',async()=>{
  expect((await settle(9,{expiresAt:Date.now()-1})).conflict).toBe(true);
  await expect(settle(9,{fee:hash(9)})).rejects.toThrow();
});
const payment={type:'fixed',amount:'10.000001',chainId:5042,token:'USDC',recipient};
async function link(e){
  const r=await call(e,create,'payment-links',payment,owner);
  expect(r.status).toBe(201);
  return (await r.json()).link;
}
function rpc(i,bad=false){
  vi.spyOn(ethers.JsonRpcProvider.prototype,'getNetwork').mockResolvedValue({chainId:5042n});
  vi.spyOn(ethers.JsonRpcProvider.prototype,'getTransactionReceipt').mockImplementation(async h=>{
    const fee=h===hash(i+1);
    const to=fee?config.TREASURY_VAULT:recipient;
    return {hash:h,status:1,logs:[{address:config.CHAIN_REGISTRY[5042].tokens.USDC.address,
      topics:[ethers.id('Transfer(address,address,uint256)'),ethers.zeroPadValue(payer,32),ethers.zeroPadValue(to.toLowerCase(),32)],
      data:ethers.toBeHex(fee?200000n:bad?10000000n:10000001n)}]};
  });
  return {txHash:hash(i),feeTxHash:hash(i+1),paidBy:payer};
}
it('preserves charge creation, exact fee and public read with no coordinator',async()=>{
  const e=fixture();delete e.PAYMENT_LOCK;
  const l=await link(e),path='payment/'+l.id;
  expect((await (await call(e,checkout,path)).json()).link).toMatchObject({status:'Active',confirmationReady:false,feeAmount:0.2});
  expect((await call(e,confirm,path,{txHash:hash(333)})).status).toBe(503);
  expect([...e.PAYMENT_LINKS.data.keys()].some(k=>k.startsWith('txused:'))).toBe(false);
  expect(await e.AUTH_KV.get(l.id)).toBeNull();
});
it('only the owner can cancel an invoice and a cancelled record survives refresh',async()=>{
  const e=fixture(),id='inv_case123',path='payment/'+id;
  const r=await call(e,invoice,'invoice',{...payment,id},owner);
  expect(r.status).toBe(201);
  expect((await call(e,cancel,path,undefined,stranger,'DELETE')).status).toBe(403);
  expect((await call(e,cancel,path,undefined,owner,'DELETE')).status).toBe(200);
  const row=(await (await call(e,checkout,path)).json()).link;
  expect(row.status).toBe('Disabled');expect(row).not.toHaveProperty('ownerEmail');
  expect((await call(e,confirm,path,{txHash:hash(30)})).status).toBe(403);
});
it('simultaneous confirmation returns one durable recognition, recovery and exact fee',async()=>{
  const e=fixture(),l=await link(e),path='payment/'+l.id,body=rpc(400);
  const other=await link(e),before=await e.PAYMENT_LINKS.get(other.id);
  const rows=await Promise.all([1,2].map(()=>call(e,confirm,path,body)));
  expect(rows.map(r=>r.status)).toEqual([200,200]);
  const {link:paid}=await rows[0].json();
  expect(paid).toMatchObject({payments:1,paidTx:body.txHash,paidBy:payer,status:'Paid',verification:{feeVerified:true}});
  expect((await rows[1].json()).link).toEqual(paid);
  expect((await call(e,confirm,path,{...body,feeTxHash:hash(402)})).status).toBe(409);
  expect(await e.PAYMENT_LINKS.get(other.id)).toBe(before);
});
it('recovers after the durable decision even if the KV projection failed',async()=>{
  const e=fixture(),l=await link(e),path='payment/'+l.id,body=rpc(500);
  vi.spyOn(e.PAYMENT_LINKS,'put').mockRejectedValueOnce(Error('offline'));
  expect((await call(e,confirm,path,body)).status).toBe(503);
  const paid=(await (await call(e,checkout,path)).json()).link;
  expect(paid.paidTx).toBe(body.txHash);
  expect((await (await call(e,confirm,path,body)).json()).link.paidAt).toBe(paid.paidAt);
  expect(JSON.parse(await e.PAYMENT_LINKS.get(l.id)).payments).toBe(1);
});
it('rejects even a one atomic unit shortfall and preserves the active record',async()=>{
  const e=fixture(),l=await link(e);
  expect((await call(e,confirm,'payment/'+l.id,rpc(600,true))).status).toBe(422);
  expect(JSON.parse(await e.PAYMENT_LINKS.get(l.id)).status).toBe('Active');
});

async function deliver(e,email){
  let code;
  const transport=vi.fn(async(url,init)=>{
    if (url!=='https://api.resend.com/emails') throw Error('unexpected transport');
    code=JSON.parse(init.body).text.match(/\b\d{6}\b/)[0];
    return Response.json({id:'accepted-fixture'});
  });
  vi.stubGlobal('fetch',transport);
  const r=await call(e,register,'auth/register',{email});
  expect(r.status).toBe(200);
  expect(transport).toHaveBeenCalledTimes(1);
  expect((await r.text()).includes(code)).toBe(false);
  expect(JSON.parse(await e.AUTH_KV.get('verify:'+email))).not.toHaveProperty('code');
  return code;
}
it.each([429,500,200])('rejects unaccepted delivery (%i), rate limits, then accepts a controlled retry',async statusCode=>{
  const e=fixture(),email='failure'+statusCode+'@example.invalid';
  // A local challenge with a controllable clock. The concurrent tests above
  // and below run the actual workerd storage transaction implementation.
  const storage=kv();
  storage.transaction=fn=>fn(storage);
  storage.setAlarm=vi.fn();
  const worker=new AuthChallenge({storage},{LOCK_ENV:'preview'});
  e.AUTH_CHALLENGE={idFromName:x=>x,get:()=>({fetch:(url,options)=>worker.fetch(new Request(url,options))})};
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({},{status:statusCode})));
  expect((await call(e,register,'auth/register',{email})).status).toBe(503);
  expect(await e.AUTH_KV.get('verify:'+email)).toBeNull();
  expect((await call(e,register,'auth/register',{email})).status).toBe(429);
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);
  await e.AUTH_KV.delete('ratelimit:register:'+email);
  await deliver(e,email);
});
it('enforces five invalid attempts and rejects the original code afterwards',async()=>{
  const e=fixture(),email='attempts@example.invalid',code=await deliver(e,email);
  const fail=()=>call(e,verify,'auth/verify',{email,code:'000000'});
  const rows=await Promise.all(Array.from({length:5},fail));
  expect(rows.every(r=>r.status===401)).toBe(true);
  expect((await call(e,verify,'auth/verify',{email,code})).status).toBe(429);
});
it('rejects expired codes even while a KV record exists',async()=>{
  const e=fixture(),email='expired@example.invalid',code=await deliver(e,email);
  const k='verify:'+email;
  await e.AUTH_KV.put(k,JSON.stringify({...JSON.parse(await e.AUTH_KV.get(k)),expiresAt:Date.now()-1}));
  expect((await call(e,verify,'auth/verify',{email,code})).status).toBe(401);
  expect(await e.AUTH_KV.get('user:'+email)).toBeNull();
});
it('serializes concurrent OTP consumption and rejects stale KV replay',async()=>{
  const e=fixture(),email='once@example.invalid',code=await deliver(e,email);
  const k='verify:'+email,stale=await e.AUTH_KV.get(k);
  const attempt=()=>call(e,verify,'auth/verify',{email,code});
  const rows=await Promise.all([attempt(),attempt()]);
  expect(rows.map(r=>r.status).sort()).toEqual([200,401]);
  await e.AUTH_KV.put(k,stale);
  expect((await attempt()).status).toBe(401);
  expect([...e.AUTH_KV.data.keys()].filter(k=>k.startsWith('session:'))).toHaveLength(3);
});
it('initial password belongs to the new verified session, can only be set once and does not replay an OTP',async()=>{
  const e=fixture(),email='setup@example.invalid',password='in-memory-fixture';
  const code=await deliver(e,email);
  const r=await call(e,verify,'auth/verify',{email,code});
  const header=r.headers.get('set-cookie');
  expect(header).toMatch(/HttpOnly; Secure; SameSite=Lax; Path=\//);
  expect(header).not.toContain('Domain');
  const cookie=header.split(';')[0];
  expect((await r.json()).profile.wallet.address).toBeNull();
  const setup=c=>call(e,verify,'auth/verify',{email,password,setupPassword:true},c);
  expect((await setup(stranger)).status).toBe(403);
  expect((await setup(cookie)).status).toBe(200);
  expect((await setup(cookie)).status).toBe(403);
  expect((await call(e,login,'auth/login',{email,password})).status).toBe(200);
  expect((await call(e,session,'auth/session',undefined,cookie)).status).toBe(200);
  expect((await call(e,logout,'auth/session',undefined,cookie,'DELETE')).status).toBe(200);
  expect((await call(e,session,'auth/session',undefined,cookie)).status).toBe(401);
  expect((await call(e,session,'auth/session',undefined,owner)).status).toBe(200);
});
it('blocks changed wallets and expired sessions before billing or chat',async()=>{
  const e=fixture(),k='session:'+'a'.repeat(64),s=JSON.parse(await e.AUTH_KV.get(k));
  for (const change of [{walletAddress:payer},{expiresAt:Date.now()-10},{createdAt:Date.now()-86400000}]) {
    await e.AUTH_KV.put(k,JSON.stringify({...s,...change}));
    for(const path of ['autonoma2/chat','payment-links','agent-signer/authorize']){
      const r=await call(e,()=>{throw Error('unexpected handler');},path,{},owner);
      expect(r.status).toBe(401);
    }
  }
});
it('never calls AI without a provider and rejects malformed provider success',async()=>{
  const fetch=vi.fn(async()=>Response.json({choices:[]}));
  vi.stubGlobal('fetch',fetch);
  const opts={messages:[{role:'user',content:'Balance?'}]};
  expect(await generate({},opts)).toMatchObject({ok:false,code:'no_provider'});
  expect(fetch).not.toHaveBeenCalled();
  expect(await generate({DEEPSEEK_API_KEY:'fixture'},opts)).toMatchObject({ok:false,code:'malformed_response'});
  fetch.mockResolvedValueOnce(Response.json({choices:[{message:{content:'Fixture response'}}]}));
  expect(await generate({DEEPSEEK_API_KEY:'fixture'},opts)).toMatchObject({ok:true,result:{message:'Fixture response'}});
});
it('reports missing Circle and WalletConnect independently of Gateway and session KV',async()=>{
  const env={...fixture(),GATEWAY_OP_LOCK:{}};
  expect(await (await call(env,circle,'agent-signer/config')).json()).toMatchObject({available:false,reason:'circle_not_configured'});
  const flags=await (await call(env,status,'preview/status')).json();
  expect(flags).toMatchObject({walletConnectProjectId:null,circleManagedConfigured:false,gatewayBinding:true,sessions:true});
  const source=readFileSync('index.html','utf8'),start=source.indexOf('async function connectWalletConnect()');
  const ethereum={request:vi.fn()},window={ethereum,location:new URL(origin)},toast=vi.fn();
  const connect=runInNewContext(source.slice(start,source.indexOf('// Legacy alias',start))+';connectWalletConnect',
    {window,toast,document:{getElementById:()=>null},WC_PROJECT_ID:'',AbortSignal,fetch:async()=>Response.json(flags)});
  await connect();
  expect(toast).toHaveBeenCalledWith('WalletConnect project ID is not configured','error');
  expect(window.ethereum).toBe(ethereum);expect(ethereum.request).not.toHaveBeenCalled();
});
it('checks coordination and the Treasury before a new checkout, retaining pending receipt recovery',async()=>{
  const html=readFileSync('public/pay.html','utf8');
  const link={id:'pl_fixture',chainId:5042,recipient};
  const fetch=vi.fn();
  const check=runInNewContext(html.slice(html.indexOf('  async function checkPreviewPayment'),html.indexOf('  function payNow'))+';checkPreviewPayment',
    {location:new URL(origin),token:link.id,link,fetch,AbortSignal,ARC_CHAIN_ID:5042,TREASURY_VAULT:config.TREASURY_VAULT});
  fetch.mockResolvedValueOnce(Response.json({ok:true,link:{...link,status:'Active',confirmationReady:false}}));
  await expect(check(5042,1n)).rejects.toThrow('Checkout verification');
  fetch.mockResolvedValueOnce(Response.json({ok:true,link:{...link,status:'Active',confirmationReady:true}}))
    .mockResolvedValueOnce(Response.json({status:'NO_CONTRACT_CODE'}));
  await expect(check(5042,1n)).rejects.toThrow('Treasury verification');
  expect(html).toContain('pending ? Promise.resolve() : checkPreviewPayment');
});
it.each(['link','invoice'])('routes a Capital Hub %s to its authenticated endpoint with exact units',async type=>{
  const env=fixture(),source=readFileSync('index.html','utf8'),start=source.indexOf('window.CapitalHubCharge = {');
  const window={};
  const fetch=vi.fn(async(url,init)=>{
    const path=type==='link'?'payment-links':'invoice';
    expect(url).toBe('/api/'+path);
    return call(env,type==='link'?create:invoice,path,JSON.parse(init.body),owner);
  });
  runInNewContext(source.slice(start,source.indexOf('\n};',start)+3),{window,crypto,fetch});
  const options={type,amount:'9007199254.740993',recipient,chain:'Arc Mainnet'};
  const first=window.CapitalHubCharge.create(options);
  expect(await window.CapitalHubCharge.create(options)).toMatchObject({ok:false,error:'already_creating'});
  const result=await first;
  expect(result.ok).toBe(true);
  expect(result.url).toBe('/pay/'+result.id);
  expect(result.charge.status).toBe('Active');
  expect(result.charge.amount).toBe(options.amount);
  expect(result.charge.feeBps).toBe(200);
  expect(result.charge.feeReceiver).toBe(config.TREASURY_VAULT);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('preserves all 600000 v2 iterations when the hosted WebCrypto limit differs from local workerd',async()=>{
  const {hashPassword}=await import('../functions/lib/password-kdf.mjs');
  const {pbkdf2Sync}=await import('node:crypto');
  const input='local-ação-🚀',salt='f9a0738d0995ac44';
  const expected=pbkdf2Sync(input,salt,600000,32,'sha256').toString('hex');
  expect(await hashPassword(input,salt,600000)).toEqual(expected);
  vi.spyOn(crypto.subtle,'deriveBits').mockRejectedValue(new DOMException('Iteration limit','NotSupportedError'));
  expect(await hashPassword(input,salt,600000)).toEqual(expected);
  await expect(hashPassword(input,salt,100000)).rejects.toMatchObject({name:'NotSupportedError'});
});
it('never treats unrelated cryptographic failures as a successful verification',async()=>{
  const {hashPassword}=await import('../functions/lib/password-kdf.mjs');
  vi.spyOn(crypto.subtle,'deriveBits').mockRejectedValue(new Error('runtime error'));
  await expect(hashPassword('fixture','test',600000)).rejects.toThrow('runtime error');
});

it('uses private SQLite worker CPU for hosted v2 without changing password bytes',async()=>{
  const {hashPassword}=await import('../functions/lib/password-kdf.mjs');
  const {pbkdf2Sync}=await import('node:crypto');
  const input='local-ação-🚀',salt='f9a0738d0995ac44';
  const expected=pbkdf2Sync(input,salt,600000,32,'sha256').toString('hex');
  vi.spyOn(crypto.subtle,'deriveBits').mockRejectedValue(new DOMException('Hosted limit','NotSupportedError'));
  expect(await hashPassword(input,salt,600000,fixture())).toEqual(expected);
});
it('rejects missing, failed, wrongly scoped and malformed derivation responses on Preview',async()=>{
  const {hashPassword}=await import('../functions/lib/password-kdf.mjs');
  vi.spyOn(crypto.subtle,'deriveBits').mockRejectedValue(new DOMException('Hosted limit','NotSupportedError'));
  const env={GATEWAY_ENV:'preview'};
  const derive=()=>hashPassword('fixture','test',600000,env);
  await expect(derive()).rejects.toThrow('unavailable');
  for(const response of [new Response(null,{status:503}),Response.json({environment:'production',hash:'a'.repeat(64)}),Response.json({environment:'preview',hash:'abc'})]){
    env.AUTH_CHALLENGE={newUniqueId:()=>1,get:()=>({fetch:async()=>response})};
    await expect(derive()).rejects.toThrow(/derivation/);
  }
});

// Use the actual persistent PaymentLock SQLite class. Keep the obligation fixed
// and race distinct, valid-shaped receipts. A replay is not a new transition.
it.each([10,50,100])('accepts exactly one durable transition among %i concurrent claims',async count=>{
  const id=20000+count;
  const payload=i=>({tx:hash(id*1000+i),fee:hash(id*1000+count+i)});
  const results=await Promise.all(Array.from({length:count},(_,i)=>settle(id,payload(i))));
  expect(results.filter(r=>r.ok&&!r.replay)).toHaveLength(1);
  expect(results.filter(r=>r.conflict)).toHaveLength(count-1);
  const winner=results.findIndex(r=>r.ok);
  const original=results[winner].record;
  expect(await settle(id,payload(winner))).toMatchObject({replay:true,record:original});
  expect((await settle(id+1000,payload(winner))).conflict).toBe(true);
  expect((await settle(id+2000,{fee:payload(winner).fee})).conflict).toBe(true);
});

it('recovers an existing account only with a fresh accepted code and preserves its wallet and identity',async()=>{
  const env=fixture(),email='recovery@example.invalid',key='user:'+email;
  const user={id:'recovery-test',email,wallet:{address:null,type:'none'},auth:{verified:true},
    passwordSalt:'isolated-salt',stats:{payments:7}};
  await env.AUTH_KV.put(key,JSON.stringify(user));
  const code=await deliver(env,email);
  const password='recovered-in-memory';
  const reset=value=>call(env,verify,'auth/verify',{email,code:value,password});
  expect((await reset(code==='000000'?'111111':'000000')).status).toBe(401);
  expect(JSON.parse(await env.AUTH_KV.get(key))).toEqual(user);
  expect((await reset(code)).status).toBe(200);
  expect((await reset(code)).status).not.toBe(200);
  const saved=JSON.parse(await env.AUTH_KV.get(key));
  expect(saved).toMatchObject({id:user.id,wallet:user.wallet,stats:user.stats});
  expect(saved.passwordHash).toMatch(/^v2:[a-f0-9]{64}$/);
  expect((await call(env,login,'auth/login',{email,password})).status).toBe(200);
});

it('provisions once after a verified registration and reuses the same association on password login',async()=>{
  const e=fixture(),email='new-wallet@example.invalid',password='isolated-password';
  const code=await deliver(e,email), circle=await localCircle(e);
  const finish=()=>call(e,verify,'auth/verify',{email,code,password});
  const attempts=await Promise.all([finish(),finish()]);
  expect(attempts.map(r=>r.status).sort()).toEqual([200,401]);
  const first=attempts.find(r=>r.ok),cookie=first.headers.get('Set-Cookie').split(';')[0];
  const created=await first.json();
  expect(created.provisioning).toBe('requested');
  expect(circle.posts).toHaveLength(1);
  expect(circle.posts[0].metadata).toEqual([{refId:created.profile.id,name:created.profile.id}]);
  const reloaded=await (await call(e,session,'auth/session',undefined,cookie)).json();
  expect(reloaded.profile.circleWallet).toEqual({id:'wallet-0',address:circle.wallets[0].address});
  expect((await call(e,logout,'auth/session',undefined,cookie,'DELETE')).status).toBe(200);
  const signedIn=await (await call(e,login,'auth/login',{email,password})).json();
  expect(signedIn.profile.circleWallet).toEqual(reloaded.profile.circleWallet);
  expect(circle.posts).toHaveLength(1);
});

it('resumes the verified signup intent on first login when Circle was unavailable at signup',async()=>{
  const e=fixture(),email='resume@example.invalid',password='resume-password';
  const code=await deliver(e,email);
  const created=await (await call(e,verify,'auth/verify',{email,code,password})).json();
  expect(created.provisioning).toBe('not_configured');
  expect(created.profile.circleWallet).toBeNull();
  const circle=await localCircle(e);
  const signIn=()=>call(e,login,'auth/login',{email,password});
  expect((await signIn()).ok).toBe(true);
  expect((await (await signIn()).json()).profile.circleWallet).toMatchObject({id:'wallet-0'});
  expect(circle.posts).toHaveLength(1);
  expect(circle.posts[0].metadata[0].refId).toBe(created.profile.id);
});

it('personal capabilities require neither global wallet nor a shared wallet set and expose no secret',async()=>{
  const e=fixture();
  await localCircle(e);
  const r=await call(e,status,'preview/status');
  const body=await r.json();
  expect(body).toMatchObject({circleManagedConfigured:false,circlePersonal:{
    configured:true,provisioningConfigured:true,signerConfigured:true}});
  for (const k of ['CIRCLE_API_KEY','CIRCLE_ENTITY_SECRET','AGENT_SIGNER_PROOF_SECRET'])
    expect(JSON.stringify(body)).not.toContain(e[k]);
});

it.each(['MAIL_FROM','RESEND_API_KEY'])('fails registration only for missing %s and keeps existing sessions active',async k=>{
  const e=fixture();
  delete e[k];
  expect((await call(e,register,'auth/register',{email:'mail@example.invalid'})).status).toBe(503);
  expect((await call(e,session,'auth/session',undefined,owner)).status).toBe(200);
  const caps=await (await call(e,status,'preview/status')).json();
  expect(caps).toMatchObject({registration:false,sessions:true,billingStorage:true,paymentLock:true});
});

it('Preview middleware restores a validated cookie despite a stale bearer and keeps mixed writes forbidden',async()=>{
  const env=fixture();
  const headers={Cookie:owner,Authorization:'Bearer '+'b'.repeat(64)};
  const request=new Request(origin+'/api/auth/session',{headers});
  const restored=await onRequest({env,request,next:()=>session({env,request})});
  expect(await restored.json()).toMatchObject({ok:true,bearerMatched:false,profile:{id:'a'}});
  for(const path of ['payment-links','agent-signer/authorize','autonoma2/chat']){
    const next=vi.fn();
    const r=await onRequest({env,request:new Request(origin+'/api/'+path,{headers,method:'POST'}),next});
    expect(r.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
  }
  env.AUTH_KV.get=async()=>{throw Error('internal identity details');};
  const r=await onRequest({env,request,next:vi.fn()});
  expect(r.status).toBe(503);
  expect(await r.json()).toEqual({ok:false,error:'identity_storage_unavailable'});
});

const probe = 'preview/status?check=providers';
it('checks all five server bindings without disclosing them or using a platform wallet',async()=>{
  const e=fixture();
  const provider=await localCircle(e);
  e.RESEND_API_KEY='isolated-mail-binding';
  e.MAIL_FROM='Elligentt <noreply@elligentt.xyz>';
  const circleFetch=fetch;
  const transport=vi.fn(async(url,opts)=>{
    if (url==='https://api.resend.com/domains') {
      expect(opts.headers.Authorization).toBe('Bearer '+e.RESEND_API_KEY);
      return Response.json({data:[{name:'unrelated.invalid',status:'verified',id:'filtered'},
        {name:'elligentt.xyz',status:'verified'}]});
    }
    return circleFetch(url,opts);
  });
  vi.stubGlobal('fetch',transport);
  expect(await (await call(e,status,'preview/status')).json()).not.toHaveProperty('providers');
  expect(transport).not.toHaveBeenCalled();
  for(let n=0;n<2;n++) {
    const result=await (await call(e,status,probe)).json();
    expect(result).toMatchObject({senderMatches:true,mailConfigured:true,registration:true,circleManagedConfigured:false,
      circlePersonal:{configured:true,entityConfigured:true,proofConfigured:true,signerConfigured:true,provisioningConfigured:true},
      providers:{circleRead:'available',resendDomain:'verified'}});
    for(const value of [e.RESEND_API_KEY,e.MAIL_FROM,e.CIRCLE_API_KEY,e.CIRCLE_ENTITY_SECRET,e.AGENT_SIGNER_PROOF_SECRET,
      'unrelated.invalid','filtered','publicKey']) expect(JSON.stringify(result)).not.toContain(value);
  }
  expect(transport).toHaveBeenCalledTimes(2);
  for(const [,opts] of transport.mock.calls) {
    expect(opts.method || 'GET').toBe('GET');
    expect(opts.redirect).toBe('manual');
    expect(opts.signal).toBeDefined();
    expect(opts.body).toBeUndefined();
  }
  expect(provider.posts.length+provider.sets.length+provider.lookups.length).toBe(0);
});
it.each([
  [401,'denied',401,'restricted_api_key','read_restricted'],
  [403,'denied',403,'restricted_api_key','denied'],
  [429,'unavailable',429,'rate_limit_exceeded','unavailable'],
  [200,'invalid_response',200,null,'unconfirmed'],
  [null,'unavailable',null,null,'unavailable'],
])('separates provider errors, restricted read scopes and timeouts %#',async(cs,cr,rs,name,mr)=>{
  const e={...fixture(),CIRCLE_API_KEY:'private-fixture'};
  vi.stubGlobal('fetch',vi.fn(async url=>{
    if (!cs) throw new DOMException('filtered','TimeoutError');
    return url.includes('circle.com') ?
      Response.json({data:{publicKey:'filtered'}},{status:cs}) :
      Response.json({name,data:[{name:'unrelated.invalid',status:'verified'}]},{status:rs});
  }));
  const r=await (await call(e,status,probe)).json();
  expect(r.providers).toEqual({circleRead:cr,resendDomain:mr});
  expect(JSON.stringify(r)).not.toMatch(/filtered|private-fixture|unrelated\.invalid/);
});
it('never invokes the Preview connectivity check on production or a mismatched host',async()=>{
  vi.stubGlobal('fetch',vi.fn());
  for (const [host,mode] of [[origin,'production'],['https://elligentttest.pages.dev','preview'],
    ['https://unrelated.invalid','preview']]) {
    const result=await status({env:{...fixture(),GATEWAY_ENV:mode},request:new Request(host+'/api/'+probe)});
    expect(result.status).toBe(404);
  }
  expect(fetch).not.toHaveBeenCalled();
});
it.each(['missing','changed'])('does not create a wallet when the challenged account is %s',async which=>{
  const e=fixture(),email=which+'-profile@example.invalid',key='user:'+email;
  await e.AUTH_KV.put(key,JSON.stringify({id:'initial',email,auth:{verified:true},wallet:{address:null}}));
  const code=await deliver(e,email);
  const provider=await localCircle(e);
  if(which==='missing') await e.AUTH_KV.delete(key);
  else await e.AUTH_KV.put(key,JSON.stringify({id:'new-owner',email,auth:{verified:true},wallet:{address:null}}));
  const before=await e.AUTH_KV.get(key);
  const result=await call(e,verify,'auth/verify',{email,code});
  expect(result.status).toBe(409);
  expect(result.headers.has('set-cookie')).toBe(false);
  expect(await e.AUTH_KV.get(key)).toBe(before);
  expect(provider.posts.length+provider.sets.length).toBe(0);
});
it('lost profile after a verified Preview signup cannot mint a new user ID for a second wallet',async()=>{
  const e=fixture(),email='orphan@example.invalid';
  const code=await deliver(e,email);
  expect((await call(e,verify,'auth/verify',{email,code})).status).toBe(200);
  const key=[...e.AUTH_KV.data.keys()].find(k=>k.startsWith('circle_account:'));
  expect(key).not.toContain(email);
  expect(await e.AUTH_KV.get(key)).toMatch(/^[0-9a-f]{64}$/);
  const fresh=fixture();
  await fresh.AUTH_KV.put(key,await e.AUTH_KV.get(key));
  // Independent challenge clock after a subsequent registration request.
  const storage=kv();
  storage.transaction=fn=>fn(storage);
  storage.setAlarm=vi.fn();
  const worker=new AuthChallenge({storage},{LOCK_ENV:'preview'});
  fresh.AUTH_CHALLENGE={idFromName:x=>x,get:()=>({fetch:(url,opts)=>worker.fetch(new Request(url,opts))})};
  const next=await deliver(fresh,email);
  const provider=await localCircle(fresh);
  expect((await call(fresh,verify,'auth/verify',{email,code:next})).status).toBe(409);
  expect(await fresh.AUTH_KV.get('user:'+email)).toBeNull();
  expect(provider.posts.length+provider.sets.length).toBe(0);
});
it('retains provisioning completed during first password derivation',async()=>{
  const env=fixture(),email='dual-write@example.invalid',key='user:'+email;
  const code=await deliver(env,email);
  const verified=await call(env,verify,'auth/verify',{email,code});
  const cookie=verified.headers.get('set-cookie').split(';')[0];
  const get=env.AUTH_KV.get;
  const saved={circleWalletId:'new-link',circleWalletAddress:recipient,circleNeedsProvision:false};
  let reads=0;
  env.AUTH_KV.get=async k=>{
    const before=await get(k);
    if(k===key && ++reads===1) await env.AUTH_KV.put(key,JSON.stringify({...JSON.parse(before),...saved}));
    return before;
  };
  const res=await call(env,verify,'auth/verify',{email,setupPassword:true,password:'local-only-password'},cookie);
  expect(res.status).toBe(200);
  expect(JSON.parse(await get(key))).toMatchObject({...saved,passwordHash:expect.any(String)});
});

function financialMail(intentId) {
  const e=fixture();
  const profile={id:'a',email:'a@example.invalid',wallet:{address:recipient},auth:{verified:true},
    circleWalletId:'personal',circleWalletAddress:payer};
  e.AUTH_KV.data.set('user:'+profile.email,JSON.stringify(profile));
  e.MAIL_FROM='Elligentt <noreply@elligentt.xyz>';
  const key='execotp:a:'+intentId;
  const post=(data,cookie=owner)=>call(e,authorizeEmail,'agent/exec-otp',{intentId,...data},cookie);
  const request=(details={})=>post({action:'request',operation:'transfer',amount:'0.000001',asset:'USDC',...details});
  const submit=(code,cookie)=>post({action:'verify',code},cookie);
  const messages=[];
  const transport=vi.fn(async(url,opts)=>{
    const data=JSON.parse(opts.body);
    messages.push({url,opts,data,code:data.text.match(/\bis (\d{6})\./)[1]});
    return Response.json({id:'fixture-receipt'});
  });
  vi.stubGlobal('fetch',transport);
  return {e,key,profile,post,request,submit,messages,transport};
}

it.each([400,401,403,429,500,200,'timeout','invalid','conflict'])('no financial OTP or success after unaccepted Resend response %s',async state=>{
  const f=financialMail('declined-'+state);
  f.transport.mockImplementation(async()=>{
    if(state==='timeout') throw new DOMException('private-value','TimeoutError');
    if(state==='invalid') return new Response('private-value');
    if(state==='conflict') return Response.json({error:'private-value',id:'untrusted'});
    return Response.json({message:'private-value'},{status:state});
  });
  const res=await f.request();
  expect(res.status).toBe(503);
  const body=await res.json();
  expect(body).toEqual({error:'Authorization email unavailable',correlationId:expect.any(String)});
  expect(await f.e.AUTH_KV.get(f.key)).toBeNull();
  expect(f.transport).toHaveBeenCalledTimes(1);
});
it.each([['MAIL_FROM',''],['RESEND_API_KEY',''],['MAIL_FROM','Sender <mail@example.invalid>\r\nBcc: hidden@example.invalid'],
  ['MAIL_FROM','broken'],['MAIL_FROM','a@example.invalid,b@example.invalid']])('rejects invalid configuration for both OTP flows %#',async(k,v)=>{
  const f=financialMail('bad-sender');
  f.e[k]=v;
  expect((await f.request()).status).toBe(503);
  expect((await call(f.e,register,'auth/register',{email:'rejected@example.invalid'})).status).toBe(503);
  expect((await (await call(f.e,status,'preview/status')).json()).mailConfigured).toBe(false);
  expect(f.transport).not.toHaveBeenCalled();
  expect(await f.e.AUTH_KV.get(f.key)).toBeNull();
});
it.each([{operation:'<img>'},{amount:'1\r\nSubject: hidden'},{destination:'bad:field'}])('rejects unsafe authorization fields %#',async payload=>{
  const f=financialMail('untrusted');
  expect((await f.request(payload)).status).toBe(400);
  expect(f.transport).not.toHaveBeenCalled();
});
it('requires an actual receipt and consumes one accepted financial OTP across concurrent submissions and stale KV',async()=>{
  const f=financialMail('one-time');
  const res=await f.request(), raw=await f.e.AUTH_KV.get(f.key);
  expect(res.status).toBe(200);
  const {url,opts,data,code}=f.messages[0];
  expect(url).toBe('https://api.resend.com/emails');
  expect(opts).toMatchObject({method:'POST',redirect:'manual',signal:expect.anything()});
  expect(data).toMatchObject({from:f.e.MAIL_FROM,to:[f.profile.email]});
  expect(data.text).toContain('0.000001 USDC');
  expect(data.html).toContain(code);
  const accepted=await res.json();
  expect(accepted).toMatchObject({ok:true,sent:true,expiresIn:300});
  expect(accepted).not.toHaveProperty('code');
  expect(JSON.parse(raw)).not.toHaveProperty('code');
  expect(JSON.parse(raw).hash).toMatch(/^[a-f0-9]{64}$/);
  const results=await Promise.all([f.submit(code),f.submit(code),f.submit(code)]);
  const claims=await Promise.all(results.map(r=>r.json()));
  expect(claims.filter(v=>v.execToken)).toHaveLength(1);
  expect(claims.find(v=>v.ok)).toMatchObject({amount:'0.000001',circleWalletId:f.profile.circleWalletId});
  await f.e.AUTH_KV.put(f.key,raw);
  expect((await f.submit(code)).status).toBe(401);
});
it('prevents an OTP from authorizing another session or a changed personal wallet',async()=>{
  const f=financialMail('switched');
  await f.request();
  const code=f.messages[0].code;
  const other='d'.repeat(64);
  await f.e.AUTH_KV.put('session:'+other,await f.e.AUTH_KV.get('session:'+'a'.repeat(64)));
  expect((await f.submit(code,'elligente_sid='+other)).status).toBe(401);
  await f.e.AUTH_KV.put('user:'+f.profile.email,JSON.stringify({...f.profile,circleWalletId:'other'}));
  expect((await f.submit(code)).status).toBe(401);
});
it('invalidates a previous code on resend and preserves the three-per-five-minute limit across windows',async()=>{
  const f=financialMail('resend');
  expect((await f.request()).ok).toBe(true);
  const kv=f.e.AUTH_KV, old=await kv.get(f.key);
  expect((await f.request()).ok).toBe(true);
  await kv.put(f.key,old);
  expect((await f.submit(f.messages[0].code)).ok).toBe(false);
  expect((await f.request()).ok).toBe(true);
  expect((await f.request()).status).toBe(429);
  const key='execotp:rl:a:resend';
  await kv.put(key,JSON.stringify({firstAt:Date.now()-300001,count:3}));
  expect((await f.request()).ok).toBe(true);
  expect(JSON.parse(await kv.get(key)).count).toBe(1);
});
it('enforces absolute OTP expiry after incorrect input even if KV still returns the code',async()=>{
  const f=financialMail('expiry');
  await f.request();
  const code=f.messages[0].code;
  const kv=f.e.AUTH_KV;
  const row=JSON.parse(await kv.get(f.key));
  await kv.put(f.key,JSON.stringify({...row,createdAt:Date.now()-275000}));
  expect((await f.submit(code[0]==='1'?'2'+code.slice(1):'1'+code.slice(1))).status).toBe(401);
  const saved=JSON.parse(await kv.get(f.key));
  expect(saved.attempts).toBe(1);
  await kv.put(f.key,JSON.stringify({...saved,createdAt:Date.now()-300000}));
  expect((await f.submit(code)).status).toBe(401);
});
it('fails closed on coordination loss without sending an authorization',async()=>{
  const f=financialMail('coordination');
  delete f.e.AUTH_CHALLENGE;
  expect((await f.request()).status).toBe(503);
  expect(f.transport).not.toHaveBeenCalled();
});

it.each(['link','reset','replace'])('keeps newer profile data during password login (%s)',async variant=>{
  const e=fixture(),email='login-'+variant+'@example.invalid',password='in-memory-fixture';
  const code=await deliver(e,email);
  expect((await call(e,verify,'auth/verify',{email,code,password})).status).toBe(200);
  const key='user:'+email, before=JSON.parse(await e.AUTH_KV.get(key));
  const patch={link:{circleWalletId:'new-verified',circleWalletAddress:recipient,circleNeedsProvision:false},
    reset:{passwordHash:'v2:changed'},replace:{id:'replacement'}}[variant];
  const get=e.AUTH_KV.get;
  let updates=0;
  e.AUTH_KV.get=async k=>{
    const raw=await get(k);
    if(k===key && !updates++) await e.AUTH_KV.put(key,JSON.stringify({...before,...patch}));
    return raw;
  };
  const res=await call(e,login,'auth/login',{email,password});
  expect(JSON.parse(await get(key))).toMatchObject(patch);
  if (variant==='link') {
    expect(res.status).toBe(200);
    expect((await res.json()).profile.circleWallet).toEqual({id:patch.circleWalletId,address:recipient});
  } else {
    expect(res.status).toBe(401);
    expect(res.headers.has('set-cookie')).toBe(false);
  }
});
