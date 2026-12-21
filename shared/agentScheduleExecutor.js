/**
 * Autonoma Agent Schedule Executor ÔÇö Delegated Scheduled-Intent Execution
 * Executes due ScheduleEngine intents on-chain through the existing Circle AI Smart Wallet.
 * The Circle AI Smart Wallet is the ONLY execution layer. The user's keys are never used.
 *
 * Hard gates (all enforced BEFORE signing, every run):
 *   1. Active AgentAuthorization with allowScheduled=true (user opt-in, revocable)
 *   2. AgentAuthorization.validateExecution ÔÇö spending / daily / token / network /
 *      recipient / time-window / max-uses limits
 *   3. Underlying operation permission (allowPayments / allowSwap / allowBridge...)
 *   4. PolicyEngine.validateExecution (when loaded)
 *   5. RiskEngine level vs authorization maxRiskLevel (when loaded)
 *   6. Chain check (Arc Mainnet 5042), balance check, gas ceiling,
 *      AgentWalletManager.validatePreExecution (TOCTOU + daily ops)
 *   7. eth_call simulation of every transfer before broadcast
 *   8. Persistent per-run ledger (schedId|nextRun) ÔÇö replay protection
 * If any validation fails: abort, persist the reason, notify the user.
 * Attached to window.AgentScheduleExecutor
 */
