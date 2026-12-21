/* Explicit user gestures only. This view never signs and never interprets model output.
 * Transfer evidence and scope come from the same wallet and authorization engine as AIW. */
(function (w) {
  'use strict';
  const F=w.AgentFinance;
  const byId=id=>document.getElementById(id);
  const safe=value=>String(value??'').replace(/[&<>"']/g,ch=>'&#'+ch.charCodeAt(0)+';');
  const field=(name,value)=>'<div><span style="color:var(--muted2)">'+safe(name)+'</span><br>'+safe(value??'Unavailable')+'</div>';
  const action=(name,title,main=false)=>'<button type="button" class="btn '+(main?'primary':'')+'" data-action="'+name+'">'+safe(title)+'</button>';
  const ops=['payment','scheduled','recurring','multisend','swap','bridge','crosschain','x402','treasury','vault','contract'];
  const date=time=>new Date(time).toLocaleString('en-US');
  const allowed=value=>value??'No cap';
  const reason=r=>r?.checks?.filter(c=>!c.passed).map(c=>c.name+' · '+c.reason).join(' / ')||r?.reason;
  let draft=null, ticket=0, monitor=null;
  const isCurrent=context=>context===draft && context?.current() && context.scope===F.scope() &&
    context.session===w.AuthManager?.getSessionToken?.();
  // Nodes live in the conversation only while in use. The controller owns
  // the callback for this particular render. Nothing executable is serialized.
  const contexts=new WeakMap();
  const inlineActive=()=>!!document.querySelector('#aut-messages>.ap-panel:not(:empty)');
  function park(panel){
    if(!panel)return;
    contexts.delete(panel);
    panel.replaceChildren();
    panel.onclick=panel.onchange=panel.onsubmit=null;
    byId('aut-panel-home')?.append(panel);
  }
  function dismissDocument(){
    const panel=byId('aut-permissions');
    if(contexts.get(panel)?.kind==='document')park(panel);
  }
  function placeAfter(panel,anchor){
    const list=byId('aut-messages');
    if(!list)return;
    const message=anchor?.closest?.('.aut-msg,.ap-panel');
    if(message?.parentElement===list&&message!==panel)message.after(panel);
    else list.append(panel);
  }
  function reveal(node){
    if(!node?.isConnected)return;
    const list=node.closest('#aut-messages');
    if(!list){node.scrollTop=0;return;}
    const delta=node.getBoundingClientRect().top-list.getBoundingClientRect().top-12;
    list.scrollTo({top:list.scrollTop+delta,behavior:w.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  function documentDetails(ctx){
    const {terms:t,money:m}=ctx.review;
    const frequency=t.cal.freq==='custom'?'Every '+t.cal.interval+' days':t.cal.freq;
    const timing=t.cal.shortcut==='now'?'60 seconds after final confirmation':
      new Date(t.cal.startAt).toLocaleString('en-US',{timeZone:t.cal.zone})+' · '+t.cal.zone;
    const n=w.AgentDocumentBatch.count(t.cal);
    return field('Schedule',timing+' · '+frequency+(t.mode==='payroll'?' · Payroll '+t.period+' '+t.reference:''))+
      field('Total principal per occurrence',Object.entries(m.amounts).map(([k,v])=>v+' '+k).join(' · '))+
      field('Required transactions',t.rows.length+(t.cal.freq==='once'?'':' per occurrence · '+(n?n+' occurrences':'until cancelled')))+
      field('Network fee budget per occurrence',F.format(BigInt(m.gas),18)+' USDC · No separate direct transfer fee')+
      '<div class="ap-record">'+t.rows.map((r,i)=>field('Payment '+(i+1)+' · '+r.amount+' '+r.token,r.addr)).join('')+'</div>'+
      '<p>Only these payments are covered. Each line has its own amount and recipient. A new time can be reviewed before expiration. Saving does not schedule or send funds.</p>';
  }
  function scopedRules(rules,preset){
    const same=(a,b)=>a.length===b.length&&a.every(x=>b.includes(x));
    if(!same(rules.allowedTokens,preset.allowedTokens)||!same(rules.allowedOperations,preset.allowedOperations)||
       !same(rules.allowedNetworks,preset.allowedNetworks)||!same(rules.allowedRecipients,preset.allowedRecipients))
      throw Error('Return to the document to change recipients, assets or operations.');
    if(!rules.maxUses||!rules.maxPerTx||!rules.maxSpending)
      throw Error('Enter transaction, total and per-payment limits for this document.');
    const uses=Number(rules.maxUses);
    if(!Number.isSafeInteger(uses)||uses<1)throw Error('Check the transaction allowance.');
    const digits=Math.max(...preset.allowedTokens.map(x=>F.units[x]));
    for(const name of ['maxSpending','maxPerTx','dailyLimit'])
      if(rules[name])rules[name]=F.decimal(rules[name],digits);
    return {...rules,mode:'automation',automationId:preset.automationId,allowedContracts:preset.allowedContracts};
  }

  function clear({keepDocument=false}={}){
    ticket++;
    cancelFee?.();
    draft=null;
    clearTimeout(monitor);
    for(const id of ['aut-permissions','aut-payment']){
      const node=byId(id);
      const entry=contexts.get(node);
      if(keepDocument&&entry?.kind==='document'&&entry.current())continue;
      if(node){park(node);delete node.dataset.intent;}
    }
  }
  async function wallet(scope){
    if(!w.AuthManager?.isAuthenticated?.())throw Error('Session expired. Sign in again.');
    const status=await w.CircleAgent.getStatus(true);
    const addr=w.CircleAgent.peekAddress();
    if(scope!==F.scope())throw Error('Account or network changed. Review again.');
    if(F.chain()!==5042)throw Error('Review the source network. Circle payments use Arc Mainnet.');
    if(status?.error==='invalid_session' || !w.AuthManager.isAuthenticated())throw Error('Session expired. Sign in again.');
    if(!status?.ready || !status.isPerUser || status.chainId!==5042 || !addr ||
       status.walletAddress?.toLowerCase()!==addr.toLowerCase())throw Error('Circle wallet unavailable. Verify your account.');
    return addr;
  }

  function remaining(a){
    const held=Object.values(a.holds||{});
    const pending=held.reduce((n,v)=>n+F.atomic(v.amount,18),0n);
    function left(limit,used){
      if(!limit)return null;
      const delta=F.atomic(limit,18)-F.atomic(used,18)-pending;
      return F.format(delta<0n?0n:delta,18);
    }
    return {total:left(a.maxSpending,a.usedSpending),daily:left(a.dailyLimit,Date.now()-a.dailyReset>=86400000?0:a.dailyUsed),
      uses:a.maxUses?Math.max(0,a.maxUses-a.useCount-held.length):null,reserved:F.format(pending,18),pending:held.length};
  }
  function availability(a){
    const r=remaining(a);
    if(r.total==='0'||r.uses===0)return r.pending?'Available allowance reserved':'Allowance used';
    if(r.daily==='0')return 'Daily allowance unavailable';
    return '';
  }
  function allowance(a,lang='en'){
    const r=remaining(a);
    if(lang==='pt')return (r.total??'Sem teto')+' restante · '+(r.daily??'Sem teto')+
      ' diário · '+(r.uses??'Sem limite de')+' operações · '+r.pending+' pendentes';
    return allowed(r.total)+' total · '+allowed(r.daily)+' daily · '+(r.uses??'Unlimited')+' transactions · '+r.pending+' pending';
  }
  function scheduleUntil(d){
    return Date.parse(d.calendar.startAt)+3600000;
  }
  function form(a,d,preset){
    const scoped=!!preset;
    const values=a||preset;
    const selected=(name,items,list)=>'<fieldset><legend>'+name+'</legend>'+items.map(x=>
      '<label><input name="'+name+'" type="checkbox" value="'+x+'" '+(list.includes(x)?'checked':'')+'> '+x+'</label>').join(' ')+'</fieldset>';
    const input=(name,title,value='',type='text')=>'<label>'+title+'<input class="cinput" name="'+name+'" type="'+type+'" value="'+safe(value)+'"></label>';
    const until=new Date(a?.expiresAt>Date.now()?a.expiresAt:preset?.expiresAt>Date.now()?preset.expiresAt:d?.calendar?scheduleUntil(d):Date.now()+86400000);
    const time=new Date(+until-until.getTimezoneOffset()*60000).toISOString().slice(0,16);
    const tokens=values?.allowedTokens||[d?.token||'USDC'];
    return '<form><b>'+(a?'Review permission':'New permission')+'</b><div class="ap-grid">'+
      '<label>Authorization<select class="cinput" name="mode">'+(scoped?'<option value="automation">Reviewed document</option>':(w.AgentSync?.remote()?['once','session','custom','device']:['once','session','custom']).map((m,i)=>
      '<option value="'+m+'" '+((a?.mode||'once')===m?'selected':'')+'>'+['One-time','Session in this tab','Custom','This device'][i]+'</option>').join(''))+'</select></label>'+
      input('expires','Expiration · local time',time,'datetime-local')+
      input('maxPerTx','Maximum per transaction',values?values.maxPerTx:d?.amount)+input('maxUses','Maximum transactions',values?.mode==='once'?'':values?.maxUses,'number')+
      input('maxSpending','Total spending limit',values?values.maxSpending||'':d?.amount)+input('dailyLimit','Daily spending limit',a?.dailyLimit)+'</div>'+
      '<p>Limits use token units shared across selected assets. Blank means no cap. One-time permits allow one transaction. Wallet policies still apply.</p>'+
      selected('Tokens',['USDC','EURC','cirBTC'],tokens)+selected('Operations',ops,values?.allowedOperations||(d?.calendar?['payment','scheduled']:['payment']))+
      input('networks','Allowed source networks · comma-separated',values?.allowedNetworks.join(', ')||'Arc Mainnet')+
      input('recipients',scoped?'Recipients · reviewed document':'Recipients · comma-separated addresses or * for any',values?.allowedRecipients.join(', ')||d?.recipient?.address)+
      (w.AgentSync?.remote()?'<p>Circle payments use account limits. Other operations retain their local permissions.</p>':'')+
      '<p>Changes apply to this wallet only. Saving does not send a payment.</p>'+
      '<button type="submit" class="btn primary">Save permission</button> '+action('back','Cancel')+'</form>';
  }
  async function open(place='chat',notice='',origin=null){
    // Administrative shortcuts lead to the wallet. A document or quoted
    // route keeps its own contextual permission review and resume callback.
    if(place==='wallet'||!origin){
      w.showPage('aiwallet');
      if(origin?.preset)return w.AIWallet.beginGrant(null,null,origin.preset);
      return w.AIWallet.showTab('permissions');
    }
    const panel=byId('aut-permissions');
    if(!panel)return;
    const ctx=place==='chat'&&origin?.kind==='single'&&isCurrent(origin.draft)?origin.draft:null;
    if(origin.kind==='single'&&!ctx)return;
    const doc=origin?.kind==='document'?origin:null;
    const route=origin?.kind==='route'?origin.route:null;
    const scope=F.scope(),az=w.AgentAuthorization,session=w.AuthManager?.getSessionToken?.();
    const context={kind:origin?.kind||place,scope,session};
    const mounted=()=>panel.isConnected&&contexts.get(panel)===context;
    const active=()=>mounted()&&scope===F.scope()&&session===w.AuthManager?.getSessionToken?.()&&
      (!origin?.current||origin.current())&&(!ctx||isCurrent(ctx));
    if(doc&&!doc.current()||origin?.kind==='single'&&!ctx)return;
    park(panel);
    context.current=active;
    contexts.set(panel,context);
    placeAfter(panel,origin?.anchor);
    const close=async(saved=false)=>{
      if(!mounted())return;
      const resume=active();
      park(panel);
      if(!resume)return;
      if(ctx){
        if(saved){delete ctx.grant;delete ctx.d.pendingGrant;}
        if(ctx.resumeSchedule)return ctx.resumeSchedule(saved);
        return review(ctx,null,saved?'Permission saved. No payment submitted.':'');
      }
      if(route&&saved)return origin.resume();
      if(doc)await doc.resume(saved);
      reveal(origin?.anchor||byId('aut-messages')?.lastElementChild);
    };
    panel.innerHTML='<b>'+(ctx?'Payment Authorization':'Permission Center')+'</b> · Checking wallet… '+action('close','Close');
    panel.onclick=e=>{if(e.target.dataset.action==='close')close();};
    reveal(panel);
    try{
      const address=await wallet(scope);
      if(!active()){if(mounted())park(panel);return;}
      let synced=true;
      try{await w.AgentSync?.refresh()}
      catch{synced=false;}
      if(!active()){if(mounted())park(panel);return;}
      const account=w.AgentSync?.remote();
      if(!synced||w.AgentSync?.required?.()&&!account)notice='Permission synchronization failed. Retry before saving a Circle permission.';
      const preset=doc&&w.AgentDocumentBatch.permission(doc.review);
      const records=ctx?[]:az.getOwned();
      const current=new Set(az.getActive().map(a=>a.id));
      panel.innerHTML=ctx?
        '<b>Payment Authorization</b><div data-result role="status">'+safe(notice)+'</div><div data-body>'+
        '<div class="ap-grid">'+field('Source','Circle AI Smart Wallet · '+address)+field('Network','Arc Mainnet')+
        field('Amount',ctx.d.amount+' '+ctx.d.token)+field('Recipient',ctx.d.recipient.address)+
        field('Permission',ctx.d.calendar?'Payment + Scheduled · One transaction':'One-time payment')+
        (ctx.d.calendar?field('Permission expires',date(scheduleUntil(ctx.d)))+field('Scheduled for',timing(ctx.d.calendar)):'')+field('Maximum amount',ctx.d.amount+' '+ctx.d.token)+field('Transactions','1')+'</div>'+
        action('authorize','Authorize Payment',true)+action('close','Cancel')+action('new','Advanced options')+'</div>':
        '<b>Permission Center</b> '+action('close','Close')+
        field('Circle AI Smart Wallet · Arc Mainnet',address)+'<div data-result role="status">'+safe(notice)+'</div>'+
        '<div data-body>'+action('new','New permission',true)+records.map((a,i)=>{
          const state=account&&!a.remote&&a.status==='active'&&a.allowPayments?'Local · review for account use':current.has(a.id)?availability(a)||'Authorized':a.status!=='active'?a.status:a.expiresAt<=Date.now()?'Expired':'Scope inactive';
          return '<div class="ap-record">'+field(state+' · '+(a.mode||'Legacy'),(a.allowedOperations?.length?a.allowedOperations.join(', '):az.fmtAllowedOps(a))+
            ' · '+a.allowedTokens.join(', ')+' · '+a.allowedNetworks.join(', '))+
            (a.automationId?field(a.automationId.startsWith('doc1.')?'Document only':'Automation only',a.automationId):'')+
            field('Recipients',a.allowedRecipients.join(', '))+
            (a.bridgeDestinations?.length&&!a.bridgeDestinations.includes('*')?field('Destination network',a.bridgeDestinations.map(w.AutonomaConversation.chainName).join(', ')):'')+
            field('Remaining allowance',allowance(a))+
            field('Used / Total spending limit',String(a.usedSpending??'Unavailable')+' / '+allowed(a.maxSpending))+
            field('Reserved',remaining(a).reserved)+
            field('Storage',a.remote?'Account coordinator':a.mode==='session'?'This tab':'Local permission')+
            field('Per transaction / Expiration',allowed(a.maxPerTx)+' / '+date(a.expiresAt))+
            (a.version===2 && ['active','expired'].includes(a.status)?action('edit'+i,state==='Expired'?'Renew authorization':'Edit permissions'):'')+
            (a.status==='active'?action('revoke'+i,'Revoke authorization'):'')+'</div>';
        }).join('')+'</div>';
      const result=panel.querySelector('[data-result]'),body=panel.querySelector('[data-body]');
      let editing=null,saving=false;
      const checkedOrigin=()=>{
        if(active())return true;
        if(mounted()){
          result.textContent='Session, wallet or document changed. Return to the original review.';
          reveal(panel);
        }
        return false;
      };
      const submit=async fn=>{
        if(saving||!checkedOrigin())return;
        saving=true;result.textContent='Checking wallet…';
        try{
          const currentAddress=await wallet(scope);
          if(!active()||currentAddress.toLowerCase()!==address.toLowerCase())throw Error('Identity changed. Review again.');
          if(doc)await doc.verify();
          if(!checkedOrigin())return;
          const changed=await fn();
          if(!checkedOrigin())return;
          w.AIWallet.renderPermissions?.();
          if(ctx||doc||route)await close(changed!==false);
          else await open(place,'Permission updated. No payment submitted.',origin);
        }catch(e){
          if(!mounted())return;
          result.textContent=({invalid_expiration:'Choose a future expiration.',invalid_max_uses:'Check the transaction allowance.',
            version_conflict:'Permission changed. Close and review the current allowance.',
            invalid_scope:'Check recipients, assets and permitted operations.'})[e.message]||e.message;
          reveal(panel);
        }
        finally{saving=false;}
      };
      panel.onchange=e=>{
        if(e.target.name==='mode'){
          body.querySelector('[name=maxUses]').disabled=e.target.value==='once';
        }
      };
      panel.onclick=e=>{
        const cmd=e.target.dataset.action;
        if(!cmd||saving)return;
        if(cmd==='close')return close();
        if(!checkedOrigin())return;
        if(cmd==='back')return doc||ctx||route?close():open(place,'',origin);
        if(cmd==='authorize'&&ctx){
          const d=ctx.d;
          return save({mode:'once',maxUses:1,allowedRecipients:[d.recipient.address],allowedNetworks:['Arc Mainnet'],
            allowedTokens:[d.token],allowedOperations:d.calendar?['payment','scheduled']:['payment'],
            ...(d.calendar?{expiresAt:scheduleUntil(d)}:{}),maxSpending:d.amount,maxPerTx:d.amount,dailyLimit:null});
        }
        if(cmd.startsWith('revoke')){
          const a=records[Number(cmd.slice(6))];
          if(a.remote)return submit(async()=>{await w.AgentSync.manage('revoke',a,undefined,active);return false;});
          return submit(()=>{if(!az.revokeAuthorization(a.id,'Permission Center'))throw Error('Check current authorization');return false;});
        }
        editing=cmd==='new'?null:records[Number(cmd.slice(4))];
        const scopeEdit=editing?.automationId?.startsWith('doc1.');
        const defaults=editing?(scopeEdit?editing:null):preset;
        if(doc&&!editing){
          const previous=records.find(a=>a.automationId===preset.automationId&&['active','expired'].includes(a.status));
          if(previous)editing=previous;
        }
        const related=doc&&(!editing||editing.automationId===preset.automationId);
        const request=route&&!editing?{mode:'once',allowedOperations:[route.op],allowedTokens:[route.token],
          allowedNetworks:['Arc Mainnet'],allowedRecipients:[route.to],maxPerTx:route.amount,maxSpending:route.amount}:null;
        const networks=request?[route.destination]:editing?.bridgeDestinations;
        const destinations=networks&&!networks.includes('*')?field('Destination network',networks.map(w.AutonomaConversation.chainName).join(', ')):'';
        body.innerHTML=(related?documentDetails(doc):'')+destinations+form(editing||request,ctx?.d,defaults);
        if(defaults){
          for(const el of body.querySelectorAll('[type=checkbox]'))el.disabled=true;
          for(const el of body.querySelectorAll('[name=recipients],[name=networks]'))el.readOnly=true;
        }
        body.querySelector('[name=mode]').dispatchEvent(new Event('change',{bubbles:true}));
        reveal(panel);
      };
      panel.onsubmit=e=>{
        e.preventDefault();
        const data=new FormData(e.target);
        const list=name=>data.get(name).split(',').map(v=>v.trim()).filter(Boolean);
        let rules={...Object.fromEntries(data),allowedRecipients:list('recipients'),allowedNetworks:list('networks'),
          allowedOperations:data.getAll('Operations'),allowedTokens:data.getAll('Tokens'),
          expiresAt:Date.parse(data.get('expires'))};
        save(rules);
      };
      function save(rules){
        const bound=editing?(editing.automationId?.startsWith('doc1.')?editing:null):preset;
        return submit(async()=>{
          let creation;
          if(ctx){
            const d=ctx.d;
            if(account&&(!await w.AgentSync.refresh()||!active()))throw Error('Refresh permissions and review again.');
            if(eligible(d)){
              delete d.pendingGrant;
              return false;
            }
            if(d.calendar&&(!rules.allowedOperations.includes('scheduled')||!(rules.expiresAt>Date.parse(d.calendar.startAt))))
              throw Error('Include Scheduled and choose an expiration after the scheduled time.');
            if(!rules.allowedOperations.includes('payment')||!rules.allowedTokens.includes(d.token)||
              !rules.allowedNetworks.includes('Arc Mainnet')||!rules.allowedRecipients.some(a=>a==='*'||a.toLowerCase()===d.recipient.address.toLowerCase()))
              throw Error('Include this payment, asset, network and recipient.');
            if(rules.maxPerTx&&rules.maxSpending&&F.atomic(rules.maxPerTx,18)>F.atomic(rules.maxSpending,18))
              throw Error('Max Tx exceeds Total Cap. Lower Max Tx or increase Total Cap.');
            if(account&&rules.allowedOperations.some(o=>!['payment','scheduled','recurring','multisend'].includes(o)))
              throw Error('Use AI Permissions in Smart Wallet to split limits across these operations.');
            await ctx.revalidate();
            if(!active())throw Error('Return to the original review.');
            // A retry after a lost acknowledgement must use the very same
            // create key. The draft contains no bearer token or authority.
            // A later revocation or expiry needs a new, explicitly reviewed key.
            const history=az.getOwned().filter(g=>g.status!=='active'||g.expiresAt<=Date.now()).map(g=>g.id).sort();
            const signature=JSON.stringify([scope,d.id,d.rev,d.amount,d.token,d.recipient.address,rules,history]);
            const stamp=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature))),
              b=>b.toString(16).padStart(2,'0')).join('');
            if(!active())throw Error('Return to the original review.');
            if(d.pendingGrant&&d.pendingGrant.rev===d.rev&&d.pendingGrant.stamp!==stamp&&
              (ctx.resumeSchedule||!w.confirm('The previous permission request changed. Review Active Grants before creating another. Continue with the selected scope?')))
              throw Error('Permission unchanged.');
            if(d.pendingGrant?.stamp!==stamp)d.pendingGrant={stamp,rev:d.rev,id:'srv-'+stamp.slice(0,36),until:rules.expiresAt||Date.now()+86400000};
            creation=d.pendingGrant.id;
            rules.expiresAt=d.pendingGrant.until;
            ctx.save();
          }
          if(route&&!editing){
            if(!rules.maxPerTx||!rules.maxSpending||rules.allowedOperations.join()!==route.op||
               rules.allowedTokens.join()!==route.token||rules.allowedRecipients.join().toLowerCase()!==route.to.toLowerCase()||
               rules.allowedNetworks.join()!=='Arc Mainnet')throw Error('Keep the reviewed asset, recipient, limits and operation.');
            rules.bridgeDestinations=[route.destination];
          }
          if(bound){
            const checked=name=>Array.from(body.querySelectorAll('[name="'+name+'"]:checked'),v=>v.value);
            rules=scopedRules({...rules,allowedTokens:checked('Tokens'),allowedOperations:checked('Operations')},bound);
            if(doc&&!editing&&w.AgentAuthorization.getActive().some(g=>g.automationId===bound.automationId))
              throw Error('Document permission exists. Close and review its allowance.');
          }
          const delegated=rules.allowedOperations.some(o=>['payment','multisend','scheduled','recurring'].includes(o));
          if(delegated&&(!synced||!account&&w.AgentSync?.required?.()))throw Error('Permission synchronization failed. Close and retry.');
          if(!account||(!delegated&&!editing?.remote)){
            if(editing?.remote||delegated&&w.AgentSync?.remote())throw Error('Refresh account permissions.');
            const write=()=>{
              if(!active()||!w.AuthManager.isAuthenticated()||delegated&&w.AgentSync?.remote())
                throw Error('Session changed. Review again.');
              return az.configure(rules,editing?.id,creation);
            };
            return bound&&w.navigator?.locks?w.navigator.locks.request('elligentt:permission:'+bound.automationId,write):write();
          }
          if(!w.AgentSync.remote())throw Error('Refresh account permissions');
          if(editing&&!editing.remote){
            if(editing.status!=='active'||Object.keys(editing.holds||{}).length)throw Error('Check the local permission and pending transactions.');
            // Reconfirmation creates a separate, narrower grant. Treat prior
            // spending as a deduction, never as independently verified usage.
            for(const [name,spent] of [['maxSpending',editing.usedSpending],['dailyLimit',editing.dailyUsed]]){
              if(!rules[name]&&editing[name])throw Error('Keep the original limit or create a new permission.');
              if(!rules[name])continue;
              const cap=F.atomic(rules[name],18);
              if(editing[name]&&cap>F.atomic(editing[name],18))throw Error('Review the original limit');
              const left=cap-F.atomic(spent||0,18);
              if(left<=0n)throw Error('Allowance already consumed');
              rules[name]=F.format(left,18);
            }
            if(editing.maxUses){
              rules.maxUses=Math.min(editing.maxUses,Number(rules.maxUses||editing.maxUses))-editing.useCount;
              if(rules.maxUses<=0)throw Error('No uses remaining');
            }
            if(!confirm('Create a separate account permission for the reviewed scope? Remaining total: '+(rules.maxSpending||'no cap')+
              ' · Daily: '+(rules.dailyLimit||'no cap')+' · Uses: '+(rules.maxUses||'no cap')+'. The original local record is preserved.'))throw Error('Permission unchanged');
          }
          if(!active())throw Error('Identity changed');
          try{return await w.AgentSync.manage('configure',editing,rules,active,creation);}
          catch(e){
            if(/sync|network|fetch|time.?out|unavailable/i.test(e.message))throw Error('Permission synchronization failed. Close and refresh permissions.');
            throw e;
          }
        });
      };
      reveal(panel);
    }catch(e){
      if(active()){panel.innerHTML=field(ctx?'Payment Authorization':'Permission Center',e.message)+action('close','Close');reveal(panel);}
    }
  }

  function status(it,entry){
    if(!entry&&it?.schedId)entry=w.AgentScheduleExecutor?.getExecutionLog?.(Infinity).find(v=>v.scheduleId===it.schedId);
    const hash=[it?.txHash,entry?.txHash].find(x=>/^0x[a-f0-9]{64}$/i.test(x));
    // A pending:<occurrence> lookup key is never a transaction hash.
    const conflict=hash&&entry?.txHash&&!String(entry.txHash).startsWith('pending:')&&hash.toLowerCase()!==String(entry.txHash).toLowerCase();
    if(conflict)return {state:'Pending verification',confirmed:false};
    const confirmed=it?.status==='executed' && it.confirmed===true && hash===it.txHash && !!hash;
    const state=confirmed?'Confirmed':entry?.status==='cancelled'?'Cancelled':entry?.status==='balance_pending'?'Balance verification pending':it?.status==='expired'?'Expired':it?.status==='cancelled'?'Cancelled':
      ['failed','reverted','rejected'].includes(it?.status)||['blocked','failed'].includes(entry?.status)?'Failed':
      hash?'Submitted · Pending confirmation':entry?.status==='execution_unknown'||entry?.status==='submitted'?
      'Pending confirmation · Submission not yet verified':entry?.status==='awaiting_auth'?'Authorization required':
      it?.status==='approved'?'Authorized · Not dispatched':it?'Processing':'Status unavailable';
    return {state,hash,confirmed};
  }
  const retryFee='Unable to update the network fee. Please try again.';
  function feeCard(d,previous,budget){
    const units=F.units[d.token],amount=F.atomic(d.amount,units);
    const gas=n=>F.format(BigInt(n),18)+' USDC';
    const total=d.token==='USDC'?gas(amount*10n**12n+BigInt(budget)):d.amount+' '+d.token+' + '+gas(budget);
    return '<b>Network Fee Updated</b><div class="ap-grid">'+
      field('Amount',d.amount+' '+d.token)+field('Recipient',d.to||d.recipient.address)+
      field('Previous network fee',gas(previous))+field('Updated network fee',gas(budget))+
      field('Updated estimated total',total)+'</div>'+action('confirm','Confirm Updated Fee & Execute',true)+action('close','Cancel');
  }
  // A last quote may change after dispatch, before the original reservation.
  // The active card alone can consent. Never replay a submission on a timer.
  let cancelFee;
  function requestFee(it,budget,matches){
    const panel=byId('aut-payment');
    const version=ticket;
    const active=()=>panel?.isConnected&&panel.dataset.intent===it.id&&
      panel.closest('#aut-messages')&&!panel.hidden&&version===ticket&&matches();
    if(!active()||cancelFee)return false;
    clearTimeout(monitor);
    panel.innerHTML=budget?feeCard(it,it.gasCeiling,budget):
      field('Payment pending',retryFee)+action('retry','Retry')+action('close','Cancel');
    reveal(panel);
    return new Promise(resolve=>{
      const stop=ok=>{
        clearInterval(timer);
        cancelFee=null;
        if(panel.onclick===click){
          panel.onclick=null;
          if(panel.dataset.intent===it.id&&version===ticket&&panel.isConnected)track(it.id);
        }
        resolve(ok);
      };
      const click=e=>{
        const cmd=e.target.dataset.action;
        if(cmd==='close'||cmd===(budget?'confirm':'retry'))stop(cmd!=='close'&&active());
      };
      const timer=setInterval(()=>{if(!active())stop(false);},500);
      cancelFee=()=>stop(false);
      panel.onclick=click;
    });
  }

  function track(id){
    if(cancelFee&&byId("aut-payment")?.dataset.intent===id)return;
    clearTimeout(monitor);
    draft=null;
    const scope=F.scope(),panel=byId('aut-payment');
    if(!panel.closest('#aut-messages'))placeAfter(panel);
    let checking=false;
    const refresh=()=>{
      if(scope!==F.scope() || !panel.isConnected || panel.dataset.intent!==id)return;
      const it=w.AIWallet.getIntents().find(v=>v.id===id && v.scope===scope);
      const entry=it?.schedId && w.AgentScheduleExecutor?.getExecutionLog(Infinity).find(v=>v.scheduleId===it.schedId);
      const {state,hash,confirmed}=status(it,entry);
      const detail=it?.status==='executed'?'':entry?.reason||reason(it)||'';
      const waiting=entry?.status==='balance_pending'&&!confirmed;
      const content=field('Execution status',state)+(it?field(it.amount+' '+it.token+' · Arc Mainnet',it.to):'')+
        safe(detail)+(hash?'<a target="_blank" rel="noopener noreferrer" href="https://explorer.arc.io/tx/'+hash+'">View on Explorer</a>':'')+
        (waiting?action('retry','Retry',true)+action('cancel','Cancel'):!confirmed&&state!=='Cancelled'?action('refresh','Check transaction status'):'')+action('wallet','AI Smart Wallet')+action('close','Close');
      const next=document.createElement('template');
      next.innerHTML=content;
      if(panel.innerHTML!==next.innerHTML){
        const restore=w.AgentChatView.hold(panel.closest('#aut-messages'));
        w.AgentChatView.patch(panel,next.content);
        restore();
        w.dispatchEvent(new Event('agent:payment-status'));
      }
      if(confirmed&&byId('aut-messages')?.querySelector('[data-payment-receipt] a[href="https://explorer.arc.io/tx/'+hash+'"]')){
        // The durable receipt now owns the status and explorer link.
        clearTimeout(monitor);
        park(panel);
        return;
      }
      panel.onclick=async e=>{
        const cmd=e.target.dataset.action;
        if(waiting&&!checking&&(cmd==='retry'||cmd==='cancel')){
          if(scope!==F.scope()||panel.dataset.intent!==id)return;
          checking=true;
          clearTimeout(monitor);
          panel.textContent='Checking payment status…';
          try{await w.AgentScheduleExecutor.resumePayment(it.schedId,cmd==='cancel');}
          catch{if(scope===F.scope()&&panel.dataset.intent===id)panel.textContent='Check the current wallet status.';}
          finally{checking=false;if(scope===F.scope()&&panel.dataset.intent===id)refresh();}
        }
        if(cmd==='refresh' && !checking){
          checking=true;
          e.target.disabled=true;
          try{if(it?.schedId)await w.AgentScheduleExecutor.checkPaymentStatus(it.schedId);}
          catch{if(scope===F.scope()&&panel.dataset.intent===id)panel.prepend('Status temporarily unavailable. ');}
          finally{checking=false;e.target.disabled=false;}
          if(scope===F.scope()&&panel.dataset.intent===id)refresh();
        }
        if(cmd==='wallet'){w.showPage('aiwallet');w.AIWallet.showTab('executions');}
        if(cmd==='close')clear();
      };
      clearTimeout(monitor);
      if(!confirmed && it && !['Failed','Expired','Cancelled'].includes(state))monitor=setTimeout(refresh,2200);
    };
    panel.dataset.intent=id;
    refresh();if(panel.closest('#aut-messages'))reveal(panel);
  }

  function timing(c){
    const at=new Date(c.startAt);
    return at.toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric',timeZone:c.zone})+' · '+
      at.toLocaleTimeString('en-GB',{timeZone:c.zone,hour:'2-digit',minute:'2-digit',...(at.getUTCSeconds()?{second:'2-digit'}:{})})+' · '+c.zone;
  }
  function scheduled(d,anchor){
    const it=w.AIWallet.getIntents().find(it=>it.id===d.submitted&&it.scope===F.scope());
    const record=it?.schedId&&ScheduleEngine.getById(it.schedId);
    if(record&&record.scope===F.scope()&&record.intentId===it.id&&ScheduleEngine.individual?.(record)&&w.autScheduledRecord?.(record,anchor))return true;
    if(!record||!d.calendar||record.scope!==F.scope()||record.intentId!==it.id||record.authId!==it.authId||record.immediatePayment||
       record.address!==d.recipient.address||record.token!==d.token||record.amount!==d.amount||
       record.calendar?.startAt!==d.calendar.startAt||record.freq!=='once')return false;
    const panel=byId('aut-payment');
    placeAfter(panel,anchor);
    panel.innerHTML='<b>Payment Scheduled</b>'+field('Recipient',d.recipient.name||d.recipient.address)+
      field('Amount',d.amount+' '+d.token)+field('Scheduled for',timing(record.calendar))+
      field('Schedule status',record.status)+action('view','View Schedule',true);
    panel.onclick=e=>{
      if(e.target.dataset.action!=='view'||record.scope!==F.scope())return;
      w.showPage('schedule');w.schSetFilter('all');
      const row=byId('sch-menu-'+record.id)?.closest('tr');
      if(row){row.tabIndex=-1;row.focus({preventScroll:true});row.scrollIntoView({block:'center'});}
    };
    reveal(panel);
    return true;
  }
  function summary(d,r,address){
    const a=r.permission?.valid?r.permission.auth:null,allow=a&&r.permission.allowance,b=r.funds,g=r.estimate;
    const digits=F.units[d.token], fmt=n=>F.format(n,digits)+' '+d.token, gas=n=>F.format(n,18)+' USDC';
    const value=F.atomic(d.amount,digits);
    const ready=r.valid && g && r.permission?.valid;
    const cost=g && (d.token==='USDC'?gas(value*10n**12n+g.cost):fmt(value)+' + '+gas(g.cost));
    const missing=[];
    if(b&&g&&b.available<value){
      const deficit=value+b.allocated-b.raw;
      const native=b.reserve+g.cost-b.native;
      if(d.token==='USDC'){
        const rawGap=deficit*10n**12n,fullGap=native+(value+b.allocated)*10n**12n;
        missing.push(gas(rawGap>fullGap?rawGap:fullGap));
      }else{
        if(deficit>0n)missing.push(fmt(deficit));
        if(native>0n)missing.push(gas(native));
      }
    }
    return '<b>'+(d.calendar?'Scheduled Payment':'Payment')+' Review · '+(ready?'Authorized':r.permission?.valid?'Check payment':'Authorization required')+'</b>'+
      '<div class="ap-grid">'+field('From','Circle AI Smart Wallet')+(d.recipient.name?field('Recipient',d.recipient.name):'')+field('Destination',d.recipient.address)+
      field('Network / Execution mode','Arc Mainnet · 5042 / '+(d.calendar?'One-time':'Immediate'))+field('Amount',fmt(value))+
      (d.calendar?field('Scheduled for',timing(d.calendar)):'')+
      field('Estimated gas',g&&gas(g.estimated))+field('Network fee budget',g&&gas(g.cost))+
      field('Estimated total incl. margin',cost)+field('Available to send · maximum before limits',b&&g&&fmt(b.available))+
      (missing.length?field('Additional balance needed',missing.join(' + ')):'')+'</div>'+
      (d.calendar?'<p>Keep this browser online, signed in and auto-execution enabled. Balance, fees and permission are checked again when due. No funds are reserved now.</p>':'')+
      '<details'+(!ready?' open':'')+'><summary>View details</summary><div class="ap-grid">'+field('Source wallet · Circle',address)+
      field('Total balance',b&&fmt(b.raw))+field('Operational balance',b&&fmt(b.raw-b.allocated>=0n?b.raw-b.allocated:0n))+
      field('Reserved balance',b&&fmt(b.allocated)+' + '+gas(b.reserve)+' floor')+
      field('Applicable fees','Direct transfer · network only')+
      field('Remaining available',b&&g&&b.available>=value?fmt(b.available-value):null)+
      (a?field('Available allowance',allow && allowance(a))+field('Scope',(a.allowedOperations?.length?a.allowedOperations.join(', '):w.AgentAuthorization.fmtAllowedOps(a))+' · '+a.allowedTokens.join(', '))+
      field('Expiration',date(a.expiresAt)):'')+'</div></details>'+
      field('Execution status',!a&&r.permission?.auth?.automationId?'No applicable individual payment permission.':reason(r)||'Review · Not submitted')+
      (ready?action('confirm',d.calendar?'Confirm & Schedule':'Confirm & Execute',true):'')+(!r.permission?.valid||ready?action('permissions',ready?'Review permission':'Authorization options'):'')+
      (d.calendar?action('date','Edit date'):'')+action('amount','Edit amount')+action('recipient','Change recipient')+
      action('refresh','Refresh balance')+action('reserve','Adjust gas reserve')+action('close',r.permission?.valid?'Cancel':'Close review')+
      '<div data-reserve hidden><label>Additional USDC to keep after gas · blank for automatic<input class="cinput" inputmode="decimal" value="'+
      safe(w.AIWallet._getGasCfg().customReserve?F.format(b?.reserve??F.atomic(w.AIWallet._getGasCfg().minReserve,18),18):'')+'"></label>'+
      action('save','Save reserve')+'</div><div data-error role="alert"></div>';
  }
  async function review(ctx,confirm=null,notice='',initial=false){
    if(!ctx.current() || ctx.scope!==F.scope())return;
    const d=ctx.d,version=++ticket;
    if(initial&&d.paymentReview?.rev===d.rev){
      ctx.grant=d.paymentReview.grant;
      ctx.previous=d.paymentReview.previous;
    }
    draft=ctx;ctx.session=w.AuthManager?.getSessionToken?.();
    clearTimeout(monitor);
    let accepted;
    const panel=byId('aut-payment'),current=()=>ticket===version&&
      (accepted&&ctx.tracking?ctx===draft&&ctx.scope===F.scope()&&ctx.tracking(accepted):isCurrent(ctx));
    park(byId('aut-permissions'));
    placeAfter(panel,ctx.anchor);
    delete panel.dataset.intent;
    panel.onclick=null;
    const reading=byId('aut-messages'),scrollTop=reading?.scrollTop;
    panel.textContent=confirm?'Processing · Verifying permission and network costs…':'Review · Checking your Circle wallet and fees…';
    const opts={token:d.token,amount:d.amount,to:d.recipient.address,manualConfirmation:true,
      ...(d.calendar?{startAt:d.calendar.startAt,calendar:d.calendar}:{})};
    try{
      const address=await wallet(ctx.scope);
      await ctx.revalidate();
      if(!current())return;
      if((w.AgentSync?.remote()||w.AgentSync?.required?.())&&!await w.AgentSync.refresh())
        throw Error('Permission synchronization failed. Retry before continuing.');
      if(!current())return;
      if(confirm){ctx.grant=confirm.authId;ctx.previous=confirm.gasCeiling;}
      const check=await w.AIWallet.reviewPayment({...opts,authId:ctx.grant,gasCeiling:d.calendar?undefined:ctx.previous});
      if(!current())return;
      await ctx.revalidate();
      if(!current())return;
      if(check.permission?.valid){
        ctx.grant=check.permission.auth.id;
        d.paymentReview={rev:d.rev,grant:ctx.grant,previous:ctx.previous};
      }
      d.lastCheck=reason(check)||null;
      ctx.observed?.(check.valid?'Reviewed':check.balanceRetry?'Balance unavailable':'Review needed');
      ctx.save();
      if(confirm && check.valid && check.estimate && check.permission?.valid && confirm.authId===check.permission.auth.id){
        const key='autonoma:'+d.id;
        const existing=w.AIWallet.getIntents().find(it=>it.callId===key);
        const retryLocal=['rejected','interrupted'].includes(existing?.status) && !existing.schedId;
        const id=w.AIWallet.submitIntent({...opts,...confirm,op:'payment',executionMode:d.calendar?'scheduled':'instant',network:'Arc_Mainnet',
          freq:'once',source:'autonoma',idempotencyKey:key});
        if(!id)throw Error('Check for an existing request in AI Smart Wallet before retrying.');
        // Persist the accepted request before awaiting validation. A tab
        // close or transport timeout cannot turn it into a second draft.
        accepted=d.submitted=id;
        ctx.save();
        const validated=await w.AIWallet.whenValidated(id);
        if(!current())return;
        if((validated?.status==='approved' || retryLocal && ['rejected','interrupted'].includes(validated?.status)) &&
            !validated.schedId && validated.authId===confirm.authId && validated.gasCeiling===confirm.gasCeiling)
          await w.AIWallet.executeIntent(id);
        if(!current())return;
        const result=w.AIWallet.getIntents().find(it=>it.id===id);
        if(result?.status==='rejected' && !result.schedId){
          accepted=null;delete d.submitted;d.lastCheck=reason(result);ctx.save();
          return review(ctx,null,d.lastCheck||'Permission changed. Review the transaction.');
        }
        ctx.save();
        if(d.calendar){
          // A competing tab may still be finishing this exact handoff.
          // Wait for its persisted record without submitting again.
          if(!scheduled(d,ctx.anchor)){
            ctx.awaitingSchedule=id;
            panel.textContent='Check Schedule and Smart Wallet for the existing request. No payment confirmed.';
          }
          return;
        }
        track(id);
        return;
      }
      const rpc=check.balanceRetry||check.checks.some(c=>!c.passed&&(
        c.name==='Gas estimate'&&/unavailable/i.test(c.reason)||/balance unavailable/i.test(c.reason)));
      const updated=!d.calendar&&check.estimate?.overBudget&&check.permission?.valid&&check.checks.every(c=>c.passed||c.name==='Gas estimate');
      const pinned=ctx.grant&&!check.permission?.valid;
      panel.innerHTML=(notice?'<p role="status">'+safe(notice)+'</p>':'')+
        (rpc?field('Payment review',check.balanceRetry?'Unable to verify your wallet balance. Please try again.':retryFee)+action('refresh','Retry')+action('close','Cancel'):
         updated?feeCard(d,ctx.previous,check.estimate.cost):summary(d,check,address)+
           (pinned?action('choose','Review other eligible permissions'):''));

      if(!reading||Math.abs(reading.scrollTop-scrollTop)<24||reading.scrollHeight-reading.scrollTop-reading.clientHeight<64)reveal(panel);
      panel.onclick=e=>{
        if(!current())return;
        const cmd=e.target.dataset.action;
        if(cmd==='close'){clear();if(rpc||check.permission?.valid)ctx.cancel?.();return;}
        if(['date','amount','recipient'].includes(cmd)){
          const input=byId('aut-input');
          input.value=({amount:'Change the amount to ',recipient:'Change the recipient to ',date:'Schedule this payment for '})[cmd];
          input.focus({preventScroll:true});
          return;
        }
        if(cmd==='choose'&&pinned){delete ctx.grant;return review(ctx,null,'Check the newly selected permission.');}
        if(cmd==='confirm' && (check.valid||updated) && check.estimate && check.permission?.valid)
          review(ctx,{authId:check.permission.auth.id,gasCeiling:!updated&&ctx.previous||String(check.estimate.cost)});
        if(cmd==='refresh')review(ctx);
        if(cmd==='permissions'){
          if(check.permission?.valid){
            const a=check.permission.auth;
            const detail=panel.querySelector('[data-error]');
            detail.textContent=detail.textContent?'':'Current payment · '+allowance(a)+' · Max Tx '+allowed(a.maxPerTx)+' · '+d.token+' · '+d.recipient.address;
            return;
          }
          open('chat','',{kind:'single',anchor:panel,draft:ctx});
        }
        if(cmd==='reserve'){
          panel.querySelector('[data-reserve]').hidden=false;
          panel.querySelector('input').focus();
        }
        if(cmd==='save'){
          try{w.AIWallet.changeReserve(panel.querySelector('input').value);review(ctx);}
          catch(err){panel.querySelector('[data-error]').textContent=err.message;}
        }
      };
      if(initial&&!ctx.grant&&check.permission&&!check.permission.valid&&!rpc&&check.funds&&check.estimate&&
        check.funds.available>=F.atomic(d.amount,F.units[d.token]))
        return open('chat','',{kind:'single',anchor:panel,draft:ctx});
    }catch(e){
      if(!current())return;
      panel.innerHTML=field('Review needed',e.message)+action('refresh','Review transaction')+action('close','Close');
      panel.onclick=event=>{
        if(event.target.dataset.action==='refresh'&&current())review(ctx);
        if(event.target.dataset.action==='close')clear();
      };
    }
  }
  function eligible(d){
    if(d?.op!=='payment'||!d.recipient?.address||d.source!==5042||d.calendar&&d.calendar.freq!=='once'||d.submitted||d.simulation||d.wallet==='personal')return false;
    try{
      return !!w.AgentAuthorization?.preview({single:true,scheduled:!!d.calendar,startAt:d.calendar?.startAt,operation:'payment',amount:d.amount,
        asset:d.token,network:'Arc Mainnet',destination:d.recipient.address,
        contract:w.CHAIN_REGISTRY?.[d.source]?.tokens?.[d.token]?.address}).valid;
    }catch{return false;} // A partial draft still needs the original manual review.
  }
  function authorizeSchedule(ctx,anchor){
    if(!ctx.current())return;
    draft=ctx;ctx.session=w.AuthManager?.getSessionToken?.();
    return open('chat','',{kind:'single',anchor,draft:ctx});
  }
  w.AgentPayment={authorizeSchedule,placeAfter,eligible,scheduled,wallet,remaining,availability,review,open,clear,track,requestFee,status,allowance,inlineActive,dismissDocument,reveal};
  function identity(){
    const entry=contexts.get(byId('aut-permissions'));
    const active=entry||draft;
    if(active&&w.AuthManager?.isAuthenticated?.()&&active.session===w.AuthManager.getSessionToken?.()&&
      (active.scope===F.scope()||w.AgentChatView?.temporary(active.scope)))return;
    clear();
  }
  w.addEventListener('autonoma:identity',identity);
  w.addEventListener('agent:identity',identity);
  w.addEventListener('storage',e=>{
    if(e.key?.includes('agent_auth')&&draft&&!inlineActive())clear();
    const ctx=draft,id=ctx?.awaitingSchedule;
    if(id&&ctx.scope===F.scope()&&ctx.session===w.AuthManager?.getSessionToken?.()&&
       ctx.d.submitted===id&&ctx.tracking?.(id)&&scheduled(ctx.d,ctx.anchor))delete ctx.awaitingSchedule;
  });
})(window);
