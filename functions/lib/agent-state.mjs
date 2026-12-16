import { hashRequest } from '../api/agent-signer/_execution.mjs';
import { check, clean, message, prefs } from '../../workers/agent-state-preview/index.mjs';

const utf8 = new TextEncoder();
export const distributed = env => env.GATEWAY_ENV === 'preview' && !!env.AGENT_STATE_PREVIEW;
export async function digest(input) {
  const id=await hashRequest(input);
  check(id,'identity_unavailable',503);
  return id;
}
export async function agentActor(session,request) {
  const marker=async name=>{
    const v=request.headers.get(name);
    return /^[\da-f-]{32,72}$/i.test(v||'')?digest([name,v]):null;
  };
  return {session:await digest(session.token),device:await marker('X-Agent-Device'),tab:await marker('X-Agent-Tab')};
}
export async function coordinate(env,session,request,command) {
  check(distributed(env),'coordinator_unavailable',503);
  const {circleWalletAddress:address,circleWalletId:wallet}=session.user;
  check(address&&wallet&&session.userId,'individual_wallet_required',403);
  const name=await digest(['preview','financial-v1',session.userId,wallet,address.toLowerCase(),5042]);
  const ns=env.AGENT_STATE_PREVIEW;
  const stub=ns.get(ns.idFromName(name));
  const actor=await agentActor(session,request);
  const res=await stub.fetch('https://internal/',{method:'POST',body:JSON.stringify({actor,command})});
  const data=await res.json();
  check(res.ok&&data.ok,data.error||'coordinator_unavailable',res.status);
  return data;
}

// KV stores only eventually consistent encrypted conversation deltas. Every
// device writes a distinct immutable event. No financial policy is read here.
export async function memoryStore(env,session,chain,personal) {
  check(env.GATEWAY_ENV==='preview'&&env.AUTH_KV?.list&&env.AUTH_SECRET,'memory_unavailable',503);
  const kv=env.AUTH_KV, user=session.user;
  const owner=await digest(['preview','chat-v1',session.userId,user.circleWalletId||'',
    user.circleWalletAddress?.toLowerCase()||'',chain,personal]);
  const prefix='agent-memory:v1:'+owner+':';
  const source=await crypto.subtle.importKey('raw',utf8.encode(env.AUTH_SECRET),'HKDF',false,['deriveKey']);
  const key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:utf8.encode(owner),
    info:utf8.encode('Elligentt/Preview/memory/v1')},source,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  async function read(name){
    check(name.startsWith(prefix));
    const data=await kv.get(name,'arrayBuffer');
    check(data,'memory_replication_pending',503);
    const iv=data.slice(0,12);
    const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:utf8.encode(name)},key,data.slice(12));
    return JSON.parse(new TextDecoder().decode(raw));
  }
  async function write(name,data,metadata) {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:utf8.encode(name)},key,utf8.encode(JSON.stringify(data)));
    const value=new Uint8Array(12+encrypted.byteLength);
    value.set(iv);value.set(new Uint8Array(encrypted),12);
    await kv.put(name,value,{metadata});
  }
  return async function memory(c){
    if(c.action==='changes'){
      check(!c.cursor || typeof c.cursor==='string'&&c.cursor.length<4096);
      // Always rescan metadata, including previously empty pages. A timestamp
      // cursor alone could lose events which replicate out of order.
      const page=await kv.list({prefix,limit:50,cursor:c.cursor||undefined});
      const known=new Set(Array.isArray(c.known)?c.known:[]);
      const items=[],missing=page.keys.filter(k=>k.name.startsWith(prefix)&&!known.has(k.name.slice(prefix.length)));
      for(const k of missing.slice(0,12)){
        items.push({key:k.name.slice(prefix.length),at:k.metadata.at,...await read(k.name)});
      }
      const more=missing.length>items.length;
      return {items,more:more||!page.list_complete,cursor:more?c.cursor:page.cursor};
    }
    const id=c.action==='preferences'?'prefs':c.id;
    check(typeof id==='string'&&/^[\w-]{1,96}$/.test(id)&&!Object.hasOwn(Object.prototype,id));
    const root=prefix+id+':',dead=root+'deleted';
    const at=Date.now();
    if(c.action==='remove'){
      check(id!=='prefs');
      // Explicit, authenticated deletion only. Retain a content-free tombstone
      // to dominate delayed writes on old clients.
      if(!await kv.get(dead,'arrayBuffer'))await write(dead,{id,deleted:true},{at});
      let cursor;
      do {
        const page=await kv.list({prefix:root+'event:',limit:100,cursor});
        for(const row of page.keys)if(row.name.startsWith(root+'event:'))await kv.delete(row.name);
        cursor=page.list_complete?null:page.cursor;
      }while(cursor);
      return {key:dead.slice(prefix.length),at};
    }
    let event;
    if(c.action==='preferences'){
      event={id,values:prefs(c.values)};
    }else{
      check(c.action==='save'&&id!=='prefs'&&Array.isArray(c.messages)&&c.messages.length<=50);
      check(!await kv.get(dead,'arrayBuffer'),'conversation_deleted',409);
      event={id,title:clean(c.title,320),archived:c.archived===true,
        createdAt:Number.isSafeInteger(c.ts)?c.ts:at,lang:c.lang==='pt'?'pt':'en',
        summary:clean(c.summary||'',2000),messages:c.messages.map(message)};
      if(c.draft&&Number.isSafeInteger(c.draft.expiresAt)&&c.draft.expiresAt>at&&c.draft.expiresAt<=at+86400000)
        event.draft={topic:clean(c.draft.topic,400),expiresAt:c.draft.expiresAt};
    }
    check(/^[\w-]{8,96}$/.test(c.changeId),'invalid_change');
    const name=root+'event:'+await digest([owner,c.changeId,event]);
    if(await kv.get(name,'arrayBuffer'))return {key:name.slice(prefix.length),repeated:true};
    await write(name,event,{at});
    return {key:name.slice(prefix.length),at};
  };
}
