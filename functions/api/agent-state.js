import {verifySession} from './agent-signer/_session.mjs';
import {checkSignerWallet} from './agent-signer/_wallet.mjs';
import {coordinate,distributed,memoryStore} from '../lib/agent-state.mjs';
import {check} from '../../workers/agent-state-preview/index.mjs';

const reply=(result,status=200)=>Response.json(result,{status,headers:{'Cache-Control':'private, no-store'}});
export async function onRequestPost({env,request}) {
  try {
    check(env.GATEWAY_ENV==='preview','not_found',404);
    check(request.headers.get('Origin')===new URL(request.url).origin&&
      request.headers.get('Content-Type')?.split(';')[0]==='application/json','invalid_origin',403);
    const session=await verifySession(env,request,true);
    if(!session.ok)return reply({error:session.reason},session.status);
    const wallet=session.user.circleWalletAddress?.toLowerCase()||'';
    check(request.headers.get('X-Agent-Account')===session.userId &&
      request.headers.get('X-Agent-Wallet')?.toLowerCase()===wallet,'identity_changed',403);
    check(Number(request.headers.get('Content-Length')||0)<=2097152,'body_too_large',413);
    const raw=await request.text();
    check(raw.length<=524288,'body_too_large',413);
    const c=JSON.parse(raw);
    check(c&&typeof c==='object'&&!Array.isArray(c));
    const {action,id,revision,chain,personal}=c;
    check(Number.isSafeInteger(chain)&&chain>0&&typeof personal==='string'&&
      (!personal||/^0x[a-f0-9]{40}$/.test(personal)),'invalid_context');
    const eligible=!!wallet&&chain===5042&&distributed(env);
    if(action==='capabilities')return reply({memory:!!(env.AUTH_SECRET&&env.AUTH_KV?.list),distributed:eligible});
    if(['changes','save','remove','preferences'].includes(action)){
      const memory=await memoryStore(env,session,chain,personal);
      return reply(await memory(c));
    }
    if(action==='trace'){
      const {readTrace}=await import('../lib/agent-trace.mjs');
      return reply(await readTrace(env,session.userId,c.requestId));
    }
    check(['permissions','configure','revoke','revokeAll'].includes(action),'invalid_action');
    check(eligible,'coordinator_unavailable',503);
    if(action!=='permissions'){
      check(c.confirm===true&&(action==='revokeAll'||/^srv-[a-f0-9-]{36}$/.test(id)),'explicit_confirmation_required',403);
    }
    if(action==='configure'){
      const checked=await checkSignerWallet(env,session);
      if(checked.error)return reply({error:checked.error},checked.status);
    }
    return reply(await coordinate(env,session,request,{action,id,revision,rules:c.rules,before:c.before}));
  }catch(e){
    const known=[400,401,403,404,409,413].includes(e.status);
    return reply({error:known?e.message:e instanceof SyntaxError?'invalid_request':'state_unavailable'},
      known?e.status:e instanceof SyntaxError?400:503);
  }
}
