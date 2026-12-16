import {digest} from './agent-state.mjs';
import {check} from '../../workers/agent-state-preview/index.mjs';
const traceKey=async (user,id)=>'agent-trace:v1:'+await digest(['preview',user,id]);

// This branch sees the upstream response before client-side routing. Never
// accept a browser assertion about a model choice. Discard content and args.
export async function observe(stream,env,user,requestId,provider,model,start,tools){
  const reader=stream.pipeThrough(new TextDecoderStream()).getReader();
  const calls=new Map(),names=new Set((tools||[]).map(t=>t.function?.name));
  // DeepSeek uses underscores for the registry's dotted function names.
  const wireNames=new Map([...names].filter(n=>n?.includes('.')).map(n=>[n.replace('.', '_'),n]));
  let tail='',bytes=0,complete=false,status='incomplete';
  try{
    while(!complete){
      const {value,done}=await reader.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>1048576)break;
      const lines=(tail+value).split(/\r?\n/);tail=lines.pop();
      for(const line of lines){
        if(!line.startsWith('data:'))continue;
        const data=line.slice(5).trim();
        if(data==='[DONE]'){complete=true;status='complete';break}
        const frame=JSON.parse(data);
        if(frame.error)throw Error();
        const choice=frame.choices?.[0];
        if(choice?.finish_reason&&!['stop','tool_calls'].includes(choice.finish_reason))throw Error();
        for(const part of choice?.delta?.tool_calls||[]){
          const ix=part.index??0;
          const entry=calls.get(ix)||{};
          if(part.id && /^[\w.-]{1,128}$/.test(part.id))entry.id=part.id;
          const rawName=part.function?.name;
          const name=provider==='deepseek' ? (wireNames.get(rawName)||rawName) : rawName;
          if(name&&names.has(name))entry.name=name;
          if(calls.size<24)calls.set(ix,entry);
        }
      }
    }
  }catch{status='invalid_stream'}
  finally{reader.cancel().catch(()=>{});}
  const events=[...calls.values()].filter(e=>e.id&&e.name);
  const selection=!complete?'undetermined':events.length?'model_tool':calls.size?'unknown_tool':'model_text';
  const at=Date.now();
  await env.AUTH_KV.put(await traceKey(user,requestId),JSON.stringify({
    requestId,provider,model,selection,events,status,at,latencyMs:at-start
  }),{expirationTtl:86400});
}
export async function readTrace(env,user,id){
  check(/^[a-f0-9-]{36}$/.test(id),'invalid_reference');
  const item=await env.AUTH_KV.get(await traceKey(user,id));
  check(item,'trace_unavailable',404);
  return JSON.parse(item);
}
