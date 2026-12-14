import { it, expect, afterEach, vi } from 'vitest';
import { pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { onRequest } from '../functions/api/_middleware.js';
import { onRequestGet as capabilities } from '../functions/api/preview/status.js';
import { onRequestPost as login } from '../functions/api/auth/login.js';
import { onRequestGet as session,onRequestDelete as logout } from '../functions/api/auth/session.js';
import { onRequestPost as create } from '../functions/api/payment-links.js';
import { onRequestPost as invoice } from '../functions/api/invoice.js';
import { onRequestGet as checkout } from '../functions/api/payment/[token].js';
import { onRequestPost as polygon } from '../functions/api/rpc/polygon.js';
import { RELAYER_CONFIG } from '../functions/api/shared-config.mjs';

const origin = 'https://abcdef01.elligentttest.pages.dev';
const email = 'fixture@example.invalid', recipient = '0x'+'1'.repeat(40);
const sid = 'x'.repeat(48), headers = {Cookie:'elligente_sid='+sid};
const payment = {recipient,amount:'5',chainId:5042,token:'USDC',type:'fixed'};
const env = {GATEWAY_ENV:'preview'};
function fixture(){
  const kv = () => {
    const map = new Map();
    return {get:async k=>map.get(k)??null,put:async(k,v)=>map.set(k,v),delete:async k=>map.delete(k),map};
  };
  const auth = kv();
  auth.map.set('user:'+email,JSON.stringify({email,id:'a',wallet:{address:recipient},auth:{}}));
  auth.map.set('session:'+sid,JSON.stringify({email,userId:'a',walletAddress:recipient,createdAt:Date.now()}));
  return {...env,AUTH_KV:auth,PAYMENT_LINKS:kv(),RATE_LIMIT_KV:kv()};
}
function call(env,path,handler,data,h=headers,params={},method=data?'POST':'GET'){
  const request = new Request(origin+'/api/'+path,{method,headers:{Origin:origin,...h},body:JSON.stringify(data)});
  const context = {env,request,params};
  return onRequest({...context,next:()=>handler(context)});
}
afterEach(()=>vi.unstubAllGlobals());
it.each(['auth/session','invoice','payment-links','payment/pl_123456','autonoma2/chat'])('missing storage fails explicitly for %s',async path=>{
  const r = await call(env,path,()=>{throw Error('handler unexpectedly ran')});
  expect(r.status).toBe(503);
  expect(r.headers.get('content-type')).toContain('application/json');
  expect((await r.json()).ok).toBe(false);
});
it('does not permit cross-site cookies or unexpected storage',async()=>{
  const e = fixture();
  expect((await call(e,'auth/session',session,undefined,{...headers,Origin:'https://elligentt.com'})).status).toBe(403);
  expect((await call({...e,PREVIEW_UNBOUND_KV:'AUTH_KV'},'auth/session',session)).status).toBe(503);
  expect((await call({...e,GATEWAY_ENV:'production'},'auth/session',session)).status).toBe(503);
});
it('creates, restores and invalidates only the requested Preview session',async()=>{
  const e=fixture(),k='user:'+email,auth=e.AUTH_KV;
  const password='fixture-only';
  await auth.put(k,JSON.stringify({...JSON.parse(await auth.get(k)),passwordSalt:'test',
    passwordHash:'v2:'+pbkdf2Sync(password,'test',600000,32,'sha256').toString('hex')}));
  expect((await call(e,'auth/login',login,{email,password:'invalid'},{})).status).toBe(401);
  const r=await call(e,'auth/login',login,{email,password},{});
  expect(r.status).toBe(200);
  expect(r.headers.get('access-control-allow-origin')).toBe(origin);
  const cookie = r.headers.get('set-cookie');
  expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Lax/);
  const h = {Cookie:cookie.split(';')[0]};
  const restored = await call(e,'auth/session',session,undefined,h);
  expect(restored.headers.get('set-cookie')).toContain('Max-Age=');
  expect(JSON.stringify(await restored.json())).toContain(recipient);
  expect((await call(e,'auth/session',logout,undefined,h,{},'DELETE')).status).toBe(200);
  expect((await call(e,'auth/session',session,undefined,h)).status).toBe(401);
  expect((await call(e,'auth/session',session)).status).toBe(200);
});
it.each([{createdAt:1},{userId:'b'},{walletAddress:'0x'+'2'.repeat(40)}])('rejects stale identity %j',async change=>{
  const e=fixture(),k='session:'+sid;
  await e.AUTH_KV.put(k,JSON.stringify({...JSON.parse(await e.AUTH_KV.get(k)),...change}));
  expect((await call(e,'payment-links',create,payment)).status).toBe(401);
  expect(e.PAYMENT_LINKS.map.size).toBe(0);
});
it('stores one immutable link on retry and preserves exact atomic values on checkout',async()=>{
  const e=fixture(),h={...headers,'Idempotency-Key':'fixture-01'};
  const data={...payment,amount:'9007199254.740993'};
  const first=await call(e,'payment-links',create,data,h);
  expect(first.status).toBe(201);
  const {link}=await first.json();
  expect(link.amount).toBe(data.amount);
  expect(link.feeAmount).toBe(180143985.094819);
  expect((await (await call(e,'payment-links',create,data,h)).json()).link.id).toBe(link.id);
  expect((await call(e,'payment-links',create,payment,h)).status).toBe(409);
  expect(e.PAYMENT_LINKS.map.size).toBe(1);
  const stored=await e.PAYMENT_LINKS.get(link.id);
  const read=await call(e,'payment/'+link.id,checkout,undefined,{}, {token:link.id});
  const row=(await read.json()).link;
  expect(row.amount).toBe(data.amount);
  expect(row.tokenAddress).toBe(RELAYER_CONFIG.CHAIN_REGISTRY[5042].tokens.USDC.address);
  expect(await e.PAYMENT_LINKS.get(link.id)).toBe(stored);
  for(const key of ['userId','ownerWallet','requestDigest','ownerEmail','createdBy']) expect(row).not.toHaveProperty(key);
});
it.each([{chainId:7},{amount:'0.0000001'},{amount:'1x'},{token:'UNKNOWN'},{chainId:137,chain:'Arc Mainnet'}])('rejects invalid payment %j',async change=>{
  expect((await call(fixture(),'payment-links',create,{...payment,...change})).status).toBe(400);
});
it('round trips cirBTC minimum and invoice pre-tax fees and rejects conflicting IDs', async()=>{
  const e=fixture();
  const tiny=await call(e,'payment-links',create,{...payment,token:'cirBTC',amount:'0.00000001'});
  expect((await tiny.json()).link).toMatchObject({tokenDecimals:8,amount:'0.00000001'});
  const p={...payment,id:'inv_example',amount:'110',subtotal:'100',taxPct:'10',feeAmount:0};
  expect((await (await call(e,'invoice',invoice,p)).json()).link).toMatchObject({feeAmount:2,totalAmount:112});
  expect((await (await call(e,'invoice',invoice,p)).json()).existed).toBe(true);
  expect((await call(e,'invoice',invoice,{...p,amount:'100'})).status).toBe(409);
  const read=await call(e,'payment/'+p.id,checkout,undefined,{}, {token:p.id});
  expect((await read.json()).link).toMatchObject({feeAmount:2,totalAmount:112});
});
it('only publishes public configuration and independent Gateway capability',async()=>{
  const e={...env,GATEWAY_OP_LOCK:{},WC_PROJECT_ID:'1'.repeat(32),AUTH_SECRET:'private-value'};
  const res=await call(e,'preview/status',capabilities);
  const data=await res.json();
  expect(data).toMatchObject({sessions:false,chatConfigured:false,walletConnectProjectId:e.WC_PROJECT_ID,gatewayBinding:true,treasuryCoordinator:false});
  expect(JSON.stringify(data)).not.toContain(e.AUTH_SECRET);
  expect(capabilities({env:e,request:new Request('https://elligentt.com')} ).status).toBe(404);
});
it('coalesces Polygon reads, skips 401, rejects wrong network, and recovers',async()=>{
  let mode='401';
  const mock=vi.fn(async(url,opts)=>{
    const req=JSON.parse(opts.body);
    if(mode==='401' && url.includes('publicnode')) return new Response('',{status:401});
    return Response.json({id:req.id,jsonrpc:'2.0',result:req.method==='eth_chainId'?(mode==='wrong'?'0x1':'0x89'):'0x1f'});
  });
  vi.stubGlobal('fetch',mock);
  const rpc=()=>call(env,'rpc/polygon',polygon,{jsonrpc:'2.0',id:1,method:'eth_blockNumber',params:[]});
  const a=await Promise.all([rpc(),rpc()]);
  expect(await Promise.all(a.map(async r=>(await r.json()).result))).toEqual(['0x1f','0x1f']);
  expect(mock).toHaveBeenCalledTimes(3);
  mode='wrong';
  expect((await rpc()).status).toBe(502);
  mode='ok';
  expect((await (await rpc()).json()).result).toBe('0x1f');
});
it('keeps optional analytics off deployment aliases and checkout',()=>{
  const html=readFileSync('index.html','utf8');
  const script=html.slice(html.indexOf('// The copied site beacon'),html.indexOf('</script>',html.indexOf('// The copied site beacon')));
  expect(script).toContain('appendChild(beacon)');
  for (const location of [new URL(origin),new URL('https://elligentt.com/pay/pl_fixture')])
    expect(()=>runInNewContext(script,{location})).not.toThrow();
});
it('checkout verifies the exact payment hash and id even after a retry',()=>{
  const html=readFileSync('public/pay.html','utf8');
  const verify=runInNewContext(html.slice(html.indexOf('  function receiptMatches'),html.indexOf('  async function verifyCheckoutReceipt'))+';receiptMatches',{token:'inv_fixture'});
  const link={id:'inv_fixture',status:'Paid',paidTx:'0xabc'};
  expect(verify({ok:true,link},'0xabc')).toBe(true);
  for(const diff of [{id:'other'},{paidTx:'0xdef'},{status:'Active'}]) expect(verify({ok:true,link:{...link,...diff}},'0xabc')).toBe(false);
  expect(verify({ok:false,link},'0xabc')).toBe(false);
});
it('cannot promote a burn, a revert, wrong recipient or wrong amount to a CCTP payment',async()=>{
  const {ethers}=await import('ethers');
  const html=readFileSync('index.html','utf8');
  const start=html.indexOf('function billingMintConfirmed');
  const confirmed=runInNewContext(html.slice(start,html.indexOf('\n}',start)+2)+';billingMintConfirmed',{ethers});
  const token=RELAYER_CONFIG.CHAIN_REGISTRY[5042].tokens.USDC.address;
  const hash='0x'+'b'.repeat(64);
  const receipt={status:1,hash,logs:[{address:token,topics:[ethers.id('Transfer(address,address,uint256)'),ethers.ZeroHash,ethers.zeroPadValue(recipient,32)],data:'0x01'}]};
  expect(confirmed(receipt,hash,token,recipient,1n)).toBe(true);
  expect(confirmed({...receipt,status:0},hash,token,recipient,1n)).toBe(false);
  expect(confirmed(receipt,'0x'+'c'.repeat(64),token,recipient,1n)).toBe(false);
  expect(confirmed(receipt,hash,token,ethers.ZeroAddress,1n)).toBe(false);
  expect(confirmed(receipt,hash,token,recipient,2n)).toBe(false);
  expect(confirmed(receipt,hash,ethers.ZeroAddress,recipient,1n)).toBe(false);
});
it('matches the public payment registry to all server token addresses and decimals',()=>{
  const html=readFileSync('public/pay.html','utf8');
  const entries=JSON.parse(html.match(/var checkoutAssets = (.*);/)[1]);
  expect(entries).toEqual(Object.fromEntries(Object.entries(RELAYER_CONFIG.CHAIN_REGISTRY).map(([k,v])=>[k,v.tokens])));
});
it('refuses registration without a delivery transport before creating any verification entry', async()=>{
  const e=fixture();
  const r=await call(e,'auth/register',()=>{throw Error('no mail transport')},{email});
  expect(r.status).toBe(503);
  expect(await e.AUTH_KV.get('verify:'+email)).toBeNull();
});
it('fails closed on a payment lock service failure and never starts RPC verification',async()=>{
  const e=fixture(), {onRequestPost:verify}=await import('../functions/api/payment/[token].js');
  const {link}=await (await call(e,'payment-links',create,payment)).json();
  e.PAYMENT_LOCK={idFromName:n=>n,get:()=>({fetch:async()=>Response.json({error:'offline'},{status:503})})};
  const r=await call(e,'payment/'+link.id,verify,{txHash:'0x'+'1'.repeat(64)}, {}, {token:link.id});
  expect(r.status).toBe(503);
  expect(JSON.parse(await e.PAYMENT_LINKS.get(link.id)).status).toBe('Active');
});
