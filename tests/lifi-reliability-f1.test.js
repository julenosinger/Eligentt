import {it,expect,vi,afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {lifiRead} from '../functions/lib/lifi-read.mjs';
import {onRequestPost} from '../functions/api/lifi/quote.js';
import {step} from './fixtures/agent-route-context.mjs';
import {addr} from './fixtures/financial-turns.mjs';

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()});
const url='https://li.quest/v1/quote';
const req={fromChain:5042,toChain:5042,fromAddress:addr(8),toAddress:addr(8),fromToken:addr(1),toToken:addr(2),fromAmount:'10000000',integrator:'elligentt',simulate:true};
const call=body=>onRequestPost({request:new Request('https://preview.invalid/api/lifi/quote',
  {method:'POST',headers:{Origin:'https://preview.invalid'},body:JSON.stringify(body)}),
  env:{LIFI_API_KEY:'private-fixture',ALLOWED_ORIGINS:'https://preview.invalid'}});
it('passes 429 and Retry-After through the same CORS policy without disclosing headers or retrying',async()=>{
  const fetcher=vi.fn(async()=>new Response('private-fixture',{status:429,headers:{'Retry-After':'17'}}));
  vi.stubGlobal('fetch',fetcher);
  const r=await call(req);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [path,init]=fetcher.mock.calls[0];
  expect(path).toMatch(/^https:\/\/li\.quest\/v1\/quote\?/);
  expect(init.method).toBe('GET');
  expect(init.headers['x-lifi-api-key']).toBe('private-fixture');
  expect(path).not.toContain('private-fixture');
  expect(r.status).toBe(429);
  expect(r.headers.get('Access-Control-Allow-Origin')).toBe('https://preview.invalid');
  expect(r.headers.get('Retry-After')).toBe('17');
  expect(r.headers.get('Cache-Control')).toContain('no-store');
  const payload=await r.json();
  expect(payload).toMatchObject({ok:false,code:'RATE_LIMIT',retryAfter:17});
  expect(JSON.stringify(payload)).not.toContain('private-fixture');
});
it('understands an HTTP date, zero and fallback delta, never invents a provider reset time',async()=>{
  vi.useFakeTimers();vi.setSystemTime(0);
  for(const [headers,expected] of [[{'Retry-After':new Date(26000).toUTCString()},26],[{'Retry-After':'0'},0],
    [{'ratelimit-reset':'128'},128],[{'Retry-After':'invalid'},undefined]]){
    vi.stubGlobal('fetch',async()=>new Response('',{status:429,headers}));
    const {failure}=await lifiRead('quote',url,{});
    expect((await failure.json()).retryAfter).toBe(expected);
  }
});
it('uses only the exact output path, refuses conflicting amounts and a quote under the requested minimum',async()=>{
  const fetcher=vi.fn(async()=>Response.json(step()));vi.stubGlobal('fetch',fetcher);
  expect((await call({...req,toAmount:'1'})).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
  const exact={...req,fromAmount:undefined,toAmount:'9090001'};
  expect((await call(exact)).status).toBe(422);
  expect((await call({...exact,toAmount:'9090000'})).status).toBe(200);
  const u=new URL(fetcher.mock.calls[0][0]);
  expect(u.pathname).toBe('/v1/quote/toAmount');
  expect(u.searchParams.get('toAmount')).toBe('9090001');
  expect(u.searchParams.has('fromAmount')).toBe(false);
});
it('rejects redirects, authentication failure and malformed content without retry',async()=>{
  for(const [status,code] of [[307,'UPSTREAM_REDIRECT'],[403,'AUTH'],[200,'BAD_RESPONSE']]){
    const fetcher=vi.fn(async()=>new Response('html',{status}));vi.stubGlobal('fetch',fetcher);
    const {failure}=await lifiRead('quote',url,{});
    expect((await failure.json()).code).toBe(code);
    expect(fetcher.mock.calls[0][1].redirect).toBe('manual');
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  await expect(lifiRead('quote','https://other.invalid/v1/quote',{})).rejects.toThrow();
});
it('limits transient retries and avoids retrying step construction or a response asking for a delay',async()=>{
  vi.useFakeTimers();
  const fn=vi.fn(async()=>new Response('',{status:503}));vi.stubGlobal('fetch',fn);
  const start=lifiRead('routes','https://li.quest/v1/advanced/routes',{});
  await vi.advanceTimersByTimeAsync(350);
  expect((await start).failure.status).toBe(503);expect(fn).toHaveBeenCalledTimes(2);
  await lifiRead('step','https://li.quest/v1/advanced/stepTransaction',{});
  expect(fn).toHaveBeenCalledTimes(3);
  fn.mockResolvedValueOnce(new Response('',{status:503,headers:{'Retry-After':'25'}}));
  expect((await lifiRead('quote',url,{})).failure.headers.get('Retry-After')).toBe('25');
  expect(fn).toHaveBeenCalledTimes(4);expect(vi.getTimerCount()).toBe(0);
});
it('aborts a stalled upstream at its deadline and clears the timer',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('fetch',(_,opt)=>new Promise((_,reject)=>opt.signal.addEventListener('abort',()=>reject(Error('cancelled')))));
  const job=lifiRead('quote',url,{});
  await vi.advanceTimersByTimeAsync(8501);
  expect((await job).failure.status).toBe(504);expect(vi.getTimerCount()).toBe(0);
});

const client=new Function('window','fetch',readFileSync('shared/LiFiAdapter.js','utf8'));
const opts={tokenIn:addr(1),tokenOut:addr(2),amountInRaw:10000000n,fromChainId:5042,toChainId:5042,fromAddress:addr(8),toAddress:addr(8),slippageBps:100};
const success=()=>Response.json({ok:true,data:step()});
function adapter(fn=vi.fn(async()=>success())){
  const state={session:'A',scope:'test'};
  const w={AuthManager:{getSessionToken:()=>state.session},AgentFinance:{scope:()=>state.scope}};
  client(w,fn);
  return {api:w.LiFiAdapter,fn,state};
}
it('coalesces 100 compatible reads with independent copies, not a reusable transaction cache',async()=>{
  const {api,fn}=adapter();
  const results=await Promise.all(Array.from({length:100},()=>api.getQuote(opts)));
  expect(fn).toHaveBeenCalledTimes(1);
  expect(results.every(q=>q.ok&&q.minOutRaw===9090000n)).toBe(true);
  results[0].route.tool='changed';
  expect(results[1].route.tool).toBe('synthetic');
  await api.getQuote(opts);expect(fn).toHaveBeenCalledTimes(2);
});
it('isolates network, token, amount, user, receiver, slippage, proof and authorization context',async()=>{
  const {api,fn}=adapter();
  const variants=[{},{toChainId:8453},{fromChainId:1},{fromAddress:addr(5)},{toAddress:addr(5)},
    {tokenIn:addr(6)},{tokenOut:addr(6)},{amountInRaw:2n},{slippageBps:20},{context:'test'},{review:true},{exactOutput:true}];
  await Promise.all(variants.map(v=>api.getQuote({...opts,...v})));
  expect(fn).toHaveBeenCalledTimes(variants.length);
});
it('cancels a detached consumer without interrupting the second consumer',async()=>{
  const {api,fn}=adapter(),controller=new AbortController();
  const one=api.getQuote({...opts,signal:controller.signal}),two=api.getQuote(opts);
  controller.abort();
  expect((await one).code).toBe('ABORTED');
  expect((await two).ok).toBe(true);expect(fn).toHaveBeenCalledTimes(1);
});
it('invalidates a late result from the previous session even when upstream ignores abort',async()=>{
  const {api,state,fn}=adapter();
  const prev=api.getQuote(opts);state.session='B';
  const next=api.getQuote(opts);
  expect((await prev).code).toBe('ABORTED');expect((await next).ok).toBe(true);
  expect(fn).toHaveBeenCalledTimes(2);
});
it('respects quote cooldown without blocking advanced routes or polling for a retry',async()=>{
  vi.useFakeTimers();
  const fn=vi.fn().mockResolvedValueOnce(Response.json({ok:false,code:'RATE_LIMIT',retryAfter:5},{status:429}))
    .mockResolvedValueOnce(Response.json({ok:true,routes:[]})).mockResolvedValueOnce(success());
  const {api}=adapter(fn);
  expect((await api.getQuote(opts)).code).toBe('RATE_LIMIT');
  expect((await api.getRoutes(opts)).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(4000);
  expect((await api.getQuote(opts)).retryAfter).toBe(1);
  expect(fn).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1001);
  expect((await api.getQuote(opts)).ok).toBe(true);
  expect(fn).toHaveBeenCalledTimes(3);
});


it('connects the actual swap aggregator to the advanced proxy and signer review without a live provider',async()=>{
  const {setup}=await import('./fixtures/agent-route-context.mjs');
  const {onRequestPost:routes}=await import('../functions/api/lifi/routes.js');
  const {onRequestPost:populate}=await import('../functions/api/lifi/step-transaction.js');
  const {w,make,submit}=setup();
  delete w.LiFiAdapter;delete w.SwapAggregator;
  const env={AGENT_SIGNER_PROOF_SECRET:crypto.randomUUID()+crypto.randomUUID()};
  const result=step(),early=structuredClone(result);delete early.transactionRequest;
  const route={...early.action,steps:[early],toAmount:'9100000',toAmountMin:'9090000',id:'one'};
  const hits=[];
  vi.stubGlobal('fetch',vi.fn(async (str,init)=>{
    const u=new URL(str);hits.push(u.pathname);
    if(u.pathname==='/v1/quote')return new Response('',{status:429});
    if(u.pathname==='/v1/advanced/routes')return Response.json({routes:[route]});
    if(u.pathname==='/v1/advanced/stepTransaction'&&JSON.stringify(early)===init.body)return Response.json(result);
    throw Error('Unexpected endpoint');
  }));
  const dispatch=(path,init)=>({
    '/api/lifi/quote':onRequestPost,'/api/lifi/routes':routes,'/api/lifi/step-transaction':populate
  })[path]({env,request:new Request('https://preview.invalid'+path,init)});
  new Function('window','fetch','getTokenAddressForChain',readFileSync('shared/LiFiAdapter.js','utf8'))(
    w,dispatch,(id,name)=>w.CHAIN_REGISTRY[id].tokens[name].address);
  new Function('window','LiFiAdapter','SwapMath',readFileSync('shared/SwapAggregator.js','utf8'))(w,w.LiFiAdapter,w.SwapMath);
  const o=await make();
  expect(hits.sort()).toEqual(['/v1/advanced/routes','/v1/advanced/stepTransaction','/v1/quote']);
  expect(o).toMatchObject({state:'Ready for review',quoteLimited:true,review:{minimum:'9.09'}});
  expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});
