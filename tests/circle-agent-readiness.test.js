import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {onRequest as agent} from '../functions/api/agent/[[path]].js';
import {onRequest as index} from '../functions/api/agent/index.js';
import {onRequest as provision} from '../functions/api/agent/provision.js';
import {onRequestGet as signer} from '../functions/api/agent-signer/config.js';
import {onRequestGet as restore} from '../functions/api/auth/session.js';
import {createUserWallet} from '../functions/api/agent-signer/_circle.js';

vi.mock('../functions/api/agent-signer/_circle.js',async original=>({
  ...await original(),createUserWallet:vi.fn()
}));

const token = 'a'.repeat(48), other = 'b'.repeat(48);
const address = '0x'+'42'.repeat(20), external = '0x'+'23'.repeat(20);
const walletId = 'personal-1', userId = 'user1', email='test@example.invalid';
const wallet = {id:walletId,address,refId:userId,blockchain:'ARC',state:'LIVE'};
const account = {id:userId,email,wallet:{address:external},auth:{verified:true}};
const linked = {...account,circleWalletId:walletId,circleWalletAddress:address};
const receipt = {status:'done',userId,walletId,address};
const session = {userId,email,createdAt:Date.now(),walletAddress:external};
const balances = [{amount:'0.00000001',token:{symbol:'cirBTC',blockchain:'ARC'}}];
const cookie = {Cookie:'elligente_sid='+token};
function fixture(user=linked,opts={}) {
  const rows = new Map();
  const save = (k,v)=>rows.set(k,JSON.stringify(v));
  save('user:'+email,user);
  save('session:'+token,{...session,...opts});
  const kv = {get:vi.fn(async k=>rows.get(k)??null),put:vi.fn(async (k,v)=>rows.set(k,v))};
  const env = {AUTH_KV:kv,CIRCLE_API_KEY:'fake-key',CIRCLE_ENTITY_SECRET:'fe'.repeat(32),
    AGENT_SIGNER_PROOF_SECRET:'fixture-only-not-a-key',CIRCLE_WALLET_ID:'platform',CIRCLE_WALLET_ADDRESS:'0x'+'ab'.repeat(20)};
  const call=(fn=agent,path='agent/status',headers=cookie,method='GET')=>fn({env,
    request:new Request('https://example.invalid/api/'+path,{headers,method})});
  const post=(suffix='')=>call(provision,'agent/provision'+suffix,cookie,'POST');
  return {env,kv,post,call,save,user:()=>JSON.parse(rows.get('user:'+email))};
}

function provider(w=wallet,b=balances,transactions=[{walletId,state:'PENDING'}]) {
  return vi.fn(async (url,options)=>{
    expect(options.method || 'GET').toBe('GET');
    expect(options.redirect).toBe('manual');
    const {pathname,searchParams} = new URL(url);
    if (pathname==='/v1/w3s/wallets' && searchParams.get('refId')===userId)
      return Response.json({data:{wallets:[]}});
    if (pathname==='/v1/w3s/wallets/'+walletId) return Response.json({data:{wallet:w}});
    if (pathname==='/v1/w3s/wallets/'+walletId+'/balances') return Response.json({data:{tokenBalances:b}});
    if (pathname==='/v1/w3s/transactions' && searchParams.get('walletIds')===walletId)
      return Response.json({data:{transactions}});
    throw Error('Unexpected provider request');
  });
}
beforeEach(()=>{
  vi.stubGlobal('fetch',provider());
  createUserWallet.mockReset();
});
afterEach(()=>vi.unstubAllGlobals());

