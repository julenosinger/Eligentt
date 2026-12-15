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
    try { localStorage.setItem(scopedKey(AUTH_KEY), JSON.stringify(authorizations)); } catch(e){}
  }

  function saveHistory(){
    try { localStorage.setItem(scopedKey(AUTH_HISTORY_KEY), JSON.stringify(authHistory)); } catch(e){}
  }

  /* ── Canonical network normalization (Arc Mainnet = 5042 is canonical) ── */
  function _normalizeNetwork(n){
    var s = String(n == null ? '' : n).trim().toLowerCase();
    if (!s) return '';
    if (s === '5042' || s === 'arc' || s === 'arc mainnet' || s === 'arc_mainnet' ||
        s === 'arc testnet' || s === 'arc_testnet' || s === 'arc test') return 'arc mainnet';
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
      if(a.maxUses&&a.useCount>=a.maxUses){ a.status='depleted'; }
    }
    save();
  }

  function recordAuthHistory(authId, action, details){
    authHistory.unshift({
      timestamp:Date.now(), authId:authId, action:action, details:details||''
    });
    if(authHistory.length>200) authHistory.length=200;
    saveHistory();
  }

  /* ── Create Agent Authorization ── */
  function createAuthorization(opts){
    invalidateExpired();
    var id='agentauth_'+Date.now()+'_'+Math.random().toString(36).substr(2,6);
    var now=Date.now();
    var auth={
      id:id, status:'active', version:1,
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
    authorizations.unshift(auth); save();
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
    var operation=opts.operation||'';
    var amount=opts.amount||0;
    const quantity = v => window.AgentFinance ? window.AgentFinance.atomic(v || 0,18) : Number(v || 0);
    var asset=opts.asset||'USDC';
    var network=opts.network||'Arc Mainnet';
    var contract=opts.contract||'';
    var destination=opts.destination||'';
    var now=Date.now();
    var activeAuths=authorizations.filter(function(a){return a.status==='active'&&a.expiresAt>now;});

    if(activeAuths.length===0){
      return {valid:false,reason:'No active agent authorization',needsAuthorization:true};
    }

    var results=[];
    for(var i=0;i<activeAuths.length;i++){
      var a=activeAuths[i];
      var checks=[];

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
      if(a.dailyLimit&&quantity(a.dailyUsed)+quantity(amount)>quantity(a.dailyLimit)){
        results.push({auth:a,valid:false,reason:'Daily limit exceeded ('+a.dailyLimit+')',remaining:a.dailyLimit-a.dailyUsed});
        continue;
      }

      // Max spending check
      if(a.maxSpending>0&&quantity(a.usedSpending)+quantity(amount)>quantity(a.maxSpending)){
        results.push({auth:a,valid:false,reason:'Max spending exceeded ('+a.maxSpending+')',remaining:a.maxSpending-a.usedSpending});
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
      if(contract&&a.allowedContracts.indexOf('*')===-1&&a.allowedContracts.indexOf(contract)===-1){
        results.push({auth:a,valid:false,reason:'Contract not trusted'});
        continue;
      }

      // Destination check
      if(destination&&destination!=='*'&&a.allowedRecipients.indexOf('*')===-1&&a.allowedRecipients.indexOf(destination)===-1){
        results.push({auth:a,valid:false,reason:'Destination not in allowed list'});
        continue;
      }

      // Max uses check
      if(a.maxUses&&a.useCount>=a.maxUses){
        results.push({auth:a,valid:false,reason:'Max uses reached ('+a.maxUses+')'});
        continue;
      }

      // All checks passed
      results.push({auth:a,valid:true,reason:'',allowance:{
        remaining:a.maxSpending>0?a.maxSpending-a.usedSpending:null,
        dailyRemaining:a.dailyLimit?a.dailyLimit-a.dailyUsed:null,
        usesRemaining:a.maxUses?a.maxUses-a.useCount:null,
        expiresAt:a.expiresAt
      }});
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
    var key=map[operation];
    if(key) return auth[key]===true;
    return auth.allowContracts===true;
  }

  /* ── Record usage ── */
  function recordUsage(authId, amount, operation, result){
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
    var list=authorizations.filter(function(a){return a.status==='active'&&a.expiresAt>now;});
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
  function getAll(){ return authorizations.slice(); }
  function getAuthSummary(){
    var active=getActive();
    return {
      hasAuthorization:active.length>0,
      count:active.length,
      totalSpendingLimit:active.reduce(function(s,a){return s+(a.maxSpending||0);},0),
      totalDailyLimit:active.reduce(function(s,a){return s+(a.dailyLimit||0);},0),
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
    if(auth.allowPayments) ops.push('Payments');
    if(auth.allowContracts) ops.push('Contracts');
    if(auth.allowVault) ops.push('Vault');
    if(auth.allowCrosschain) ops.push('Cross-chain');
    if(auth.allowRecurring) ops.push('Recurring');
    if(auth.allowScheduled) ops.push('Scheduled');
    if(auth.allowPayments) ops.push('MultiSend');
    return ops.length>0?ops.join(', '):'None';
  }

  function hasOperationAuth(operation){
    var active=getActive();
    return active.some(function(a){return checkOperationPermission(a,operation);});
  }

  load();

  window.AgentAuthorization = {
    createAuthorization:createAuthorization,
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
    getAll:getAll,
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
      authorizations=[]; authHistory=[];
      load();
    });
  }
})();
