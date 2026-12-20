// Only synchronize the active v3 owner. Older, unscoped transcripts remain
// in the existing read-only archive. A remote message is always inert text.
(function(w){
  'use strict';
  const F=w.AgentFinance;
  let connection,view,timer,refreshing;
  const uuid=()=>crypto.randomUUID();
  const escape=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function marker(store,name){
    let value=store.getItem(name);
    if(!value){value=uuid();store.setItem(name,value)}
    return value;
  }
  function headers(){
    if(!connection?.distributed||!valid(connection))return {};
    try{return {'X-Agent-Device':marker(localStorage,'agent-device:v1'),'X-Agent-Tab':marker(sessionStorage,'agent-tab:v1')}}
    catch{return {}}
  }
  function valid(ctx){
    return ctx===connection&&ctx.scope===F.scope()&&ctx.token===w.AuthManager?.getSessionToken?.()&&w.AuthManager?.isAuthenticated?.();
  }
  function active(){
    if(!w.AuthManager?.isAuthenticated?.()||!F||!/(^|\.)elligentttest\.pages\.dev$|^localhost$|^127\.0\.0\.1$/.test(location.hostname))return null;
    if(!location.hostname.endsWith('.elligentttest.pages.dev')&&!w.AuthManager.getSessionToken?.())return null;
    if(connection&&valid(connection))return connection;
    const scope=F.scope(),[origin,account,personal,chain]=JSON.parse(F.identity());
    if(!account||origin!==location.origin)return null;
    connection={scope,account,personal,chain,token:w.AuthManager.getSessionToken?.(),
      wallet:w.CircleAgent?.peekAddress?.()||'',grants:[],audit:[],preferences:{},known:new Set(),deleted:new Set()};
    return connection;
  }
  async function post(ctx,fields){
    if(!ctx||!valid(ctx))throw Error('Session changed');
    const h={'Content-Type':'application/json','X-Agent-Account':ctx.account,'X-Agent-Wallet':ctx.wallet,...headers()};
    if(ctx.token)h.Authorization='Bearer '+ctx.token;
    const res=await fetch('/api/agent-state',{method:'POST',headers:h,credentials:'same-origin',redirect:'error',
      signal:AbortSignal.timeout(15000),body:JSON.stringify({...fields,personal:ctx.personal,chain:ctx.chain})});
    if(!valid(ctx))throw Error('Identity changed');
    const result=await res.json();
    if(!valid(ctx))throw Error('Identity changed');
    if(!res.ok)throw Error(result.error||'Synchronization unavailable');
    return result;
  }
  async function ready(){
    const ctx=active();
    if(!ctx)return null;
    if(!ctx.init)ctx.init=post(ctx,{action:'capabilities'}).then(r=>{
      ctx.distributed=r.distributed===true;ctx.memory=r.memory===true;
    }).catch(e=>{ctx.init=null;throw e});
    await ctx.init;
    if(!valid(ctx))throw Error('Identity changed');
    return ctx;
  }
  function draft(chat){
    const d=chat?.draft;
    const expiresAt=d?.expiresAt||((chat?.messages?.at(-1)?.ts||0)+900000);
    if(d&&!d.submitted&&d.scope===F.scope()&&/^[a-z_]{2,30}$/i.test(d.op)&&expiresAt>Date.now())
      return {topic:d.op,expiresAt};
    return chat?.referenceDraft?.expiresAt>Date.now()?chat.referenceDraft:null;
  }
  function message(m,c,v){
    const text=m.localFile||m.document?'Financial document · Local review':m.role==='user'?m.content:m.providerText||v.strip(m.content);
    return {id:m.mid,ts:m.ts||c.ts,lang:m.lang||c.lang,role:m.role,provider:m.provider,trace:m.trace,
      reference:m.txHash,text:w.AgentMemory.safe(text)?String(text).slice(0,24000):'[Sensitive content omitted]'};
  }
  function fresh(obj,event){
    return !obj.remoteAt||event.at>obj.remoteAt||event.at===obj.remoteAt&&event.key>obj.remoteKey;
  }
  function apply(v,ctx,item){
    const {id,at,key}=item;
    if(id==='prefs'){
      if(fresh(ctx.preferences,item))ctx.preferences={remoteAt:at,remoteKey:key,values:item.values};
      return;
    }
    if(!/^aut_[a-zA-Z0-9_-]{1,92}$/.test(id))return;
    const rows=v.chats();
    let c=rows.find(r=>r.id===id);
    if(item.deleted){
      ctx.deleted.add(id);
      if(c?.syncV===1){rows.splice(rows.indexOf(c),1);v.deleted?.(id);return true;}
      return;
    }
    if(ctx.deleted.has(id)||c&&c.syncV!==1)return;
    let changed=false;
    if(!c){changed=true;c={id,messages:[],ts:item.createdAt,syncV:1};rows.push(c)}
    if(fresh(c,item)){
      changed=true;
      Object.assign(c,{title:item.title,lang:item.lang,archived:item.archived,referenceDraft:item.draft,
        remoteAt:at,remoteKey:key});
      if(c.meta)c.meta.title=item.title;
    }
    const seen=new Set(c.messages.map(m=>m.mid));
    for(const m of item.messages){
      if(seen.has(m.id))continue;
      seen.add(m.id);
      changed=true;
      c.messages.push({role:m.role,ts:m.ts,mid:m.id,synced:true,lang:m.lang,provider:m.provider,
        // Keep approved prose as context across devices. The DOM always
        // receives escaped text, never markup or controls from a remote event.
        providerText:m.role==='ai'&&m.provider&&w.AutonomaAi?.safeAnswer(m.text)&&w.AutonomaAi.historyText(m.text)?m.text:undefined,
        trace:m.trace,txHash:m.reference,content:m.role==='ai'?escape(m.text):m.text});
    }
    if(!changed)return false;
    if(item.messages.length)c.messages.sort((a,b)=>a.ts-b.ts);
    c.syncMeta=meta(c);
    return true;
  }
  const meta=c=>JSON.stringify([c.title,!!c.archived,c.lang,draft(c)]);
  async function upload(v,ctx,c){
    if(c.syncV!==1||!c.messages.length||ctx.deleted.has(c.id))return;
    const dirty=c.messages.filter(m=>!m.synced);
    for(const m of dirty){
      if(m.mid)continue;
      if(!c.importV1){m.mid=uuid();continue}
      // Same source + position + text always has the same ID on re-import.
      const input=JSON.stringify([c.id,c.messages.indexOf(m),m.ts,m.role,m.content]);
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input));
      m.mid='legacy-'+Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    }
    if(!dirty.length&&c.syncMeta===meta(c))return;
    do{
      if(!v.current()||!v.chats().includes(c))return;
      // A lost acknowledgement must not mark a later message as sent.
      const batch=dirty.splice(0,c.sending?.length??12);
      if(c.sending&&batch.some((m,i)=>m.mid!==c.sending[i]))throw Error('Retry needs the original messages');
      const snapshot=meta(c);
      const changeId=c.changeId||=(c.importV1&&batch.length?batch[0].mid:uuid());
      c.sending=batch.map(m=>m.mid);
      const result=await post(ctx,{action:'save',id:c.id,changeId,ts:c.ts,title:c.title,lang:c.lang,
        archived:!!c.archived,summary:w.AgentMemory.facts(c.messages),draft:draft(c),messages:batch.map(m=>message(m,c,v))});
      if(!v.current())return;
      if(result.at){
        ctx.known.add(result.key);
        c.remoteAt=result.at;c.remoteKey=result.key;
      }
      for(const m of batch)m.synced=true;
      c.syncMeta=snapshot;delete c.changeId;delete c.sending;
      if(!dirty.length)delete c.importV1;
      v.commit(false);
    }while(dirty.length);
  }
  async function synchronize(v,pull){
    const ctx=await ready();
    if(!ctx?.memory||!v.current())return;
    for(const c of v.chats())await upload(v,ctx,c);
    if(pull){
      let cursor,more;
      do{
        const r=await post(ctx,{action:'changes',cursor,known:[...ctx.known]});
        if(!v.current())return;
        let changed=false;
        for(const item of r.items){
          if(ctx.known.has(item.key))continue;
          if(apply(v,ctx,item))changed=true;
          ctx.known.add(item.key);
        }
        // Commit each changed page before advancing. A subsequent network
        // error must not hide rows whose keys we have already acknowledged.
        if(changed){
          v.chats().sort((a,b)=>(b.messages.at(-1)?.ts||b.ts)-(a.messages.at(-1)?.ts||a.ts));
          v.commit(true);
        }
        cursor=r.cursor;more=r.more;
      }while(more);
    }
    v.status('Synced');
  }
  function queue(pull=false,delay=240){
    const v=view;
    if(!v?.current())return;
    v.pull||=pull;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      const read=v.pull;v.pull=false;
      v.tail=v.tail.then(()=>v.current()&&synchronize(v,read)).catch(()=>{
        if(v.current())v.status('Sync pending · Retry');
      });
    },delay);
  }
  function attach(v){
    view=v;v.tail=Promise.resolve();
    if(!active())return;
    refresh().catch(()=>{if(v.current())v.status('Permission sync pending')});
    queue(true,0);
  }
  async function remove(c){
    if(c?.syncV!==1||!active())return;
    const v=view,ctx=await ready();
    if(!ctx?.memory)return;
    await v.tail;
    if(!v.current())throw Error('Identity changed');
    await post(ctx,{action:'remove',id:c.id});
    ctx.deleted.add(c.id);
  }
  function preferences(){return connection&&valid(connection)&&connection.preferences.values||{}}
  async function savePreferences(values){
    const ctx=await ready();
    if(!ctx?.memory)throw Error('Sign in to sync preferences');
    const result=await post(ctx,{action:'preferences',values,changeId:uuid()});
    ctx.preferences={values,remoteAt:result.at,remoteKey:result.key};
    ctx.known.add(result.key);
  }
  const required=()=>location.hostname.endsWith('.elligentttest.pages.dev')&&F.chain()===5042;
  const remote=()=>!!(connection?.distributed&&valid(connection));
  const project=()=>remote()?connection.grants:[];
  async function refresh(){
    const ctx=await ready();
    if(!ctx?.distributed)return false;
    if(refreshing?.ctx===ctx)return refreshing.promise;
    const promise=(async()=>{
      let data=await post(ctx,{action:'permissions'});
      for(const op of data.pending.filter(x=>x.state==='submitted').slice(0,8)){
        if(!valid(ctx))throw Error('Identity changed');
        if(op.state==='submitted')await w.SecureSignerProvider?.getOperationStatus?.(op.id);
      }
      if(data.pending.some(x=>x.state==='submitted'))data=await post(ctx,{action:'permissions'});
      if(!valid(ctx))throw Error('Identity changed');
      const before=JSON.stringify(ctx.grants);
      ctx.grants=data.grants.filter(g=>!g.boundIntent).map(g=>w.AgentAuthorization.project(g));
      ctx.audit=data.audit;
      if(before!==JSON.stringify(ctx.grants))w.dispatchEvent?.(new Event('agent:permissions'));
      return true;
    })();
    refreshing={ctx,promise};
    try{return await promise}finally{if(refreshing?.promise===promise)refreshing=null}
  }
  async function manage(action,g,rules,origin,createId){
    const ctx=await ready();
    if(!ctx?.distributed)throw Error('Permission service unavailable');
    if(action==='revoke'&&!g?.remote)throw Error('Refresh permission records');
    let id=g?.remote?g.id:createId||'srv-'+uuid();
    // A lost acknowledgement must never create a second account cap. Only
    // recover the exact original, unchanged create, after a fresh read.
    if(createId&&action==='configure'&&!g){
      const saved=ctx.grants.find(a=>a.id===id);
      if(saved){
        if(saved.status!=='active'||saved.revision!==1||saved.expiresAt<=Date.now()||
          ['allowedOperations','allowedTokens','allowedNetworks','allowedRecipients','maxSpending',
           'dailyLimit','maxPerTx','expiresAt','timeWindow','mode','maxUses','automationId'].some(k=>
             JSON.stringify(saved[k]??null)!==JSON.stringify(k==='maxUses'?(rules.mode==='once'?1:Number(rules[k])||null):
               k==='allowedRecipients'?rules[k]?.map(a=>a.toLowerCase()):rules[k]??null)))
          throw Error('Permission changed. Check the account before continuing.');
        return true;
      }
    }
    if(!g&&rules?.automationId?.startsWith('doc1.')){
      // One create key per reviewed scope, including across stale tabs.
      // A revoked/depleted grant is never reactivated by an old retry.
      const history=ctx.grants.filter(a=>a.automationId===rules.automationId);
      if(history.some(a=>['active','expired'].includes(a.status)))throw Error('Document permission exists. Review it before saving.');
      const data=JSON.stringify([rules.automationId,history.map(a=>a.id).sort()]);
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data));
      id='srv-'+Array.from(new Uint8Array(hash).slice(0,18),b=>b.toString(16).padStart(2,'0')).join('');
    }
    const current=g?.remote?{allowedContracts:g.allowedContracts,validFrom:g.validFrom,timeWindow:g.timeWindow,
      automationId:g.automationId}:null;
    if(origin&&!origin())throw Error('Return to the original review.');
    const response=await post(ctx,{action,confirm:true,id,revision:g?.remote?g.revision:0,rules:{...current,...rules}});
    // A pre-write read may still be in flight. Do not accept it as read-back.
    if(refreshing?.ctx===ctx)await refreshing.promise;
    if(!valid(ctx)||!await refresh())throw Error('Permission synchronization failed. Refresh permissions.');
    if((createId||action==='configure'&&rules?.automationId?.startsWith('doc1.'))&&
      !ctx.grants.some(a=>a.id===id&&(a.automationId||null)===(rules.automationId||null)&&
        a.revision===response.grant?.revision&&a.status==='active'))
      throw Error('Permission synchronization failed. Refresh permissions.');
    return true;
  }
  function note(origin,operation,status,id){
    if(!connection||!valid(connection))return;
    const events=connection.events||=[];
    events.push({origin,operation,status,id,at:Date.now()});
    if(events.length>100)events.shift();
  }
  async function revokeAll(){
    const ctx=await ready();
    if(!ctx?.distributed)return;
    await post(ctx,{action:'revokeAll',confirm:true});
    ctx.grants=[];
    await refresh();
  }
  function trace(id){return post(active(),{action:'trace',requestId:id})}
  w.addEventListener('focus',()=>{queue(true);if(remote())refresh().catch(()=>view?.status('Permissions pending'))});
  w.addEventListener('online',()=>queue(true));
  for(const event of ['autonoma:identity','agent:identity','chainChanged']){
    w.addEventListener(event,()=>{if(connection&&!valid(connection))connection=null;
      if(event==='agent:identity'&&active())refresh().catch(()=>{if(view?.current())view.status('Permission sync pending')});});
  }
  w.AgentSync=Object.freeze({attach,queue,remove,preferences,savePreferences,draft,headers,required,remote,project,refresh,manage,revokeAll,trace,note,diagnostics:()=>active()?.events?.slice()||[],
    audit:()=>remote()?connection.audit:[]});
})(window);
