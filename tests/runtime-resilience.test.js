import {it,expect,vi,afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {generate,stream} from '../functions/api/_ai/orchestrator.js';

const source=readFileSync('shared/auth.js','utf8');
function storage() {
  const m=new Map();
  return {setItem:(k,v)=>m.set(k,v),getItem:k=>m.get(k)??null,removeItem:k=>m.delete(k)};
}
function fixture(){
  const localStorage=storage(),sessionStorage=storage();
  const fetch=vi.fn();
  const tab=()=>{
    const window={addEventListener:vi.fn()};
    const auth=runInNewContext(source+';AuthManager',{window,localStorage,sessionStorage,fetch,Event,AbortSignal});
    return {auth,window};
  };
  return {tab,fetch,localStorage,sessionStorage};
}
const account=id=>Response.json({ok:true,profile:{id,wallet:{address:null}},sessionToken:id.repeat(64)});
async function entered(f){
  f.fetch.mockResolvedValueOnce(account('a'));
  const {auth}=f.tab();
  await auth.loginWithPassword('a@example.invalid','local');
  return auth;
}
afterEach(()=>vi.unstubAllGlobals());

it('restores only after server validation on a same-tab reload, without a localStorage bearer',async()=>{
  const f=fixture();await entered(f);
  const {auth}=f.tab();
  expect(f.localStorage.getItem('elligente_session')).toBeNull();
  expect(auth.isAuthenticated()).toBe(false);
  f.fetch.mockResolvedValueOnce(Response.json({ok:true,profile:{id:'a'}}));
  expect(await auth.validateSession()).toBe(true);
  expect(auth.getProfile().id).toBe('a');
  expect(f.fetch.mock.calls.at(-1)[0]).toBe('/api/auth/session');
});
it('a delayed validation cannot bring a signed-out session back',async()=>{
  const f=fixture(),auth=await entered(f);
  let release;
  f.fetch.mockImplementationOnce(()=>new Promise(r=>{release=r})).mockResolvedValueOnce(Response.json({ok:true}));
  const pending=auth.validateSession();
  await auth.logout();release(account('a'));
  expect(await pending).toBe(false);
  expect(auth.isAuthenticated()).toBe(false);
  expect(auth.getSessionToken()).toBeNull();
});
it('does not adopt a different identity from a shared browser cookie',async()=>{
  const f=fixture(),auth=await entered(f);
  f.fetch.mockResolvedValueOnce(account('b'));
  expect(await auth.validateSession()).toBe(false);
  expect(auth.isAuthenticated()).toBe(false);
  expect(auth.getSessionToken()).toBeNull();
});
it('an expired session clears the cached token and profile',async()=>{
  const f=fixture(),auth=await entered(f);
  f.fetch.mockResolvedValueOnce(Response.json({error:'expired'},{status:401}));
  expect(await auth.validateSession()).toBe(false);
  expect(auth.getSessionToken()).toBeNull();
  expect(auth.getProfile()).toBeNull();
});
it('cross-tab invalidation revokes local authority without erasing the other profile',async()=>{
  const f=fixture();const {auth,window}=f.tab();
  f.fetch.mockResolvedValueOnce(account('a'));
  await auth.loginWithPassword('a@example.invalid','local');
  const key='elligente_auth_profile',newValue=JSON.stringify({id:'b'});
  f.localStorage.setItem(key,newValue);
  const change=window.addEventListener.mock.calls.find(([n])=>n==='storage')?.[1];
  expect(typeof change).toBe('function');
  change({key,newValue,storageArea:f.localStorage});
  expect(auth.isAuthenticated()).toBe(false);
  expect(auth.getSessionToken()).toBeNull();
  expect(f.localStorage.getItem(key)).toBe(newValue);
});
it('a temporary server failure is not an authenticated result and permits later recovery',async()=>{
  const f=fixture();await entered(f);
  const {auth}=f.tab();
  f.fetch.mockResolvedValueOnce(Response.json({error:'down'},{status:503})).mockResolvedValueOnce(account('a'));
  expect(await auth.validateSession()).toBe(false);
  expect(auth.isAuthenticated()).toBe(false);
  expect(await auth.validateSession()).toBe(true);
  expect(f.fetch.mock.calls.every(([,o])=>o.signal instanceof AbortSignal)).toBe(true);
});
it('failed remote logout is disclosed and still clears local credentials',async()=>{
  const f=fixture(),auth=await entered(f);
  f.fetch.mockResolvedValueOnce(Response.json({error:'offline'},{status:503}));
  await expect(auth.logout()).rejects.toThrow();
  expect(auth.getSessionToken()).toBeNull();
  expect(auth.isAuthenticated()).toBe(false);
});

const env={DEEPSEEK_API_KEY:'isolated-fixture'};
const opts={messages:[{role:'user',content:'test'}],timeoutMs:20};
function stalled({signal}){
  return new Response(new ReadableStream({start(ctrl){
    signal.addEventListener('abort',()=>ctrl.error(signal.reason),{once:true});
  }}),{headers:{'Content-Type':'text/event-stream'}});
}
it('times out an AI response that stalls after headers and accepts the next independent request',async()=>{
  const fn=vi.fn(async(_,init)=>stalled(init));
  vi.stubGlobal('fetch',fn);
  const timeout=await Promise.race([generate(env,opts),new Promise(r=>setTimeout(()=>r({code:'hung'}),400))]);
  expect(timeout.code).toBe('timeout');
  expect(fn).toHaveBeenCalledTimes(1);
  fn.mockResolvedValueOnce(Response.json({choices:[{message:{content:'fixture'}}]}));
  expect((await generate(env,opts)).ok).toBe(true);
});
it('aborts an idle SSE body without inventing a completed AI answer',async()=>{
  const fn=vi.fn(async(_,init)=>stalled(init));
  vi.stubGlobal('fetch',fn);
  const result=await stream(env,opts);
  expect(result.ok).toBe(true);
  await expect(Promise.race([result.response.text(),new Promise(r=>setTimeout(()=>r('hung'),400))])).rejects.toMatchObject({name:'AbortError'});
  expect(fn).toHaveBeenCalledTimes(1);
});


const html=readFileSync('index.html','utf8');
const scope=html.slice(html.indexOf('let _refreshBalancePending'),html.indexOf('// ── disconnectWallet'));
const bridge=html.slice(html.indexOf('async function refreshBridgeBalances()'),html.indexOf('// ── Chain verification'));
const addr=n=>'0x'+String(n).repeat(40);
const chain=id=>({chainId:id,rpc:'https://test.invalid/'+id,tokens:{USDC:{address:addr(3),decimals:6}}});
function balances(){
  const nodes={};
  const ctx={provider:null,walletAddress:addr(1),activeChainId:5042,CHAINS:[chain(5042),chain(1)],
    bridgeFromToken:'USDC',bridgeToToken:'USDC',bridgeFromIdx:0,bridgeToIdx:1,
    _log(){},_warn(){},getActiveChain:()=>chain(ctx.activeChainId),fromUsdc:n=>String(n/1000000n),
    document:{getElementById:id=>nodes[id]??={textContent:'',style:{}}},
    updateSwapBalancesDisplay(){},UnifiedBalanceEngine:{reconcile(){}}};
  runInNewContext(scope+'\n'+bridge,ctx);
  const jobs=[];
  ctx._balanceOfWithFallback=vi.fn(()=>new Promise((resolve,reject)=>jobs.push({resolve,reject})));
  return {ctx,jobs,nodes};
}
it.each(['wallet','chain'])('does not discard the new %s refresh or publish the old balance',async kind=>{
  const {ctx,jobs,nodes}=balances();
  const first=ctx.refreshBalance();
  if(kind==='wallet')ctx.walletAddress=addr(2);else ctx.activeChainId=1;
  const next=ctx.refreshBalance();
  expect(jobs).toHaveLength(2);
  jobs[1].resolve(40000000n);await next;
  jobs[0].resolve(100000000n);await first;
  expect(nodes['sb-bal'].textContent).toBe('40');
  expect(nodes['ms-fp-bal'].textContent).toBe('40 USDC');
});
it('keeps an RPC failure unknown and permits a later confirmed zero',async()=>{
  const {ctx,jobs,nodes}=balances();
  let task=ctx.refreshBalance();jobs[0].resolve(12000000n);await task;
  task=ctx.refreshBalance();jobs[1].reject(Error('offline'));await task;
  expect(nodes['sender-bal'].textContent).not.toContain('12');
  expect(nodes['ms-fp-bal'].textContent).toBe('—');
  task=ctx.refreshBalance();jobs[2].resolve(0n);await task;
  expect(nodes['sb-bal'].textContent).toBe('0');
});
it('a delayed Bridge response cannot overwrite the new wallet or direction',async()=>{
  const {ctx,jobs,nodes}=balances();
  const first=ctx.refreshBridgeBalances();
  ctx.walletAddress=addr(2);ctx.bridgeFromIdx=1;ctx.bridgeToIdx=0;
  const second=ctx.refreshBridgeBalances();
  jobs[2].resolve(5000000n);jobs[3].resolve(6000000n);await second;
  jobs[0].resolve(10000000n);jobs[1].reject(Error('offline'));await first;
  expect(nodes['bridge-from-bal'].textContent).toBe('5.0000');
  expect(nodes['bridge-to-bal'].textContent).toBe('6.0000');
});

it('does not promote a cached legacy profile before the server has checked the session',async()=>{
  const f=fixture();
  f.localStorage.setItem('elligente_session',JSON.stringify({ts:Date.now()}));
  f.localStorage.setItem('elligente_auth_profile',JSON.stringify({id:'a'}));
  const {auth}=f.tab();
  expect(auth.canRestoreSession()).toBe(true);
  expect(auth.isAuthenticated()).toBe(false);
  expect(auth.getRemoteSigner()).toBeNull();
  f.fetch.mockResolvedValueOnce(Response.json({error:'expired'},{status:401}));
  expect(await auth.validateSession()).toBe(false);
  expect(auth.canRestoreSession()).toBe(false);
});
it('coalesces overlapping logouts and cannot restore a delayed login',async()=>{
  const f=fixture(),{auth}=f.tab();
  let release;
  f.fetch.mockImplementationOnce(()=>new Promise(r=>{release=r})).mockResolvedValueOnce(Response.json({ok:true}));
  const login=auth.loginWithPassword('a@example.invalid','local');
  await Promise.all([auth.logout(),auth.logout()]);
  release(account('a'));
  await expect(login).rejects.toThrow('Sign-in changed');
  expect(f.fetch).toHaveBeenCalledTimes(2);
  expect(auth.isAuthenticated()).toBe(false);
});