describe('Circle account, cookie and session',()=>{
  it.each([agent,index])('a guest never receives a wallet or create permission (%#)',async fn=>{
    const r=await fixture().call(fn,'agent/status',{});
    expect(r.status).toBe(401);
    const body=await r.json();
    expect(body).toMatchObject({ok:false,error:'invalid_session'});
    expect(body).not.toHaveProperty('needsProvision');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('restores the current HttpOnly cookie but rejects mixed credentials for agent operations',async()=>{
    const {call}=fixture();
    const h={...cookie,Authorization:'Bearer '+other};
    expect((await call(agent,'agent/status',h)).status).toBe(401);
    const restored=await call(restore,'auth/session',h);
    expect(restored.headers.get('Set-Cookie')).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const data=await restored.json();
    expect(data).toMatchObject({bearerMatched:false,profile:{id:userId,circleWallet:{id:walletId,address}}});
    expect(JSON.stringify(data)).not.toContain(token);
  });
  it('accepts the same-tab bearer when the cookie is absent and sets a secure cookie',async()=>{
    const {call}=fixture();
    const h={Authorization:'Bearer '+token};
    const restored=await call(restore,'auth/session',h);
    expect((await restored.json()).bearerMatched).toBe(true);
    expect(restored.headers.get('Set-Cookie')).toContain('HttpOnly; Secure; SameSite=Lax');
    expect((await (await call(agent,'agent/status',h)).json()).walletAddress).toBe(address);
  });
  it.each([{expiresAt:1},{createdAt:Date.now()-86400001},{userId:'another'},{walletAddress:address},
    {circleWalletAddress:external},{circleWalletId:'other'}])('invalid session %# does not resolve or provision',async patch=>{
    const f=fixture(linked,patch);
    expect((await f.call()).status).toBe(401);
    expect((await f.post()).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it('distinguishes AUTH_KV outage from expiry and never selects a platform wallet',async()=>{
    const f=fixture();f.kv.get.mockRejectedValue(Error('offline'));
    expect((await f.call()).status).toBe(503);
    expect((await f.call(restore,'auth/session')).status).toBe(503);
    expect((await f.post()).status).toBe(503);
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it.each(['CIRCLE_WALLET_ID','CIRCLE_WALLET_ADDRESS'])('rejects a platform collision on %s',async k=>{
    const f=fixture();f.env[k]=k.endsWith('ID')?walletId:address;
    expect((await f.call()).status).toBe(409);
    expect((await f.call(signer,'agent-signer/config')).status).toBe(409);
    expect((await f.post()).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('Circle association and recovery',()=>{
  it('only an authenticated unlinked user sees creation, never auto-provisions, then reuses the record',async()=>{
    const f=fixture(account);
    expect(await (await f.call()).json()).toMatchObject({ok:true,ready:false,needsProvision:true,provisioningConfigured:true});
    expect(createUserWallet).not.toHaveBeenCalled();
    createUserWallet.mockResolvedValue({walletId,address,refId:userId,blockchain:'ARC'});
    expect(await (await f.post()).json()).toMatchObject({ok:true,alreadyProvisioned:false,address});
    expect(await (await f.post()).json()).toMatchObject({ok:true,alreadyProvisioned:true,address});
    expect(createUserWallet).toHaveBeenCalledTimes(1);
    expect(f.user()).toEqual(linked);
  });
  it('does not convert a repair request into creation if the receipt disappeared',async()=>{
    const f=fixture(account);
    expect((await f.post('?mode=restore')).status).toBe(409);
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it('recovers from durable evidence read-only, signer agrees and explicit repair persists only once',async()=>{
    const f=fixture(account);f.save('provision_state:'+userId,receipt);
    expect(await (await f.call()).json()).toMatchObject({ready:true,walletAddress:address,associationRecovered:true});
    expect(await (await f.call(signer,'agent-signer/config')).json()).toMatchObject({available:true,address,walletId});
    expect(f.kv.put).not.toHaveBeenCalled();
    for(let i=0;i<2;i++)expect(await (await f.post('?mode=restore')).json()).toMatchObject({alreadyProvisioned:true,walletId,address});
    expect(f.kv.put).toHaveBeenCalledTimes(1);
    expect(f.user()).toEqual(linked);
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it('does not replace a wallet completed by a concurrent request',async()=>{
    const f=fixture(account);
    f.save('provision_state:'+userId,receipt);
    f.kv.get.mockResolvedValueOnce(JSON.stringify(session)).mockResolvedValueOnce(JSON.stringify(account)).mockResolvedValueOnce(null);
    expect(await (await f.post()).json()).toMatchObject({alreadyProvisioned:true,walletId,address});
    expect(f.user()).toEqual(linked);
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it('uses a session hint only with independent matching provider owner',async()=>{
    const f=fixture(account,{circleWalletId:walletId,circleWalletAddress:address});
    vi.stubGlobal('fetch',provider({...wallet,refId:undefined}));
    expect((await f.post()).status).toBe(409);
    expect(f.user()).toEqual(account);
    vi.stubGlobal('fetch',provider());
    expect((await f.post()).status).toBe(200);
    expect(f.user()).toEqual(linked);
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it('recovers a partial ID only with a matching Circle refId, never the connected EVM address',async()=>{
    const f=fixture({...account,circleWalletId:walletId});
    expect(await (await f.call()).json()).toMatchObject({walletAddress:address,associationRecovered:true});
    expect(f.kv.put).not.toHaveBeenCalled();
  });
  it.each([{status:'done'},{...receipt,userId:'other'},{status:'provisioning',startedAt:Date.now()},{status:'bad'}])('rejects incomplete or conflicting receipt %#',async row=>{
    const f=fixture(account);f.save('provision_state:'+userId,row);
    expect((await f.post()).status).toBe(409);
    expect(f.kv.put).not.toHaveBeenCalled();
    expect(createUserWallet).not.toHaveBeenCalled();
  });
  it.each([401,404,503])('Circle HTTP %i cannot erase the registered wallet or cause replacement',async status=>{
    const f=fixture();
    fetch.mockImplementation(async()=>Response.json({message:'provider detail'},{status}));
    const r=await f.call();
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain('provider detail');
    expect(await (await f.post()).json()).toMatchObject({ok:true,alreadyProvisioned:true,walletId,address});
    expect(f.user()).toEqual(linked);
    expect(createUserWallet).not.toHaveBeenCalled();
  });
});


describe('Circle operational state and wallet-scoped reads',()=>{
  it('returns the same verified wallet on both status routes, balance and signer, with exact amounts',async()=>{
    const f=fixture();
    for (const [fn,path] of [[index,'agent'],[agent,'agent/status'],[agent,'agent/balance']]) {
      const response=await f.call(fn,path);
      expect(response.headers.get('cache-control')).toContain('no-store');
      const data=await response.json();
      expect(data).toMatchObject({ok:true,userId,isPerUser:true,ready:true,chainId:5042,walletId,walletAddress:address,balances});
      for (const secret of [token,email,f.env.CIRCLE_API_KEY,f.env.CIRCLE_ENTITY_SECRET,external])
        expect(JSON.stringify(data)).not.toContain(secret);
    }
    expect(await (await f.call(signer,'agent-signer/config')).json()).toMatchObject({available:true,address,walletId});
  });
  it.each([{id:'other'},{refId:'not-my-account'},{address:external},{blockchain:'ARC-TESTNET'}])('rejects contradictory remote evidence %# for reads and signing',async patch=>{
    const f=fixture();vi.stubGlobal('fetch',provider({...wallet,...patch}));
    expect((await f.call()).status).toBe(409);
    expect((await f.call(signer,'agent-signer/config')).status).toBe(409);
    expect((await f.call(agent,'agent/transactions')).status).toBe(409);
    expect(f.user()).toEqual(linked);
  });
  it('keeps unavailable balances distinct from a verified empty list and an exact zero',async()=>{
    const f=fixture();
    for(const bad of [null,[{token:{symbol:'USDC'},amount:'-1'}],[{token:{symbol:'EURC',blockchain:'ETH'},amount:'2'}]]){
      vi.stubGlobal('fetch',provider(wallet,bad));
      expect(await (await f.call()).json()).toMatchObject({ready:false,walletAddress:address,balances:null});
      expect((await f.call(agent,'agent/balance')).status).toBe(502);
    }
    for (const good of [[],[{token:{symbol:'USDC'},amount:'0'}]]) {
      vi.stubGlobal('fetch',provider(wallet,good));
      expect(await (await f.call()).json()).toMatchObject({ready:true,balances:good});
    }
  });
  it.each(['CIRCLE_API_KEY','CIRCLE_ENTITY_SECRET','AGENT_SIGNER_PROOF_SECRET','AGENT_SIGNER_PAUSED','FROZEN'])('never signals readiness for %s outage or pause',async k=>{
    const f=fixture();
    if(k==='FROZEN')vi.stubGlobal('fetch',provider({...wallet,state:'FROZEN'}));
    else if(k==='AGENT_SIGNER_PAUSED')f.env[k]='true';
    else delete f.env[k];
    const s=await (await f.call()).json();
    if(k==='CIRCLE_API_KEY') expect(s).toMatchObject({ok:false,error:'circle_not_configured'});
    else expect(s).toMatchObject({ready:false,balances,walletAddress:address});
    expect((await (await f.call(signer,'agent-signer/config')).json()).available).toBe(false);
    expect(f.kv.put).not.toHaveBeenCalled();
  });
  it('keeps pending history pending and rejects missing, cross-network or cross-wallet attribution',async()=>{
    const f=fixture();
    expect(await (await f.call(agent,'agent/transactions?walletIds=other')).json()).toMatchObject({transactions:[{walletId,state:'PENDING'}]});
    for(const t of [{walletId:'other'},{walletId,blockchain:'ETH'},{}]){
      vi.stubGlobal('fetch',provider(wallet,balances,[t]));
      expect((await f.call(agent,'agent/transactions')).status).toBe(502);
    }
  });
});

function browser() {
  const storage=()=>{const values=new Map();return {setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k)??null,removeItem:k=>values.delete(k)};};
  const sessionStorage=storage(),localStorage=storage();
  const tab=()=>{
    const window={addEventListener:vi.fn(),dispatchEvent:vi.fn()};
    const auth=runInNewContext(readFileSync('shared/auth.js','utf8')+';AuthManager',{window,localStorage,sessionStorage,fetch,Event,AbortSignal});
    return auth;
  };
  return {tab,sessionStorage,localStorage};
}
describe('browser authentication and cache restoration',()=>{
  it('restores with only a validated HttpOnly cookie and no legacy bearer',async()=>{
    const f=browser();
    f.localStorage.setItem('elligente_auth_profile',JSON.stringify(account));
    const auth=f.tab();
    expect(auth.isAuthenticated()).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ok:true,profile:account,bearerMatched:false}));
    expect(await Promise.all([auth.validateSession(),auth.validateSession()])).toEqual([true,true]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].credentials).toBe('same-origin');
    expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.getSessionToken()).toBeNull();
  });
  it('sends only the owned same-tab bearer and removes a stale one after server confirmation',async()=>{
    const f=browser();
    f.localStorage.setItem('elligente_auth_profile',JSON.stringify(account));
    f.sessionStorage.setItem('elligente_session_owner',userId);
    f.sessionStorage.setItem('elligente_st',other);
    const auth=f.tab();
    fetch.mockResolvedValueOnce(Response.json({ok:true,profile:account,bearerMatched:false}));
    expect(await auth.validateSession()).toBe(true);
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer '+other);
    expect(f.sessionStorage.getItem('elligente_st')).toBeNull();
    expect(auth.getSessionToken()).toBeNull();
  });
  it('cannot silently adopt a different account via discovery after logout',async()=>{
    const f=browser(),auth=f.tab();
    fetch.mockResolvedValueOnce(Response.json({ok:true,profile:account,bearerMatched:false}));
    expect(await auth.restoreAgentSession(userId)).toBe(true);
    expect(await auth.restoreAgentSession('other')).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ok:true}));
    await auth.logout();
    expect(await auth.restoreAgentSession(userId)).toBe(false);
    expect(auth.isAuthenticated()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('offers sign-in on 401 and does not display the backend error or provision from EVM',async()=>{
    const window={AuthManager:{getProfile:()=>null,canRestoreSession:()=>false},walletAddress:external};
    const document={readyState:'loading',addEventListener:vi.fn(),querySelectorAll:()=>[]};
    runInNewContext(readFileSync('shared/circleAgentWallet.js','utf8'),{window,fetch,document});
    fetch.mockResolvedValueOnce(Response.json({ok:false,error:'invalid_session'},{status:401}));
    const html=await window.CircleAgent.statusHTML();
    expect(html).toContain('data-circle="signin"');
    expect(html).not.toMatch(/invalid_session|Create My Wallet|Online/);
    expect(window.CircleAgent.peekAddress()).toBeNull();
    expect((await window.CircleAgent.provision()).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