(function(){
  'use strict';

  // Idempotency guard: this module is both bundled AND lazy-loaded by ModuleLoader
  // (DEFERRED tier). A second evaluation would create a SECOND 30s tick loop and a
  // second AgentScheduleExecutor instance, giving two independent executors for the
  // same schedules. Skip re-initialization when an instance already exists.
  if (typeof window !== 'undefined' && window.AgentScheduleExecutor) return;

  var LEDGER_KEY = 'elligentt_agent_sched_exec_v1';
  var NOTIF_KEY = 'elligentt_agent_sched_notifs_v1';
  var ENABLED_KEY = 'elligentt_agent_sched_enabled_v1';
  var ARC_CHAIN_ID = 5042;
  var TICK_MS = 30000;
  var MISS_WINDOW_MS = 24 * 60 * 60 * 1000;
  var TX_GAS_LIMIT = 120000;
  var MAX_FEE_GWEI = '20';
  var PRIORITY_FEE_GWEI = '1';
  var GAS_MULTIPLIER = 15n; // tenths, existing 1.5x policy
  var GAS_MAX_GWEI = 80;
  var SUPPORTED_TYPES = ['payment', 'multisend', 'swap', 'bridge', 'crosschain'];
  var MANUAL_TYPES = ['link_payment'];
  var RISK_RANK = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

  var FALLBACK_TOKENS = {
    USDC:   { address: '0x3600000000000000000000000000000000000000', decimals: 6 },
    EURC:   { address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', decimals: 6 },
    cirBTC: { address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0', decimals: 8 }
  };

  var CCTP_FALLBACK_DOMAINS = {
    Ethereum: 0, Base: 6, Arbitrum: 3,
    Optimism: 2, Polygon: 7
  };

  var _timer = null;
  var _ticking = false;
  var _inFlight = {};
  var ledger = {};
  var notifications = [];
  // Last tick status — surfaced via getStatus() so the UI can show whether the
  // automation is active, paused (explicitly disabled) or blocked, and why.
  var _lastStatus = { lastTickAt: null, lastSummary: null, blockedReason: null };

  /* ÔöÇÔöÇ Persistence ÔöÇÔöÇ */
  function scopedKey(k) { return typeof window !== 'undefined' && window.AgentFinance ? window.AgentFinance.key(k) : k; }
  function _loadLedger(){
    try { var r = localStorage.getItem(scopedKey(LEDGER_KEY)); if (r) ledger = JSON.parse(r) || {}; } catch(e){ ledger = {}; }
    try { var n = localStorage.getItem(scopedKey(NOTIF_KEY)); if (n) notifications = JSON.parse(n) || []; } catch(e){ notifications = []; }
  }

  function _saveLedger(required=false){
    try {
      var keys = Object.keys(ledger);
      if (keys.length > 300) {
        keys.sort(function(a, b){ return (ledger[a].ts || 0) - (ledger[b].ts || 0); });
        const final=keys.filter(k=>['executed','failed','blocked','skipped_stale'].includes(ledger[k]?.status));
        for(const old of final.slice(0,keys.length-300))delete ledger[old];
      }
      const data=JSON.stringify(ledger), key=scopedKey(LEDGER_KEY);
      localStorage.setItem(key,data);
      if(required && localStorage.getItem(key)!==data)throw Error('Ledger unavailable');
    } catch(e){if(required)throw Error('Cannot persist transaction status');}
  }

  // Re-read the ledger from localStorage so a second tab/instance observes the
  // latest run state (e.g. a 'submitted' txHash written by another tab) instead
  // of acting on a stale in-memory copy and re-broadcasting.
  function _ledgerRefresh(){
    try { var r = localStorage.getItem(scopedKey(LEDGER_KEY)); if (r) ledger = JSON.parse(r) || {}; } catch(e){}
  }

  function _saveNotifs(){
    try {
      if (notifications.length > 100) notifications.length = 100;
      localStorage.setItem(scopedKey(NOTIF_KEY), JSON.stringify(notifications));
    } catch(e){}
  }

  function isAutoEnabled(){
    // Auto-execution is enabled BY DEFAULT. Only an explicit 'off' disables it,
    // so a missing/legacy configuration can never silently stop authorized
    // schedules from running. A read failure also defaults to enabled.
    try {
      var v = localStorage.getItem(scopedKey(ENABLED_KEY));
      return v !== 'off';
    } catch(e){ return true; }
  }

  function setAutoEnabled(on){
    try { localStorage.setItem(scopedKey(ENABLED_KEY), on ? 'on' : 'off'); } catch(e){}
    return isAutoEnabled();
  }

  /* ÔöÇÔöÇ Dependency access (resolved at call time, never at load time) ÔöÇÔöÇ */
  function _engine(){
    try { return (typeof ScheduleEngine !== 'undefined' && ScheduleEngine) ? ScheduleEngine : null; } catch(e){ return null; }
  }
  function _authz(){
    try { return (typeof AgentAuthorization !== 'undefined') ? AgentAuthorization : null; } catch(e){ return null; }
  }
  function _wm(){
    // _wm() returns AgentWalletManager only for its internal signing/provider methods
    // (getAgentProvider, getSessionSigner, validatePreExecution, recordExecution).
    // It is NOT the Agent identity — that is always CircleAgent (see _agentIdentityAddr).
    try { return (typeof AgentWalletManager !== 'undefined') ? AgentWalletManager : null; } catch(e){ return null; }
  }
  function _agentIdentityAddr(){
    // Circle Wallet is the canonical Agent identity for all schedule authorization checks.
    try {
      if (typeof CircleAgent !== 'undefined' && CircleAgent.getCachedAddress) {
        var ca = CircleAgent.getCachedAddress();
        if (ca) return ca;
      }
    } catch(_e){}
    return null;
  }
  function _ethers(){
    try { return (typeof ethers !== 'undefined') ? ethers : null; } catch(e){ return null; }
  }

  function _tokenInfo(symbol){
    var sym = symbol || 'USDC';
    try {
      if (typeof ElligenteContracts !== 'undefined') {
        if (sym === 'USDC') return { address: ElligenteContracts.USDC_ADDRESS, decimals: ElligenteContracts.USDC_DECIMALS || 6, symbol: 'USDC' };
        if (sym === 'EURC') return { address: ElligenteContracts.EURC_ADDRESS, decimals: ElligenteContracts.EURC_DECIMALS || 6, symbol: 'EURC' };
        if (sym === 'cirBTC') return { address: ElligenteContracts.CIRBTC_ADDRESS, decimals: ElligenteContracts.CIRBTC_DECIMALS || 8, symbol: 'cirBTC' };
      }
    } catch(e){}
    var fallback = FALLBACK_TOKENS[sym];
    if (fallback) return { address: fallback.address, decimals: fallback.decimals, symbol: sym };
    return null;
  }

  function _policyDefaults(){
    try {
      if (typeof PolicyEngine !== 'undefined' && PolicyEngine.getDefaults) return PolicyEngine.getDefaults();
    } catch(e){}
    return { retryMax: 3, retryDelayMs: 30000, pauseOnFailure: true, notifyOnFailure: true, notifyOnSuccess: false, requireSimulation: true };
  }

  function _isAddr(a){
    return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) &&
      a.toLowerCase() !== '0x0000000000000000000000000000000000000000';
  }

  function _toRawAmount(amount, symbol){
    var symbolStr = String(symbol || 'USDC').toUpperCase();
    var dec = symbolStr === 'CIRBTC' ? 8 : 6;
    if (typeof window !== 'undefined' && window.AgentFinance) return window.AgentFinance.atomic(amount,dec);
    const parts = String(amount).split('.');
    if (!/^\d+(?:\.\d+)?$/.test(String(amount)) || (parts[1]||'').length > dec) return 0n;
    return BigInt(parts[0]+(parts[1]||'').padEnd(dec,'0'));
  }

  function _addAmounts(a,b,token) {
    const F = window.AgentFinance;
    if (!F) return Number(a)+Number(b);
    const digits = F.units[token];
    return F.format(F.atomic(a,digits)+F.atomic(b,digits),digits);
  }

  /* ÔöÇÔöÇ Notifications ÔöÇÔöÇ */
  function _notify(sched, kind, msg, type){
    var entry = {
      ts: Date.now(), scheduleId: sched ? sched.id : null,
      scheduleName: sched ? sched.name : null, kind: kind, message: msg, type: type || 'info'
    };
    notifications.unshift(entry);
    _saveNotifs();
    try {
      if (typeof toast === 'function') {
        const text=sched?.immediatePayment && kind==='executed'?
          'Payment confirmed · '+sched.amount+' '+sched.token+' · Arc Mainnet':msg;
        toast(text, type || 'info');
      }
    } catch(e){}
    try {
      if (typeof document !== 'undefined') {
        document.dispatchEvent(new CustomEvent('AGENT_SCHEDULE_EVENT', { detail: entry }));
      }
    } catch(e){}
    try {
      if (typeof schLogEntry === 'function' && sched) {
        schLogEntry(sched.id, kind === 'executed' ? 'executed' : 'info', msg);
      }
    } catch(e){}
    try { if (typeof renderSchedules === 'function') renderSchedules(); } catch(e){}
  }

  /* ÔöÇÔöÇ Schedule helpers ÔöÇÔöÇ */
  function _execKey(sched){
    return sched.id + '|' + (sched.intentId && sched.freq === 'once' ? 'once' : sched.nextRun);
  }

  function _nextRunAfter(freq, fromIso){
    var d = new Date(fromIso);
    if (isNaN(d.getTime())) d = new Date();
    switch (freq) {
      case 'daily': d.setUTCDate(d.getUTCDate() + 1); break;
      case 'weekly': d.setUTCDate(d.getUTCDate() + 7); break;
      case 'biweekly': d.setUTCDate(d.getUTCDate() + 14); break;
      case 'monthly':
        var currentDay = d.getUTCDate();
        d.setUTCMonth(d.getUTCMonth() + 1);
        if (d.getUTCDate() !== currentDay) d.setUTCDate(0); // month-end rollover (31 Jan -> 28/29 Feb)
        break;
      default: return null;
    }
    return d.toISOString();
  }

  function _advanceSchedule(sched, note, status, txHash, meta){
    if(sched.scope && sched.scope!==window.AgentFinance?.scope())return;
    if((sched.immediatePayment||_engine()?.individual?.(sched)) && (status==='failed'||(status==='executed' && /^0x[0-9a-f]{64}$/i.test(txHash))))
      _authz().settle(_execKey(sched),status==='executed');
    var eng = _engine();
    if (!eng) return;
    var execCount = (sched.execCount || 0) + (status === 'executed' ? 1 : 0);
    var history = (sched.executionHistory || []).slice();
    history.unshift({
      ts: new Date().toISOString(), status: status, note: note,
      txHash: txHash || null, executor: 'agent_wallet',
      sender: meta ? meta.sender : null,
      recipient: meta ? meta.recipient : null,
      token: meta ? meta.token : sched.token || null,
      amount: meta ? meta.amount : null,
      gasUsed: meta ? meta.gasUsed : null,
      rows: meta ? meta.rows : null,
      occurrence: _execKey(sched),
      confirmed: status === 'executed' && !!txHash,
      destinationConfirmed: !!meta?.mintTxHash,
      mintTxHash: meta ? meta.mintTxHash : null,
      chainId: ARC_CHAIN_ID
    });
    if (history.length > 50) history.length = 50;
    let calendarError=false;
    const advance = from => {
      if(!sched.calendar)return _nextRunAfter(sched.freq,from);
      try {
        const value=window.AutonomaConversation.nextOccurrence(sched.calendar,from);
        if(!(Date.parse(value)>Date.parse(from)))throw Error('calendar');
        return value;
      } catch {
        // Keep the receipt. The next local time can be missing or ambiguous.
        calendarError=true;
        return null;
      }
    };
    var next = sched.freq === 'once' ? null : advance(sched.nextRun || new Date().toISOString());
    while (next && (Date.now() - new Date(next).getTime()) > MISS_WINDOW_MS) {
      next = advance(next);
    }
    if (sched.calendar?.endAt && next && Date.parse(next)>=Date.parse(sched.calendar.endAt)) next=null;
    var newStatus = sched.status;
    // Only terminal states (executed / skipped) may complete the schedule.
    // A failed execution must NOT be marked "Completed" nor lose its nextRun —
    // otherwise a one-time failure looks successful and can never be retried.
    var isTerminal = (status === 'executed' || status === 'skipped');
    var noNextOccurrence = (sched.freq === 'once' || (sched.maxEx > 0 && execCount >= sched.maxEx) || !next);
    if (isTerminal && noNextOccurrence) {
      newStatus = 'Completed';
      next = null;
    } else if ((status === 'failed' || status === 'blocked') && noNextOccurrence) {
      // A one-time (or exhausted) schedule that fails terminally must reach a
      // terminal FAILED state — never remain "Active" with nextRun=null (H3).
      newStatus = 'Failed';
      next = null;
    }
    if(calendarError){
      eng.update(sched.id,{execCount,executionHistory:history,nextRun:null,status:'Paused',pauseReason:'Check calendar time zone'});
      _notify(sched,'blocked','Check calendar time zone before resuming','warning');
      return;
    }
    eng.update(sched.id, { execCount: execCount, executionHistory: history, nextRun: next, status: newStatus });
  }

  // Pause a schedule after a failure, but NEVER overwrite a terminal status
  // (Failed / Completed) that _advanceSchedule may have just set for a one-time
  // schedule. Otherwise a once-schedule failure would flip back to "Paused" and
  // could be resumed into "Active" with nextRun=null (H3).
  function _pauseAfterFailure(sched, defaults){
    if (!defaults.pauseOnFailure) return;
    try {
      var cur = _engine().getById(sched.id);
      if (cur && cur.status !== 'Failed' && cur.status !== 'Completed') _engine().update(sched.id, { status: 'Paused' });
    } catch(e){}
  }

  function isEligible(sched){
    if (!sched || sched.status !== 'Active' || !sched.nextRun) return false;
    // EVM-mode schedules are executed manually via the connected wallet and MUST
    // never enter the automatic Agent tick. (Legacy schedules without the field
    // default to 'agent' via the ScheduleEngine migration.)
    if (sched.executor === 'evm') return false;
    if (sched.agentExecution === false) return false;
    // AI Smart Wallet MultiSend (createdBy === 'aiwallet') is executed by the
    // existing BatchExecutionEngine (batch contract) — never by this executor.
    if (sched.type === 'multisend' && sched.createdBy === 'aiwallet') return false;
    // A cross-chain swap whose source is confirmed but destination is still
    // pending is reconciled by _reconcileCrossChain — NEVER re-executed here.
    if (sched.crossChain && sched.crossChain.status === 'pending') return false;
    if (SUPPORTED_TYPES.indexOf(sched.type) === -1 && MANUAL_TYPES.indexOf(sched.type) === -1) return false;
    return new Date(sched.nextRun).getTime() <= Date.now();
  }

  function getDueSchedules(){
    var eng = _engine();
    if (!eng) return [];
    return eng.getAll().filter(isEligible);
  }

  // Finalize a cross-chain swap whose source tx is confirmed but whose destination
  // is still pending. Polls LI.FI status; marks executed (advance) on DONE, failed
  // on FAILED/NOT_FOUND/INVALID, and leaves the schedule pending otherwise.
  async function _reconcileCrossChain(sched){
    var xc = sched.crossChain;
    if (!xc || xc.status !== 'pending' || !xc.srcTxHash) return;
    var eng = _engine();
    if (!eng) return;
    if (xc.tool === 'cctp' || ['bridge','crosschain'].includes(sched.type)) {
      const cfg = window.ElligenteCCTP?.CCTP_CONFIG?.[xc.toChainId];
      if (!cfg?.rpc || !xc.mintTxHash) return;
      try {
        const endpoint = typeof _resolveRpcUrl === 'function' ? _resolveRpcUrl(cfg.rpc) : cfg.rpc;
        const provider = new window.ethers.JsonRpcProvider(endpoint);
        if (Number((await provider.getNetwork()).chainId) !== xc.toChainId) return;
        const receipt = await provider.getTransactionReceipt(xc.mintTxHash);
        const fresh = eng.getById(sched.id);
        if (!receipt || fresh?.crossChain?.status !== 'pending' || fresh.crossChain.srcTxHash !== xc.srcTxHash) return;
        if (receipt.status !== 1) {
          eng.update(sched.id,{status:'Paused',crossChain:{...xc,status:'destination_failed'}});
          _notify(fresh,'failed','Source confirmed, reconcile the reverted mint before retrying','error');
          return;
        }
        eng.update(sched.id,{crossChain:{...xc,status:'confirmed'}});
        _advanceSchedule(fresh,'Destination receipt verified','executed',xc.srcTxHash,
          {mintTxHash:xc.mintTxHash,token:fresh.token,amount:fresh.amount});
      } catch (_) { /* Pending until the next read-only reconciliation. */ }
      return;
    }
    if (typeof LiFiAdapter === 'undefined') return;
    var st = null;
    try {
      st = await LiFiAdapter.getStatus(xc.srcTxHash, { bridge: true, fromChainId: xc.fromChainId || 5042, toChainId: xc.toChainId });
    } catch(e){ st = null; }
    if (!st || !st.ok || !st.data) return; // unknown — retry next tick
    var d = st.data;
    var fresh = eng.getById(sched.id);
    if (!fresh) return;
    if (d.status === 'DONE') {
      var mint = (d.receiving && d.receiving.txHash) || null;
      eng.update(sched.id, { crossChain: { status:'confirmed', srcTxHash: xc.srcTxHash, fromChainId: xc.fromChainId || 5042, toChainId: xc.toChainId, mintTxHash: mint, ts: Date.now() } });
      _advanceSchedule(fresh, 'Cross-chain swap confirmed on destination' + (mint ? ' — mint tx ' + mint.slice(0,10) + '…' : ''), 'executed', xc.srcTxHash, { token: fresh.token || 'USDC', amount: fresh.amount || fresh.total, mintTxHash: mint });
      _notify(fresh, 'executed', 'Schedule "' + fresh.name + '" — cross-chain swap confirmed on the destination chain', 'success');
    } else if (d.status === 'FAILED' || d.status === 'NOT_FOUND' || d.status === 'INVALID') {
      eng.update(sched.id, { crossChain: { status:'failed', srcTxHash: xc.srcTxHash, fromChainId: xc.fromChainId || 5042, toChainId: xc.toChainId, ts: Date.now() } });
      _advanceSchedule(fresh, 'Cross-chain swap failed on destination (' + d.status + ')', 'failed', xc.srcTxHash, { token: fresh.token || 'USDC', amount: fresh.amount || fresh.total });
      _notify(fresh, 'failed', 'Schedule "' + fresh.name + '" — cross-chain swap failed on the destination chain (' + d.status + ')', 'error');
    }
    // PENDING: leave as-is, retry next tick.
  }

  function hasScheduledAuth(){
    var az = _authz();
    if (!az) return false;
    try {
      return az.hasOperationAuth('scheduled') === true;
    } catch(e){ return false; }
  }

  /* RPC network read with retry + backoff. A transient fetch/CORS/timeout failure
     is retried a few times before being reported, so a brief network blip does not
     fail a schedule. The caller still distinguishes transient (RPC unavailable)
     from permanent (wrong chain / wrong config) afterwards. */
  async function _getNetworkWithRetry(provider){
    var lastErr = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        return await provider.getNetwork();
      } catch(e) {
        lastErr = e;
        if (attempt < 2) await new Promise(function(r){ setTimeout(r, 400 * Math.pow(2, attempt)); });
      }
    }
    throw lastErr || new Error('network error');
  }

  /* ÔöÇÔöÇ Validation pipeline (returns {ok, reason, auth, transfers, token} ) ÔöÇÔöÇ */
  async function _validateIntent(sched, provider, agentAddr){
    var az = _authz();
    var wm = _wm(); // signing/provider only — not identity
    var E = _ethers();
    if (!E) return { ok: false, reason: 'ethers unavailable' };
    if (!az) return { ok: false, reason: 'Authorization system unavailable' };
    // Identity check: Circle Wallet must be configured
    if (!_agentIdentityAddr()) return { ok: false, reason: 'Circle AI Smart Wallet not configured — set up the Circle Agent to enable scheduled execution' };
    // Execution layer pause check (not identity)
    if (wm && wm.isShutdown && wm.isShutdown()) return { ok: false, reason: 'Execution layer is shut down' };
    if (wm && typeof wm.isPaused === 'function' && wm.isPaused()) return { ok: false, reason: 'Execution layer is paused' };
    const immediate = sched.immediatePayment===true;
    if (immediate && !window.AIWallet?.immediateIntent?.(sched))
      return {ok:false,reason:'Unverified instant payment'};
    if (!immediate && !hasScheduledAuth()) return { ok: false, reason: 'No active authorization for scheduled execution ÔÇö say "allow agent to execute schedules" in Autonoma', needsAuthorization: true };

    var opMap = { payment: 'payment', multisend: 'payment', swap: 'swap', bridge: 'bridge', crosschain: 'crosschain' };
    var underlyingOp = opMap[sched.type];
    if (!underlyingOp) return { ok: false, reason: 'Type ' + sched.type + ' requires manual execution' };

    var token = sched.token || 'USDC';
    var tokenInfo = _tokenInfo(token);
    if (!tokenInfo || !_isAddr(tokenInfo.address)) return { ok: false, reason: 'Unknown token ' + token };

    if (!immediate && typeof provider?.send === 'function' && window.AgentFinance &&
        Number(await provider.send('eth_chainId',[])) !== ARC_CHAIN_ID) return {ok:false,reason:'Provider network mismatch'};
    var transfers = [];
    var total = 0;
    if (sched.type === 'payment' || sched.type === 'multisend') {
      var rcpts = (sched.recipients && sched.recipients.length) ? sched.recipients
        : (sched.address ? [{ addr: sched.address, amount: sched.amount || 0 }] : []);
      if (!rcpts.length) return { ok: false, reason: 'No recipients defined' };
      for (var i = 0; i < rcpts.length; i++) {
        var to = rcpts[i].addr || rcpts[i].address;
        var amt = rcpts[i].amount ?? sched.amount;
        if (rcpts[i].token && rcpts[i].token !== token) return {ok:false,reason:'Recipient asset mismatch'};
        try { if (window.AgentFinance) amt=window.AgentFinance.decimal(amt,tokenInfo.decimals); }
        catch (_) { return {ok:false,reason:'Invalid recipient amount'}; }
        if (!_isAddr(to)) return { ok: false, reason: 'Invalid recipient #' + (i + 1) + ': ' + to };
        if (!(amt > 0)) return { ok: false, reason: 'Invalid amount for recipient #' + (i + 1) };
        transfers.push({ to: to, amount: amt });
        total = _addAmounts(total,amt,token);
      }
    } else {
      try { total = window.AgentFinance ? window.AgentFinance.decimal(sched.amount,tokenInfo.decimals) : sched.amount; }
      catch (_) { return {ok:false,reason:'Invalid schedule amount'}; }
      if (!(total > 0)) return { ok: false, reason: 'Invalid schedule amount' };
      if (sched.type === 'bridge' || sched.type === 'crosschain') {
        if ((sched.fromNetwork || 'Arc_Mainnet') !== 'Arc_Mainnet') {
          return { ok: false, reason: 'Agent bridge execution supports Arc Mainnet source only' };
        }
      }
    }

    var vres = az.validateExecution({
      operation: underlyingOp, amount: total, asset: token,authId:sched.authId,
      scheduled:!immediate,contract:tokenInfo.address,recipients:transfers.map(x=>({addr:x.to})),
      network: 'Arc Mainnet', destination: transfers.length === 1 ? transfers[0].to : ''
    });
    if (!vres.valid) return { ok: false, reason: 'Authorization: ' + vres.reason, needsAuthorization: !!vres.needsAuthorization };
    var auth = vres.auth;
    if (!az.checkOperationPermission(auth, underlyingOp) && !az.checkOperationPermission(auth, 'scheduled')) {
      return { ok: false, reason: 'Authorization does not permit ' + underlyingOp + ' operations' };
    }
    if (transfers.length > 1 && auth.allowedRecipients && auth.allowedRecipients.indexOf('*') === -1) {
      for (var r = 0; r < transfers.length; r++) {
        if (!auth.allowedRecipients.some(a=>a.toLowerCase()===transfers[r].to.toLowerCase())) {
          return { ok: false, reason: 'Recipient ' + transfers[r].to.slice(0, 10) + '... not in allowed list' };
        }
      }
    }

    try {
      if (typeof RiskEngine !== 'undefined' && RiskEngine.quickAssess) {
        var risk = RiskEngine.quickAssess(underlyingOp, total, token, '', 'Arc Mainnet');
        var maxRisk = auth.maxRiskLevel || 'MEDIUM';
        if (risk && RISK_RANK[risk.level] > RISK_RANK[maxRisk]) {
          return { ok: false, reason: 'Risk ' + risk.level + ' exceeds authorized max ' + maxRisk };
        }
      }
    } catch(e){}

    let snapshot;
    if(immediate){
      try {
        snapshot=await window.AIWallet.paymentBalance(agentAddr,token,provider,tokenInfo);
        if(snapshot.raw<_toRawAmount(total,token))return {ok:false,reason:'Insufficient wallet balance'};
      }catch(e){return {ok:false,reason:e.message,balanceRead:true};}
    }else{
      var net;
      try { net = await _getNetworkWithRetry(provider); } catch(e){ return { ok: false, reason: 'RPC unavailable: ' + (e.message || 'network error'), transient: true }; }
      if (net && Number(net.chainId) !== ARC_CHAIN_ID) {
        return { ok: false, reason: 'Wrong chain: expected Arc Mainnet (' + ARC_CHAIN_ID + '), got ' + Number(net.chainId) };
      }

      if (sched.type === 'payment' || sched.type === 'multisend' || sched.type === 'swap') {
        try {
          var erc20 = new E.Contract(tokenInfo.address, ['function balanceOf(address) view returns (uint256)'], provider);
          var bal = await erc20.balanceOf(agentAddr);
          var balanceText = E.formatUnits(bal, tokenInfo.decimals);
          if (bal < _toRawAmount(total,token)) {
            return { ok: false, reason: 'Circle AI Smart Wallet balance ' + balanceText + ' ' + token + ' < required ' + total + ' ÔÇö fund the Circle AI Smart Wallet' };
          }
        } catch(e){ return { ok: false, reason: 'Balance check failed: ' + (e.message || 'read error').substring(0, 80) }; }
      }

    }
    let terms;
    if (sched.intentId && sched.type==='payment' && transfers.length===1 && window.AgentFinance?.estimateTransfer) {
      try {
        // Single Send has a reviewed ceiling. The simulation must use the
        // same budget as the final recheck, even with little balance to spare.
        if(immediate){
          const it=window.AIWallet.immediateIntent(sched);
          if(!it)return {ok:false,reason:'Payment changed'};
          try{
            const estimate=await window.AgentFinance.estimateTransfer(snapshot.provider,agentAddr,tokenInfo.address,
              transfers[0].to,_toRawAmount(total,token));
            terms=window.AgentFinance.fitTransfer(estimate,it.gasCeiling);
          }catch(e){
            if(e.message!=='Gas estimation unavailable')throw e;
            terms=(await window.AIWallet.recheckPayment(sched,true)).estimate;
          }
        }else terms=await window.AgentFinance.estimateTransfer(provider,agentAddr,tokenInfo.address,
          transfers[0].to,_toRawAmount(total,token));
        transfers[0].terms=terms;
      } catch(e) { return {ok:false,reason:e.message}; }
    }
    var maxFeeWei = terms?.price ?? E.parseUnits(MAX_FEE_GWEI, 'gwei');
    var txCount = Math.max(1, transfers.length);
    try {
      var native = snapshot?.native ?? await provider.getBalance(agentAddr);
      var gasBudget = terms?.cost ?? maxFeeWei * BigInt(TX_GAS_LIMIT) * BigInt(txCount);
      const reserve = sched.intentId && window.AIWallet ? window.AgentFinance.atomic(AIWallet._getGasCfg().minReserve,18) : 0n;
      const draw = token === 'USDC' ? _toRawAmount(total,token)*10n**12n : 0n;
      if (native < gasBudget + reserve + draw) {
        return { ok: false, reason: 'Circle AI Smart Wallet has insufficient native gas balance' };
      }
    } catch(e){ return {ok:false,reason:"Native balance unavailable"}; }

    // The immediate path validates the final fee in AIWallet.recheckPayment
    // just before reserve. Scheduled execution retains its original check.
    if (!immediate) {
      var pre = wm.validatePreExecution(underlyingOp, E.toBeHex(maxFeeWei), E.toBeHex(terms?.limit ?? TX_GAS_LIMIT), agentAddr);
      if (!pre || !pre.ok) return { ok: false, reason: (pre && pre.reason) || 'Pre-execution validation failed' };
    }

    return { ok: true, auth: auth, transfers: transfers, token: token, tokenInfo: tokenInfo, total: total, underlyingOp: underlyingOp, readProvider:snapshot?.provider };
  }

  /* ÔöÇÔöÇ Simulation: real eth_call for every transfer before broadcast ÔöÇÔöÇ */
  async function _simulateTransfers(provider, agentAddr, tokenInfo, transfers){
    var E = _ethers();
    var iface = new E.Interface(['function transfer(address to, uint256 amount) returns (bool)']);
    var artifacts = [];
    for (var i = 0; i < transfers.length; i++) {
      var rawAmt = _toRawAmount(transfers[i].amount, tokenInfo.symbol || 'USDC');
      var data = iface.encodeFunctionData('transfer', [transfers[i].to, rawAmt]);
      try {
        var res = await provider.call({ from: agentAddr, to: tokenInfo.address, data: data });
        if (transfers[i].terms && (data.toLowerCase()!==transfers[i].terms.data || /^0x0{64}$/i.test(res)))
          return {ok:false,reason:'Transfer simulation did not authorize this payment'};
        artifacts.push(data + '::' + res);
        transfers[i]._calldata = data;
        transfers[i]._rawAmount = rawAmt;
      } catch(simErr) {
        return { ok: false, reason: 'Simulation reverted for transfer #' + (i + 1) + ': ' + (simErr.shortMessage || simErr.message || 'revert').substring(0, 90) };
      }
    }
    var simHash;
    try { simHash = E.keccak256(E.toUtf8Bytes(artifacts.join('|'))); } catch(e){ simHash = '0xsim_' + Date.now(); }
    return { ok: true, simulationHash: simHash };
  }

  function _validatePolicy(sched, auth, total, token, simulationHash, underlyingOp, gas){
    try {
      if (typeof PolicyEngine === 'undefined' || !PolicyEngine.validateExecution) return { ok: true, report: null };
      var report = PolicyEngine.validateExecution({
        operation: underlyingOp || sched.type, amount: total, asset: token, network: 'Arc Mainnet',
        contract: '', destination: '', simulationHash: simulationHash,
        documentScope:sched.documentPayment?.terms?.documentScope,
        authId: auth.id, maxRiskLevel: auth.maxRiskLevel || 'MEDIUM',
        estimatedGas: gas==null?null:window.AgentFinance.format(gas,18), slippage: null
      });
      if (!report.valid) {
        var reasons = report.failedRules.map(function(r){ return r.rule + ': ' + r.reason; }).join(' | ');
        return { ok: false, reason: 'Policy: ' + reasons, report: report };
      }
      return { ok: true, report: report };
    } catch(e){ return { ok: false, reason: 'Policy engine error: ' + ((e && (e.message || e)) || 'unknown'), report: null }; }
  }

  /* ÔöÇÔöÇ Broadcast one ERC-20 transfer signed by the Circle AI Smart Wallet ÔöÇÔöÇ */
  /* ── Prepare ONE ERC-20 transfer (fee/gas/nonce + rawTx + fingerprint).
     NO signing, NO broadcasting. The returned nonce + fingerprint are persisted as an
     execution intent BEFORE broadcast, so a crash after eth_sendRawTransaction but before
     txHash persistence can be reconciled by nonce/fingerprint — never re-broadcast. */
  async function _prepareTransfer(provider, agentAddr, tokenInfo, transfer){
    var E = _ethers();
    let txLimit=TX_GAS_LIMIT;
    if(transfer.terms){
      txLimit=transfer.terms.limit;
      var maxFee=transfer.terms.price;
      var maxPriorityFee=transfer.terms.tip;
    }else{
    var feeData;
    try { feeData = await provider.getFeeData(); } catch(e){}
    var maxFee = feeData && feeData.maxFeePerGas ? BigInt(feeData.maxFeePerGas) : 0n;
    var maxPriorityFee = feeData && feeData.maxPriorityFeePerGas ? BigInt(feeData.maxPriorityFeePerGas) : 0n;
    var fallbackMaxFee = E.parseUnits(MAX_FEE_GWEI, 'gwei');
    var fallbackPriority = E.parseUnits(PRIORITY_FEE_GWEI, 'gwei');
    if (!maxFee || maxFee === 0n) {
      maxFee = fallbackMaxFee;
      maxPriorityFee = fallbackPriority;
    } else {
      const rounded = (BigInt(maxFee)*GAS_MULTIPLIER + 5000000000n)/10000000000n;
      const cappedGwei = rounded > BigInt(GAS_MAX_GWEI) ? BigInt(GAS_MAX_GWEI) : rounded;
      maxFee = E.parseUnits(String(cappedGwei), 'gwei');
      if (!maxPriorityFee || maxPriorityFee === 0n) maxPriorityFee = fallbackPriority;
    }
    try {
      var gasEst = await provider.estimateGas({ from: agentAddr, to: tokenInfo.address, data: transfer._calldata });
      if (gasEst) txLimit = Math.min(Math.floor(Number(gasEst) * 1.3), 300000);
    } catch(e){}
    }
    var nonceHex = await _nextNonce(provider, agentAddr);
    var nonce = parseInt(nonceHex, 16);
    var rawTx = {
      type: 2, chainId: ARC_CHAIN_ID, to: tokenInfo.address,
      data: transfer._calldata, value: '0x0',
      gasLimit: E.toBeHex(txLimit), nonce: nonceHex,
      maxFeePerGas: E.toBeHex(maxFee),
      maxPriorityFeePerGas: E.toBeHex(maxPriorityFee)
    };
    var rawAmt = (transfer._rawAmount != null) ? transfer._rawAmount : _toRawAmount(transfer.amount, tokenInfo.symbol || 'USDC');
    return {
      nonce: nonce, from: agentAddr, to: tokenInfo.address, data: transfer._calldata,
      value: '0x0', chainId: ARC_CHAIN_ID, rawTx: rawTx,
      fingerprint: _txFingerprint(agentAddr, nonce, tokenInfo.address, transfer._calldata),
      // [AUTONOMA-6C] The Circle signer requires a STRUCTURED operation descriptor
      // (token address + recipient + raw amount + ERC-20 transfer), NOT a raw tx.
      // This descriptor is carried through _signAndSend → SecureSignerProvider.broadcast
      // so the server-side Circle signer maps it to a contractExecution call.
      circle: {
        type: 'transfer',
        tokenAddress: tokenInfo.address,
        to: transfer.to,
        amount: String(rawAmt)
      }
    };
  }

  /* ── Sign + broadcast a prepared raw transaction. Throws on ambiguous failure.
        This is the SINGLE execution authority broadcast primitive for Autonoma —
        the only place that calls eth_sendRawTransaction. ── */
  async function _signAndSend(signer, provider, rawTx, opts){
    if (opts?.scope && opts.scope !== window.AgentFinance?.scope()) throw Error('Wallet changed');
    // [AUTONOMA-6B/6C] Secure signer provider. Browser mode is unchanged (the
    // single broadcast primitive below). Circle mode delegates sign+broadcast
    // to the server (FAIL-CLOSED — SecureSignerProvider throws, never falls
    // back to the browser signer). `opts` carries the structured Circle request
    // and execution identity (AUTONOMA-6C).
    if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isCircleMode()) {
      return await SecureSignerProvider.broadcast(signer, provider, rawTx, opts);
    }
    var signedTx = await signer.signTransaction(rawTx);
    var txHash = await provider.send('eth_sendRawTransaction', [signedTx]);
    return txHash;
  }

  /* ── Single nonce source (read-only) for the execution authority. ── */
  function _nextNonce(provider, from){
    // [AUTONOMA-6B] Circle mode resolves the nonce server-side (for the Circle
    // wallet). Browser mode is unchanged.
    if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isCircleMode()) {
      return SecureSignerProvider.nextNonce(provider, from);
    }
    return provider.send('eth_getTransactionCount', [from, 'pending']);
  }

  function _txFingerprint(from, nonce, to, data){
    var E = _ethers();
    try {
      return E.keccak256(E.toUtf8Bytes([ARC_CHAIN_ID, String(from).toLowerCase(), nonce, String(to).toLowerCase(), data].join('|')));
    } catch(e){
      return 'fp_' + ARC_CHAIN_ID + '_' + String(from).toLowerCase().slice(0, 10) + '_' + nonce;
    }
  }

  /* ── Attribute a raw RPC transaction object to a persisted intent. ── */
  function _intentMatches(intent, tx){
    if (!intent || !tx) return false;
    return String(tx.to || '').toLowerCase() === String(intent.to || '').toLowerCase()
      && String(tx.input || tx.data || '') === String(intent.data || '')
      && String(tx.value || '0x0') === String(intent.value || '0x0')
      && String(tx.from || '').toLowerCase() === String(intent.from || '').toLowerCase()
      && parseInt(String(tx.nonce), 16) === intent.nonce;
  }

  /* ── Resolve an uncertain broadcast by (wallet, chainId, nonce) + fingerprint.
     Returns { resolved:true, txHash } or { resolved:false, reason }. NEVER rebroadcasts. ── */
  async function _resolveUnknownIntent(intent, provider){
    var nonce = intent && intent.nonce;
    var from = intent && intent.from;
    if (nonce == null || !from) return { resolved: false, reason: 'no_intent' };
    // Strongest evidence: exact transaction at (from, nonce) if the RPC supports it.
    var tx = null;
    try { tx = await provider.send('eth_getTransactionByNonce', [from, '0x' + nonce.toString(16)]); } catch(e){}
    if (tx && tx.hash) {
      if (_intentMatches(intent, tx)) return { resolved: true, txHash: tx.hash };
      return { resolved: false, reason: 'nonce_conflict' };
    }
    // Fallback: nonce-count evidence (pending + latest).
    var pendingCount = null, latestCount = null;
    try { latestCount = parseInt(await provider.send('eth_getTransactionCount', [from, 'latest']), 16); } catch(e){}
    try { pendingCount = parseInt(await provider.send('eth_getTransactionCount', [from, 'pending']), 16); } catch(e){}
    if ((pendingCount != null && pendingCount > nonce) || (latestCount != null && latestCount > nonce)) {
      return { resolved: false, reason: 'nonce_consumed_unknown' };
    }
    return { resolved: false, reason: 'not_broadcast' };
  }

  /* ── Reconcile an occurrence whose broadcast status is uncertain. NEVER re-broadcast. ── */
  async function _reconcileUnknown(sched, key, prior){
    var wm = _wm();
    var provider = wm ? wm.getAgentProvider() : null;
    if (!provider) return { status: 'reconciling', nonce: prior.nonce };
    var res = await _resolveUnknownIntent(prior, provider);
    var reasonMap = {
      nonce_conflict: 'Nonce conflict — transaction not attributable to this schedule',
      nonce_consumed_unknown: 'Broadcast unknown — nonce consumed but transaction not recoverable',
      not_broadcast: 'Broadcast unknown — no transaction found (not re-broadcast)',
      no_intent: 'Broadcast unknown without intent — manual reconciliation required'
    };
    if (res.resolved) {
      ledger[key] = { status: 'submitted', txHash: res.txHash, nonce: prior.nonce, from: prior.from, ts: Date.now(), attempts: prior.attempts || 0 };
      _saveLedger();
      return await _reconcileSubmitted(sched, key, ledger[key]);
    }
    // Safety first: never auto-rebroadcast. Mark failed with the exact reason.
    ledger[key] = { status: 'failed', reason: reasonMap[res.reason] || res.reason, nonce: prior.nonce, from: prior.from, ts: Date.now(), attempts: prior.attempts || 0 };
    _saveLedger();
    _advanceSchedule(sched, 'Broadcast unknown: ' + (reasonMap[res.reason] || res.reason), 'failed', null, { token: sched.token, amount: sched.amount });
    _pauseAfterFailure(sched, _policyDefaults());
    return { status: 'failed', reason: res.reason };
  }

  /* ── Wait for a receipt for an already-broadcast transaction ── */
  // A successful EVM call alone does not prove the requested ERC-20 payment.
  // The same check applies to direct receipts, delayed hashes and reloads.
  async function _verifiedPayment(sched,provider,hash,receipt){
    if (!sched.immediatePayment&&!_engine()?.individual?.(sched)) return true;
    try {
      const F=window.AgentFinance;
      if (!receipt?.logs) receipt=await provider.getTransactionReceipt(hash);
      if (!receipt || !/^0x[a-f0-9]{64}$/i.test(hash) || (receipt.hash||receipt.transactionHash)?.toLowerCase()!==hash.toLowerCase() ||
          !Number.isSafeInteger(receipt.blockNumber) || receipt.blockNumber<=0 || receipt.status!==1) return false;
      const network=provider.send?await provider.send('eth_chainId',[]):(await provider.getNetwork()).chainId;
      const token=_tokenInfo(sched.token),from=sched.agentAddress.toLowerCase(),to=sched.address.toLowerCase();
      if (Number(network)!==5042 || F.chain()!==5042 || sched.scope!==F.scope() ||
          from!==window.CircleAgent.peekAddress()?.toLowerCase() || receipt.from?.toLowerCase()!==from ||
          receipt.to?.toLowerCase()!==token.address.toLowerCase()) return false;
      const topic=a=>'0x'+a.slice(2).padStart(64,'0');
      const amount=F.atomic(sched.amount,token.decimals);
      return receipt.logs.some(log=>!log.removed && log.address?.toLowerCase()===token.address.toLowerCase() &&
        log.topics?.length===3 && log.topics[0]?.toLowerCase()==='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' &&
        log.topics[1].toLowerCase()===topic(from) && log.topics[2].toLowerCase()===topic(to) &&
        /^0x[a-f0-9]{64}$/i.test(log.data) && BigInt(log.data)===amount &&
        (!log.transactionHash || log.transactionHash.toLowerCase()===hash.toLowerCase()));
    }catch {return false;} // Keep the hold until verifiable evidence is available.
  }
  async function _waitReceipt(provider, txHash){
    // [ARC-STUDIO] A "pending:" marker means the Circle operation was accepted but
    // its EVM txHash is not yet available. Poll the server-side status until the
    // hash appears, then poll the receipt. NEVER poll a receipt with a Circle UUID.
    if (typeof txHash === 'string' && txHash.indexOf('pending:') === 0) {
      return await _waitPendingOperation(provider, txHash.slice('pending:'.length));
    }
    try {
      var receipt = await provider.waitForTransaction(txHash, 1, 60000);
      if (!receipt || ![0,1].includes(receipt.status) ||
          ((receipt.hash||receipt.transactionHash) && (receipt.hash||receipt.transactionHash).toLowerCase()!==txHash.toLowerCase()))
        return {ok:false,pending:true,txHash,reason:'Unverified transaction receipt'};
      if (receipt.status !== 1) {
        return { ok: false, txHash: txHash, reason: 'Transaction reverted on-chain', receipt: receipt };
      }
      return { ok: true, txHash: txHash, receipt: receipt };
    } catch(waitErr) {
      return { ok: false, txHash: txHash, reason: 'Receipt timeout (tx submitted): ' + (waitErr.shortMessage || waitErr.message || 'timeout').substring(0, 80) };
    }
  }

  /* ── Poll a pending Circle operation until its EVM hash + receipt resolve.
        Limited polling + transient-error tolerance. NEVER reports "dropped" for a
        timeout — an operation still processing is reported as submitted/pending. ── */
  async function _waitPendingOperation(provider, opKey, singleCheck=false){
    var MAX_POLLS = singleCheck ? 1 : 30;
    var DELAY_MS = 2000;
    var lastReason = 'Transaction submitted — awaiting Circle confirmation';
    for (var i = 0; i < MAX_POLLS; i++) {
      var st = null;
      try {
        if (typeof SecureSignerProvider !== 'undefined' && typeof SecureSignerProvider.getOperationStatus === 'function') {
          st = await SecureSignerProvider.getOperationStatus(opKey);
        }
      } catch(e) {
        lastReason = 'Status lookup transient: ' + ((e && e.message) || 'error');
      }
      if (st && st.ok) {
        if (st.status === 'confirmed' && st.txHash && /^0x[0-9a-fA-F]{64}$/.test(st.txHash)) {
          return { ok: true, txHash: st.txHash, receipt: { status: 1, blockNumber: st.blockNumber || null } };
        }
        if (st.status === 'failed') {
          return { ok: false, txHash: st.txHash || null, reason: 'Transaction failed on-chain', receipt: { status: 0 } };
        }
        if (st.status === 'submitted' && st.txHash && /^0x[0-9a-fA-F]{64}$/.test(st.txHash)) {
          // EVM hash now available — fall through to direct receipt polling.
          return await _waitReceipt(provider, st.txHash);
        }
        // status 'pending' (no hash yet) or 'unknown' — keep polling.
        if (st.status === 'unknown') { lastReason = 'No execution record found — reconcile manually'; }
      }
      if(i+1<MAX_POLLS)await new Promise(function(r){ setTimeout(r, DELAY_MS); });
    }
    // Polling exhausted — the operation is still processing. NOT "dropped".
    return { ok: false, txHash: null, reason: lastReason, pending: true };
  }

  /* ── Reconcile an occurrence that already has a txHash — NEVER re-broadcast ── */
  async function _reconcileSubmitted(sched, key, prior){
    // Re-read the ledger before reconciling: another tab/instance may have already
    // reconciled this occurrence. Never double-advance execCount/history.
    _ledgerRefresh();
    var fresh = ledger[key];
    const circleOrder=sched.immediatePayment||_engine()?.individual?.(sched);
    if (fresh && fresh.status !== 'submitted' && !(circleOrder && fresh.status==='execution_unknown')) {
      return { status: fresh.status === 'executed' ? 'already_executed' : 'reconciling', txHash: fresh.txHash || null };
    }
    var txHash = (fresh || prior).txHash;
    if(circleOrder && !txHash)txHash='pending:'+key;
    // "pending:*" means the Circle tx was accepted but txHash not yet available.
    // Poll the server-side status to reconcile op → EVM hash → receipt. A confirmed
    // receipt flips the occurrence to 'executed' with the REAL hash; a proven revert
    // flips it to 'failed'; otherwise it stays 'submitted' for the next tick (a
    // still-processing op is NEVER reported as dropped or failed).
    if (txHash && typeof txHash === 'string' && txHash.indexOf('pending:') === 0) {
      var wmP = _wm();
      var providerP = wmP ? wmP.getAgentProvider() : null;
      if (!providerP) return { status: 'submitted', txHash: null, pending: true };
      var pend = await _waitPendingOperation(providerP, txHash.slice('pending:'.length),circleOrder);
      if(sched.scope && sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
      var engP = _engine();
      if (pend && pend.ok && pend.txHash) {
        if(!await _verifiedPayment(sched,providerP,pend.txHash,pend.receipt) ||
           (sched.scope && sched.scope!==window.AgentFinance?.scope()))return {status:'reconciling',txHash:pend.txHash};
        ledger[key] = { status: 'executed', txHash: pend.txHash, ts: Date.now(), attempts: prior.attempts || 0 };
        _saveLedger();
        if (engP && typeof engP.updateExecutionClaim === 'function') engP.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'confirmed', txHash: pend.txHash });
        _advanceSchedule(sched, 'Reconciled: transaction confirmed on-chain', 'executed', pend.txHash, { sender: null, token: sched.token, amount: sched.amount });
        _notify(sched, 'executed', 'Schedule "' + sched.name + '" reconciled: tx ' + pend.txHash.slice(0, 10) + '... confirmed', 'success');
        return { status: 'executed', txHash: pend.txHash };
      }
      if (pend && pend.ok === false && pend.receipt && pend.receipt.status === 0) {
        ledger[key] = { status: 'failed', reason: 'Reconciled: transaction reverted on-chain', txHash: pend.txHash || null, ts: Date.now(), attempts: prior.attempts || 0 };
        _saveLedger();
        if (engP && typeof engP.updateExecutionClaim === 'function') engP.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'failed', txHash: pend.txHash || null });
        _advanceSchedule(sched, 'Reconciled: transaction reverted on-chain', 'failed', pend.txHash || null, { sender: null, token: sched.token, amount: sched.amount });
        return { status: 'failed', txHash: pend.txHash || null };
      }
      // Still pending (hash not yet available / transient RPC) — keep 'submitted'.
      // Never mark failed on a timeout. A later tick re-polls.
      ledger[key] = { status: 'submitted', txHash: txHash, ts: Date.now(), attempts: prior.attempts || 0 };
      _saveLedger();
      return { status: 'submitted', txHash: null, pending: true };
    }
    if (!txHash) {
      // No hash and no pending marker — keep 'submitted', NEVER mark failed. A
      // missing hash is not proof of on-chain failure (it may simply not have been
      // recorded yet); the next tick keeps reconciling.
      ledger[key] = { status: 'submitted', txHash: null, ts: Date.now(), attempts: prior.attempts || 0 };
      _saveLedger();
      return { status: 'reconciling' };
    }
    var wm = _wm();
    var provider = wm ? wm.getAgentProvider() : null;
    if (!provider) return { status: 'reconciling', txHash: txHash };
    var receipt = null;
    try { if (typeof provider.getTransactionReceipt === 'function') receipt = await provider.getTransactionReceipt(txHash); } catch(e){}
    if(sched.scope && sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
    if(receipt && (receipt.hash||receipt.transactionHash) &&
       (receipt.hash||receipt.transactionHash).toLowerCase()!==txHash.toLowerCase())return {status:'reconciling',txHash};
    if (receipt && receipt.status === 1) {
      if(!await _verifiedPayment(sched,provider,txHash,receipt) ||
         (sched.scope && sched.scope!==window.AgentFinance?.scope()))return {status:'reconciling',txHash};
      ledger[key] = { status: 'executed', txHash: txHash, ts: Date.now(), attempts: prior.attempts || 0 };
      _saveLedger();
      _advanceSchedule(sched, 'Reconciled: transaction confirmed on-chain', 'executed', txHash, { sender: null, token: sched.token, amount: sched.amount });
      _notify(sched, 'executed', 'Schedule "' + sched.name + '" reconciled: tx ' + txHash.slice(0, 10) + '... confirmed', 'success');
      return { status: 'executed', txHash: txHash };
    } else if (receipt && receipt.status === 0) {
      ledger[key] = { status: 'failed', reason: 'Reconciled: transaction reverted on-chain', txHash: txHash, ts: Date.now(), attempts: prior.attempts || 0 };
      _saveLedger();
      _advanceSchedule(sched, 'Reconciled: transaction reverted on-chain', 'failed', txHash, { sender: null, token: sched.token, amount: sched.amount });
      return { status: 'failed', txHash: txHash };
    }
    return { status: 'reconciling', txHash: txHash };
  }

  function _recordOutcome(sched, auth, total, token, result, txHash, duration, gasUsed, reason, meta){
    var az = _authz();
    var wm = _wm();
    try { if (!sched.immediatePayment && !_engine()?.individual?.(sched) && az && auth && result === 'success') az.recordUsage(auth.id, total, 'scheduled:' + sched.type, 'success'); } catch(e){}
    try {
      if (typeof AgentAudit !== 'undefined') AgentAudit.recordExecution({
        operation: 'scheduled:' + sched.type, amount: total, asset: token, chain: 'Arc Mainnet',
        transactionHash: txHash || '', result: result, duration: duration || 0, gasUsed: gasUsed || 0,
        authorizationId: auth ? auth.id : null, error: reason || null,
        metadata: {
          scheduleId: sched.id, scheduleName: sched.name, executor: 'AgentScheduleExecutor',
          sender: meta ? meta.sender : null, recipient: meta ? meta.recipient : null,
          token: token, amount: total, gasUsed: gasUsed || 0
        }
      });
    } catch(e){}
    try {
      if (typeof ExecutionHistory !== 'undefined') ExecutionHistory.recordExecution({
        operation: 'scheduled:' + sched.type, amount: total, asset: token, chain: 'Arc Mainnet',
        txHash: txHash || '', result: result === 'success' ? 'success' : 'failed', duration: duration || 0,
        displayText: 'Schedule "' + sched.name + '" ÔÇö ' + total + ' ' + token + ' (' + result + ')'
      });
    } catch(e){}
    try {
      if (typeof AgentReputation !== 'undefined') {
        if (result === 'success') AgentReputation.recordSuccess('scheduled', duration || 0, 0);
        else AgentReputation.recordFailure('scheduled', reason || '');
      }
    } catch(e){}
    try {
      if (wm) {
        wm.recordExecution(result === 'success' ? 'success' : 'failed', duration || 0);
        if (result === 'success') wm.recordOperationSuccess('payment');
      }
    } catch(e){}
  }

  /* ÔöÇÔöÇ Execute a single due schedule ÔöÇÔöÇ */
  async function _executeSchedule(sched){
    if(sched.documentPayment||/^SCH_DOC_[a-f0-9]{64}$/.test(sched.id)){
      if(!sched.documentPayment||!window.AgentDocumentBatch)return {status:'unavailable'};
      return window.AgentDocumentBatch.serial('run:'+sched.scope+':'+sched.id,
        ()=>_circleRows(sched),'aiw-permission:'+sched.scope);
    }
    if(sched.batch || sched.createdBy==='autonoma_circle'){
      if(!sched.batch || !window.AgentDocumentBatch)return {status:'unavailable'};
      return window.AgentDocumentBatch.serial('run:'+sched.scope+':'+sched.id,
        ()=>_executeMultiSendSequential(sched),'aiw-permission:'+sched.scope);
    }
    if(_engine()?.individual?.(sched)){
      const run=async()=>{
        const eng=_engine();
        eng.reload();
        const live=eng.getById(sched.id);
        if(!live||!isEligible(live)||live.scheduleVersion!==sched.scheduleVersion||
          live.scope!==window.AgentFinance.scope()||live.nextRun!==sched.nextRun||
          !window.AIWallet.scheduleIntent(live,true))return {status:'changed'};
        try{return await _runSchedule(live);}
        finally{window.dispatchEvent(new Event('autonoma:schedule-progress'));}
      };
      return window.navigator?.locks?navigator.locks.request('aiw-permission:'+sched.scope,run):run();
    }
    if(sched.immediatePayment && window.navigator?.locks)
      return window.navigator.locks.request('aiw-permission:'+sched.scope,()=>_runSchedule(sched));
    return _runSchedule(sched);
  }

  // Phase before any hold or submission. Only a click can resume this
  // occurrence. Timers and stale tabs cannot replay it.
  function waitBalance(key,reason){
    ledger[key]={status:'balance_pending',reason,ts:Date.now()};
    _saveLedger();
    return {status:'balance_pending',reason};
  }
  async function resumePayment(id,cancel=false){
    const row=_engine()?.getById(id);
    if(!row?.immediatePayment||!window.AIWallet.immediateIntent(row))return;
    const run=()=>{
      const key=_execKey(row);
      _ledgerRefresh();
      if(_inFlight[key]||ledger[key]?.status!=='balance_pending'||!window.AIWallet.immediateIntent(row)||
        !isEligible(_engine().getById(id))||_isEmergencyStopped())return;
      if(!cancel)return _runSchedule(row,true);
      ledger[key]={status:'cancelled',reason:'Cancelled before submission',ts:Date.now()};
      _saveLedger();
      window.AIWallet.cancelIntent(row.intentId);
    };
    return window.navigator?.locks?navigator.locks.request('aiw-permission:'+row.scope,run):run();
  }
  // Only the individually reviewed order can cross the asynchronous
  // authorization boundary. Document and recurring execution stay separate.
  function scheduledPaymentCurrent(sched,v){
    const engine=_engine();
    if(engine?.individual?.(sched))engine.reload();
    const row=engine?.getById(sched.id);
    if(!row||row.scheduleVersion!==sched.scheduleVersion||row.status!=='Active'||row.scope!==window.AgentFinance.scope()||row.agentAddress!==_agentIdentityAddr()||
      row.intentId!==sched.intentId||row.authId!==v.auth.id||row.address!==v.transfers[0].to||
      row.amount!==v.total||row.token!==v.token||row.network!==sched.network||
      row.nextRun!==sched.nextRun||!(Date.parse(row.nextRun)<=Date.now())||_isEmergencyStopped())return false;
    const opts={operation:'payment',scheduled:true,authId:row.authId,
      network:'Arc Mainnet',amount:row.amount,asset:row.token,contract:v.tokenInfo.address,destination:row.address};
    const check=engine.individual?.(row)&&!v.auth.remote?
      _authz().scheduledHold(opts,_execKey(row)):_authz().validateExecution(opts);
    return check.valid&&check.auth?.id===row.authId;
  }
  async function _runSchedule(sched,retryBalance=false){
    if (sched.scope && sched.scope !== window.AgentFinance?.scope()) return {ok:false,reason:'Wallet changed'};
    var key = _execKey(sched);
    if (_inFlight[key]) return { status: 'in_flight' };
    _ledgerRefresh();
    var prior = ledger[key];
    if(sched.immediatePayment&&prior?.status==='balance_pending'){
      if(!retryBalance)return {status:prior.status};
      prior=null;
    }
    if (prior && prior.status === 'awaiting_auth') {
      if (!sched.immediatePayment && !hasScheduledAuth()) return { status: 'awaiting_auth' };
    } else if (prior && prior.status === 'submitted') {
      // A txHash already exists for this occurrence — reconcile, NEVER re-broadcast.
      return await _reconcileSubmitted(sched, key, prior);
    } else if (prior && prior.status === 'execution_unknown') {
      // Broadcast status uncertain (crash after send / ambiguous failure) — reconcile by
      // nonce+fingerprint, NEVER re-broadcast.
      if(sched.immediatePayment||_engine()?.individual?.(sched))return _reconcileSubmitted(sched,key,prior);
      return await _reconcileUnknown(sched, key, prior);
    } else if (prior && prior.status !== 'retry_pending' && prior.status !== 'in_progress') {
      return { status: 'replay_blocked' };
    }

    var defaults = _policyDefaults();
    if (prior && prior.status === 'retry_pending') {
      if ((prior.attempts || 0) >= (defaults.retryMax || 3)) {
        if (prior.transient) {
          // Transient RPC/network failure — keep the schedule recoverable, reset the
          // attempt counter and retry again. Never mark it failed / paused for a
          // temporary network blip.
          ledger[key] = { status: 'retry_pending', reason: prior.reason || 'RPC unavailable', ts: Date.now(), attempts: 0, lastAttempt: Date.now(), transient: true };
          _saveLedger();
          return { status: 'retry_waiting', reason: prior.reason, transient: true };
        }
        ledger[key] = { status: 'failed', reason: prior.reason || 'Retries exhausted', ts: Date.now(), attempts: prior.attempts };
        _saveLedger();
        _advanceSchedule(sched, 'Failed after ' + prior.attempts + ' attempts: ' + (prior.reason || ''), 'failed', null, { token: sched.token, amount: sched.amount });
        _pauseAfterFailure(sched, defaults)
        _notify(sched, 'failed', 'Schedule "' + sched.name + '" failed after ' + prior.attempts + ' attempts ÔÇö ' + (defaults.pauseOnFailure ? 'paused' : 'skipped'), 'error');
        return { status: 'failed_final' };
      }
      if (Date.now() - (prior.lastAttempt || 0) < (defaults.retryDelayMs || 30000)) return { status: 'retry_waiting' };
    }

    var overdueMs = Date.now() - new Date(sched.nextRun).getTime();
    if (overdueMs > MISS_WINDOW_MS) {
      ledger[key] = { status: 'skipped_stale', reason: 'Missed execution window (>24h overdue)', ts: Date.now() };
      _saveLedger();
      _advanceSchedule(sched, 'Skipped: missed execution window by ' + Math.round(overdueMs / 3600000) + 'h', 'skipped', null, { token: sched.token, amount: sched.amount });
      _notify(sched, 'skipped', 'Schedule "' + sched.name + '" missed its execution window and was skipped (deadline protection)', 'warning');
      return { status: 'skipped_stale' };
    }

    if (MANUAL_TYPES.indexOf(sched.type) !== -1) {
      if (!prior) {
        ledger[key] = { status: 'manual_required', reason: sched.type + ' requires manual execution', ts: Date.now() };
        _saveLedger();
        _notify(sched, 'manual', 'Schedule "' + sched.name + '" (' + sched.type + ') is due ÔÇö open the Schedules tab to run it manually', 'warning');
      }
      return { status: 'manual_required' };
    }

    _inFlight[key] = true;
    // Shared cross-executor claim (atomic across tabs/instances): only one executor
    // may run this occurrence. Bound to wallet/chain context.
    var eng0 = _engine();
    var _outcome = 'running';
    if (eng0 && typeof eng0.claimExecution === 'function') {
      var claimRes = await eng0.claimExecution(key, 'agent_schedule_executor', {
        scheduleId: sched.id, occurrenceId: key,
        wallet: sched.walletAddress || null, chain: 'Arc Mainnet'
      });
      if (!claimRes || !claimRes.acquired) {
        delete _inFlight[key];
        if (claimRes && (claimRes.reason === 'submitted' || claimRes.reason === 'terminal_confirmed' || claimRes.reason === 'terminal_failed')) {
          return { status: 'claimed_by_other', reason: claimRes.reason };
        }
        return { status: 'claimed_by_other' };
      }
    }
    if(eng0?.individual?.(sched)){
      eng0.reload();
      const live=eng0.getById(sched.id);
      if(!live||!isEligible(live)||live.scheduleVersion!==sched.scheduleVersion||live.nextRun!==sched.nextRun||
        !window.AIWallet.scheduleIntent(live)||_isEmergencyStopped()){
        delete _inFlight[key];
        eng0.releaseExecutionClaim(key,'agent_schedule_executor');
        return {status:'changed'};
      }
    }
    if(eng0?.individual?.(sched))window.dispatchEvent(new Event('autonoma:schedule-progress'));
    var startTime = Date.now();
    var attempts = ((prior && prior.attempts) || 0) + 1;

    // Persist an in-flight marker IMMEDIATELY after the claim so any concurrent
    // instance observes this occurrence as taken (via _ledgerRefresh) even before
    // validation/simulation completes — closing the window where only the Web-Locks
    // claim guarded against a double broadcast.
    ledger[key] = { status: 'executing', ts: Date.now(), attempts: attempts };
    _saveLedger();

    try {
      // Identity: Circle Wallet. Signer: SecureSignerProvider (Circle mode) or AWM (dev/browser fallback).
      var _identityAddr = _agentIdentityAddr();
      if (!_identityAddr) {
        ledger[key] = { status: 'retry_pending', reason: 'Circle AI Smart Wallet not configured', ts: Date.now(), attempts: attempts, lastAttempt: Date.now() };
        _saveLedger();
        return { status: 'retry_pending' };
      }
      var wm = _wm();
      var provider = wm ? wm.getAgentProvider() : null;
      // Resolve signer: Circle mode is the only production path.
      // FAIL-CLOSED: if Circle mode is active and getSigner fails, do NOT fall
      // back to AgentWalletManager (local key). Fail the execution safely.
      var signer = null;
      var _inCircleMode = typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isCircleMode && SecureSignerProvider.isCircleMode();
      if ((sched.immediatePayment||eng0?.individual?.(sched)) && !_inCircleMode) throw Error('Circle signer unavailable');
      if (_inCircleMode) {
        try { signer = await SecureSignerProvider.getSigner(provider); } catch(_se){
          ledger[key] = { status: 'retry_pending', reason: 'Circle signer unavailable: ' + (_se && _se.message || 'unknown'), ts: Date.now(), attempts: attempts, lastAttempt: Date.now() };
          _saveLedger();
          return { status: 'retry_pending' };
        }
      } else {
        // Non-Circle mode (dev/browser only) — AWM fallback permitted
        if (wm && typeof wm.getSessionSigner === 'function') {
          try { signer = await wm.getSessionSigner(provider); } catch(_se){}
        }
      }
      if (!provider || !signer) {
        ledger[key] = { status: 'retry_pending', reason: 'Execution signer unavailable — Circle Agent or signing layer not ready', ts: Date.now(), attempts: attempts, lastAttempt: Date.now() };
        _saveLedger();
        return { status: 'retry_pending' };
      }
      // A provider or browser signer cannot replace a personal Circle identity.
      if (_agentIdentityAddr() !== _identityAddr || signer.address?.toLowerCase() !== _identityAddr.toLowerCase()) {
        ledger[key] = {status:'retry_pending',reason:'Circle signer identity mismatch',ts:Date.now(),attempts:attempts,lastAttempt:Date.now()};
        _saveLedger();
        return {status:'retry_pending'};
      }
      var agentAddr = _identityAddr;

      var v = await _validateIntent(sched, provider, agentAddr);
      if (!v.ok) {
        if(sched.immediatePayment&&v.balanceRead){
          if(v.reason.startsWith('Unable to verify'))return waitBalance(key,v.reason);
          ledger[key]={status:'blocked',reason:v.reason,ts:Date.now()};
          _saveLedger();
          _advanceSchedule(sched,v.reason,'failed',null,{token:sched.token,amount:sched.amount});
          return {status:'blocked',reason:v.reason};
        }
        if (v.needsAuthorization) {
          var firstNotice = !prior || prior.status !== 'awaiting_auth';
          ledger[key] = { status: 'awaiting_auth', reason: v.reason, ts: Date.now(), attempts: attempts };
          _saveLedger();
          _recordOutcome(sched, v.auth, v.total || sched.amount || 0, sched.token || 'USDC', 'unauthorized', null, Date.now() - startTime, 0, v.reason, { sender: agentAddr, token: sched.token || 'USDC', amount: v.total || sched.amount || 0 });
          if (firstNotice) _notify(sched, 'blocked', 'Agent cannot execute "' + sched.name + '": ' + v.reason, 'warning');
          return { status: 'awaiting_auth', reason: v.reason };
        }
        // Transient RPC/network failure (RPC unavailable, Failed to fetch, timeout)
        // is recoverable — never recorded as a terminal failure and never paused.
        var isTransient = !!v.transient || /RPC unavailable|Failed to fetch|fetch failed|network|timeout|ECONN|ENOTFOUND|rate limit/i.test(v.reason || '');
        if (isTransient) {
          var transientNotice = !prior || prior.status !== 'retry_pending';
          ledger[key] = { status: 'retry_pending', reason: v.reason, ts: Date.now(), attempts: attempts, lastAttempt: Date.now(), transient: true };
          _saveLedger();
          if (transientNotice) _notify(sched, 'pending', 'Schedule "' + sched.name + '" could not reach the network (RPC unavailable) — will retry automatically', 'warning');
          return { status: 'rpc_unavailable', reason: v.reason, transient: true };
        }
        ledger[key] = { status: 'retry_pending', reason: v.reason, ts: Date.now(), attempts: attempts, lastAttempt: Date.now() };
        _saveLedger();
        _recordOutcome(sched, v.auth, v.total || sched.amount || 0, sched.token || 'USDC', 'failed', null, Date.now() - startTime, 0, v.reason, { sender: agentAddr, token: sched.token || 'USDC', amount: v.total || sched.amount || 0 });
        if (attempts >= (defaults.retryMax || 3)) {
          _notify(sched, 'failed', 'Validation failed for "' + sched.name + '": ' + v.reason, 'error');
        }
        return { status: 'validation_failed', reason: v.reason };
      }

      if (sched.type === 'swap' || sched.type === 'bridge' || sched.type === 'crosschain') {
        return await _delegateExecution(sched, key, v, startTime);
      }

      if(sched.immediatePayment&&v.readProvider)provider=v.readProvider;
      var sim = await _simulateTransfers(provider, agentAddr, v.tokenInfo, v.transfers);
      if (!sim.ok) {
        ledger[key] = { status: 'retry_pending', reason: sim.reason, ts: Date.now(), attempts: attempts, lastAttempt: Date.now() };
        _saveLedger();
        if (attempts >= (defaults.retryMax || 3)) _notify(sched, 'failed', 'Simulation failed for "' + sched.name + '": ' + sim.reason, 'error');
        return { status: 'simulation_failed', reason: sim.reason };
      }

      var pol = _validatePolicy(sched, v.auth, v.total, v.token, sim.simulationHash, v.underlyingOp, v.transfers[0]?.terms?.cost);
      if (!pol.ok) {
        ledger[key] = { status: 'blocked', reason: pol.reason, ts: Date.now(), attempts: attempts };
        _saveLedger();
        _advanceSchedule(sched, 'Blocked by policy: ' + pol.reason, 'failed', null, { sender: agentAddr, token: v.token, amount: v.total });
        _pauseAfterFailure(sched, defaults)
        _recordOutcome(sched, v.auth, v.total, v.token, 'failed', null, Date.now() - startTime, 0, pol.reason, { sender: agentAddr, token: v.token, amount: v.total });
        _notify(sched, 'blocked', 'Policy blocked "' + sched.name + '": ' + pol.reason, 'error');
        return { status: 'policy_blocked', reason: pol.reason };
      }

      if (sched.type === 'multisend') {
        var msRes = await _executeMultiSendSequential(sched, key, v, provider, signer, agentAddr, startTime, attempts, defaults);
        if (msRes && msRes.status === 'submitted') _outcome = 'submitted';
        return msRes;
      }

      // A retryable read is still preflight. Open the individual queue
      // item only once the ledger has a durable submission marker.
      var task = null;
      function openTask(){
        try {
          if (typeof ExecutionQueue !== 'undefined') {
            task = ExecutionQueue.enqueue({ type: 'scheduled', operation: 'scheduled:' + sched.type, amount: v.total, asset: v.token, destination: v.transfers.length === 1 ? v.transfers[0].to : v.transfers.length + ' recipients' });
            ExecutionQueue.updateStatus(task.id, 'running');
          }
        } catch(e){}
      }
      if(!sched.immediatePayment)openTask();

      ledger[key] = { status: 'executing', ts: Date.now(), attempts: attempts };
      _saveLedger();

      var confirmed = 0;
      var spent = 0;
      var lastHash = '';
      var gasUsed = 0;
      for (var i = 0; i < v.transfers.length; i++) {
        // 1. Prepare (compute nonce + rawTx + fingerprint). No broadcast yet.
        var prep;
        try {
          prep = await _prepareTransfer(provider, agentAddr, v.tokenInfo, v.transfers[i]);
        } catch(prepErr) {
          var prepNote = 'Transfer ' + (i + 1) + '/' + v.transfers.length + ' preparation failed: ' + ((prepErr.shortMessage || prepErr.message || 'prepare error')).substring(0, 120) + (confirmed > 0 ? ' (' + confirmed + ' confirmed before failure)' : '');
          ledger[key] = { status: 'failed', reason: prepNote, ts: Date.now(), attempts: attempts, txHash: lastHash };
          _saveLedger();
          if (eng0 && typeof eng0.updateExecutionClaim === 'function') eng0.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'failed', txHash: lastHash || null });
          if (spent > 0) { try { _authz().recordUsage(v.auth.id, spent, 'scheduled:' + sched.type, 'partial'); } catch(e){} }
          _advanceSchedule(sched, prepNote, 'failed', lastHash, { sender: agentAddr, recipient: v.transfers[i].to, token: v.token, amount: v.transfers[i].amount, gasUsed: gasUsed });
          _pauseAfterFailure(sched, defaults)
          _recordOutcome(sched, null, spent, v.token, 'failed', lastHash, Date.now() - startTime, gasUsed, prepNote, { sender: agentAddr, recipient: v.transfers[i].to, token: v.token, amount: v.transfers[i].amount, gasUsed: gasUsed });
          try { if (task) ExecutionQueue.updateStatus(task.id, 'failed', { error: prepNote, txHash: lastHash }); } catch(e){}
          _notify(sched, 'failed', 'Schedule "' + sched.name + '" failed: ' + prepNote, 'error');
          _outcome = 'failed';
          return { status: 'failed', reason: prepNote };
        }

        if(sched.immediatePayment||eng0?.individual?.(sched)&&!v.auth.remote){
          // Distributed scheduled orders reserve in the coordinator. For a
          // local grant keep the same occurrence hold through reconciliation.
          // Reserve only after all checks, including simulation and nonce lookup.
          // No session, private key, OTP or proof is stored in the intent.
          const az=_authz();
          try{
            if(sched.immediatePayment){
              const checked=await window.AIWallet.recheckPayment(sched);
              if(!checked.estimate || checked.estimate.data!==prep.rawTx.data.toLowerCase() ||
                 checked.permission?.auth?.id!==v.auth.id || _isEmergencyStopped())
                throw Error('Permission or payment changed');
            }else if(_isEmergencyStopped()||!window.AIWallet.scheduleIntent(sched))throw Error('Scheduled payment changed');
            az.reserve(v.auth.id,key,{operation:'payment',scheduled:!sched.immediatePayment,asset:v.token,amount:v.total,
              destination:v.transfers[i].to,contract:v.tokenInfo.address,network:'Arc Mainnet'});
          }catch(e){
            if(sched.scope !== window.AgentFinance?.scope())return {status:'interrupted'};
            if(e.message.startsWith('Unable to verify your wallet balance'))return waitBalance(key,e.message);
            ledger[key]={status:'blocked',reason:e.message,ts:Date.now()};
            _saveLedger();
            _advanceSchedule(sched,e.message,'failed',null,{token:v.token,amount:v.total});
            return {status:'blocked',reason:e.message};
          }
        }
        // 2. Persist the execution intent (nonce + fingerprint) BEFORE broadcast.
        //    This is the recovery anchor: a crash between the send and the txHash
        //    persistence is reconciled by nonce/fingerprint — never re-broadcast.
        ledger[key] = { status: 'execution_unknown', nonce: prep.nonce, from: prep.from, to: prep.to, data: prep.data, value: prep.value, chainId: prep.chainId, fingerprint: prep.fingerprint, ts: Date.now(), attempts: attempts, amount: _addAmounts(spent,v.transfers[i].amount,v.token), asset: v.token };
        try{_saveLedger(sched.immediatePayment||eng0?.individual?.(sched));}
        catch(e){
          _authz().settle(key,false);
          ledger[key]={status:'blocked',ts:Date.now(),reason:e.message};
          _advanceSchedule(sched,e.message,'failed',null,{token:v.token,amount:v.total});
          return {status:'blocked',reason:e.message};
        }
        if (eng0 && typeof eng0.updateExecutionClaim === 'function') eng0.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'execution_unknown', nonce: prep.nonce });

        if(sched.immediatePayment)openTask();
        // 3. Sign + broadcast. On throw the outcome is AMBIGUOUS — reconcile, never blind-retry.
        var txHash;
        try {
          // [AUTONOMA-6C] Pass the structured Circle descriptor so the server-side
          // signer can map the transfer to a Circle contractExecution. executionId is
          // the schedule occurrence key — server-side idempotency prevents duplicate
          // payments if the same occurrence is retried.
          txHash = await _signAndSend(signer, provider, prep.rawTx, {
            scope: sched.scope,
            checkPermission:sched.immediatePayment ? ()=>!!window.AIWallet.immediateIntent(sched) &&
              !_isEmergencyStopped() && _authz().checkHold(v.auth.id,key) :
              sched.intentId&&sched.createdBy==='aiwallet'&&sched.authId&&sched.type==='payment'&&
              sched.calendar?.freq==='once'&&v.transfers.length===1 ? ()=>scheduledPaymentCurrent(sched,v) : undefined,
            operation: 'payment',
            executionId: key,
            amount: String(v.transfers[i].amount),
            destination: v.transfers[i].to,
            circle: prep.circle
          });
        } catch(sendErr) {
          if(sched.immediatePayment||eng0?.individual?.(sched)){
            if(sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
            if(sendErr.beforeSubmission){
              ledger[key]={status:'failed',reason:'Circle authorization denied. Review session and permissions.',ts:Date.now()};
              _saveLedger();
              _advanceSchedule(sched,ledger[key].reason,'failed',null,{token:v.token,amount:v.total});
              return {status:'failed',reason:ledger[key].reason};
            }
            // A lost response is not proof of rejection. The server status API
            // is the only recovery path. A new execution ID must not be issued.
            ledger[key]={...ledger[key],status:'submitted',txHash:'pending:'+key,reason:'Submission unknown. Check status.'};
            _saveLedger();_outcome='submitted';
            return {status:'submitted',pending:true};
          }
          var unkRes = await _reconcileUnknown(sched, key, ledger[key]);
          _outcome = (unkRes.status === 'reconciling' || unkRes.status === 'submitted') ? 'submitted' : 'running';
          return unkRes;
        }

        if(sched.scope && sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
        // 4. txHash is known — persist it IMMEDIATELY (before waiting for the receipt).
        // "pending:*" means Circle accepted the tx but txHash is not yet available
        var isPendingHash = txHash && typeof txHash === 'string' && txHash.indexOf('pending:') === 0;
        lastHash = isPendingHash ? null : txHash;
        // [ARC-STUDIO] Persist the FULL "pending:opKey" marker (NOT null) so a later
        // tick can reconcile the Circle operation id → EVM hash via the status
        // endpoint. Dropping the marker to null makes _reconcileSubmitted treat it as
        // "submitted without txHash" and mark the occurrence FAILED (a false failure).
        var storedHash = isPendingHash ? txHash : lastHash;
        ledger[key] = { status: 'submitted', txHash: storedHash, nonce: prep.nonce, from: prep.from, ts: Date.now(), attempts: attempts, amount: _addAmounts(spent,v.transfers[i].amount,v.token), asset: v.token };
        _saveLedger();
        if (eng0 && typeof eng0.updateExecutionClaim === 'function') eng0.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'submitted', txHash: storedHash });

        // No real txHash yet: keep 'submitted' (with the pending marker) and return.
        // A later tick reconciles via _reconcileSubmitted → _waitPendingOperation.
        // MUST NOT fall through to the "executed" recording below (that would mark the
        // schedule executed with a null hash and then throw on lastHash.slice).
        if (isPendingHash) {
          _notify(sched, 'pending', 'Schedule "' + sched.name + '" submitted (awaiting Circle confirmation)', 'info');
          _outcome = 'submitted';
          return { status: 'submitted', pending: true, opKey: txHash.slice('pending:'.length), amount: _addAmounts(spent,v.transfers[i].amount,v.token) };
        }

        var rec;
        try {
          rec = await _waitReceipt(provider, txHash);
        } catch(wErr) {
          rec = { ok: false, txHash: txHash, reason: (wErr.shortMessage || wErr.message || 'receipt error').substring(0, 120) };
        }
        if(sched.scope && sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
        if(rec.ok && !await _verifiedPayment(sched,provider,txHash,rec.receipt))
          rec={ok:false,pending:true,txHash,reason:'Transfer event not verified'};
        if(sched.scope && sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
        if (!rec.ok) {
          if (rec.receipt && rec.receipt.status === 0) {
            // Deterministic on-chain revert → terminal failure.
            ledger[key] = { status: 'failed', reason: 'Transfer ' + (i + 1) + ' reverted on-chain', txHash: rec.txHash, ts: Date.now(), attempts: attempts };
            _saveLedger();
            if (eng0 && typeof eng0.updateExecutionClaim === 'function') eng0.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'failed', txHash: rec.txHash });
            if (spent > 0) { try { _authz().recordUsage(v.auth.id, spent, 'scheduled:' + sched.type, 'partial'); } catch(e){} }
            _advanceSchedule(sched, 'Transfer ' + (i + 1) + ' reverted on-chain', 'failed', rec.txHash, { sender: agentAddr, recipient: v.transfers[i].to, token: v.token, amount: v.transfers[i].amount, gasUsed: gasUsed });
            _pauseAfterFailure(sched, defaults)
            _recordOutcome(sched, null, spent, v.token, 'failed', rec.txHash, Date.now() - startTime, gasUsed, 'Transfer reverted on-chain', { sender: agentAddr, recipient: v.transfers[i].to, token: v.token, amount: v.transfers[i].amount, gasUsed: gasUsed });
            try { if (task) ExecutionQueue.updateStatus(task.id, 'failed', { error: 'reverted', txHash: rec.txHash }); } catch(e){}
            _notify(sched, 'failed', 'Schedule "' + sched.name + '" failed: transfer reverted on-chain', 'error');
            _outcome = 'failed';
            return { status: 'failed', reason: 'reverted', txHash: rec.txHash };
          }
          // Receipt timeout (tx possibly confirmed): keep 'submitted', reconcile later. Never re-send.
          _notify(sched, 'pending', 'Schedule "' + sched.name + '" transfer submitted (tx ' + rec.txHash.slice(0, 10) + '...) — awaiting confirmation', 'info');
          _outcome = 'submitted';
          return { status: 'submitted', txHash: rec.txHash, reason: 'receipt_timeout' };
        }

        confirmed++;
        spent = _addAmounts(spent,v.transfers[i].amount,v.token);
        try { gasUsed += Number(rec.receipt.gasUsed || 0); } catch(e){}
        if (eng0 && typeof eng0.renewExecutionClaim === 'function') eng0.renewExecutionClaim(key, 'agent_schedule_executor');
      }

      var duration = Date.now() - startTime;
      ledger[key] = { status: 'executed', ts: Date.now(), attempts: attempts, txHash: lastHash, amount: spent, asset: v.token };
      _saveLedger();
      if (eng0 && typeof eng0.updateExecutionClaim === 'function') eng0.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'confirmed', txHash: lastHash || null });
      _advanceSchedule(sched, 'Executed by Circle AI Smart Wallet ÔÇö ' + String(spent) + ' ' + v.token + ' to ' + confirmed + ' recipient(s)', 'executed', lastHash, { sender: agentAddr, recipient: v.transfers.length === 1 ? v.transfers[0].to : (v.transfers.length + ' recipients'), token: v.token, amount: spent, gasUsed: gasUsed });
      _recordOutcome(sched, v.auth, spent, v.token, 'success', lastHash, duration, gasUsed, null, { sender: agentAddr, recipient: v.transfers.length === 1 ? v.transfers[0].to : (v.transfers.length + ' recipients'), token: v.token, amount: spent, gasUsed: gasUsed });
      try { if (task) ExecutionQueue.updateStatus(task.id, 'completed', { txHash: lastHash, result: 'success', progress: 100 }); } catch(e){}
      _notify(sched, 'executed', 'Schedule "' + sched.name + '" executed by Circle AI Smart Wallet ÔÇö ' + String(spent) + ' ' + v.token + ' (tx ' + lastHash.slice(0, 10) + '...)', 'success');
      return { status: 'executed', txHash: lastHash };
    } catch(fatal) {
      if(sched.scope && sched.scope!==window.AgentFinance?.scope())return {status:'interrupted'};
      if((sched.immediatePayment||eng0?.individual?.(sched)) && ['execution_unknown','submitted','executed','failed'].includes(ledger[key]?.status)){
        _outcome='reconciling';
        return {status:'reconciling',reason:'Check transaction status before retrying'};
      }
      var fReason = (fatal && (fatal.shortMessage || fatal.message)) ? String(fatal.shortMessage || fatal.message).substring(0, 140) : 'Unknown executor error';
      ledger[key] = { status: 'retry_pending', reason: fReason, ts: Date.now(), attempts: attempts, lastAttempt: Date.now() };
      _saveLedger();
      return { status: 'error', reason: fReason };
    } finally {
      delete _inFlight[key];
      var engF = _engine();
      if (_outcome === 'submitted' || _outcome === 'reconciling') {
        // Keep the claim marked 'submitted' (with txHash) so no other instance can
        // re-broadcast this occurrence. A later tick reconciles the receipt.
      } else {
        try { if (engF && typeof engF.releaseExecutionClaim === 'function') engF.releaseExecutionClaim(key, 'agent_schedule_executor'); } catch(_e) {}
      }
    }
  }

  /* ── Execute a scheduled MultiSend as a SEQUENTIAL payment queue ──
     Sends each recipient row ONE AT A TIME using the single-payment send path
     (_prepareTransfer + _signAndSend + _waitReceipt). The next row only starts after
     the previous transaction receipt is confirmed. The on-chain batch contract is
     NEVER used here. Per-row state (intent nonce + txHash of each submitted row) is
     persisted in the execution ledger so an interrupted run resumes or reconciles
     without re-sending already-confirmed rows. */
  function _emitProgress(sched, current, total, message) {
    try {
      if (typeof document !== 'undefined') {
        document.dispatchEvent(new CustomEvent('AGENT_SCHEDULE_PROGRESS', { detail: { scheduleId: sched ? sched.id : null, current: current, total: total, message: message, ts: Date.now() } }));
      }
    } catch(e){}
    try { if (sched && typeof schLogEntry === 'function') schLogEntry(sched.id, 'info', message); } catch(e){}
  }

  async function _executeMultiSendSequential(sched, key, v, provider, signer, agentAddr, startTime, attempts, defaults) {
    if(sched.batch)return _circleRows(sched);
    var transfers = v.transfers;
    var tokenInfo = v.tokenInfo;
    var total = v.total;

    // Per-row execution state — restored from a prior partial run (replay protection).
    var prior = ledger[key];
    var rows = (prior && Array.isArray(prior.rows) && prior.rows.length === transfers.length)
      ? prior.rows
      : transfers.map(function (t, i) { return { rowIndex: i, status: 'pending', to: t.to, amount: t.amount, txHash: null }; });

    var confirmed = 0;
    var spent = 0;
    var lastHash = '';
    var gasUsed = 0;

    var task = null;
    try {
      if (typeof ExecutionQueue !== 'undefined') {
        task = ExecutionQueue.enqueue({ type: 'scheduled', operation: 'scheduled:multisend', amount: total, asset: v.token, destination: transfers.length + ' recipients' });
        ExecutionQueue.updateStatus(task.id, 'running');
      }
    } catch(e){}

    // Sequential, one row at a time — never fires recipients concurrently.
    for (var i = 0; i < transfers.length; i++) {
      if (rows[i] && rows[i].status === 'completed') {
        confirmed++;
        spent = _addAmounts(spent,transfers[i].amount,v.token);
        lastHash = rows[i].txHash || lastHash;
        continue; // already confirmed — do not re-send
      }

      _emitProgress(sched, confirmed + 1, transfers.length, 'MultiSend: ' + (confirmed + 1) + ' / ' + transfers.length + ' — Processing recipient #' + (i + 1) + '...');

      var rowTxHash = null;
      var engM = _engine();

      // Reconcile a row whose broadcast was uncertain (crash between send and hash
      // persistence) — recover the original tx by nonce/fingerprint, NEVER re-broadcast.
      if (rows[i] && rows[i].status === 'execution_unknown' && rows[i].nonce != null) {
        var unk = await _resolveUnknownIntent(rows[i], provider);
        if (unk.resolved) {
          rowTxHash = unk.txHash; // recovered — do NOT re-broadcast
        } else {
          rows[i] = { rowIndex: i, status: 'failed', to: transfers[i].to, amount: transfers[i].amount, txHash: null, error: unk.reason };
          var unkNote = 'MultiSend recipient #' + (i + 1) + '/' + transfers.length + ' broadcast unknown: ' + unk.reason + (confirmed > 0 ? ' (' + confirmed + ' confirmed before failure)' : '');
          ledger[key] = { status: 'failed', reason: unkNote, ts: Date.now(), attempts: attempts, txHash: lastHash, rows: rows, amount: total, asset: v.token };
          _saveLedger();
          if (spent > 0) { try { _authz().recordUsage(v.auth.id, spent, 'scheduled:multisend', 'partial'); } catch(e){} }
          _advanceSchedule(sched, unkNote, 'failed', lastHash, { sender: agentAddr, recipient: transfers[i].to, token: v.token, amount: total, gasUsed: gasUsed, rows: rows });
          _pauseAfterFailure(sched, defaults)
          _notify(sched, 'failed', 'Schedule "' + sched.name + '" MultiSend broadcast unknown at recipient #' + (i + 1) + '/' + transfers.length + ' — ' + unk.reason, 'error');
          return { status: 'failed', reason: unkNote, rows: rows };
        }
      }

      if (!rowTxHash) {
        // Fresh broadcast: prepare (nonce+fingerprint), persist intent, then sign+send.
        var prep;
        try {
          prep = await _prepareTransfer(provider, agentAddr, tokenInfo, transfers[i]);
        } catch(prepErr) {
          rows[i] = { rowIndex: i, status: 'failed', to: transfers[i].to, amount: transfers[i].amount, txHash: null, error: (prepErr.shortMessage || prepErr.message || 'prepare error') };
          var prepNote = 'MultiSend recipient #' + (i + 1) + '/' + transfers.length + ' preparation failed: ' + ((prepErr.shortMessage || prepErr.message || 'prepare error')) + (confirmed > 0 ? ' (' + confirmed + ' confirmed before failure)' : '');
          ledger[key] = { status: 'failed', reason: prepNote, ts: Date.now(), attempts: attempts, txHash: lastHash, rows: rows, amount: total, asset: v.token };
          _saveLedger();
          if (spent > 0) { try { _authz().recordUsage(v.auth.id, spent, 'scheduled:multisend', 'partial'); } catch(e){} }
          _advanceSchedule(sched, prepNote, 'failed', lastHash, { sender: agentAddr, recipient: transfers[i].to, token: v.token, amount: total, gasUsed: gasUsed, rows: rows });
          _pauseAfterFailure(sched, defaults)
          _notify(sched, 'failed', 'Schedule "' + sched.name + '" MultiSend failed at recipient #' + (i + 1) + '/' + transfers.length, 'error');
          return { status: 'failed', reason: prepNote, rows: rows };
        }

        // Persist the row execution intent BEFORE broadcast (crash-safe recovery anchor).
        rows[i] = { rowIndex: i, status: 'execution_unknown', to: transfers[i].to, amount: transfers[i].amount, txHash: null, nonce: prep.nonce, from: prep.from, data: prep.data, value: prep.value, chainId: prep.chainId, fingerprint: prep.fingerprint };
        ledger[key] = { status: 'in_progress', ts: Date.now(), attempts: attempts, txHash: lastHash, rows: rows, amount: total, asset: v.token };
        _saveLedger();
        if (engM && typeof engM.updateExecutionClaim === 'function') engM.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'execution_unknown', nonce: prep.nonce });

        try {
          // [AUTONOMA-6C] Pass the structured Circle descriptor (per-row executionId
          // for server-side idempotency so a row is never paid twice).
          rowTxHash = await _signAndSend(signer, provider, prep.rawTx, {
            scope: sched.scope,
            operation: 'payment',
            executionId: key + '_row' + i,
            amount: String(transfers[i].amount),
            destination: transfers[i].to,
            circle: prep.circle
          });
        } catch(sendErr) {
          // Ambiguous broadcast — reconcile by nonce, never blind-retry.
          var unk2 = await _resolveUnknownIntent(rows[i], provider);
          if (unk2.resolved) {
            rowTxHash = unk2.txHash;
          } else {
            rows[i].status = 'failed';
            rows[i].error = unk2.reason;
            var unk2Note = 'MultiSend recipient #' + (i + 1) + '/' + transfers.length + ' broadcast unknown: ' + unk2.reason;
            ledger[key] = { status: 'failed', reason: unk2Note, ts: Date.now(), attempts: attempts, txHash: lastHash, rows: rows, amount: total, asset: v.token };
            _saveLedger();
            _advanceSchedule(sched, unk2Note, 'failed', lastHash, { sender: agentAddr, recipient: transfers[i].to, token: v.token, amount: total, gasUsed: gasUsed, rows: rows });
            _pauseAfterFailure(sched, defaults)
            _notify(sched, 'failed', 'Schedule "' + sched.name + '" MultiSend broadcast unknown at recipient #' + (i + 1) + '/' + transfers.length, 'error');
            return { status: 'failed', reason: unk2Note, rows: rows };
          }
        }
      }

      // txHash known — persist the row as 'submitted' IMMEDIATELY (before receipt).
      lastHash = rowTxHash;
      rows[i] = { rowIndex: i, status: 'submitted', to: transfers[i].to, amount: transfers[i].amount, txHash: rowTxHash, nonce: rows[i].nonce };
      ledger[key] = { status: 'in_progress', ts: Date.now(), attempts: attempts, txHash: lastHash, rows: rows, amount: total, asset: v.token };
      _saveLedger();
      if (engM && typeof engM.updateExecutionClaim === 'function') engM.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'submitted', txHash: rowTxHash });

      var rec;
      try {
        rec = await _waitReceipt(provider, rowTxHash);
      } catch(wErr) {
        rec = { ok: false, txHash: rowTxHash, reason: (wErr.shortMessage || wErr.message || 'receipt error').substring(0, 120) };
      }
      if (!rec.ok) {
        // [ARC-STUDIO] Preserve the "pending:opKey" marker when the Circle hash is
        // not yet available, so a later reconciliation can recover the EVM hash
        // (never drop it to null → false "submitted without txHash" failure).
        var isPendingRow = rowTxHash && typeof rowTxHash === 'string' && rowTxHash.indexOf('pending:') === 0;
        var rowStoreHash = (isPendingRow && !rec.txHash) ? rowTxHash : rec.txHash;
        rows[i].txHash = rowStoreHash;
        rows[i].error = rec.reason || null;
        if (rec.receipt && rec.receipt.status === 0) {
          rows[i].status = 'failed';
          var revertNote = 'MultiSend recipient #' + (i + 1) + '/' + transfers.length + ' reverted on-chain';
          ledger[key] = { status: 'failed', reason: revertNote, ts: Date.now(), attempts: attempts, txHash: rec.txHash, rows: rows, amount: total, asset: v.token };
          _saveLedger();
          if (engM && typeof engM.updateExecutionClaim === 'function') engM.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'failed', txHash: rec.txHash });
          _advanceSchedule(sched, revertNote, 'failed', rec.txHash, { sender: agentAddr, recipient: transfers[i].to, token: v.token, amount: total, gasUsed: gasUsed, rows: rows });
          _pauseAfterFailure(sched, defaults)
          _recordOutcome(sched, null, spent, v.token, 'failed', rec.txHash, Date.now() - startTime, gasUsed, revertNote, { sender: agentAddr, recipient: transfers[i].to, token: v.token, amount: spent, gasUsed: gasUsed });
          _notify(sched, 'failed', 'Schedule "' + sched.name + '" MultiSend reverted at recipient #' + (i + 1) + '/' + transfers.length, 'error');
          return { status: 'failed', reason: revertNote, rows: rows };
        }
        // Receipt timeout → keep row 'submitted', stop here and reconcile later. Never re-send.
        ledger[key] = { status: 'submitted', txHash: rowStoreHash, rows: rows, ts: Date.now(), attempts: attempts, amount: total, asset: v.token };
        _saveLedger();
        if (engM && typeof engM.updateExecutionClaim === 'function') engM.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'submitted', txHash: rowStoreHash });
        if (isPendingRow && !rec.txHash) {
          _notify(sched, 'pending', 'Schedule "' + sched.name + '" MultiSend row submitted (awaiting Circle confirmation)', 'info');
        } else {
          _notify(sched, 'pending', 'Schedule "' + sched.name + '" MultiSend row submitted (tx ' + rec.txHash.slice(0, 10) + '...) — awaiting confirmation', 'info');
        }
        return { status: 'submitted', txHash: rowStoreHash, rows: rows };
      }

      confirmed++;
      spent = _addAmounts(spent,transfers[i].amount,v.token);
      rows[i] = { rowIndex: i, status: 'completed', to: transfers[i].to, amount: transfers[i].amount, txHash: rowTxHash };
      try { gasUsed += Number(rec.receipt.gasUsed || 0); } catch(e){}
      if (engM && typeof engM.renewExecutionClaim === 'function') engM.renewExecutionClaim(key, 'agent_schedule_executor');

      // Persist per-row progress after EVERY confirmed row (crash-safe resume).
      ledger[key] = { status: 'in_progress', ts: Date.now(), attempts: attempts, txHash: lastHash, rows: rows, amount: total, asset: v.token };
      _saveLedger();

      _emitProgress(sched, confirmed, transfers.length, 'MultiSend: ' + confirmed + ' / ' + transfers.length);
    }

    var duration = Date.now() - startTime;
    ledger[key] = { status: 'executed', ts: Date.now(), attempts: attempts, txHash: lastHash, amount: spent, asset: v.token, rows: rows };
    _saveLedger();
    var engM2 = _engine();
    if (engM2 && typeof engM2.updateExecutionClaim === 'function') engM2.updateExecutionClaim(key, 'agent_schedule_executor', { status: 'confirmed', txHash: lastHash || null });
    _advanceSchedule(sched, 'Executed by Circle AI Smart Wallet — MultiSend ' + transfers.length + '/' + transfers.length + ' recipients (' + String(spent) + ' ' + v.token + ')', 'executed', lastHash, { sender: agentAddr, recipient: transfers.length + ' recipients', token: v.token, amount: spent, gasUsed: gasUsed, rows: rows });
    _recordOutcome(sched, v.auth, spent, v.token, 'success', lastHash, duration, gasUsed, null, { sender: agentAddr, recipient: transfers.length + ' recipients', token: v.token, amount: spent, gasUsed: gasUsed, rows: rows });
    try { if (task) ExecutionQueue.updateStatus(task.id, 'completed', { txHash: lastHash, result: 'success', progress: 100 }); } catch(e){}
    _notify(sched, 'executed', 'Schedule "' + sched.name + '" MultiSend completed — ' + transfers.length + '/' + transfers.length + ' recipients processed', 'success');
    return { status: 'executed', txHash: lastHash, rows: rows };
  }

  /* Delegate swap/bridge/crosschain to the existing agent executors */
  async function _delegateExecution(sched, key, v, startTime){
    var attempts = ((ledger[key] && ledger[key].attempts) || 0) + 1;
    var fn = null;
    var args = [];
    if (sched.type === 'swap' && typeof window !== 'undefined' && typeof window._agentExecuteScheduledSwap === 'function') {
      // Scheduled swap (same-chain + cross-chain) via LI.FI, re-quoted fresh at
      // execution time and executed through the Circle AI Smart Wallet.
      fn = window._agentExecuteScheduledSwap;
      args = [sched, key];
    } else if (sched.type === 'swap' && typeof window !== 'undefined' && typeof window._agentExecuteSwap === 'function') {
      // Legacy same-chain swap (pre-LI.FI-schedule) — keep as fallback.
      fn = window._agentExecuteSwap;
      args = [v.total, v.token, sched.swapToToken || (v.token === 'USDC' ? 'EURC' : 'USDC'), key, key];
    } else if ((sched.type === 'bridge' || sched.type === 'crosschain') && typeof window !== 'undefined' && typeof window._agentExecuteBridge === 'function') {
      var destNet = sched.toNetwork || 'Base';
      var domain = CCTP_FALLBACK_DOMAINS[destNet];
      try {
        var netIds = { Ethereum: 1, Base: 8453, Arbitrum: 42161, Optimism: 10, Polygon: 137 };
        if (typeof ElligenteCCTP !== 'undefined' && ElligenteCCTP.CCTP_CONFIG && netIds[destNet] && ElligenteCCTP.CCTP_CONFIG[String(netIds[destNet])]) {
          domain = ElligenteCCTP.CCTP_CONFIG[String(netIds[destNet])].domain;
        }
      } catch(e){}
      if (domain === undefined || domain === null) {
        ledger[key] = { status: 'blocked', reason: 'Unknown bridge destination ' + destNet, ts: Date.now(), attempts: attempts };
        _saveLedger();
        _notify(sched, 'blocked', 'Cannot bridge "' + sched.name + '": unknown destination ' + destNet, 'warning');
        return { status: 'blocked' };
      }
      fn = window._agentExecuteBridge;
      var crossRecipient = null;
      if (sched.type === 'crosschain') {
        crossRecipient = (sched.recipients && sched.recipients.length && sched.recipients[0].addr) || sched.address || null;
      }
      args = [v.total, domain, destNet.replace('_', ' '), key, ARC_CHAIN_ID, crossRecipient];
      args.push(key);
    }

    if (!fn) {
      if (!ledger[key]) {
        ledger[key] = { status: 'manual_required', reason: sched.type + ' executor unavailable in this context', ts: Date.now(), attempts: attempts };
        _saveLedger();
        _notify(sched, 'manual', 'Schedule "' + sched.name + '" (' + sched.type + ') is due ÔÇö agent executor unavailable, run manually', 'warning');
      }
      return { status: 'manual_required' };
    }

    try { _authz().recordUsage(v.auth.id, v.total, 'scheduled:' + sched.type, 'delegated'); } catch(e){}
    ledger[key] = { status: 'delegating', ts: Date.now(), attempts: attempts, amount: v.total, asset: v.token };
    _saveLedger();

    var delResult = null;
    // [AUTONOMA-0] Mark this invocation as a schedule delegation so the centralized
    // execution gate recognizes the already-validated + claimed occurrence and does
    // not re-claim it (avoiding a second idempotency authority for the same tx).
    var _prevDeleg = undefined;
    try { _prevDeleg = window.__autonomaScheduledDelegation; } catch(_e) {}
    try { window.__autonomaScheduledDelegation = { schedId: sched.id, key: key, ts: Date.now() }; } catch(_e) {}
    try {
      if (sched.scope && sched.scope !== window.AgentFinance?.scope()) return {status:'interrupted'};
      if ((sched.type === 'bridge' || sched.type === 'crosschain') && v.token !== 'USDC')
        return {status:'blocked',reason:'This CCTP request is for USDC. Select a route supporting '+v.token};
      delResult = await fn.apply(null, args);
      if (sched.scope && sched.scope !== window.AgentFinance?.scope()) return {status:'reconciliation_pending'};
    } catch(delErr) {
      var delFailReason = (delErr.shortMessage || delErr.message || '').substring(0, 140);
      ledger[key] = { status: 'failed', reason: 'Delegated ' + sched.type + ' execution failed: ' + delFailReason, ts: Date.now(), attempts: attempts };
      _saveLedger();
      _recordOutcome(sched, v.auth, v.total, v.token, 'failed', null, Date.now() - startTime, 0, delFailReason, { token: v.token, amount: v.total });
      _advanceSchedule(sched, 'Delegated ' + sched.type + ' failed: ' + delFailReason, 'failed', null, { token: v.token, amount: v.total });
      _notify(sched, 'failed', 'Delegated ' + sched.type + ' failed to execute: ' + delFailReason, 'error');
      return { status: 'failed', reason: delFailReason };
    } finally {
      if (_prevDeleg !== undefined) { try { window.__autonomaScheduledDelegation = _prevDeleg; } catch(_e) {} }
      else { try { delete window.__autonomaScheduledDelegation; } catch(_e) {} }
    }

    if (!delResult || delResult.ok !== true || !delResult.txHash) {
      var failReason = (delResult && (delResult.reason || delResult.error || delResult.message)) || 'Delegated execution did not return a confirmed txHash';
      ledger[key] = { status: 'failed', reason: failReason, ts: Date.now(), attempts: attempts };
      _saveLedger();
      _recordOutcome(sched, v.auth, v.total, v.token, 'failed', delResult && delResult.txHash || null, Date.now() - startTime, 0, failReason, { token: v.token, amount: v.total });
      _advanceSchedule(sched, 'Delegated ' + sched.type + ' returned failure: ' + failReason, 'failed', delResult && delResult.txHash || null, { token: v.token, amount: v.total });
      _notify(sched, 'failed', 'Delegated ' + sched.type + ' returned failure: ' + failReason, 'error');
      return { status: 'failed', reason: failReason };
    }

    // Cross-chain: source tx is confirmed but the destination is still pending.
    // Persist the cross-chain context (so reconciliation can finalize via LI.FI
    // status) and DO NOT mark completed / advance nextRun — a cross-chain swap is
    // only complete once the destination confirms.
    if (delResult.crossChainPending === true ||
        ((sched.type === 'bridge' || sched.type === 'crosschain') && sched.intentId && !delResult.destinationConfirmed)) {
      var xcToChainId = delResult.toChainId || null;
      ledger[key] = { status: 'awaiting_crosschain', ts: Date.now(), attempts: attempts, amount: v.total, asset: v.token, txHash: delResult.txHash, toChainId: xcToChainId, fromChainId: 5042 };
      _saveLedger();
      var _engXc = _engine();
      if (_engXc) {
        try { _engXc.update(sched.id, { crossChain: { status: 'pending', mintTxHash:delResult.mintTxHash, srcTxHash: delResult.txHash, fromChainId: 5042, toChainId: xcToChainId, tool: delResult.tool || null, ts: Date.now() } }); } catch(_e){}
      }
      _notify(sched, 'pending_crosschain', 'Schedule "' + sched.name + '" — source swap confirmed; awaiting cross-chain confirmation on the destination chain', 'info');
      return { status: 'awaiting_crosschain', txHash: delResult.txHash };
    }

    var actualTxHash = (delResult && delResult.txHash) || null;
    var mintTxHash = (delResult && delResult.mintTxHash) || null;
    var txNote = actualTxHash ? ' \u00B7 tx ' + actualTxHash.slice(0, 10) + '...' : '';

    ledger[key] = { status: 'executed', ts: Date.now(), attempts: attempts, amount: v.total, asset: v.token, txHash: actualTxHash, mintTxHash: mintTxHash };
    _saveLedger();
    _advanceSchedule(sched, 'Executed by Circle AI Smart Wallet ' + sched.type + ' executor \u2014 ' + v.total + ' ' + v.token + txNote, 'executed', actualTxHash, { token: v.token, amount: v.total, mintTxHash: mintTxHash });
    _recordOutcome(sched, v.auth, v.total, v.token, 'success', actualTxHash, Date.now() - startTime, 0, null, { token: v.token, amount: v.total, mintTxHash: mintTxHash });
    _notify(sched, 'executed', 'Schedule "' + sched.name + '" \u2014 Circle AI Smart Wallet executed the ' + sched.type + ' (' + v.total + ' ' + v.token + ')' + txNote, 'success');
    return { status: 'executed', txHash: actualTxHash, mintTxHash: mintTxHash };
  }

  /* ÔöÇÔöÇ Tick loop ÔöÇÔöÇ */
  function _isEmergencyStopped(){
    try {
      if (typeof AIWallet !== 'undefined' && typeof AIWallet.isEmergencyStopped === 'function') {
        if (AIWallet.isEmergencyStopped()) return true;
      }
      if (typeof window !== 'undefined' && typeof window._isEmergencyStopped === 'function') {
        if (window._isEmergencyStopped()) return true;
      }
    } catch(e){}
    return false;
  }

  async function _tick(opts){
    _lastStatus.lastTickAt = Date.now();
    if (_ticking) return { status: 'busy' };
    if (_isEmergencyStopped()) { _lastStatus.blockedReason = 'emergency_stopped'; return { status: 'emergency_stopped' }; }
    if (!(opts && opts.force) && !isAutoEnabled()) { _lastStatus.blockedReason = 'auto_execution_disabled'; return { status: 'disabled' }; }
    var eng = _engine();
    var E = _ethers();
    var wm = _wm();
    var az = _authz();
    if (!eng || !E || !wm || !az) {
      var missing = [];
      if (!eng) missing.push('ScheduleEngine');
      if (!E) missing.push('ethers');
      if (!wm) missing.push('AgentWalletManager');
      if (!az) missing.push('AgentAuthorization');
      _lastStatus.blockedReason = 'deps_missing:' + missing.join(',');
      return { status: 'deps_missing', missing: missing };
    }
    _ticking = true;
    _lastStatus.blockedReason = null;
    var summary = { processed: 0, executed: 0, blocked: 0, failed: 0, results: [] };
    try {
      // Reconcile pending cross-chain swaps (source confirmed, destination pending)
      // BEFORE the due loop, so finality is resolved without ever re-executing.
      var pendingXc = [];
      try { pendingXc = eng.getAll().filter(function(s){ return s.crossChain && s.crossChain.status === 'pending'; }); } catch(e){}
      for (var _x = 0; _x < pendingXc.length; _x++) {
        try { await _reconcileCrossChain(pendingXc[_x]); } catch(e){}
      }
      var due = getDueSchedules();
      for (var i = 0; i < due.length; i++) {
        var fresh = eng.getById(due[i].id);
        if (!fresh || !isEligible(fresh)) continue;
        summary.processed++;
        var res = await _executeSchedule(fresh);
        summary.results.push({ id: fresh.id, name: fresh.name, status: res.status, reason: res.reason || null });
        if (res.status === 'executed' || res.status === 'delegated') summary.executed++;
        else if (res.status === 'failed' || res.status === 'failed_final') summary.failed++;
        else if (res.status !== 'replay_blocked' && res.status !== 'in_flight') summary.blocked++;
      }
    } catch(e){
      summary.error = e.message || String(e);
    } finally {
      _ticking = false;
      _lastStatus.lastSummary = summary;
    }
    return summary;
  }

  function start(){
    if (_timer) return false;
    if (_isEmergencyStopped()) return false;
    _timer = setInterval(function(){ _tick(); }, TICK_MS);
    setTimeout(function(){ _tick(); }, 1500);
    return true;
  }

  function stop(){
    if (_timer) { clearInterval(_timer); _timer = null; }
    return true;
  }

  function isRunning(){ return !!_timer; }

  function tickNow(){ return _tick({ force: true }); }

  // Comprehensive status for the Schedules UI — always shows whether the
  // automation is enabled, running, or blocked and the concrete reason, so a
  // missing dependency can never silently disable execution.
  function getStatus(){
    var eng = _engine();
    var E = _ethers();
    var wm = _wm();
    var az = _authz();
    var missing = [];
    if (!eng) missing.push('ScheduleEngine');
    if (!E) missing.push('ethers');
    if (!wm) missing.push('AgentWalletManager');
    if (!az) missing.push('AgentAuthorization');
    return {
      enabled: isAutoEnabled(),
      running: isRunning(),
      ticking: _ticking,
      emergencyStopped: _isEmergencyStopped(),
      depsMissing: missing,
      depsReady: missing.length === 0,
      walletReady: !!_agentIdentityAddr(),
      authReady: hasScheduledAuth(),
      lastTickAt: _lastStatus.lastTickAt,
      lastSummary: _lastStatus.lastSummary,
      blockedReason: _lastStatus.blockedReason,
      version: '1.1.0'
    };
  }

  function getExecutionLog(limit){
    var keys = Object.keys(ledger);
    keys.sort(function(a, b){ return (ledger[b].ts || 0) - (ledger[a].ts || 0); });
    return keys.slice(0, limit || 50).map(function(k){
      var parts = k.split('|');
      return Object.assign({ scheduleId: parts[0], runAt: parts[1] }, ledger[k]);
    });
  }

  function getNotifications(limit){ return notifications.slice(0, limit || 50); }

  _loadLedger();

  if (typeof document !== 'undefined') {
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      setTimeout(start, 5000);
    } else {
      document.addEventListener('DOMContentLoaded', function(){ setTimeout(start, 5000); });
    }
  }

  // One occurrence key for chat, Play, timer and reconciliation, even
  // after the date changes. Never free an uncertain or submitted claim.
  function scheduleProgress(row){
    const key=_execKey(row);
    let disk;
    try{disk=JSON.parse(localStorage.getItem(scopedKey(LEDGER_KEY))||'{}');}
    catch{return {status:'unavailable',reason:'Check stored payment status.'};}
    return disk[key]||ledger[key]||(_inFlight[key]?{status:'executing'}:null);
  }

  async function revisePayment(proposal,accepted,current){
    const {id,scope,version,kind,request}=proposal,eng=_engine(),executor='autonoma_schedule_review';
    const key=id+'|once';
    const run=async()=>{
      if(!current()||scope!==window.AgentFinance.scope())throw Error('Session changed.');
      const claim=await eng.claimExecution(key,executor,{scheduleId:id,occurrenceId:key});
      if(!claim?.acquired)throw Error('Check the existing execution in Schedule.');
      try{
        const read=()=>{
          eng.reload();
          const row=eng.getById(id);
          if(!row||!eng.individual(row)||row.scope!==scope||!current()||scope!==window.AgentFinance.scope()||
            (row.scheduleVersion||1)!==version||row.executionHistory?.length||row.execCount||row.immediatePayment||
            !['Active','Paused'].includes(row.status)||scheduleProgress(row)||eng.isExecutionClaimed(id+'|'+row.nextRun)||
            !window.AIWallet.scheduleIntent(row,true)||_authz().occurrencePending(key))throw Error('Schedule or execution changed. Review its current status.');
          return row;
        };
        const before=read();
        const financial=['edit','resume','now'].includes(kind);
        if(financial&&(!accepted?.authId||!accepted.budget))throw Error('Review payment terms first.');
        const verified=financial?await window.AgentScheduleManagement.preflight(proposal,before,current,accepted):null;
        const row=read(),now=Date.now();
        if(!['pause','resume','cancel','edit','now'].includes(kind)||!request||
          (kind==='pause'&&row.status!=='Active')||(kind==='resume'&&row.status!=='Paused')||
          (row.status==='Active'&&!(Date.parse(row.nextRun)>now)&&kind!=='now'))
          throw Error('Check the current schedule time and status.');
        const snapshot=s=>({address:s.address,amount:s.amount,authId:s.authId,startAt:s.calendar.startAt,nextRun:s.nextRun,
          zone:s.calendar.zone,status:s.status,name:s.name});
        const patch={scheduleVersion:version+1};
        if(kind==='now'&&row.agentExecution===false)throw Error('Agent execution is off for this payment. Check Schedule.');
        if(kind==='pause')patch.status='Paused';
        else if(kind==='cancel')Object.assign(patch,{status:'Cancelled',nextRun:null});
        else{
          if(_isEmergencyStopped()||!verified?.valid||!verified.permission?.valid||!verified.estimate)
            throw Error('Wallet or permission changed. Review again.');
          const terms=kind==='edit'?proposal.terms:row;
          const {amount,addr}=window.AgentFinance.normalize({amount:terms.amount,addr:terms.address,token:row.token,chainId:5042});
          const authId=verified.permission.auth.id,scheduled=kind!=='now';
          if(scheduled&&!(Date.parse(terms.calendar.startAt)>now))throw Error('Choose a future time.');
          const check=_authz().scheduleCheck({authId,occurrence:key,operation:'payment',network:'Arc Mainnet',
            asset:row.token,contract:_tokenInfo(row.token).address,amount,destination:addr,
            single:true,scheduled,startAt:scheduled?terms.calendar.startAt:null});
          if(!check.valid||check.auth.id!==authId)throw Error(check.reason||'Permission changed.');
          Object.assign(patch,{authId,reviewedUsdAtoms:verified.usdAtoms});
          if(kind==='edit')Object.assign(patch,{amount,total:amount,address:addr,name:terms.name,
            recipients:[{...row.recipients[0],addr,amount}],calendar:terms.calendar,nextRun:terms.calendar.startAt});
          if(kind==='resume')patch.status='Active';
          if(kind==='now')Object.assign(patch,{status:'Active',advancedAt:now,nextRun:new Date(now).toISOString(),
            immediatePayment:true,gasCeiling:accepted.budget});
        }
        const original=snapshot(row),after=snapshot({...row,...patch});
        const event={id:request,scheduleId:id,prior:version,version:version+1,kind,source:proposal.source||'Autonoma',
          at:now,before:original,after,changed:Object.keys(after).filter(k=>after[k]!==original[k]),
          validation:verified?'Wallet and permission verified':'Ownership and execution checked'};
        patch.scheduleHistory=[...(row.scheduleHistory||[]),event];
        try{eng.update(id,patch);}
        catch(e){
          eng.reload();
          if(eng.getById(id)?.scheduleHistory?.at(-1)?.id!==request)throw e;
        }
        eng.reload();
        const saved=eng.getById(id);
        if(!saved||saved.scheduleVersion!==version+1||saved.scheduleHistory?.at(-1)?.id!==request)
          throw Error('Change unconfirmed. Check Schedule before retrying.');
        if(kind!=='cancel'&&!window.AIWallet.scheduleIntent(saved,true))
          throw Error('Schedule saved. Refresh the wallet before continuing.');
        if(kind==='cancel')window.AIWallet.scheduleIntent(saved,true);
        return saved;
      }finally{eng.releaseExecutionClaim(key,executor);}
    };
    const saved=await (window.navigator?.locks?navigator.locks.request('aiw-permission:'+scope,run):run());
    if(kind==='now'&&current()&&scope===window.AgentFinance.scope())await runConfirmedPayment(id);
    return saved;
  }

  // Only an explicit review of this exact, future occurrence may change it.
  // Re-read under the same cross-tab claim as the ordinary executor.
  async function changeFutureOccurrence(ref,skip,current) {
    const eng=_engine(),owner='autonoma_schedule_review';
    const matches=s=>s && current() && s.scope===window.AgentFinance.scope() && s.scope===ref.scope &&
      s.status==='Active' && s.nextRun===ref.when && Date.parse(s.nextRun)>Date.now() &&
      s.amount===ref.amount && s.token===ref.token && s.name===ref.name;
    if(!eng || eng.individual?.(eng.getById(ref.id)) || !matches(eng.getById(ref.id)))return false;
    const key=_execKey(eng.getById(ref.id));
    if(_inFlight[key] || ledger[key])return false;
    const claim=await eng.claimExecution(key,owner,{scheduleId:ref.id,occurrenceId:key});
    if(!claim?.acquired)return false;
    try{
      eng.reload();
      const row=eng.getById(ref.id);
      if(!matches(row) || _inFlight[key] || ledger[key])return false;
      if(!skip)eng.update(ref.id,{status:'Paused'});
      else{
        const next=row.freq==='once'?null:row.calendar?window.AutonomaConversation.nextOccurrence(row.calendar,row.nextRun):_nextRunAfter(row.freq,row.nextRun);
        if(row.freq!=='once' && !(Date.parse(next)>Date.parse(ref.when)))return false;
        const nextRun=next && row.calendar?.endAt && Date.parse(next)>=Date.parse(row.calendar.endAt)?null:next;
        const record={occurrence:key,status:'cancelled',note:'Occurrence cancelled by user',ts:Date.now()};
        eng.update(ref.id,{nextRun,status:nextRun?'Active':'Cancelled',executionHistory:[record,...(row.executionHistory||[])]});
      }
      eng.reload();
      const after=eng.getById(ref.id);
      return !!after && (skip?after.executionHistory?.[0]?.occurrence===key && after.nextRun!==ref.when:after.status==='Paused');
    }finally{eng.releaseExecutionClaim(key,owner);}
  }

  // Status refresh is intentionally unable to create or dispatch a schedule.
  async function checkPaymentStatus(id){
    const row=_engine()?.getById(id);
    if((!row?.immediatePayment&&!_engine()?.individual?.(row)) || row.scope!==window.AgentFinance?.scope())return;
    const key=_execKey(row);
    _ledgerRefresh();
    const prior=ledger[key];
    if(!['submitted','execution_unknown'].includes(prior?.status) || _inFlight[key])return;
    _inFlight[key]=true;
    try{
      const check=()=>_reconcileSubmitted(row,key,prior);
      return await (_engine()?.individual?.(row)&&window.navigator?.locks?
        navigator.locks.request('aiw-permission:'+row.scope,check):check());
    }finally{delete _inFlight[key];}
  }

  async function runConfirmedPayment(id){
    const row=_engine()?.getById(id);
    if(!row?.immediatePayment || !isEligible(row) || _isEmergencyStopped())return {status:'unavailable'};
    return _executeSchedule(row);
  }

  // Document batches share the existing tick, signer and receipt verifier.
  // ScheduleEngine is the write-ahead log. A transport error is never a retry.
  async function _circleRows(record){
    const B=window.AgentDocumentBatch, F=window.AgentFinance, az=_authz(), wm=_wm();
    const id=record.id, session=window.AuthManager?.getSessionToken?.();
    if(record.scope!==F.scope())return {status:'interrupted'};
    let s=B.current(id);
    if(!isEligible(s))return {status:'not_due'};
    const t=B.stateOf(s).terms, provider=wm?.getAgentProvider();
    const scheduled=!!s.documentPayment||t.mode!=='execute',recurring=t.cal.freq!=='once';
    const check=()=>{
      const live=B.current(id);
      if(B.stateOf(live).version!==B.stateOf(s).version||live.status!=='Active'||live.nextRun!==s.nextRun||live.agentExecution===false||B.stateOf(live).cancelled||
        B.stateOf(live).seal!==B.stateOf(s).seal||JSON.stringify(B.stateOf(live).terms)!==JSON.stringify(t)||
        F.scope()!==t.scope||F.chain()!==5042||_isEmergencyStopped()||wm?.isPaused?.()||wm?.isShutdown?.()||
        !window.AuthManager?.isAuthenticated?.()||session!==window.AuthManager.getSessionToken?.()||
        Date.now()>=t.expiresAt||_agentIdentityAddr()?.toLowerCase()!==t.owner.address||
        !SecureSignerProvider.isCircleMode()||scheduled&&!isAutoEnabled())throw Error('Review account, schedule and authorization.');
    };
    const save=(i,patch,phase)=>{
      Object.assign(B.stateOf(s).items[i],patch);
      B.stateOf(s).phase=phase;
      s=B.persist(s);
    };
    async function reconcile(i,wait){
      const item=B.stateOf(s).items[i],row=t.rows[i],key=item.key;
      if(wait&&item.txHash)await _waitReceipt(provider,item.txHash);
      const state=await SecureSignerProvider.getOperationStatus(key);
      let hash=state?.txHash||item.txHash;
      if(!state?.ok||item.txHash&&hash!==item.txHash||hash&&!/^0x[a-f0-9]{64}$/i.test(hash))
        throw Error('Check Circle status before continuing.');
      const providerId=state.circleOperationId||item.providerId||null;
      s=B.current(id);
      if(B.stateOf(s).items[i]?.key!==key||!B.uncertain(B.stateOf(s).items[i]))return false;
      if(state.status==='failed'){
        az.settle(key,false);
        s.status='Failed';
        save(i,{status:'failed',providerId,txHash:hash,reason:'Transfer rejected or reverted'},'Stopped · transfer failed');
        return false;
      }
      if(state.status==='confirmed'&&hash){
        const receipt=await provider.getTransactionReceipt(hash);
        if(await _verifiedPayment({...s,immediatePayment:true,token:row.token,amount:row.amount,address:row.addr},
          provider,hash,receipt)){
          if(B.stateOf(s).items.some(x=>x.key!==key&&x.txHash===hash))throw Error('Duplicate receipt. Check Circle status.');
          if(s.documentPayment&&ScheduleEngine.getAll().some(other=>other.documentPayment&&
            (other.executionHistory.some(h=>h.txHash===hash)||other.id!==s.id&&other.documentPayment.items[0].txHash===hash)))
            throw Error('Duplicate receipt. Check Circle status.');
          az.settle(key,true);
          window.AIWallet.recordCircleRow(s,key,row,hash);
          const proof={block:receipt.blockNumber,hash,gasUsed:receipt.gasUsed?.toString()};
          s=B.current(id);
          if(B.stateOf(s).cancelled)s.status='Cancelled';
          save(i,{status:'confirmed',providerId,txHash:hash,receipt:proof,reason:null},B.stateOf(s).cancelled?'Cancelled remaining':'Processing');
          if(s.status==='Active')return true;
          return false;
        }
      }
      save(i,{providerId,txHash:hash,status:state.status==='unknown'?'unknown':'submitted'},'Waiting for verified receipt');
      return false;
    }
    try{
      await B.verify(s);
      if(!provider||Number(await provider.send('eth_chainId',[]))!==5042)throw Error('Check Arc connection.');
      for(let i=0;i<t.rows.length;i++){
        const item=B.stateOf(s).items[i],row=t.rows[i],key=item.key;
        if(item.status==='confirmed')continue;
        if(B.uncertain(item)){
          if(!await reconcile(i,false))return {status:'reconciling'};
          continue;
        }
        if(!['waiting','prepared'].includes(item.status))return {status:item.status};
        check();
        await window.AgentSync?.refresh();
        const grant=B.authorize(t.rows.slice(i),t.cal,t.grant,scheduled,s.id,t.documentScope);
        if((grant.revision||0)!==t.revision||grant.expiresAt!==t.expiresAt)throw Error('Permission changed. Review again.');
        const signer=await SecureSignerProvider.getSigner(provider);
        check();
        if(signer?.address?.toLowerCase()!==t.owner.address)throw Error('Circle signer identity mismatch.');
        const token=_tokenInfo(row.token),from=t.owner.address;
        const review=await window.AIWallet.reviewPayment({token:row.token,amount:row.amount,to:row.addr,
          authId:t.grant,startAt:t.cal.startAt,gasCeiling:t.gas[i],documentScope:t.documentScope});
        if(!review.valid||!review.estimate||review.permission?.auth?.id!==t.grant||
            review.estimate.cost>BigInt(t.gas[i])||token.address!==t.contracts[i])
          throw Error(review.checks.find(x=>!x.passed)?.reason||'Review gas, balance and permissions.');
        const transfer={to:row.addr,amount:row.amount,terms:review.estimate};
        const sim=await _simulateTransfers(provider,from,token,[transfer]);
        if(!sim.ok)throw Error('Transfer simulation failed.');
        const policy=_validatePolicy(s,grant,row.amount,row.token,sim.simulationHash,'payment',review.estimate.cost);
        if(!policy.ok)throw Error(policy.reason);
        const prep=await _prepareTransfer(provider,from,token,transfer);
        check();
        if(!wm.validatePreExecution('payment',prep.rawTx.maxFeePerGas,prep.rawTx.gasLimit,from)?.ok)
          throw Error('Pre-execution checks failed.');
        save(i,{status:'prepared'},'Preparing transfer');
        const remote=grant.remote===true;
        const opts={operation:'payment',asset:row.token,amount:row.amount,network:'Arc Mainnet',scheduled,
          ...(t.documentScope?{documentScope:t.documentScope,documentProof:t.documentProof}:{}),
          contract:token.address,destination:row.addr};
        az.reserve(t.grant,key,opts);
        try{
          check();
          save(i,{status:'submitting',preparedAt:Date.now(),fingerprint:prep.fingerprint},'Submitting');
        }catch(e){az.settle(key,false);throw e;}
        let hash;
        try{
          check();
          hash=await _signAndSend(signer,provider,prep.rawTx,{...opts,scope:t.scope,executionId:key,
            circle:prep.circle,grantId:remote?t.grant:undefined,recurring,
            checkPermission:()=>{check();return az.checkHold(t.grant,key);}});
        }catch(e){
          if(e.beforeSubmission){
            az.settle(key,false);
            s=B.current(id);s.status='Failed';
            save(i,{status:'failed',reason:'Authorization denied before submission'},'Review authorization');
            return {status:'failed'};
          }
          save(i,{status:'unknown'},'Unknown outcome · check Circle');
          return {status:'reconciling'};
        }
        save(i,{status:'submitted',txHash:/^0x[a-f0-9]{64}$/i.test(hash)?hash:null},'Waiting for verified receipt');
        if(!await reconcile(i,true))return {status:'reconciling'};
      }
      B.complete(s);
      return {status:'executed'};
    }catch(e){
      if(t.scope!==F.scope())return {status:'interrupted'};
      s=B.current(id);
      if(s.status==='Active'){
        const pending=B.stateOf(s).items.some(B.uncertain);
        const issue=/^(Review|Check|Session|Permission|Transfer|Insufficient|Circle|Gas |Balance |Pre-execution|Duplicate|Wallet |Verify |Identity |Scheduled |No active)/i.test(e.message)?
          e.message:'Check session, network and authorization.';
        if(!pending)s.status='Paused';
        B.stateOf(s).phase=pending?'Reconciliation pending':issue;
        B.persist(s);
      }
      return {status:'interrupted',reason:B.stateOf(s).phase};
    }finally{
      if(t.scope===F.scope()&&B.stateOf(s).items.some(i=>i.status==='confirmed'))
        await Promise.allSettled([window.CircleAgent.refreshCard(),window.CircleAgent.getTransactions({resolveAmounts:false})]);
    }
  }

  async function runDocumentBatch(id){
    const s=_engine()?.getById(id);
    if(!(s?.batch||s?.documentPayment)||!isEligible(s)||_isEmergencyStopped())return {status:'not_due'};
    return _executeSchedule(s);
  }

  var API = {
    runDocumentBatch,runDocumentPayment:runDocumentBatch,circleToken:_tokenInfo,
    runConfirmedPayment,checkPaymentStatus,
    revisePayment,scheduleProgress,changeFutureOccurrence,
    start: start,
    stop: stop,
    isRunning: isRunning,
    tickNow: tickNow,
    getDueSchedules: getDueSchedules,
    isEligible: isEligible,
    hasScheduledAuth: hasScheduledAuth,
    resumePayment, getExecutionLog: getExecutionLog,
    getNotifications: getNotifications,
    setAutoEnabled: setAutoEnabled,
    isAutoEnabled: isAutoEnabled,
    getStatus: getStatus,
    /* ── AUTONOMA-1 — single execution authority primitives ──
       Every Autonoma financial broadcast, nonce read and receipt wait must
       go through these (the ONLY eth_sendRawTransaction lives in `broadcast`). */
    broadcast: _signAndSend,
    waitReceipt: _waitReceipt,
    nextNonce: _nextNonce,
    SUPPORTED_TYPES: SUPPORTED_TYPES.slice(),
    ARC_CHAIN_ID: ARC_CHAIN_ID,
    version: '1.1.0'
  };

  if (typeof window !== 'undefined') window.AgentScheduleExecutor = API;
  else if (typeof globalThis !== 'undefined') globalThis.AgentScheduleExecutor = API;
  if (typeof window !== 'undefined' && window.AgentFinance && window.AgentScheduleExecutor) {
    window.AgentFinance.bind(window.AgentScheduleExecutor,function () {
      ledger={}; notifications=[];
      _loadLedger();
    });
  }
})();
