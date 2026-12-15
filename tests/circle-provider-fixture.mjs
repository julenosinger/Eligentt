// Only local Web Crypto and an intercepted fetch. Never forward a request.
import { vi } from 'vitest';
export async function localCircle(env) {
  const {publicKey} = await crypto.subtle.generateKey({
    name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'
  },true,['encrypt','decrypt']);
  const key = Buffer.from(await crypto.subtle.exportKey('spki',publicKey)).toString('base64');
  Object.assign(env,{CIRCLE_API_KEY:'test-only',CIRCLE_ENTITY_SECRET:'ca'.repeat(32),
    AGENT_SIGNER_PROOF_SECRET:'fixture-only-authority'});
  const provider = {wallets:[],posts:[],sets:[],lookups:[],effects:new Map(),balances:[],history:[]};
  const fetch = vi.fn(async (uri,opts)=>{
    const u = new URL(uri);
    if (u.origin!=='https://api.circle.com' || opts.redirect!=='manual' || !opts.signal ||
        opts.headers.Authorization!=='Bearer test-only') throw Error('Unexpected transport');
    const path = u.pathname.slice('/v1/w3s'.length);
    const data = value=>Response.json({data:value});
    if (path==='/wallets') {
      provider.lookups.push(u.searchParams.get('refId'));
      if (provider.unavailable) return new Response(null,{status:provider.unavailable});
      return data({wallets:provider.wallets});
    }
    if (path==='/config/entity/publicKey') return data({publicKey:key});
    if (path==='/developer/walletSets') {
      provider.sets.push(JSON.parse(opts.body));
      return data({walletSet:{id:'fixture-set'}});
    }
    if (path==='/developer/wallets' && opts.method==='POST') {
      const request = JSON.parse(opts.body);
      provider.posts.push(request);
      if (provider.beforeEffect) await provider.beforeEffect();
      const id = request.idempotencyKey;
      if (!provider.effects.has(id)) {
        const wallet = {id:'wallet-'+provider.effects.size,refId:request.metadata[0].refId,
          address:'0x'+String(provider.effects.size+1).repeat(40),state:'LIVE',blockchain:'ARC'};
        provider.effects.set(id,wallet);
        provider.wallets.push(wallet);
      }
      if (provider.lost) throw new DOMException('timeout','TimeoutError');
      if (provider.malformed) return data({wallets:[]});
      return data({wallets:[provider.effects.get(id)]});
    }
    if (path==='/transactions') return data({transactions:provider.history});
    const wallet = provider.wallets.find(w=>path==='/wallets/'+w.id);
    if (wallet) {
      if (provider.beforeRead) await provider.beforeRead();
      return data({wallet:{...wallet,...provider.patch}});
    }
    if (path.endsWith('/balances')) return data({tokenBalances:provider.balances});
    throw Error('Unexpected Circle operation');
  });
  vi.stubGlobal('fetch',fetch);
  return provider;
}
