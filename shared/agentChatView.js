// Presentation only. This module never receives a remote HTML fragment or
// resolves a financial permission. Messages are owned by one in-memory chat.
(function(w){
  'use strict';
  const ids=new WeakMap();
  function id(m){
    if(!ids.has(m))ids.set(m,m.mid||crypto.randomUUID());
    return ids.get(m);
  }
  const nearEnd=c=>c.scrollHeight-c.clientHeight-c.scrollTop<=48;
  function follow(c,first){
    if(!c.clientHeight)return;
    const room=c.scrollHeight-c.clientHeight-c.scrollTop;
    const start=first?.getBoundingClientRect().top-c.getBoundingClientRect().top;
    // With a tall document or answer, stop at its header.
    const shift=first?Math.min(room,start):room;
    if(shift>0.5)c.scrollTop+=shift;
  }
  function hold(c,followNew=false){
    if(!c?.clientHeight)return ()=>{};
    const tail=followNew&&nearEnd(c)&&!c.contains(document.activeElement);
    const y=c.getBoundingClientRect().top;
    const anchor=tail?null:Array.from(c.children).find(n=>n.getBoundingClientRect().bottom>y);
    const top=anchor?.getBoundingClientRect().top;
    return first=>{
      if(tail)return follow(c,first);
      if(!anchor?.isConnected)return;
      // Native scroll anchoring may already have compensated.
      const shift=anchor.getBoundingClientRect().top-top;
      if(Math.abs(shift)>0.5)c.scrollTop+=shift;
    };
  }
  function append(c,node){
    const tail=nearEnd(c)&&!c.contains(document.activeElement);
    c.append(node);
    if(tail)follow(c,node);
  }
  // Messages are append-only on the server. Walk backwards, inserting only
  // missing IDs before the next message. Inline controls stay with their owner.
  function reconcile(c,messages,render){
    const mounted=new Map([...c.children].filter(x=>x.dataset.mid).map(x=>[x.dataset.mid,x]));
    let next=c.querySelector('#aut-typing'),restore,first;
    for(let i=messages.length-1;i>=0;i--){
      const m=messages[i],key=id(m);
      let el=mounted.get(key);
      if(!el){
        restore||=hold(c,true);
        c.querySelector('#aut-welcome')?.remove();
        el=render(m,next);mounted.set(key,el);
        if(!next||next.id==='aut-typing'||next===first)first=el;
      }
      next=el;
    }
    restore?.(first);
  }
  // Reconcile local, application-generated presentation. Fresh interactive
  // closures and expiry timers must always remain bound to their own nodes.
  function same(a,b){
    if(a.nodeType!==b.nodeType||a.nodeName!==b.nodeName||b.renew)return false;
    if(b.nodeType!==1)return true;
    if(a.className!==b.className)return false;
    for(const k of ['pay','line','field','action'])if(a.dataset[k]!==b.dataset[k])return false;
    if(a.classList.contains('aut-route-row')&&a.firstChild?.textContent!==b.firstChild?.textContent)return false;
    return true;
  }
  function patch(parent,source){
    let old=parent.firstChild;
    for(const n of [...source.childNodes]){
      if(!old||!same(old,n)){
        // Preserve later siblings such as open details when a row appears or disappears.
        const keep=n.nodeName==='DETAILS'&&old&&[...parent.children].find(s=>s.nodeName==='DETAILS'&&
          (old.compareDocumentPosition(s)&Node.DOCUMENT_POSITION_FOLLOWING));
        if(keep||!n.renew&&old?.nextSibling&&same(old.nextSibling,n)){
          const match=keep||old.nextSibling;
          while(old!==match){const stale=old;old=old.nextSibling;stale.remove();}
        }else{
          parent.insertBefore(n,old);
          continue;
        }
      }
      if(old.nodeType===3){
        if(old.data!==n.data)old.data=n.data;
      }else if(old.nodeType===1){
        for(const a of [...old.attributes])if(!n.hasAttribute(a.name))old.removeAttribute(a.name);
        for(const a of n.attributes)if(old.getAttribute(a.name)!==a.value)old.setAttribute(a.name,a.value);
        const value=n.value;
        patch(old,n);
        if(old.matches('input,select')&&old.value!==value)old.value=value;
        if(old.matches('input')&&old.checked!==n.checked)old.checked=n.checked;
      }
      old=old.nextSibling;
    }
    while(old){const next=old.nextSibling;old.remove();old=next;}
  }
  function temporary(scope){
    const auth=w.AuthManager,F=w.AgentFinance;
    const prefix=F.identity()+':';
    return !!(auth?.isAuthenticated?.()&&auth.getProfile?.()?.id&&scope?.startsWith(prefix)&&
      scope.length>prefix.length&&F.scope()===prefix);
  }
  // Three-way merge of encrypted snapshots from the same scope. Do not
  // import somebody else's live controllers into a mounted conversation.
  function merge(base,local,disk,deleted){
    const key=m=>m.mid||m.document?.requestId||JSON.stringify([m.ts,m.role,m.content]);
    const index=rows=>new Map(rows.map(c=>[c.id,c]));
    const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    const baseline=index(base),latest=index(disk);
    const output=[];
    for(const c of local){
      const original=baseline.get(c.id),stored=latest.get(c.id);
      latest.delete(c.id);
      if(!stored){
        // A concurrent, acknowledged deletion wins over an old open tab.
        if(!original)output.push(c);
        continue;
      }
      if(eq(stored,original)){output.push(c);continue;}
      if(eq(c,original)){output.push(stored);continue;}
      const merged={...stored};
      for(const k of new Set([...Object.keys(c),...Object.keys(original||{})])){
        if(k==='messages'||eq(c[k],original?.[k]))continue;
        if(['draft','operations'].includes(k)&&stored[k]&&!eq(stored[k],original?.[k])&&!eq(stored[k],c[k]))
          throw Error('Concurrent financial draft');
        merged[k]=c[k];
      }
      const prior=new Map(original?.messages.map(m=>[key(m),m]));
      const other=new Map(stored.messages.map(m=>[key(m),m]));
      merged.messages=c.messages.map(m=>{
        const id=key(m),old=prior.get(id),remote=other.get(id);
        other.delete(id);
        if(!remote||eq(remote,old))return m;
        if(eq(m,old))return remote;
        // An inert echo or an older edit can never replace local evidence.
        if(remote.scheduleResult||remote.receipt?.confirmed||remote.batchId)return remote;
        if(m.scheduleResult||m.receipt?.confirmed||m.batchId)return m;
        if(remote.document&&!m.document||remote.localFile&&!m.localFile||
          (remote.editedAt||0)>(m.editedAt||0)||remote.localFile?.state==='pdf'&&m.localFile?.state==='reading')return remote;
        return m;
      });
      merged.messages.push(...other.values());
      merged.messages.sort((a,b)=>a.ts-b.ts);
      output.push(merged);
    }
    for(const c of latest.values())if(!deleted.has(c.id)&&!baseline.has(c.id))output.push(c);
    return output;
  }
  w.AgentChatView=Object.freeze({merge,id,append,reconcile,hold,follow,patch,temporary});
})(window);
