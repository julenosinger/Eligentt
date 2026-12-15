// Run the real transport inside workerd. A Node fetch mock alone accepts
// redirect modes that Cloudflare Pages cannot construct.
import {beforeAll,expect,it} from 'vitest';
import {buildSync} from 'esbuild';
import {Miniflare} from 'miniflare';

let publicKey;
beforeAll(async()=>{
  const keys=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['encrypt','decrypt']);
  publicKey=Buffer.from(await crypto.subtle.exportKey('spki',keys.publicKey)).toString('base64');
});
const script=buildSync({stdin:{resolveDir:process.cwd(),contents:`
  import {providerHealth} from './functions/lib/provider-health.mjs';
  import {sendCode} from './functions/lib/otp-mail.mjs';
  import {createUserWallet} from './functions/api/agent-signer/_circle.js';
  export default {async fetch(request,env) {
    const health=await providerHealth(env);
    const accepted=await sendCode(env,'recipient@example.invalid',{subject:'Fixture',text:'Fixture'});
    let created=false;
    try {
      const wallet=await createUserWallet(env,'local-account',undefined,async()=>{});
      created=wallet.walletId==='local-wallet';
    } catch {}
    return Response.json({health,accepted,created});
  }};
`},bundle:true,format:'esm',write:false}).outputFiles[0].text;
const entity='/v1/w3s/config/entity/publicKey',sets='/v1/w3s/developer/walletSets',wallets='/v1/w3s/developer/wallets';
it.each([null,entity,sets,wallets,'/domains','/emails'])('supports Pages fetch and never follows provider redirects (%s)',async redirect=>{
  const calls=[];
  const runtime=new Miniflare({modules:true,script,compatibilityDate:'2024-01-01',compatibilityFlags:['nodejs_compat'],
    bindings:{GATEWAY_ENV:'preview',MAIL_FROM:'Test <test@example.invalid>',RESEND_API_KEY:'mail-fixture',
      CIRCLE_API_KEY:'circle-fixture',CIRCLE_ENTITY_SECRET:'ab'.repeat(32)},
    outboundService:async request=>{
      const {origin,pathname:path}=new URL(request.url);
      calls.push({path,origin,method:request.method,authorization:request.headers.get('authorization')});
      if (path===redirect) return Response.redirect('https://untrusted.invalid/never',307);
      if (path===entity) return Response.json({data:{publicKey}});
      if (path==='/domains') return Response.json({data:[{name:'elligentt.xyz',status:'verified'}]});
      if (path==='/emails') return Response.json({id:'fixture-receipt'});
      if (path===sets) return Response.json({data:{walletSet:{id:'local-set'}}});
      if (path===wallets) return Response.json({data:{wallets:[{id:'local-wallet',blockchain:'ARC',refId:'local-account'}]}});
      return new Response(null,{status:404});
    }});
  try {
    const result=await (await runtime.dispatchFetch('https://local.invalid')).json();
    expect(result.health.circleRead).toBe(redirect===entity?'unavailable':'available');
    expect(result.health.resendDomain).toBe(redirect==='/domains'?'unavailable':'verified');
    expect(result.accepted).toBe(redirect!=='/emails');
    expect(result.created).toBe(![entity,sets,wallets].includes(redirect));
    expect(calls.some(call=>call.path===entity)).toBe(true);
    expect(calls.some(call=>call.path==='/domains')).toBe(true);
    expect(calls.filter(call=>call.path==='/emails')).toHaveLength(1);
    expect(calls.filter(call=>call.path===wallets)).toHaveLength([entity,sets].includes(redirect)?0:1);
    for(const {path,origin,method,authorization} of calls){
      const mail=['/domains','/emails'].includes(path);
      expect(origin).toBe(mail?'https://api.resend.com':'https://api.circle.com');
      expect(method).toBe([entity,'/domains'].includes(path)?'GET':'POST');
      expect(authorization).toBe('Bearer '+(mail?'mail-fixture':'circle-fixture'));
    }
  } finally { await runtime.dispose(); }
});
