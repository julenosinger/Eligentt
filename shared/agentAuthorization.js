/**
 * Autonoma Agent Authorization — Delegated Execution Authorization
 * Manages on-chain authorization from user wallet to Agent Wallet.
 * The Agent Wallet may only execute operations explicitly granted by the user.
 * Authorization is revocable at any time.
 * Attached to window.AgentAuthorization
 */
(function(){
  'use strict';

  var AUTH_KEY = 'elligentt_agent_auth_v1';
  var AUTH_HISTORY_KEY = 'elligentt_agent_auth_history_v1';
  var authorizations = [];
  var authHistory = [];

  function scopedKey(k) { return typeof window !== 'undefined' && window.AgentFinance ? window.AgentFinance.key(k) : k; }
  function load(){
    try { var r=localStorage.getItem(scopedKey(AUTH_KEY)); if(r) authorizations=JSON.parse(r); } catch(e){ authorizations=[]; }
    try { var rh=localStorage.getItem(scopedKey(AUTH_HISTORY_KEY)); if(rh) authHistory=JSON.parse(rh); } catch(e){ authHistory=[]; }
    invalidateExpired();
  }

  function save(){
    persist(authorizations);
  }

  function saveHistory(){
    try { localStorage.setItem(scopedKey(AUTH_HISTORY_KEY), JSON.stringify(authHistory)); } catch(e){}
  }

  /* ── Canonical network normalization (Arc Mainnet = 5042 is canonical) ── */
  function _normalizeNetwork(n){
    var s = String(n == null ? '' : n).trim().toLowerCase();
    if (!s) return '';
    if (s === '5042' || s === 'arc' || s === 'arc mainnet' || s === 'arc_mainnet') return 'arc mainnet';
    return s;
  }

  function _networkAllowed(allowed, network){
    if (!allowed || !Array.isArray(allowed)) return false;
    var target = _normalizeNetwork(network);
    if (!target) return false;
    for (var i = 0; i < allowed.length; i++) {
      if (allowed[i] === '*' || _normalizeNetwork(allowed[i]) === target) return true;
    }
    return false;
  }

  function invalidateExpired(){
    var now=Date.now();
    for(var i=0;i<authorizations.length;i++){
      var a=authorizations[i];
      if(a.status==='active'&&a.expiresAt&&a.expiresAt<=now){ a.status='expired'; }
      if(a.status==='active'&&a.maxUses&&a.useCount>=a.maxUses){ a.status='depleted'; }
    }
  }

  function recordAuthHistory(authId, action, details){
    authHistory.unshift({
      timestamp:Date.now(), authId:authId, action:action, details:details||''
    });
    if(authHistory.length>200) authHistory.length=200;
    saveHistory();
  }

  /* ── Create Agent Authorization ── */
  // Session permissions are scoped to this login. A reload in the same tab
  // keeps the session marker, but another login never inherits it.
  function sessionMarker(create){
    const storage=window.sessionStorage;
    if(!storage)return null;
    const key='elligentt_agent_grant_session';
    let value=storage.getItem(key);
    if(!value && create){
      value=crypto.randomUUID();
      storage.setItem(key,value);
    }
    return value;
  }
  function ownerMatches(a){
    const agent=window.CircleAgent?.peekAddress?.() || window.CircleAgent?.getCachedAddress?.();
    if(a.agentWallet && window.CircleAgent && (!agent || String(a.agentWallet).toLowerCase()!==agent.toLowerCase()))return false;
    if(a.mode==='session' && (!a.sessionMarker || sessionMarker(false)!==a.sessionMarker))return false;
    if(a.scope && a.scope!==window.AgentFinance?.scope())return false;
    if(a.grantedBy && typeof walletAddress!=='undefined' && String(a.grantedBy).toLowerCase()!==String(walletAddress||'').toLowerCase())return false;
    return true;
  }
  // A projection is display/preflight only. Never merge remote grants into
  // localStorage, including on a logout, account switch or quota error.
  const projected=()=>window.AgentSync?.project?.()||[];
  const delegated=()=>window.AgentSync?.remote?.();
  const holds=new Map();
  function project(row){
    const ops=row.allowedOperations;
    return {...row,version:2,remote:true,scope:window.AgentFinance.scope(),agentWallet:window.CircleAgent.peekAddress(),
      sessionMarker:row.mode==='session'?sessionMarker(true):null,
      grantedBy:JSON.parse(window.AgentFinance.identity())[2]||null,
      allowPayments:ops.includes('payment')||ops.includes('multisend'),
      allowScheduled:ops.includes('scheduled'),allowRecurring:ops.includes('recurring')};
  }
  function candidates(opts){
    if(opts.single&&window.AgentSync?.required?.()&&!delegated())return [];
    return delegated()&&['payment','scheduled','recurring','multisend'].includes(opts.operation)?
      projected():authorizations;
  }
  // Read an existing authorization association only. Never infer consent
  // from a schedule, auto-select a different grant or start a job here.
  function reviewedPermission(key){
    const networkFee=key&&window.AIWallet?.paymentFee?.(key);
    if(networkFee){
      const id=holds.get(key);
      if(delegated()&&!id)throw Error('Missing payment reservation');
      return {networkFee,...(id?{grantId:id}:{})};
    }
    if(!key||!delegated())return null;
    const hold=holds.get(key);
    if(hold)return {grantId:hold};
    const [id,occurrence]=key.split('|');
    if(!occurrence||typeof ScheduleEngine==='undefined')return null;
    const record=ScheduleEngine.getById?.(id);
    if(!record||record.immediatePayment||record.scope!==window.AgentFinance.scope()||
      !record.authId?.startsWith('srv-')||!projected().some(g=>g.id===record.authId&&g.status==='active'))return null;
    return {grantId:record.authId,scheduled:true,recurring:record.freq!=='once'};
  }
  function normalizedGrant(opts){
    const F=window.AgentFinance;
    const operations={payment:'allowPayments',multisend:'allowPayments',scheduled:'allowScheduled',
      recurring:'allowRecurring',swap:'allowSwap',bridge:'allowBridge',crosschain:'allowCrosschain',
      x402:'allowX402',treasury:'allowTreasury',vault:'allowVault',contract:'allowContracts'};
    const unique=val=>Array.isArray(val)?[...new Set(val)]:[];
    const allowedOperations=unique(opts.allowedOperations);
    const allowedTokens=unique(opts.allowedTokens);
    const allowedNetworks=unique(opts.allowedNetworks);
    const allowedRecipients=unique(opts.allowedRecipients);
    if(!allowedOperations.length || !allowedOperations.every(o=>Object.hasOwn(operations,o)) ||
       !allowedTokens.length || !allowedTokens.every(t=>['USDC','EURC','cirBTC'].includes(t)) ||
       !allowedNetworks.length || !allowedNetworks.every(n=>typeof n==='string' && n && n!=='*') ||
       !allowedRecipients.length || !allowedRecipients.every(a=>a==='*' ? allowedRecipients.length===1 :
          /^0x[a-f0-9]{40}$/i.test(a) && BigInt(a)>0n))throw Error('Check scope, recipients and assets');
    const destinations=unique(opts.bridgeDestinations);
    if(opts.bridgeDestinations&&(!destinations.length||!destinations.every(id=>Number.isSafeInteger(id)&&id>0)||
       !allowedOperations.every(x=>['bridge','crosschain'].includes(x))))throw Error('Check destination network');
    const documentOnly=opts.mode==='automation'&&/^doc1\.[a-f0-9]{64}$/.test(opts.automationId);
    if(!documentOnly&&!['once','session','custom'].includes(opts.mode))throw Error('Select an authorization type');
    const expiresAt=Number(opts.expiresAt);
    if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())throw Error('Choose a future expiration');
    const maxUses=opts.mode==='once'?1:opts.maxUses==null||opts.maxUses===''?null:Number(opts.maxUses);
    if(maxUses!==null && (!Number.isSafeInteger(maxUses)||maxUses<1))throw Error('Invalid transaction count');
    const digits=Math.max(...allowedTokens.map(t=>F.units[t]));
    const limit=x=>x==='' || x==null ? null : F.decimal(x,digits);
    const agentWallet=window.CircleAgent?.peekAddress?.();
    if(!agentWallet || !window.AuthManager?.isAuthenticated?.())throw Error('Sign in and verify your Circle wallet');
    const session=opts.mode==='session'?sessionMarker(true):null;
    if(opts.mode==='session' && !session)throw Error('Session storage unavailable');
    const flags=Object.fromEntries(Object.values(operations).map(k=>[k,false]));
    for(const op of allowedOperations)flags[operations[op]]=true;
    return {...flags,...(opts.timeWindow?{timeWindow:opts.timeWindow}:{}),
      ...(opts.maxRiskLevel?{maxRiskLevel:opts.maxRiskLevel}:{}),...(destinations.length?{bridgeDestinations:destinations}:{}),...(documentOnly?{automationId:opts.automationId,allowedContracts:opts.allowedContracts}:{}),
      mode:opts.mode,version:2,sessionMarker:session,scope:F.scope(),maxUses,
      durationMs:expiresAt-Date.now(),expiresAt,agentWallet,allowedOperations,allowedNetworks,allowedTokens,allowedRecipients,
      maxSpending:limit(opts.maxSpending)||0,maxPerTx:limit(opts.maxPerTx),dailyLimit:limit(opts.dailyLimit)};
  }

  function configure(opts,id,creation){
    const scope=normalizedGrant(opts);
    if(creation){
      if(id||!/^srv-[a-f0-9-]{36}$/.test(creation))throw Error('Invalid permission reference');
      const stored=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
      const existing=stored.find(a=>a.creation===creation.slice(4));
      if(existing){
        const same=Object.keys(scope).filter(k=>k!=='durationMs').every(k=>
          JSON.stringify(scope[k])===JSON.stringify(existing[k]));
        if(!same||!ownerMatches(existing)||existing.status!=='active'||existing.expiresAt<=Date.now())
          throw Error('Permission changed. Check the original grant.');
        authorizations=stored;
        return existing;
      }
      authorizations=stored;
      scope.creation=creation.slice(4);
    }
    if(scope.automationId){
      const stored=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
      if(!id&&stored.some(a=>a.automationId===scope.automationId&&['active','expired'].includes(a.status)))
        throw Error('Document permission already saved. Refresh the review.');
      authorizations=stored;
    }
    if(!id)return createAuthorization(scope);
    const prev=authorizations.find(x=>x.id===id);
    if(!prev || !ownerMatches(prev) || !['active','expired'].includes(prev.status))throw Error('Review current permissions');
    if((prev.automationId||null)!==(scope.automationId||null))throw Error('Review the original document permission.');
    if(Object.keys(prev.holds||{}).length)throw Error('Transaction pending. Check transaction status before editing.');
    if(scope.maxUses && scope.maxUses<=prev.useCount)throw Error('Transaction count already consumed');
    if(scope.maxSpending && window.AgentFinance.atomic(scope.maxSpending,18)<=window.AgentFinance.atomic(prev.usedSpending,18))
      throw Error('Total allowance already consumed');
    const next={...prev,...scope,status:'active',updatedAt:Date.now()};
    const list=authorizations.map(a=>a===prev?next:a);
    persist(list);
    authorizations=list;
    recordAuthHistory(id,'MODIFIED','Scope reviewed. Spending retained.');
    return next;
  }

  function persist(list){
    const data=JSON.stringify(list),key=scopedKey(AUTH_KEY);
    const before=JSON.parse(localStorage.getItem(key)??'[]');
    if(!Array.isArray(before) || before.some(row=>{
      const next=list.find(x=>x.id===row?.id);
      return !next || !row?.id || (row.status==='revoked' && next.status!=='revoked') ||
        row.useCount>next.useCount || Object.keys(row.holds||{}).some(k=>!next.holds?.[k] && !next.settled?.[k]);
    }))
      throw Error('Permission history changed. Refresh before saving.');
    localStorage.setItem(key,data);
    if(localStorage.getItem(key)!==data)throw Error('Permission storage unavailable');
  }

  // Charge a permission only once. A pending Circle operation occupies its
  // allowance until a receipt or a definite pre-submission rejection resolves it.
  function checkHold(id,key,operation='payment'){
    if(id?.startsWith('srv-')){
      const a=projected().find(g=>g.id===id);
      return !!(holds.get(key)===id&&a?.status==='active'&&a.expiresAt>Date.now()&&ownerMatches(a));
    }
    const list=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
    const a=list.find(x=>x.id===id);
    return !!(a?.holds?.[key] && a.status==='active' && a.expiresAt>Date.now() &&
      ownerMatches(a) && checkOperationPermission(a,operation) && (a.holds[key].operation||'payment')===operation);
  }
  function reserve(id,key,opts){
    authorizations=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
    const result=validateExecution({...opts,authId:id,single:!!window.AIWallet?.paymentFee?.(key)});
    if(!result.valid)throw Error(result.reason);
    const a=result.auth;
    if(a.remote){
      if(holds.has(key)||a.holds?.[key])throw Error('Transaction already submitted');
      holds.set(key,id);return true;
    }
    if(a.holds?.[key] || a.settled?.[key])throw Error('Transaction already submitted');
    const next={...a,holds:{...a.holds,[key]:{amount:opts.amount,at:Date.now(),operation:opts.operation||'payment'}}};
    const list=authorizations.map(x=>x===a?next:x);
    persist(list); authorizations=list;
    return true;
  }
  function settle(key,confirmed){
    if(holds.delete(key)||projected().some(g=>Object.hasOwn(g.holds,key))){
      window.AgentSync.refresh().catch(()=>console.warn('Allowance awaiting reconciliation'));
      return true;
    }
    authorizations=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
    const a=authorizations.find(x=>Object.hasOwn(x.holds||{},key));
    if(!a)return false;
    const amount=a.holds[key].amount;
    const n={...a,holds:{...a.holds},settled:{...a.settled,[key]:confirmed?'confirmed':'failed'}};
    delete n.holds[key];
    if(confirmed){
      const F=window.AgentFinance, q=x=>F.atomic(x||0,18);
      if(Date.now()-n.dailyReset>=86400000){n.dailyUsed=0;n.dailyReset=Date.now();}
      n.usedSpending=F.format(q(n.usedSpending)+q(amount),18);
      n.dailyUsed=F.format(q(n.dailyUsed)+q(amount),18);
      n.lastUsed=Date.now();
      n.useCount++;
      if(n.status==='active' && ((n.maxUses && n.useCount>=n.maxUses) ||
         (n.maxSpending && q(n.usedSpending)>=q(n.maxSpending))))n.status='depleted';
    }
    const list=authorizations.map(x=>x===a?n:x);
    persist(list);authorizations=list;
    recordAuthHistory(a.id,confirmed?'USED':'RELEASED',(a.holds[key].operation||'payment')+' '+amount);
    return true;
  }

  function createAuthorization(opts){
    invalidateExpired();
    var id='agentauth_'+Date.now()+'_'+Math.random().toString(36).substr(2,6);
    var now=Date.now();
    var auth={
      id:id, status:'active', version:opts.version||1,
      ...(opts.creation?{creation:opts.creation}:{}),
      ...(opts.automationId?{automationId:opts.automationId}:{}),
      maxPerTx:opts.maxPerTx||null,mode:opts.mode||'custom',scope:window.AgentFinance?.scope?.(),
      sessionMarker:opts.sessionMarker||null, allowX402:opts.allowX402===true,
      // Scope
      maxSpending:opts.maxSpending||0, usedSpending:0,
      allowedTokens:opts.allowedTokens||['USDC'],
      allowedContracts:opts.allowedContracts||['*'],
      allowedNetworks:opts.allowedNetworks||['Arc Mainnet'],
      allowedOperations:opts.allowedOperations||[],
      // Limits
      dailyLimit:opts.dailyLimit||null, dailyUsed:0, dailyReset:now,
      sessionDuration:opts.sessionDuration||86400000,
      expiresAt:now+(opts.durationMs||3600000),
      maxUses:opts.maxUses||null, useCount:0,
      // Risk
      maxRiskLevel:opts.maxRiskLevel||'MEDIUM',
      timeWindow:opts.timeWindow||null, // {start:0,end:24} hours UTC
      // Recipients
      allowedRecipients:opts.allowedRecipients||['*'],
      bridgeDestinations:opts.bridgeDestinations||['*'],
      treasuryPermissions:opts.treasuryPermissions||false,
      // Operations
      allowSwap:opts.allowSwap===true,
      allowBridge:opts.allowBridge===true,
      allowTreasury:opts.allowTreasury===true,
      allowPayments:opts.allowPayments===true,
      allowContracts:opts.allowContracts===true,
      allowVault:opts.allowVault===true,
      allowCrosschain:opts.allowCrosschain===true,
      allowRecurring:opts.allowRecurring===true,
      allowScheduled:opts.allowScheduled===true,
      // Meta
      grantedBy:opts.grantedBy||(typeof walletAddress!=='undefined'?walletAddress:null),
      agentWallet:opts.agentWallet||(function(){ try { return (typeof CircleAgent!=='undefined'&&CircleAgent.getCachedAddress)?CircleAgent.getCachedAddress():null; } catch(_e){ return null; } })(),
      purpose:opts.purpose||'',
      grantedAt:now, lastUsed:null,
      onChainAuthId:opts.onChainAuthId||null,
      signatureProof:opts.signatureProof||null
    };
    if(opts.version===2)auth.expiresAt=opts.expiresAt;
    const next=[auth,...authorizations];
    persist(next);authorizations=next;
    recordAuthHistory(id,'CREATED',{opts:JSON.parse(JSON.stringify(opts))});
    return auth;
  }

  /* ── Revoke ── */
  function revokeAuthorization(id, reason){
    var a=authorizations.find(function(x){return x.id===id;});
    if(!a) return false;
    a.status='revoked'; a.revokedAt=Date.now(); a.revokeReason=reason||'User requested';
    save(); recordAuthHistory(id,'REVOKED',reason);
    return true;
  }

  function revokeAll(reason){
    var r=reason||'Revoke all agent authorizations';
    authorizations.forEach(function(a){ if(a.status==='active'){ a.status='revoked'; a.revokedAt=Date.now(); a.revokeReason=r; } });
    save(); recordAuthHistory('all','REVOKED_ALL',r);
    return true;
  }

  /* ── Validate execution against authorization ── */
  function validateExecution(opts){
    invalidateExpired();
    return evaluate(opts,candidates(opts));
  }
  // Final schedule checks cannot rely on a storage event arriving first.
  function occurrencePending(key){
    const local=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
    return holds.has(key)||!Array.isArray(local)||local.concat(projected()).some(g=>
      Object.hasOwn(g.holds||{},key)||Object.hasOwn(g.settled||{},key));
  }
  // At broadcast, count other reservations, but never charge this exact
  // occurrence twice against the remaining allowance or transaction count.
  function scheduledHold(opts,key){
    const local=JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
    const grant=local.find(g=>g.id===opts.authId),hold=grant?.holds?.[key];
    if(!hold||hold.operation!=='payment'||hold.amount!==opts.amount)return {valid:false};
    const pending={...grant.holds};
    delete pending[key];
    return evaluate(opts,[{...grant,holds:pending}]);
  }
  function scheduleCheck(opts){
    const list=delegated()||window.AgentSync?.required?.()?candidates(opts):
      JSON.parse(localStorage.getItem(scopedKey(AUTH_KEY))||'[]');
    if(occurrencePending(opts.occurrence))throw Error('Check pending payment status.');
    return evaluate(opts,list.map(g=>({...g})));
  }
  function preview(opts){
    return evaluate(opts,candidates(opts).map(a=>({...a})));
  }
  function evaluate(opts,list){
    var operation=opts.operation||'';
    var amount=opts.amount||0;
    const quantity = v => window.AgentFinance ? window.AgentFinance.atomic(v || 0,18) : Number(v || 0);
    var asset=opts.asset||'USDC';
    var network=opts.network||'Arc Mainnet';
    var contract=opts.contract||'';
    var destination=opts.destination||'';
    var now=Date.now();
    var activeAuths=list.filter(a=>a.status==='active' && a.expiresAt>now && ownerMatches(a) && (!opts.authId||opts.authId===a.id));

    if(activeAuths.length===0){
      const prev=list.find(a=>(!opts.authId||opts.authId===a.id) && checkOperationPermission(a,operation));
      const reason=!prev?'No active agent authorization':prev.status==='revoked'?'Authorization revoked':
        prev.status==='depleted'?'Authorization already consumed':prev.expiresAt<=now?'Authorization expired':'Permission scope mismatch';
      const wrongWallet=prev?.grantedBy && typeof walletAddress==='string' && walletAddress &&
        String(prev.grantedBy).toLowerCase()!==walletAddress.toLowerCase();
      return {valid:false,reason,needsAuthorization:true,wrongWallet:!!wrongWallet};
    }

    var results=[];
    for(var i=0;i<activeAuths.length;i++){
      var a=activeAuths[i];
      if(a.validFrom>now){
        results.push({auth:a,valid:false,reason:'Permission not yet active.'});continue;
      }
      if(opts.single&&opts.scheduled){
        const due=Date.parse(opts.startAt),hour=new Date(due).getUTCHours();
        if(!(due>now&&due<a.expiresAt)){
          results.push({auth:a,valid:false,reason:'Permission expires before the scheduled payment.'});continue;
        }
        if(!a.allowScheduled||a.timeWindow&&(hour<a.timeWindow.start||hour>=a.timeWindow.end)){
          results.push({auth:a,valid:false,reason:'Schedule not covered at the requested time.'});continue;
        }
      }
      if(opts.single&&a.automationId){
        results.push({auth:a,valid:false,reason:'Permission restricted to an automation.'});continue;
      }
      if(a.automationId?.startsWith('doc1.')&&
          (operation!=='payment'||!opts.scheduled||a.automationId!==opts.documentScope)){
        results.push({auth:a,valid:false,reason:'Permission limited to the reviewed document.'});continue;
      }
      var checks=[];
      const pending=Object.values(a.holds||{});
      const held=pending.reduce((sum,row)=>sum+quantity(row.amount),quantity(0));
      const remaining=(limit,used)=>{
        const delta=quantity(limit)-quantity(used)-held;
        const left=delta<quantity(0)?quantity(0):delta;
        return window.AgentFinance ? window.AgentFinance.format(left,18) : left;
      };
      if(a.maxPerTx && quantity(amount)>quantity(a.maxPerTx)){
        results.push({auth:a,valid:false,reason:'Per-transaction limit exceeded'});continue;
      }
      if(opts.scheduled && a.version>=2 && !a.allowScheduled){
        results.push({auth:a,valid:false,reason:'Scheduled permission required'});continue;
      }

      // Time window check
      if(a.timeWindow){
        var h=new Date().getUTCHours();
        if(h<a.timeWindow.start||h>=a.timeWindow.end){
          results.push({auth:a,valid:false,reason:'Outside allowed time window ('+a.timeWindow.start+':00-'+a.timeWindow.end+':00 UTC)'});
          continue;
        }
      }

      // Daily limit check (reset if new day)
      if(a.dailyLimit&&Date.now()-a.dailyReset>86400000){ a.dailyUsed=0; a.dailyReset=Date.now(); }
      if(a.dailyLimit&&quantity(a.dailyUsed)+held+quantity(amount)>quantity(a.dailyLimit)){
        results.push({auth:a,valid:false,reason:'Daily limit exceeded ('+a.dailyLimit+')',remaining:remaining(a.dailyLimit,a.dailyUsed)});
        continue;
      }

      // Max spending check
      if(a.maxSpending>0&&quantity(a.usedSpending)+held+quantity(amount)>quantity(a.maxSpending)){
        results.push({auth:a,valid:false,reason:'Max spending exceeded ('+a.maxSpending+')',remaining:remaining(a.maxSpending,a.usedSpending)});
        continue;
      }

      // Token check
      if(a.allowedTokens.indexOf('*')===-1&&a.allowedTokens.indexOf(asset)===-1){
        results.push({auth:a,valid:false,reason:'Token '+asset+' not allowed'});
        continue;
      }

      // Network check (canonical — Arc/arc/ARC/5042 all resolve to Arc Mainnet)
      if(a.allowedNetworks.indexOf('*')===-1&&!_networkAllowed(a.allowedNetworks, network)){
        results.push({auth:a,valid:false,reason:'Network '+network+' not allowed'});
        continue;
      }

      if(['bridge','crosschain'].includes(operation)&&a.bridgeDestinations?.length&&
         !a.bridgeDestinations.includes('*')&&!a.bridgeDestinations.some(id=>String(id)===String(opts.destinationChainId))){
        results.push({auth:a,valid:false,reason:'Destination network outside permission'});continue;
      }

      // Operation check
      if(a.allowedOperations.length>0&&a.allowedOperations.indexOf(operation)===-1){
        results.push({auth:a,valid:false,reason:'Operation '+operation+' not allowed'});
        continue;
      }

      // Operation-specific checks
      if(!checkOperationPermission(a,operation)){
        results.push({auth:a,valid:false,reason:'Operation '+operation+' not permitted'});
        continue;
      }

      // Contract check
      if(contract&&a.allowedContracts.indexOf('*')===-1&&!a.allowedContracts.some(v=>v===contract||
        /^0x[a-f0-9]{40}$/i.test(v)&&v.toLowerCase()===contract.toLowerCase())){
        results.push({auth:a,valid:false,reason:'Contract not trusted'});
        continue;
      }

      // Destination check
      const targets=opts.recipients?.length?opts.recipients.map(r=>r.addr||r.address||''):[destination];
      if(a.allowedRecipients.indexOf('*')===-1 && targets.some(to=>!to ?
        a.version===2 && !opts.checkingPolicy && ['payment','multisend','recurring','crosschain','x402'].includes(operation):
        !a.allowedRecipients.some(r=>String(r).toLowerCase()===String(to).toLowerCase()))){
        results.push({auth:a,valid:false,reason:'Destination not in allowed list'});
        continue;
      }

      // Max uses check
      if(a.maxUses&&a.useCount+pending.length>=a.maxUses){
        results.push({auth:a,valid:false,reason:'Max uses reached ('+a.maxUses+')'});
        continue;
      }

      // All checks passed
      results.push({auth:a,valid:true,reason:'',allowance:{
        remaining:a.maxSpending>0?remaining(a.maxSpending,a.usedSpending):null,
        dailyRemaining:a.dailyLimit?remaining(a.dailyLimit,a.dailyUsed):null,
        usesRemaining:a.maxUses?a.maxUses-a.useCount-pending.length:null,
        expiresAt:a.expiresAt
      }});
    }

    // Pick only among sufficient grants. A pinned order has already been
    // restricted to its exact grant above. Keep schedule selection unchanged.
    if(opts.single&&!opts.authId){
      const sufficient=results.filter(r=>r.valid);
      const span=xs=>!xs?.length||xs.includes('*')?Infinity:xs.length;
      const rank=({auth:g,allowance:a})=>[
        span(g.allowedRecipients),span(g.allowedTokens),span(g.allowedNetworks),span(g.allowedContracts),
        g.allowedOperations?.length||Object.keys(g).filter(k=>k.startsWith('allow')&&g[k]===true).length,
        a.usesRemaining??Infinity,
        ...[g.maxPerTx,a.remaining,a.dailyRemaining].map(x=>x==null?Infinity:quantity(x)),
        g.expiresAt,g.id
      ];
      sufficient.sort((a,b)=>{
        const x=rank(a),y=rank(b);
        for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]<y[i]?-1:1;
        return 0;
      });
      if(sufficient.length)return sufficient[0];
    }
    var valid=results.find(function(r){return r.valid;});
    if(valid) return valid;
    if(results.length===0){
      return {valid:false,reason:'No active agent authorization',needsAuthorization:true};
    }
    return results[0];
  }

  function checkOperationPermission(auth, operation){
    var map={
      swap:'allowSwap', bridge:'allowBridge', treasury:'allowTreasury',
      payment:'allowPayments', contract:'allowContracts', vault:'allowVault',
      crosschain:'allowCrosschain', recurring:'allowRecurring', scheduled:'allowScheduled',
      multisend:'allowPayments'
    };
    if(auth.version===2 && auth.allowedOperations?.length && !auth.allowedOperations.includes(operation))return false;
    if(operation==='x402')return auth.allowX402===true;
    var key=map[operation];
    if(key) return auth[key]===true;
    return auth.allowContracts===true;
  }

  /* ── Record usage ── */
  function recordUsage(authId, amount, operation, result){
    if(authId?.startsWith('srv-')){
      window.AgentSync?.refresh().catch(()=>console.warn('Allowance awaiting reconciliation'));
      return;
    }
    var a=authorizations.find(function(x){return x.id===authId;});
    if(!a||a.status!=='active') return;
    const F=window.AgentFinance;
    if (F) {
      const q = value=>F.atomic(value || 0,18);
      const used = q(a.usedSpending)+q(amount);
      a.usedSpending=F.format(a.maxSpending && used>q(a.maxSpending) ? q(a.maxSpending) : used,18);
      a.dailyUsed=F.format(q(a.dailyUsed)+q(amount),18);
    } else {
      a.usedSpending=Math.min(a.maxSpending||Infinity,(a.usedSpending||0)+Number(amount));
      a.dailyUsed=(a.dailyUsed||0)+Number(amount);
    }
    a.useCount=(a.useCount||0)+1;
    a.lastUsed=Date.now();
    if(a.maxSpending>0&&(F ? F.atomic(a.usedSpending,18)>=F.atomic(a.maxSpending,18) : a.usedSpending>=a.maxSpending)) a.status='depleted';
    if(a.maxUses&&a.useCount>=a.maxUses) a.status='depleted';
    save(); recordAuthHistory(authId,'USED',operation+' '+amount);
  }

  /* ── Modify ── */
  function increaseDailyLimit(id, newLimit){
    var a=authorizations.find(function(x){return x.id===id;});
    if(!a||a.status!=='active') return false;
    a.dailyLimit=newLimit; save();
    recordAuthHistory(id,'MODIFIED','daily limit -> '+newLimit);
    return true;
  }

  function increaseMaxSpending(id, newMax){
    var a=authorizations.find(function(x){return x.id===id;});
    if(!a||a.status!=='active') return false;
    a.maxSpending=newMax; save();
    recordAuthHistory(id,'MODIFIED','max spending -> '+newMax);
    return true;
  }

  function extendExpiry(id, newDurationMs){
    var a=authorizations.find(function(x){return x.id===id;});
    if(!a||a.status!=='active') return false;
    a.expiresAt=Date.now()+newDurationMs; save();
    recordAuthHistory(id,'EXTENDED','duration -> '+newDurationMs+'ms');
    return true;
  }

  function disableOperation(id, operation){
    var a=authorizations.find(function(x){return x.id===id;});
    if(!a||a.status!=='active') return false;
    var map={
      swap:'allowSwap',bridge:'allowBridge',treasury:'allowTreasury',
      payment:'allowPayments',contract:'allowContracts',vault:'allowVault',
      crosschain:'allowCrosschain',recurring:'allowRecurring',scheduled:'allowScheduled',
      multisend:'allowPayments'
    };
    var key=map[operation];
    if(key){ a[key]=false; save(); recordAuthHistory(id,'DISABLED',operation); return true; }
    return false;
  }

  function enableOperationOnly(id, operation){
    var a=authorizations.find(function(x){return x.id===id;});
    if(!a||a.status!=='active') return false;
    var allOps=['swap','bridge','treasury','payment','contract','vault','crosschain','recurring','scheduled','multisend'];
    var map={
      swap:'allowSwap',bridge:'allowBridge',treasury:'allowTreasury',
      payment:'allowPayments',contract:'allowContracts',vault:'allowVault',
      crosschain:'allowCrosschain',recurring:'allowRecurring',scheduled:'allowScheduled',
      multisend:'allowPayments'
    };
    for(var i=0;i<allOps.length;i++){ a[map[allOps[i]]]=false; }
    var key=map[operation];
    if(key){ a[key]=true; save(); recordAuthHistory(id,'RESTRICTED',operation+' only'); return true; }
    return false;
  }

  /* ── Queries ── */
  function getActive(){
    invalidateExpired();
    var now=Date.now();
    return getOwned().filter(a=>a.status==='active'&&a.expiresAt>now&&(!a.validFrom||a.validFrom<=now));
  }
  function getOwned(){
    var list=getAll().filter(ownerMatches);
    try {
      var w = (typeof walletAddress === 'string' && walletAddress) ? walletAddress.toLowerCase() : null;
      if (w) {
        list = list.filter(function(a){
          return a.grantedBy && String(a.grantedBy).toLowerCase() === w;
        });
      } else if (typeof document !== 'undefined') {
        list = list.filter(function(a){ return !a.grantedBy; });
      }
    } catch(e){}
    return list;
  }
  function getAll(){ return projected().concat(authorizations); }
  function getAuthSummary(){
    var active=getActive();
    // Shared unit limits cannot be displayed as a USD balance or pooled
    // across grants. Keep the legacy numeric fields for existing consumers.
    const label=key=>!active.length?'None':active.length!==1?'By grant':
      active[0][key]?active[0][key]+' token units':'No cap';
    return {
      hasAuthorization:active.length>0,
      count:new Set(active.map(a=>a.creation?'srv-'+a.creation:a.id)).size,
      spendingLabel:label('maxSpending'),dailyLabel:label('dailyLimit'),
      totalSpendingLimit:active.reduce(function(s,a){return s+Number(a.maxSpending||0);},0),
      totalDailyLimit:active.reduce(function(s,a){return s+Number(a.dailyLimit||0);},0),
      allowedOps:active.reduce(function(ops,a){
        ['swap','bridge','treasury','payment','contract','vault','crosschain','recurring','scheduled','multisend'].forEach(function(op){
          if(checkOperationPermission(a,op)) ops.add(op);
        }); return ops;
      },new Set()),
      nextExpiry:active.length>0?Math.min.apply(null,active.map(function(a){return a.expiresAt;})):null,
      agentWallet:active.length>0?active[0].agentWallet:null
    };
  }
  function getAuthHistory(limit){ return authHistory.slice(0,limit||50); }

  /* ── Format helpers ── */
  function fmtTimeLeft(expiresAt){
    var diff=expiresAt-Date.now(); if(diff<=0) return 'Expired';
    var m=Math.floor(diff/60000),s=Math.floor((diff%60000)/1000);
    if(m>=1440) return Math.floor(m/1440)+'d '+Math.floor((m%1440)/60)+'h';
    if(m>=60) return Math.floor(m/60)+'h '+(m%60)+'m';
    if(m>0) return m+'m '+s+'s'; return s+'s';
  }

  function fmtDate(ts){ return new Date(ts).toLocaleString(); }

  function fmtAllowedOps(auth){
    var ops=[];
    if(auth.allowSwap) ops.push('Swap');
    if(auth.allowBridge) ops.push('Bridge');
    if(auth.allowTreasury) ops.push('Treasury');
    if(checkOperationPermission(auth,'payment')) ops.push('Payments');
    if(auth.allowContracts) ops.push('Contracts');
    if(auth.allowVault) ops.push('Vault');
    if(auth.allowCrosschain) ops.push('Cross-chain');
    if(auth.allowRecurring) ops.push('Recurring');
    if(auth.allowScheduled) ops.push('Scheduled');
    if(checkOperationPermission(auth,'multisend')) ops.push('MultiSend');
    return ops.length>0?ops.join(', '):'None';
  }

  function hasOperationAuth(operation){
    var active=getActive();
    return active.some(function(a){return checkOperationPermission(a,operation);});
  }

  load();
  window.addEventListener?.('storage',e=>{
    if(e.key===scopedKey(AUTH_KEY)){
      authorizations=[];load();
      window.dispatchEvent?.(new Event('agent:permissions'));
    }
  });

  window.AgentAuthorization = {
    createAuthorization:createAuthorization,
    reviewedPermission,project,configure,normalizedGrant,preview,occurrencePending,scheduleCheck,scheduledHold,reserve,settle,checkHold,
    revokeAuthorization:revokeAuthorization,
    revokeAll:revokeAll,
    validateExecution:validateExecution,
    recordUsage:recordUsage,
    increaseDailyLimit:increaseDailyLimit,
    increaseMaxSpending:increaseMaxSpending,
    extendExpiry:extendExpiry,
    disableOperation:disableOperation,
    enableOperationOnly:enableOperationOnly,
    getActive:getActive,
    getAll:getAll,getOwned,
    getAuthSummary:getAuthSummary,
    getAuthHistory:getAuthHistory,
    hasOperationAuth:hasOperationAuth,
    fmtTimeLeft:fmtTimeLeft,
    fmtDate:fmtDate,
    fmtAllowedOps:fmtAllowedOps,
    checkOperationPermission:checkOperationPermission
  };
  if (typeof window !== 'undefined' && window.AgentFinance && window.AgentAuthorization) {
    window.AgentFinance.bind(window.AgentAuthorization,function () {
      holds.clear();authorizations=[]; authHistory=[];
      load();
    });
  }
})();
