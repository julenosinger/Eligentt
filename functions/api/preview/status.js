import { mailStatus } from '../../lib/otp-mail.mjs';
import { providerHealth } from '../../lib/provider-health.mjs';
import {capabilities} from '../agent/index.js';
import {paymentReady} from '../../lib/payment-coordination.mjs';
import {challenge} from '../../lib/auth-challenge.mjs';
import {resolveProvider} from '../_ai/orchestrator.js';

// Public capability flags only. The Reown project identifier is public client
// configuration. Never serialize the environment or a provider object here.
export function onRequestGet({request,env}) {
  if (env.GATEWAY_ENV !== 'preview' || !new URL(request.url).hostname.endsWith('.elligentttest.pages.dev')) {
    return Response.json({error:'not_found'},{status:404});
  }
  return diagnostics(env,new URL(request.url).searchParams.get('check') === 'providers');
}

async function diagnostics(env,checkProviders) {
  const mail = mailStatus(env);
  const id = env.WC_PROJECT_ID;
  const ai = resolveProvider(env);
  const [paymentLock,authStatus,providers] = await Promise.all([
    paymentReady(env), challenge(env,'health',{action:'health'}),
    checkProviders ? providerHealth(env) : undefined
  ]);
  return Response.json({
    environment:'preview',
    walletConnectProjectId:typeof id === 'string' && /^[a-f0-9]{32}$/i.test(id) ? id : null,
    sessions:!!env.AUTH_KV,
    mailConfigured:mail.configured,
    senderMatches:mail.expectedSender,
    providers,
    authChallenge:authStatus === 200,
    paymentLockBinding:!!env.PAYMENT_LOCK,
    // The legacy flag describes the platform wallet only. Personal wallets
    // never require a global wallet ID or platform address.
    circlePersonal:capabilities(env),
    circleManagedConfigured:!!(env.CIRCLE_API_KEY && env.CIRCLE_ENTITY_SECRET &&
      env.CIRCLE_WALLET_ID && /^0x[0-9a-f]{40}$/i.test(env.CIRCLE_WALLET_ADDRESS || '')),
    registration:!!(env.AUTH_KV && env.AUTH_SECRET && mail.configured &&
      authStatus === 200),
    billingStorage:!!env.PAYMENT_LINKS,
    rateLimitStorage:!!env.RATE_LIMIT_KV,
    paymentLock,
    deepseek:{configured:!!env.DEEPSEEK_API_KEY?.trim(), flagPresent:!!env.AUTONOMA_AI_ENABLED,
      enabled:resolveProvider(env,'deepseek').ok},
    aiProvider:ai.ok ? 'configured' : ai.code,
    chatConfigured:!!(ai.ok && env.AUTH_KV),
    gatewayBinding:!!env.GATEWAY_OP_LOCK,
    treasuryCoordinator:!!env.TREASURY_COORDINATOR
  },{headers:{'Cache-Control':'no-store'}});
}

// Commissioning only. No caller-supplied prompt, user, session, app tools or
// storage. Restricted to this Preview check with a short-lived proof of
// possession, independent from account authentication. Removed after testing.
export async function onRequestPost({env,request}) {
  const reject = () => new Response(null,{status:404});
  if (env.GATEWAY_ENV !== 'preview' || Date.now() > 1797305546634 ||
      !/^[0-9a-f]{8}\.elligentttest\.pages\.dev$/.test(new URL(request.url).hostname) ||
      request.headers.has('Cookie') || request.headers.has('Authorization')) return reject();
  const proof = request.headers.get('X-Deployment-Probe');
  if (!proof || proof.length !== 64) return reject();
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof));
  const digest = Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  if (digest !== '5369f8b47d0deca6e389f2c2a9fa633cc9ab031980b5859b016e02dd254dc5f6') return reject();
  const resolution=resolveProvider(env,'deepseek');
  if (!resolution.ok) return Response.json({code:resolution.code});
  const p=resolution.provider;
  const auth=p.authHeaders(p.apiKey(env));
  const result={turns:[]};
  const start=Date.now();
  try {
    const list=await fetch(p.baseUrl+'/models',{headers:auth,redirect:'manual',signal:AbortSignal.timeout(7000)});
    result.modelsHttp=list.status;
    const names=(await list.json()).data.map(m=>m.id);
    result.models=['deepseek-flash','deepseek-v4-flash','deepseek-chat','deepseek-reasoner','deepseek-v4-pro'].filter(n=>names.includes(n));
    const model=result.models.find(n=>n.includes('flash') || n==='deepseek-chat');
    if(!model || !list.ok) return Response.json(result);
    const messages=[{role:'user',content:'Use the function lookup_color to look up the color of the sky. Use the argument sky.'}];
    const tools=[{type:'function',function:{name:'lookup_color',description:'Look up a color',parameters:{type:'object',properties:{subject:{type:'string',enum:['sky']}},required:['subject']}}}];
    for(let i=0;i<2;i++){
      const spec=p.buildRequest({model,messages,stream:true,maxTokens:72,temperature:0,tools:i?undefined:tools});
      spec.body.thinking={type:'disabled'};
      const t=Date.now();
      const response=await fetch(spec.url,{method:'POST',redirect:'manual',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(spec.body),signal:AbortSignal.timeout(17000)});
      const turn={http:response.status,model,chunks:0,done:false};
      result.turns.push(turn);
      if(!response.ok) break;
      const reader=response.body.getReader(), decoder=new TextDecoder();
      let buf='',name='',args='',id='',answer='';
      while(true){
        const next=await reader.read();
        if(next.done)break;
        buf+=decoder.decode(next.value,{stream:true});
        const lines=buf.split('\n');buf=lines.pop();
        for(const line of lines){
          if(!line.startsWith('data:'))continue;
          const data=line.slice(5).trim();
          if(data==='[DONE]'){turn.done=true;continue}
          const x=JSON.parse(data),delta=x.choices?.[0]?.delta,tool=delta?.tool_calls?.[0];
          if(x.usage)turn.tokens=[x.usage.prompt_tokens,x.usage.completion_tokens,x.usage.prompt_cache_hit_tokens];
          if(tool || delta?.content){turn.firstMs??=Date.now()-t;turn.chunks++}
          if(tool){id=tool.id||id;name+=tool.function?.name||'';args+=tool.function?.arguments||''}
          answer+=delta?.content||'';
        }
      }
      turn.elapsedMs=Date.now()-t;
      if(!turn.done)break;
      if(i===0){
        turn.tool=!!id && name==='lookup_color' && JSON.parse(args).subject==='sky';
        if(!turn.tool)break;
        messages.push({role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name,arguments:args}}]},
          {role:'tool',tool_call_id:id,content:'{"color":"blue"}'},
          {role:'user',content:'Diga a cor encontrada em português e depois em inglês, separadas por uma barra. Sem outras palavras.'});
      } else {
        turn.bilingual=/^azul\s*\/\s*blue[.!]?$/i.test(answer.trim());
        if(turn.bilingual)turn.answer=answer.trim();
      }
    }
  }catch{result.error='probe_incomplete'}
  return Response.json({...result,elapsedMs:Date.now()-start},{headers:{'Cache-Control':'no-store'}});
}
