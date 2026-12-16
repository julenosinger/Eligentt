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
  const isCurrent=context=>context===draft && context?.current() && context.scope===F.scope();
  function clear(){
    ticket++;
    draft=null;
    clearTimeout(monitor);
    for(const id of ['aut-permissions','aut-payment','wallet-permissions']){
      const node=byId(id);
      if(node){node.replaceChildren();delete node.dataset.intent;node.onclick=node.onsubmit=null;}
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

  function allowance(a,lang='en'){
    const pt=lang==='pt';
    const held=Object.values(a.holds||{});
    const pending=held.reduce((n,v)=>n+F.atomic(v.amount,18),0n);
    function left(limit,used){
      if(!limit)return pt?'Sem teto':'No cap';
      const delta=F.atomic(limit,18)-F.atomic(used,18)-pending;
      return F.format(delta<0n?0n:delta,18);
    }
    if(pt)return left(a.maxSpending,a.usedSpending)+' restante · '+left(a.dailyLimit,Date.now()-a.dailyReset>=86400000?0:a.dailyUsed)+
      ' diário · '+(a.maxUses?Math.max(0,a.maxUses-a.useCount-held.length):'Sem limite de')+' operações · '+held.length+' pendentes';
    return left(a.maxSpending,a.usedSpending)+' total · '+left(a.dailyLimit,Date.now()-a.dailyReset>=86400000?0:a.dailyUsed)+
      ' daily · '+(a.maxUses?Math.max(0,a.maxUses-a.useCount-held.length):'Unlimited')+' transactions · '+held.length+' pending';
  }
  function form(a,d){
    const selected=(name,items,list)=>'<fieldset><legend>'+name+'</legend>'+items.map(x=>
      '<label><input name="'+name+'" type="checkbox" value="'+x+'" '+(list.includes(x)?'checked':'')+'> '+x+'</label>').join(' ')+'</fieldset>';
    const input=(name,title,value='',type='text')=>'<label>'+title+'<input class="cinput" name="'+name+'" type="'+type+'" value="'+safe(value)+'"></label>';
    const until=new Date(a?.expiresAt>Date.now()?a.expiresAt:Date.now()+86400000);
    const time=new Date(+until-until.getTimezoneOffset()*60000).toISOString().slice(0,16);
    const tokens=a?.allowedTokens||[d?.token||'USDC'];
    return '<form><b>'+(a?'Review permission':'New permission')+'</b><div class="ap-grid">'+
      '<label>Authorization<select class="cinput" name="mode">'+(w.AgentSync?.remote()?['once','session','custom','device']:['once','session','custom']).map((m,i)=>
      '<option value="'+m+'" '+((a?.mode||'once')===m?'selected':'')+'>'+['One-time','Session in this tab','Custom','This device'][i]+'</option>').join('')+'</select></label>'+
      input('expires','Expiration · local time',time,'datetime-local')+
      input('maxPerTx','Maximum per transaction',a?a.maxPerTx:d?.amount)+input('maxUses','Maximum transactions',a?.mode==='once'?'':a?.maxUses,'number')+
      input('maxSpending','Total spending limit',a?a.maxSpending||'':d?.amount)+input('dailyLimit','Daily spending limit',a?.dailyLimit)+'</div>'+
      '<p>Limits use token units shared across selected assets. Blank means no cap. One-time permits allow one transaction. Wallet policies still apply.</p>'+
      selected('Tokens',['USDC','EURC','cirBTC'],tokens)+selected('Operations',ops,a?.allowedOperations||['payment'])+
      input('networks','Allowed source networks · comma-separated',a?.allowedNetworks.join(', ')||'Arc Mainnet')+
      input('recipients','Recipients · comma-separated addresses or * for any',a?.allowedRecipients.join(', ')||d?.recipient?.address)+
      (w.AgentSync?.remote()?'<p>Circle payments use account limits. Other operations retain their local permissions.</p>':'')+
      '<p>Changes apply to this wallet only. Saving does not send a payment.</p>'+
      '<button type="submit" class="btn primary">Save permission</button> '+action('back','Cancel')+'</form>';
  }
  async function open(place='chat',notice=''){
    const panel=byId(place==='wallet'?'wallet-permissions':'aut-permissions');
    const ctx=place==='chat' && isCurrent(draft)?draft:null;
    if(!panel)return;
    const scope=F.scope(),az=w.AgentAuthorization, version=++ticket;
    const active=()=>scope===F.scope()&&version===ticket;
    if(ctx)byId('aut-payment').replaceChildren();
    const close=()=>{
      panel.replaceChildren();
      ticket++;
      if(ctx && isCurrent(ctx))return review(ctx);
    };
    panel.innerHTML='<b>Permission Center</b> · Checking wallet… '+action('close','Close');
    panel.onclick=e=>{if(e.target.dataset.action==='close')close();};
    try{
      const address=await wallet(scope);
      if(!active())return;
      try{await w.AgentSync?.refresh()}
      catch{notice='Could not refresh account permissions. Local records are unchanged.'}
      if(!active())return;
      const account=w.AgentSync?.remote();
      const records=az.getAll();
      const current=new Set(az.getActive().map(a=>a.id));
      panel.innerHTML='<b>Permission Center</b> '+action('close',ctx?'Resume draft':'Close')+
        field('Circle AI Smart Wallet · Arc Mainnet',address)+'<div data-result role="status">'+safe(notice)+'</div>'+
        '<div data-body>'+action('new','New permission',true)+records.map((a,i)=>{
          const state=account&&!a.remote&&a.status==='active'&&a.allowPayments?'Local · review for account use':current.has(a.id)?'Authorized':a.status!=='active'?a.status:a.expiresAt<=Date.now()?'Expired':'Scope inactive';
          return '<div class="ap-record">'+field(state+' · '+(a.mode||'Legacy'),(a.allowedOperations?.length?a.allowedOperations.join(', '):az.fmtAllowedOps(a))+
            ' · '+a.allowedTokens.join(', ')+' · '+a.allowedNetworks.join(', '))+
            field('Recipients',a.allowedRecipients.join(', '))+field('Remaining allowance',allowance(a))+
            field('Used / Total spending limit',String(a.usedSpending??'Unavailable')+' / '+allowed(a.maxSpending))+
            field('Reserved',F.format(Object.values(a.holds||{}).reduce((n,v)=>n+F.atomic(v.amount,18),0n),18))+
            field('Storage',a.remote?'Account coordinator':a.mode==='session'?'This tab':'Local permission')+
            field('Per transaction / Expiration',allowed(a.maxPerTx)+' / '+date(a.expiresAt))+
            (a.version===2 && ['active','expired'].includes(a.status)?action('edit'+i,state==='Expired'?'Renew authorization':'Edit permissions'):'')+
            (a.status==='active'?action('revoke'+i,'Revoke authorization'):'')+'</div>';
        }).join('')+'</div>';
      const result=panel.querySelector('[data-result]'),body=panel.querySelector('[data-body]');
      let editing=null,saving=false;
      const submit=async fn=>{
        if(saving||!active())return;
        saving=true;result.textContent='Checking wallet…';
        try{
          await wallet(scope);
          if(!active())return;
          await fn();
          if(!active())return;
          w.AIWallet.renderPermissions?.();
          if(ctx)close();
          else open(place,'Permission updated. No payment submitted.');
        }catch(e){result.textContent=e.message;panel.scrollTop=0;}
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
        if(!active())return;
        if(cmd==='back')return open(place);
        if(cmd.startsWith('revoke')){
          const a=records[Number(cmd.slice(6))];
          if(a.remote)return submit(()=>w.AgentSync.manage('revoke',a));
          return submit(()=>{if(!az.revokeAuthorization(a.id,'Permission Center'))throw Error('Check current authorization');});
        }
        editing=cmd==='new'?null:records[Number(cmd.slice(4))];
        body.innerHTML=form(editing,ctx?.d);
        body.querySelector('[name=mode]').dispatchEvent(new Event('change',{bubbles:true}));
        panel.scrollTop=0;
      };
      panel.onsubmit=e=>{
        e.preventDefault();
        const data=new FormData(e.target);
        const list=name=>data.get(name).split(',').map(v=>v.trim()).filter(Boolean);
        const rules={...Object.fromEntries(data),allowedRecipients:list('recipients'),allowedNetworks:list('networks'),
          allowedOperations:data.getAll('Operations'),allowedTokens:data.getAll('Tokens'),
          expiresAt:Date.parse(data.get('expires'))};
        submit(async()=>{
          const delegated=rules.allowedOperations.some(o=>['payment','multisend','scheduled','recurring'].includes(o));
          if(!account||(!delegated&&!editing?.remote))return az.configure(rules,editing?.id);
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
          return w.AgentSync.manage('configure',editing,rules);
        });
      };
      panel.scrollTop=0;
    }catch(e){
      if(active())panel.innerHTML=field('Permission Center',e.message)+action('close','Close');
    }
  }

  function status(it,entry){
    const hash=[it?.txHash,entry?.txHash].find(x=>/^0x[a-f0-9]{64}$/i.test(x));
    const conflict=hash&&entry?.txHash&&hash.toLowerCase()!==String(entry.txHash).toLowerCase();
    if(conflict)return {state:'Pending verification',confirmed:false};
    const confirmed=it?.status==='executed' && it.confirmed===true && hash===it.txHash && !!hash;
    const state=confirmed?'Confirmed':it?.status==='expired'?'Expired':it?.status==='cancelled'?'Cancelled':
      ['failed','reverted','rejected'].includes(it?.status)||['blocked','failed'].includes(entry?.status)?'Failed':
      hash?'Submitted · Pending confirmation':entry?.status==='execution_unknown'||entry?.status==='submitted'?
      'Pending confirmation · Submission not yet verified':entry?.status==='awaiting_auth'?'Authorization required':
      it?.status==='approved'?'Authorized · Not dispatched':it?'Processing':'Status unavailable';
    return {state,hash,confirmed};
  }
  function track(id){
    clearTimeout(monitor);
    draft=null;
    const scope=F.scope(),panel=byId('aut-payment');
    let checking=false;
    const refresh=()=>{
      if(scope!==F.scope() || !panel.isConnected || panel.dataset.intent!==id)return;
      const it=w.AIWallet.getIntents().find(v=>v.id===id && v.scope===scope);
      const entry=it?.schedId && w.AgentScheduleExecutor?.getExecutionLog(Infinity).find(v=>v.scheduleId===it.schedId);
      const {state,hash,confirmed}=status(it,entry);
      const detail=it?.status==='executed'?'':entry?.reason||reason(it)||'';
      const content=field('Execution status',state)+(it?field(it.amount+' '+it.token+' · Arc Mainnet',it.to):'')+
        safe(detail)+(hash?'<a target="_blank" rel="noopener noreferrer" href="https://explorer.arc.io/tx/'+hash+'">View on Explorer</a>':'')+
        (!confirmed?action('refresh','Check transaction status'):'')+action('wallet','AI Smart Wallet')+action('close','Close');
      if(panel.innerHTML!==content){
        panel.innerHTML=content;
        w.dispatchEvent(new Event('agent:payment-status'));
      }
      panel.onclick=async e=>{
        const cmd=e.target.dataset.action;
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
    refresh();
  }

  function summary(d,r,address){
    const a=r.permission?.auth,allow=r.permission?.allowance,b=r.funds,g=r.estimate;
    const digits=F.units[d.token], fmt=n=>F.format(n,digits)+' '+d.token, gas=n=>F.format(n,18)+' USDC';
    const value=F.atomic(d.amount,digits);
    const ready=r.valid && g && r.permission?.valid;
    const cost=g && (d.token==='USDC'?gas(value*10n**12n+g.cost):fmt(value)+' + '+gas(g.cost));
    return '<b>Review · '+(ready?'Authorized':r.permission?.valid?'Check payment':'Authorization required')+'</b>'+
      '<div class="ap-grid">'+field('Source wallet · Circle',address)+field('Destination',d.recipient.address)+
      field('Network / Execution mode','Arc Mainnet · 5042 / Immediate')+field('Amount',fmt(value))+
      field('Total balance',b&&fmt(b.raw))+field('Operational balance',b&&fmt(b.raw-b.allocated>=0n?b.raw-b.allocated:0n))+
      field('Reserved balance',b&&fmt(b.allocated)+' + '+gas(b.reserve)+' floor')+
      field('Estimated gas',g&&gas(g.estimated))+field('Network fee budget',g&&gas(g.cost))+
      field('Applicable fees','Direct transfer · network only')+field('Estimated total incl. margin',cost)+
      field('Available to send · maximum before limits',b&&g&&fmt(b.available))+
      field('Remaining available',b&&g&&b.available>=value?fmt(b.available-value):null)+
      field('Available allowance',allow && allowance(a))+field('Scope',a&&((a.allowedOperations?.length?a.allowedOperations.join(', '):w.AgentAuthorization.fmtAllowedOps(a))+' · '+a.allowedTokens.join(', ')))+
      field('Expiration',a && date(a.expiresAt))+'</div>'+
      field('Execution status',reason(r)||'Review · Not submitted')+
      (ready?action('confirm','Confirm & Execute',true):'')+action('permissions','Review permissions')+
      action('refresh','Refresh balance')+action('reserve','Adjust gas reserve')+action('close','Close review')+
      '<div data-reserve hidden><label>Additional USDC to keep after gas · blank for automatic<input class="cinput" inputmode="decimal" value="'+
      safe(w.AIWallet._getGasCfg().customReserve?F.format(b?.reserve??F.atomic(w.AIWallet._getGasCfg().minReserve,18),18):'')+'"></label>'+
      action('save','Save reserve')+'</div><div data-error role="alert"></div>';
  }
  async function review(ctx,confirm=null){
    if(!ctx.current() || ctx.scope!==F.scope())return;
    const d=ctx.d,version=++ticket;
    draft=ctx;
    clearTimeout(monitor);
    let accepted;
    const panel=byId('aut-payment'),current=()=>ticket===version&&
      (accepted&&ctx.tracking?ctx===draft&&ctx.scope===F.scope()&&ctx.tracking(accepted):isCurrent(ctx));
    byId('aut-permissions').replaceChildren();
    delete panel.dataset.intent;
    panel.onclick=null;
    panel.textContent=confirm?'Processing · Verifying permission and network costs…':'Review · Checking your Circle wallet and fees…';
    const opts={token:d.token,amount:d.amount,to:d.recipient.address,manualConfirmation:true};
    try{
      const address=await wallet(ctx.scope);
      await ctx.revalidate();
      if(!current())return;
      const check=await w.AIWallet.reviewPayment({...opts,...(confirm||{})});
      if(!current())return;
      d.lastCheck=reason(check)||null;
      ctx.save();
      if(confirm && check.valid && check.estimate && check.permission?.valid && confirm.authId===check.permission.auth.id){
        const key='autonoma:'+d.id;
        const existing=w.AIWallet.getIntents().find(it=>it.callId===key);
        const retryLocal=existing?.status==='rejected' && !existing.schedId;
        const id=w.AIWallet.submitIntent({...opts,...confirm,op:'payment',executionMode:'instant',network:'Arc_Mainnet',
          freq:'once',source:'autonoma',idempotencyKey:key});
        if(!id)throw Error('Check for an existing request in AI Smart Wallet before retrying.');
        // Persist the accepted request before awaiting validation. A tab
        // close or transport timeout cannot turn it into a second draft.
        accepted=d.submitted=id;
        ctx.save();
        const validated=await w.AIWallet.whenValidated(id);
        if(!current())return;
        if((validated?.status==='approved' || retryLocal && validated?.status==='rejected') &&
            !validated.schedId && validated.authId===confirm.authId && validated.gasCeiling===confirm.gasCeiling)
          await w.AIWallet.executeIntent(id);
        if(!current())return;
        const result=w.AIWallet.getIntents().find(it=>it.id===id);
        if(result?.status==='rejected' && !result.schedId){
          accepted=null;delete d.submitted;d.lastCheck=reason(result);ctx.save();
          throw Error(d.lastCheck||'Permission changed. Review the transaction.');
        }
        ctx.save();
        track(id);
        return;
      }
      panel.innerHTML=summary(d,check,address);
      panel.scrollTop=0;
      panel.onclick=e=>{
        if(!current())return;
        const cmd=e.target.dataset.action;
        if(cmd==='close')clear();
        if(cmd==='confirm' && check.valid && check.estimate && check.permission?.valid)
          review(ctx,{authId:check.permission.auth.id,gasCeiling:String(check.estimate.cost)});
        if(cmd==='refresh')review(ctx);
        if(cmd==='permissions')open();
        if(cmd==='reserve'){
          panel.querySelector('[data-reserve]').hidden=false;
          panel.querySelector('input').focus();
        }
        if(cmd==='save'){
          try{w.AIWallet.changeReserve(panel.querySelector('input').value);review(ctx);}
          catch(err){panel.querySelector('[data-error]').textContent=err.message;}
        }
      };
    }catch(e){
      if(!current())return;
      panel.innerHTML=field('Review needed',e.message)+action('refresh','Review transaction')+action('close','Close');
      panel.onclick=event=>{
        if(event.target.dataset.action==='refresh'&&current())review(ctx);
        if(event.target.dataset.action==='close')clear();
      };
    }
  }
  w.AgentPayment={review,open,clear,track,status,allowance};
  w.addEventListener('autonoma:identity',clear);
  w.addEventListener('agent:identity',clear);
  w.addEventListener('storage',e=>{if(e.key?.includes('agent_auth')&&draft)clear();});
})(window);
