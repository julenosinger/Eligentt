/**
 * AI Smart Wallet — Independent Financial Execution Layer (v1.0.0)
 *
 * Isolated, additive module. Zero modifications to existing systems.
 *
 * Architecture:
 *   Autonoma (AI Brain) → creates intents/schedules (unchanged)
 *   AI Smart Wallet     → receives intents → permission → risk → policy →
 *                         schedule → balance → nonce → deadline → chain
 *                         validation → hands execution to the EXISTING
 *                         Agent Wallet execution layer (ScheduleEngine +
 *                         AgentScheduler). Never signs or broadcasts itself.
 *
 * Reused engines (all optional, typeof-guarded, never duplicated):
 *   AgentAuthorization (permission engine)   PolicyEngine (policy engine)
 *   RiskEngine (risk engine)                 ScheduleEngine (schedule engine)
 *   AgentWalletManager (agent wallet)        AgentAudit (audit trail)
 *   window._agentCheckSchedules (execution tick)
 *
 * Attached to window.AIWallet
 */
(function () {
  'use strict';

  const VERSION = '1.0.0';

  /* ── Own storage namespace (never touches existing keys) ─────────── */
  const K = {
    mode: 'elligentt_aiw_mode_v1',
    estop: 'elligentt_aiw_estop_v1',
    limits: 'elligentt_aiw_limits_v1',
    intents: 'elligentt_aiw_intents_v1',
    history: 'elligentt_aiw_history_v1',
    nonce: 'elligentt_aiw_nonce_v1',
    usedNonces: 'elligentt_aiw_used_nonces_v1',
    settings: 'elligentt_aiw_settings_v1',
    stopPaused: 'elligentt_aiw_stop_paused_v1',
    vault: 'elligentt_aiw_vault_v1',
    gas: 'elligentt_aiw_gas_v1',
    gaslog: 'elligentt_aiw_gaslog_v1',
    approvals: 'elligentt_aiw_approvals_v1',
    profile: 'elligentt_aiw_profile_v1',
    workflows: 'elligentt_aiw_workflows_v1',
    wfstate: 'elligentt_aiw_wfstate_v1'
  };

  const F = window.AgentFinance;
  let owner = F?.scope() || '', epoch = 0;
  const validations = new Map(), dispatches = new Set();
  const keyOf = k => k + ':v2:' + owner;
  const current = stamp => stamp === epoch && owner === (F?.scope() || '');
  function lsLoad(key, def) {
    try {
      const raw = localStorage.getItem(keyOf(key));
      return raw === null ? def : JSON.parse(raw);
    } catch (_e) { return def; }
  }
  function lsSave(key, val) {
    try {
      if (!current(epoch)) return false;
      localStorage.setItem(keyOf(key), JSON.stringify(val));
      return true;
    } catch (_e) { notify('Wallet storage unavailable', 'error'); return false; }
  }

  /* ── State ────────────────────────────────────────────────────────── */
  let monitorTimer = null;
  let mode, emergencyStop, limits, settings, intents, history, usedNonces, nonceCounter, stopPausedIds, portfolioCache, balanceDedup, vault, gasCfg, gasLog, nativeCache, topupLastNotify, approvals, activeProfile, workflows, wfState, chatLog;
  function loadOwner() {
    // v1 globals remain recoverable, not implicitly granted to the next login.
    for (const k of [K.history,K.intents,K.approvals,K.workflows,K.gaslog]) {
      try {
        if (localStorage.getItem(keyOf(k)) !== null) continue;
        const old = JSON.parse(localStorage.getItem(k) || '[]');
        const mine = Array.isArray(old) && old.filter(x => owner && x?.scope === owner);
        if (mine?.length) lsSave(k,mine);
      } catch (_) { notify('Check legacy wallet data', 'error'); }
    }
    mode = lsLoad(K.mode, 'hybrid');                 // 'personal' | 'ai' | 'hybrid'
    try { emergencyStop = lsLoad(K.estop, localStorage.getItem(K.estop) === 'true') === true; }
    catch (_) { emergencyStop = false; notify('Wallet storage unavailable', 'error'); }
    limits = Object.assign({
    perOpUsd: 250,
    dailyUsd: 1000,
    monthlyUsd: 10000,
    allowedTokens: ['USDC', 'EURC'],
    allowedOps: ['payment', 'transfer', 'recurring', 'payroll', 'multisend', 'swap', 'bridge', 'crosschain', 'treasury'],
    allowedNetworks: ['Arc_Mainnet'],
    hourStart: 0,
    hourEnd: 24
  }, lsLoad(K.limits, {}));
    settings = Object.assign({
    autoExecute: false,          // approved intents still need 1 click unless enabled
    maxRisk: 'MEDIUM',           // LOW | MEDIUM | HIGH
    deadlineMinutes: 15,
    requireAgentAuth: true,      // consult AgentAuthorization when available
    lastTab: 'mission'
  }, lsLoad(K.settings, {}));
    intents = lsLoad(K.intents, []);
    history = lsLoad(K.history, []);
    usedNonces = lsLoad(K.usedNonces, {});
    nonceCounter = lsLoad(K.nonce, 0);
    stopPausedIds = lsLoad(K.stopPaused, []);
    portfolioCache = { at: 0, rows: [] };
    balanceDedup = {}; // short-lived RPC dedup: addr:token → {promise,at}

  /* Vault allocations (internal ledger over REAL balances — never exceeds them) */
    vault = Object.assign({
    USDC: { locked: 0, automation: 0, treasury: 0 },
    EURC: { locked: 0, automation: 0, treasury: 0 },
    cirBTC: { locked: 0, automation: 0, treasury: 0 }
  }, lsLoad(K.vault, {}));

  /* Gas manager config — on Arc the gas token IS USDC (native) */
    gasCfg = Object.assign({
    minReserve: '0',          // Optional post-transfer floor, in addition to estimated gas
    customReserve: false,
    topupEnabled: false,
    topupThreshold: 0.5,    // trigger below this
    topupAmount: 5,         // USDC per top-up
    topupSource: 'personal',// personal | vault | reserve
    topupPolicy: 'manual'   // [M8 FIX] manual | notify (never automatic — always requires user action)
  }, lsLoad(K.gas, {}));
    const storedGas=lsLoad(K.gas,{});
    // Old records cannot distinguish a manually saved 1 from the old default.
    // Keep each persisted value unless the owner explicitly chooses automatic.
    gasCfg.customReserve=storedGas.customReserve ?? (storedGas.minReserve!=null);
    gasLog = lsLoad(K.gaslog, []);          // [{at, hash, cost}] — real receipts only
    nativeCache = { at: 0, bal: null };
    topupLastNotify = 0;
    approvals = lsLoad(K.approvals, []);  // pending user approvals (never auto-applied)
    activeProfile = lsLoad(K.profile, 'custom');
    workflows = lsLoad(K.workflows, []);  // workflow DEFINITIONS only — execution always approval-gated
    wfState = Object.assign({ lastBalUSDC: null, lastPortfolioUsd: null, lastAuthCount: null, fired: {} }, lsLoad(K.wfstate, {}));
    chatLog = [];                          // assistant conversation (session only)


    for (const it of intents) {
      if (!['validating','approved','dispatching'].includes(it.status)) continue;
      // A schedule already handed to the executor has its own occurrence clock.
      const scheduled = existingSchedule(it);
      if (scheduled) { it.status = 'executing'; it.schedId = scheduled.id; continue; }
      if (!Number.isSafeInteger(it.deadline) || it.deadline <= Date.now() ||
          it.deadline !== it.createdAt + (it.ttlMs || settings.deadlineMinutes * 60000)) {
        it.status = 'expired';
      } else if (it.status !== 'approved') {
        it.status = 'interrupted'; // requires re-validation on retry
      }
    }
  }
  function syncOwner(reset) {
    const next = F?.scope() || '';
    if (!reset && owner === next) return;
    if(owner!==next){
      if(owner&&$id('aiw-grant-card'))resetGrant();
      $id('aiw-grant-allocation')?.replaceChildren();
      const status=$id('aiw-grant-status');
      if(status)status.textContent='';
    }
    owner = next;
    epoch++;
    validations.clear();
    reviewedFees.clear();
    gasCache = {at:0,text:null,running:false};
    Object.assign(wiz,{step:0,asset:'USDC',amount:0,locked:0,automation:0,treasury:0,approved:false,busy:false});
    loadOwner();
    if ($id('page-aiwallet')?.classList?.contains('active')) renderAll();
  }
  loadOwner();
  const NETWORKS = {
    Arc_Mainnet: { chainId: 5042, label: 'Arc Mainnet' },
    Ethereum: { chainId: 1, label: 'Ethereum' },
    Base: { chainId: 8453, label: 'Base' },
    Arbitrum: { chainId: 42161, label: 'Arbitrum' },
    Optimism: { chainId: 10, label: 'Optimism' },
    Polygon: { chainId: 137, label: 'Polygon' }
  };
  const OP_TO_SCHED = {
    payment: 'payment', transfer: 'payment', recurring: 'payment', treasury: 'payment',
    payroll: 'multisend', multisend: 'multisend',
    swap: 'swap', bridge: 'bridge', crosschain: 'crosschain'
  };
  const OP_TO_AUTH = {
    payment: 'payment', transfer: 'payment', recurring: 'recurring', treasury: 'treasury',
    payroll: 'multisend', multisend: 'multisend',
    swap: 'swap', bridge: 'bridge', crosschain: 'crosschain'
  };
  const FALLBACK_TOKENS = {
    USDC: { address: '0x3600000000000000000000000000000000000000', decimals: 6 },
    EURC: { address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', decimals: 6 },
    cirBTC: { address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0', decimals: 8 }
  };
  function arcTokens() {
    try {
      if (typeof CHAIN_REGISTRY !== 'undefined') {
        var cid = (typeof getActiveChain === 'function' && getActiveChain() && getActiveChain().chainId) || 5042;
        var c = CHAIN_REGISTRY[cid];
        if (c && c.tokens) return c.tokens;
      }
    } catch (_e) { /* ignore */ }
    return FALLBACK_TOKENS;
  }
  const ERC20_ABI = ['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function decimals() view returns (uint8)'];

  /* ── Helpers ──────────────────────────────────────────────────────── */
  function $id(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(addr) {
    const a = String(addr || '');
    return a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : a;
  }
  /* strip HTML-relevant chars from names that flow into OTHER modules'
     renderers (e.g. Schedule page), which may not escape them */
  function plain(s) {
    return String(s == null ? '' : s).replace(/[<>&"'`]/g, '').replace(/[\u0000-\u001f]/g, '').slice(0, 80);
  }
  function usdRate(token, requireQuote=false) {
    try {
      if (typeof getTokenUSDRate === 'function') {
        const r = getTokenUSDRate(token);
        if (r>0 && isFinite(r)) return r;
      }
    } catch (_e) { /* fall through */ }
    if(requireQuote && token!=='USDC')throw Error(token+' USD price unavailable. Refresh and try again.');
    return token === 'EURC' ? 1.08 : 1;
  }
  function fmtUsd(n) {
    const v = Number(n) || 0;
    return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  function notify(msg, kind) {
    try { if (typeof toast === 'function') { toast(msg, kind || 'info'); return; } } catch (_e) { /* ignore */ }
    try { console.log('[AIWallet] ' + msg); } catch (_e) { /* ignore */ }
  }
  function saveIntents(changed) {
    const saved = lsLoad(K.intents, []);
    const byId = new Map(intents.map(it => [it.id,it]));
    for (const prev of saved) {
      const local = byId.get(prev.id);
      if (!local) intents.push(prev);
      else if (prev.id !== changed?.id && (prev.revision || 0) > (local.revision || 0)) Object.assign(local,prev);
    }
    if (changed) changed.revision = (changed.revision || 0) + 1;
    return lsSave(K.intents, intents);
  }
  function pushHistory(entry) {
    history = lsLoad(K.history,history);
    history.unshift(Object.assign({ at: Date.now(), scope:owner }, entry));
    lsSave(K.history, history);
  }
  function spentUsdSince(ms) {
    const cutoff = Date.now() - ms;
    return history.reduce(function (sum, h) {
      if (h.at >= cutoff && h.kind === 'execution' && h.status === 'executed') {
        return sum + (Number(h.amountUsd) || 0);
      }
      return sum;
    }, 0);
  }
  function agentAddr() {
    // Circle Wallet is the canonical Agent identity.
    // AgentWalletManager.getAgentAddress() is intentionally not used here.
    // Returns null (never a platform/hardcoded fallback) when no personal
    // Circle wallet has been provisioned for this user.
    return circleWalletAddr();
  }
  /**
   * Returns the authenticated user's personal Circle wallet address from the
   * last /api/agent/status response, or null when:
   *   - No CircleAgent cache exists yet (status not fetched)
   *   - The status response indicated needsProvision=true (no personal wallet)
   *   - CircleAgent is unavailable
   *
   * SECURITY: this function MUST NOT fall back to any hardcoded platform
   * address. A null return must propagate up and block financial operations.
   */
  function circleWalletAddr() {
    try {
      if (typeof CircleAgent !== 'undefined' && CircleAgent.getCachedAddress) {
        const a = CircleAgent.getCachedAddress();
        // Only return the address when it is confirmed to be the user's personal
        // wallet (isPerUser=true) — CircleAgent.getCachedAddress() returns null
        // when status.needsProvision=true, so the null propagates correctly.
        if (a) return a;
      }
    } catch (_e) { /* ignore */ }
    // Return null — never a hardcoded platform address.
    // callers must check agentAddr() !== null before any financial operation.
    return null;
  }
  function personalAddr() {
    try {
      if (window.__App && typeof window.__App.walletAddress !== 'undefined') return window.__App.walletAddress || null;
    } catch (_e) { /* ignore */ }
    try { if (typeof walletAddress !== 'undefined') return walletAddress || null; } catch (_e) { /* ignore */ }
    return null;
  }
  function arcRpc() {
    try {
      if (typeof getActiveChain === 'function' && getActiveChain() && getActiveChain().rpc) return getActiveChain().rpc;
    } catch (_e) { /* ignore */ }
    return 'https://rpc.mainnet.arc.io';
  }
  function getProvider() {
    if (typeof ethers === 'undefined') return null;
    try {
      if (typeof RPCManager !== 'undefined' && RPCManager.getHealthyRPC) {
        var r = RPCManager.getCurrentProvider();
        if (r) return r;
      }
    } catch (_e) { /* ignore */ }
    try {
      if (typeof getCachedProvider === 'function') return getCachedProvider(arcRpc());
    } catch (_e) { /* ignore */ }
    try { return new ethers.JsonRpcProvider(arcRpc()); } catch (_e) { return null; }
  }

  /* ══════════════════════════════════════════════════════════════════
     VALIDATION PIPELINE
     permission → balance → risk → policy → schedule → nonce → deadline
     → chain. Every check runs; execution aborts if ANY check fails.
     ══════════════════════════════════════════════════════════════════ */
  function usdAtoms(amount, token, requireQuote=false) {
    return F.atomic(amount,18) * F.atomic(usdRate(token,requireQuote),18);
  }
  function spentExact(ms) {
    return history.reduce((n,h) => {
      if (h.at < Date.now()-ms || h.kind !== 'execution' || h.status !== 'executed') return n;
      return n + (h.usdAtoms ? BigInt(h.usdAtoms) : F.atomic(h.amountUsd || 0,18)*10n**18n);
    },0n);
  }
  function allocation(it) {
    const v=vault[it.token] || {};
    const keys=['locked','treasury'];
    if ((!it.freq || it.freq==='once') && it.source!=='automation-center')keys.push('automation');
    return keys.reduce((s,k)=>s+F.atomic(v[k]??0,F.units[it.token]),0n);
  }

  function changeReserve(value) {
    syncOwner();
    const explicit=String(value).trim()!=='';
    const config={...gasCfg,minReserve:explicit?F.decimal(value,18,true):'0',customReserve:explicit};
    if(!lsSave(K.gas,config))throw Error('Gas setting could not be saved');
    gasCfg=config;
    nativeCache={at:0,bal:null};
    return config.minReserve;
  }

  // The UI and the executor may prefer different Arc providers. Never mix
  // blocks or carry the wallet panel's cached amounts into a payment.
  const balanceRetry='Unable to verify your wallet balance. Please try again.';
  function readFailure(e) {
    const info=e.info?.error||e.error||{};
    const msg=[e.shortMessage,e.message,info.message].join(' ');
    const status=e.status||e.response?.statusCode||e.response?.status;
    const data=e.data||info.data;
    if(e.reason||e.revert||data&&data!=='0x'||/execution reverted|revert(?:ed)?[: ]+with/i.test(info.message||''))
      return 'Balance call reverted. Check the token contract.';
    if([429,502,503,504].includes(Number(status))||[-32005,-32603].includes(info.code)||
       ['TIMEOUT','BAD_DATA','NETWORK_ERROR','SERVER_ERROR'].includes(e.code)||
       /missing revert data|invalid response|could not decode|timeout|timed out|network error|failed to fetch|fetch failed|rate limit|ECONN|disconnect|\b(429|50[234])\b/i.test(msg))
      return balanceRetry;
    return e.code==='CALL_EXCEPTION'||/revert/i.test(msg)?'Balance call reverted. Check the token contract.':'Balance read rejected. Check your provider.';
  }
  async function paymentBalance(addr,token,first=getProvider(),target=arcTokens()[token]) {
    const stamp=epoch,scope=F.scope(),session=window.AuthManager?.getSessionToken?.();
    const currentRead=()=>current(stamp)&&F.scope()===scope&&agentAddr()===addr&&addr&&
      F.chain()===5042&&window.AuthManager?.getSessionToken?.()===session;
    const expected=arcTokens()[token];
    if(!expected||!target?.address||target.address.toLowerCase()!==expected.address.toLowerCase()||
       !ethers.isAddress(target.address)||Number(target.decimals)!==F.units[token])
      throw Error('Unexpected payment token contract');
    const candidates=[first,getProvider(),window.AgentWalletManager?.getAgentProvider?.()];
    if(!candidates[0]||!candidates.some(p=>p&&p!==first)){
      try{if(typeof getCachedProvider==='function')candidates.push(getCachedProvider('/api/rpc/arc'));}catch{}
    }
    const sources=[...new Set(candidates.filter(Boolean))];
    const read=async provider=>{
      const chain=Number(provider.send?await provider.send('eth_chainId',[]):(await provider.getNetwork()).chainId);
      if(!Number.isSafeInteger(chain)||chain<1)throw Error('Invalid response');
      if(chain!==5042)throw Error('Provider network mismatch');
      if(provider.getNetwork&&Number((await provider.getNetwork()).chainId)!==5042)throw Error('Provider network mismatch');
      const blockTag=provider.getBlockNumber?await provider.getBlockNumber():'latest';
      if(blockTag!=='latest'&&(!Number.isSafeInteger(blockTag)||blockTag<1))throw Error('Invalid response');
      if(provider.getCode){
        const code=await provider.getCode(target.address,blockTag);
        if(code==='0x')throw Error('Payment token contract unavailable');
        if(!/^0x([0-9a-f]{2})+$/i.test(code))throw Error('Invalid response');
      }
      const erc20=new ethers.Contract(target.address,ERC20_ABI,provider);
      const raw=await erc20.balanceOf(addr,{blockTag});
      const native=await provider.getBalance(addr,blockTag);
      if([raw,native].some(n=>typeof n!=='bigint'||n<0n||n>=2n**256n))throw Error('Invalid response');
      // capacity() uses the lower spendable USDC view after subtracting
      // gas, the reserve and allocations. Do not add native + ERC-20.
      return {raw,native,blockTag,provider};
    };
    for(let i=0;i<3&&sources.length;i++){
      if(!currentRead())throw Error('Wallet changed');
      let timer;
      try {
        const result=await Promise.race([read(sources[i%sources.length]),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout')),4500);})]);
        if(!currentRead())throw Error('Wallet changed');
        return result;
      }catch(e){
        if(/^(Provider network mismatch|Payment token contract unavailable|Wallet changed)$/.test(e.message))throw e;
        const reason=readFailure(e);
        if(reason!==balanceRetry)throw Error(reason);
        const headers=e.response?.headers||e.headers;
        const retry=headers?.get?.('retry-after')??headers?.['retry-after']??headers?.['Retry-After'];
        const delay=Math.max(200*2**i,Number.isFinite(+retry)?+retry*1000:Date.parse(retry)-Date.now()||0);
        if(i===2||delay>4000)break;
        await new Promise(resolve=>setTimeout(resolve,delay));
      }finally{clearTimeout(timer);}
    }
    throw Error(balanceRetry);
  }

  function reviewPayment(raw) {
    syncOwner();
    return validateIntent({...raw,manualConfirmation:true,id:'review',nonce:'review',deadline:Date.now()+settings.deadlineMinutes*60000,
      op:'payment',network:'Arc_Mainnet',freq:'once',source:'autonoma',recipients:[]},true,true);
  }

  // An explicit, already dispatched one-off payment uses ScheduleEngine as
  // transport. A timer, a recurring plan or an arbitrary schedule cannot opt in.
  // ScheduleEngine owns the current terms after dispatch. A single write to
  // that row commits both the revision and the audit trail. Rebuild the
  // wallet projection after a lost acknowledgement or an interrupted write.
  function scheduleIntent(s,repair=false){
    if(!s||s.scope!==owner||owner!==F.scope()||s.agentAddress!==agentAddr()||
       s.walletAddress?.toLowerCase()!==JSON.parse(F.identity())[2]||s.network!=='Arc_Mainnet')return null;
    if(s.recipients?.length!==1||s.recipients[0].addr!==s.address||s.recipients[0].amount!==s.amount||
       !s.advancedAt&&['Active','Paused'].includes(s.status)&&s.nextRun!==s.calendar?.startAt)return null;
    const it=persisted(s.intentId);
    if(!it||it.schedId!==s.id||it.scope!==owner||it.op!=='payment'||!it.manualConfirmation||
       it.freq!=='once'||it.token!==s.token||it.network!==s.network||it.txHash||it.confirmed||
       it.status!=='executing'||!lsLoad(K.usedNonces,{})[it.nonce])return null;
    const v=s.scheduleHistory?.at(-1);
    if(v&&v.version>(it.scheduleVersion||1)){
      if(!repair||v.version>s.scheduleVersion||v.after.amount!==s.amount||v.after.address!==s.address||
         v.after.startAt!==s.calendar?.startAt||v.after.authId!==s.authId)return null;
      Object.assign(it,{amount:s.amount,to:s.address,authId:s.authId,scheduleVersion:v.version,
        startAt:s.calendar.startAt,calendar:s.calendar,reviewedUsdAtoms:s.reviewedUsdAtoms||it.reviewedUsdAtoms});
      if(s.status==='Cancelled')it.status='cancelled';
      if(s.advancedAt)Object.assign(it,{scheduledCreatedAt:it.createdAt,executionMode:'instant',startAt:null,calendar:null,
        createdAt:s.advancedAt,deadline:s.advancedAt+it.ttlMs,gasCeiling:s.gasCeiling});
      const local=findIntent(it.id);
      if(!local)return null;
      Object.assign(local,it);
      if(!saveIntents(local))return null;
      return scheduleIntent(s);
    }
    if(v&&it.scheduleVersion!==v.version||it.authId!==s.authId||it.to!==s.address||it.amount!==s.amount||
       (s.advancedAt?it.executionMode!=='instant':it.executionMode!=='scheduled'||it.startAt!==s.calendar.startAt))return null;
    return it;
  }

  function immediateIntent(s) {
    if(!s || !s.intentId || s.createdBy!=='aiwallet' || s.scope!==F.scope() ||
       s.type!=='payment'||s.freq!=='once'||s.recipients?.length!==1)return null;
    const it=persisted(s.intentId);
    if(!it || !it.manualConfirmation || it.executionMode!=='instant' || it.op!=='payment' ||
       it.authId!==s.authId || !it.authId || !it.gasCeiling || it.startAt || it.calendar || it.freq!=='once' || it.schedId!==s.id || it.scope!==s.scope ||
       it.status!=='executing'||it.token!==s.token||it.amount!==s.amount||it.network!==s.network ||
       it.to!==s.address || it.to!==s.recipients[0].addr || it.amount!==s.recipients[0].amount ||
       s.agentAddress!==agentAddr() || !lsLoad(K.usedNonces,{})[it.nonce])return null;
    return it;
  }

  // The signer reads these terms once the existing, explicit payment has a hold.
  // Never persist a quote as a permission, or reuse it after a reload.
  const reviewedFees=new Map();
  function paymentFee(key){
    const quote=reviewedFees.get(key);
    if(!quote)return null;
    if(!quote.current())throw Error('Wallet, permission or fee changed');
    return quote.terms;
  }

  async function recheckPayment(s, estimateOnly=false) {
    syncOwner();
    const stamp=epoch,session=window.AuthManager?.getSessionToken?.();
    let it=immediateIntent(s);
    if(!it || expired(it))throw Error('Authorization expired or payment changed');
    const matches=()=>{
      const live=immediateIntent(s);
      return current(stamp)&&session===window.AuthManager?.getSessionToken?.()&&
        live&&live.revision===it.revision&&live.nonce===it.nonce&&live.gasCeiling===it.gasCeiling&&
        !expired(live)&&!emergencyStop;
    };
    // No hold or submission exists yet. Each further increase requires a click.
    while(matches()){
      const r=await reviewPayment(it);
      if(!matches())break;
      const q=r.estimate;
      if(r.valid&&q&&r.permission?.auth?.id===it.authId){
        if(estimateOnly)return r;
        // This call also charges the daily operations counter. Do it once,
        // with the final fitted quote, after simulation and before reservation.
        const policy=window.AgentWalletManager?.validatePreExecution('payment',
          window.ethers.toBeHex(q.price),window.ethers.toBeHex(q.limit),s.agentAddress);
        if(!policy?.ok||q.cost>BigInt(it.gasCeiling))throw Error(policy?.reason||'Network fee exceeds policy');
        reviewedFees.set(s.id+'|once',{current:matches,terms:Object.freeze({
          ceiling:String(it.gasCeiling),gasLimit:String(q.limit),maxFeeWei:String(q.price),tipWei:String(q.tip)
        })});
        return r;
      }
      if(r.balanceRetry)throw Error(balanceRetry);
      const retry=!q&&r.checks.some(c=>!c.passed&&/gas estimation unavailable|balance unavailable/i.test(c.reason));
      if(!r.permission?.valid||(!retry&&(!q?.overBudget||r.checks.some(c=>!c.passed&&c.name!=='Gas estimate'))))
        throw Error(r.checks.find(x=>!x.passed)?.reason||'Wallet or permission changed');
      const budget=retry?null:String(q.cost);
      if(!await window.AgentPayment?.requestFee?.({...it},budget,matches))throw Error('Payment cancelled before submission');
      if(!matches())break;
      if(budget){
        const local=findIntent(it.id);
        if(!local||local.revision!==it.revision)break;
        local.gasCeiling=budget;
        if(!saveIntents(local)){
          Object.assign(local,it);
          throw Error('Could not save the reviewed fee');
        }
        it=persisted(it.id);
        if(!it||it.gasCeiling!==budget)break;
      }
    }
    throw Error('Wallet or permission changed');
  }


  async function validateIntent(it, force = false, preview = false) {
    const stamp = epoch;
    var totalStages = 13;
    var stage = 0;
    function nextStage(name, detail) {
      stage++;
      if (!preview && typeof ExecutionWatchdog !== 'undefined' && ExecutionWatchdog.trackStage) {
        ExecutionWatchdog.trackStage(it, stage, totalStages, name, detail);
      }
    }
    function doneStage(name, passed, reason) {
      if (!preview && typeof ExecutionWatchdog !== 'undefined' && ExecutionWatchdog.markStageComplete) {
        ExecutionWatchdog.markStageComplete(it, name, passed, reason);
      }
    }
    if (!preview && typeof ExecutionWatchdog !== 'undefined' && ExecutionWatchdog.initIntentWatchdog) {
      ExecutionWatchdog.initIntentWatchdog(it);
    }
    var checks = [];
    function add(name, passed, reason) { checks.push({ name: name, passed: !!passed, reason: reason || '' }); }

    /* 0. Emergency stop */
    nextStage('Emergency Stop', 'Checking emergency stop status');
    add('Emergency Stop', !emergencyStop, emergencyStop ? 'Emergency Stop is active — all AI Smart Wallet operations disabled' : 'Inactive');
    doneStage('Emergency Stop', true, '');

    /* 1. Wallet mode */
    nextStage('Wallet Mode', 'Checking wallet execution mode');
    var modeOk = mode === 'ai' || mode === 'hybrid';
    add('Wallet Mode', modeOk, modeOk ? 'Mode "' + mode + '" allows autonomous execution' : 'Personal mode — autonomous execution disabled');
    doneStage('Wallet Mode', modeOk, '');

    /* 2. Chain validation */
    nextStage('Chain', 'Validating target network');
    var net = NETWORKS[it.network];
    var chainAllowed = !!net && limits.allowedNetworks.indexOf(it.network) !== -1;
    add('Chain', chainAllowed, chainAllowed ? net.label + ' (' + net.chainId + ') allowed' : 'Network "' + it.network + '" not in allowed list');
    var execOnArc = it.network === 'Arc_Mainnet';
    add('Execution Chain', execOnArc || OP_TO_SCHED[it.op] === 'bridge' || OP_TO_SCHED[it.op] === 'crosschain',
      execOnArc ? 'Agent executes on Arc' : 'Cross-chain ops route via existing bridge executor');
    doneStage('Chain', chainAllowed, '');

    /* 3. Token allowlist */
    nextStage('Token', 'Checking token allowlist');
    var tokenOk = limits.allowedTokens.indexOf(it.token) !== -1;
    add('Token', tokenOk, tokenOk ? it.token + ' allowed' : 'Token ' + it.token + ' not allowed');
    doneStage('Token', tokenOk, '');

    /* 4. Operation allowlist */
    nextStage('Operation', 'Checking operation allowlist');
    var opOk = limits.allowedOps.indexOf(it.op) !== -1;
    add('Operation', opOk, opOk ? it.op + ' allowed' : 'Operation "' + it.op + '" not allowed');
    doneStage('Operation', opOk, '');

    /* 5. Time restrictions */
    nextStage('Time Window', 'Checking execution hours');
    var hour = new Date().getHours();
    var timeOk = limits.hourStart <= hour && hour < (limits.hourEnd === 0 ? 24 : limits.hourEnd);
    add('Time Window', timeOk, timeOk ? 'Within allowed hours (' + limits.hourStart + 'h–' + limits.hourEnd + 'h)' : 'Outside allowed execution hours');
    doneStage('Time Window', timeOk, '');

    /* 6. Spending limits (per-op / daily / monthly) */
    nextStage('Spending Limits', 'Checking per-op, daily, and monthly limits');
    const digits = F.units[it.token];
    const single=it.manualConfirmation===true && it.op==='payment' && (!it.startAt||it.calendar?.freq==='once') && it.freq==='once' && !it.documentScope;
    let amount, price;
    try {
      amount = F.atomic(F.decimal(it.amount, digits),digits);
      price = usdAtoms(it.amount,it.token,single);
      if (it.recipients?.length) {
        const rows = it.recipients.map(r=>F.normalize({...r,token:r.token || it.token}));
        if (rows.some(r=>r.token !== it.token) || F.atomic(F.totals(rows)[it.token],digits) !== amount) throw Error('Recipient totals differ');
      } else if (OP_TO_SCHED[it.op] === 'payment') F.normalize(it);
    } catch (e) { add('Amount / recipient',false,e.message); return {valid:false,checks}; }
    const limit = v => F.atomic(v,18) * 10n**18n;
    const amountUsd = Number(F.format(price,36));
    const withinOp = price <= limit(limits.perOpUsd);
    add('Per-Op Limit', withinOp, fmtUsd(amountUsd) + ' vs max ' + fmtUsd(limits.perOpUsd));
    const dayOk = spentExact(86400000) + price <= limit(limits.dailyUsd);
    add('Daily Limit', dayOk, 'Daily limit ' + fmtUsd(limits.dailyUsd));
    add('Monthly Limit', spentExact(2592000000) + price <= limit(limits.monthlyUsd), 'Monthly limit ' + fmtUsd(limits.monthlyUsd));
    doneStage('Spending Limits', dayOk, '');

    /* 7. Permission engine */
    nextStage('Permission Engine', 'Checking agent authorization');
    if ((settings.requireAgentAuth || it.manualConfirmation) && typeof AgentAuthorization !== 'undefined') {
      try {
        var authOp = OP_TO_AUTH[it.op] || 'payment';
        var hasOp = AgentAuthorization.hasOperationAuth(authOp);
        if (!hasOp && !it.manualConfirmation) {
          add('Permission Engine', false, 'No active authorization for "' + authOp + '" — grant it in AI Permissions');
          doneStage('Permission Engine', false, 'No authorization');
        } else {
          var av = (preview && AgentAuthorization.preview ? AgentAuthorization.preview : AgentAuthorization.validateExecution)({
            operation: authOp, amount: it.amount, asset: it.token,
            network: (net && net.label) || 'Arc Mainnet', contract: (preview && it.manualConfirmation && it.reviewedTarget) || arcTokens()[it.token]?.address || '', destination: it.to || '',
            recipients:it.recipients,single,startAt:it.startAt,authId:it.authId,destinationChainId:it.destinationChainId,documentScope:preview&&it.documentScope,scheduled:!!it.startAt || (it.freq && it.freq!=='once')
          });
          add('Permission Engine', !!(av && av.valid), (av && av.reason) || (av && av.valid ? 'Authorized' : 'Denied by authorization scope'));
          doneStage('Permission Engine', !!(av && av.valid), av && av.reason ? av.reason : '');
        }
      } catch (e) { add('Permission Engine', false, 'Permission check error: ' + (e.message || e)); doneStage('Permission Engine', false, e.message); }
    } else {
      add('Permission Engine', !it.manualConfirmation, it.manualConfirmation ? 'Payment permission required' : settings.requireAgentAuth ? 'AgentAuthorization unavailable — overlay limits enforced' : 'Agent auth consultation disabled (overlay limits still enforced)');
      doneStage('Permission Engine', true, '');
    }

    /* 8. Risk engine */
    nextStage('Risk Engine', 'Analyzing risk profile');
    if (typeof RiskEngine !== 'undefined') {
      try {
        var risk = RiskEngine.analyze({
          operation: OP_TO_AUTH[it.op] || it.op, amount: it.amount, asset: it.token,
          contract: '', destination: it.to || '', network: (net && net.label) || 'Arc Mainnet', purpose: it.name || ''
        });
        var order = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
        var ok = order[risk.level] <= order[settings.maxRisk];
        it.riskLevel = risk.level;
        add('Risk Engine', ok, 'Risk ' + risk.level + (ok ? ' within max ' : ' exceeds max ') + settings.maxRisk);
        doneStage('Risk Engine', ok, '');
      } catch (e) { add('Risk Engine', false, 'Risk analysis error: ' + (e.message || e)); doneStage('Risk Engine', false, e.message); }
    } else {
      var heurOk = withinOp;
      add('Risk Engine', heurOk, 'RiskEngine unavailable — heuristic amount check');
      doneStage('Risk Engine', heurOk, '');
    }

    /* 9. Policy engine */
    nextStage('Policy Engine', 'Running policy checks');
    if (typeof PolicyEngine !== 'undefined') {
      try {
        var pv = PolicyEngine.quickCheck(OP_TO_AUTH[it.op] || it.op, it.amount, it.token, (net && net.label) || 'Arc Mainnet', preview && it.documentScope, it.authId, preview && it.destinationChainId);
        var failed = (pv && pv.failedRules) ? pv.failedRules.map(function (r) { return r.rule+' · '+r.reason; }).join(', ') : '';
        add('Policy Engine', !!(pv && pv.valid), pv && pv.valid ? 'All policy rules passed' : 'Failed: ' + failed);
        doneStage('Policy Engine', !!(pv && pv.valid), '');
      } catch (e) { add('Policy Engine', false, 'Policy check error: ' + (e.message || e)); doneStage('Policy Engine', false, e.message); }
    } else {
      add('Policy Engine', true, 'PolicyEngine unavailable — overlay limits enforced');
      doneStage('Policy Engine', true, '');
    }

    /* 10. Schedule / executor readiness */
    nextStage('Schedule Engine', 'Checking agent executor readiness');
    var agentReady = false, agentReason = 'Circle AI Smart Wallet not configured';
    try {
      var _cAddr = agentAddr(); // circleWalletAddr()
      if (_cAddr) { agentReady = true; agentReason = 'Circle Agent ' + short(_cAddr) + ' ready'; }
    } catch (e) { agentReason = 'Agent check error: ' + (e.message || e); }
    add('Schedule Engine', agentReady && typeof ScheduleEngine !== 'undefined', agentReady ? (typeof ScheduleEngine !== 'undefined' ? agentReason : 'ScheduleEngine unavailable') : agentReason);
    doneStage('Schedule Engine', agentReady, '');

    /* 11. Balance & Gas (RPC calls — wrapped with timeout) */
    nextStage('Balance & Gas', 'Reading on-chain balances via RPC');
    var onchainBal = null;
    var needBal = false;
    if (OP_TO_SCHED[it.op] === 'payment' || OP_TO_SCHED[it.op] === 'multisend' || OP_TO_SCHED[it.op] === 'swap') {
      needBal = true;
    }
    const addr = agentAddr();
    let raw,gas,rpc;
    if(single){
      try{
        ({raw,native:gas,provider:rpc}=await paymentBalance(addr,it.token));
      }catch(e){
        add('Balance',false,e.message);
        return {valid:false,checks,permission:av||null,balanceRetry:e.message===balanceRetry};
      }
    }else [raw,gas]=await Promise.all([needBal ? readAtoms(addr,it.token,force) : null,readAtoms(addr,'native',force)]);
    if (!current(stamp) || addr !== agentAddr()) {
      add('Wallet',false,'Identity changed'); return {valid:false,checks};
    }
    let estimate=null;
    const direct=OP_TO_SCHED[it.op]==='payment' && !it.recipients?.length;
    if (direct && raw!==null && (raw>=amount||single) && gas!==null) {
      try {
        estimate=await F.estimateTransfer(rpc||getProvider(),addr,arcTokens()[it.token].address,it.to,amount);
        if(single&&it.authId&&it.gasCeiling!=null)estimate=F.fitTransfer(estimate,it.gasCeiling);
        add('Gas estimate',it.gasCeiling==null || estimate.cost<=BigInt(it.gasCeiling),
          it.gasCeiling!=null && estimate.cost>BigInt(it.gasCeiling) ? 'Gas increased. Review the new estimate.' : F.format(estimate.cost,18)+' USDC');
      } catch(e) {
        add('Gas estimate',false,e.message);
      }
    }
    if (!current(stamp) || addr!==agentAddr())return {valid:false,checks:[{name:'Wallet',passed:false,reason:'Wallet changed'}]};
    const reserve=F.atomic(gasCfg.minReserve,18);
    const budget=estimate?.cost || 0n;
    let funds=null;
    if (needBal) {
      const allocated=allocation(it);
      const enough=raw!==null && raw>=amount;
      add('Balance',enough,raw===null?'Balance unavailable. Refresh the network.':
        (enough?'':'Insufficient balance. ')+F.format(raw,digits)+' '+it.token);
      if(raw!==null && gas!==null)
        funds=F.capacity({token:it.token,raw,native:gas,allocation:allocated,gas:budget,reserve});
      const ok=funds && funds.available>=amount;
      add('Vault Allocation',ok, !funds?'Balance unavailable':ok?'Available after allocations':
        gas<reserve?'Gas reserve exceeds available balance. Review the reserve.':
        gas<reserve+budget?'Insufficient native USDC for gas and reserve.':
        'Insufficient available balance after allocations and gas. Available '+F.format(funds.available,digits)+' '+it.token);
    } else {
      add('Balance',true,'Checked by bridge executor at execution time');
      add('Vault Allocation',true,'Checked with bridge balance');
    }
    add('Gas Reserve',gas!==null && gas>=reserve+budget,gas===null?'Native balance unavailable':
      gas<reserve?'Gas reserve exceeds available balance.':gas<reserve+budget?'Insufficient native USDC for gas.':
      F.format(gas,18)+' USDC · reserve '+F.format(reserve,18)+' · gas budget '+F.format(budget,18));

    doneStage('Balance & Gas', (!needBal || raw !== null) && gas !== null, '');

    /* 12. Nonce validation */
    nextStage('Nonce', 'Checking replay protection');
    var nonceFree = !usedNonces[String(it.nonce)];
    add('Nonce', (Number.isSafeInteger(it.nonce) || (typeof it.nonce === 'string' && !!it.nonce)) && nonceFree, nonceFree ? 'Nonce #' + it.nonce + ' unused' : 'Nonce already consumed (replay blocked)');
    doneStage('Nonce', nonceFree, '');

    /* 13. Deadline validation */
    nextStage('Deadline', 'Checking intent expiration');
    var deadlineOk = Number(it.deadline) > Date.now();
    add('Deadline', deadlineOk, deadlineOk ? 'Valid until ' + new Date(it.deadline).toLocaleTimeString() : 'Intent expired');
    doneStage('Deadline', deadlineOk, '');

    return {valid:checks.every(c=>c.passed), checks, funds, estimate, permission:av || null, ...(single?{usdAtoms:String(price)}:{})};
  }

  const providers = new WeakMap();
  let providerIndex = 0;
  function balanceKey(provider,addr,token) {
    if (!providers.has(provider)) providers.set(provider,++providerIndex);
    return [owner,F.chain(),providers.get(provider),addr.toLowerCase(),token,arcTokens()[token]?.address].join('|');
  }
  async function readAtoms(addr,token,force) {
    const provider = getProvider(), stamp = epoch, net = F.chain();
    if (!addr || !provider || !current(stamp)) return null;
    const native = token === 'native', meta = arcTokens()[token];
    if (!native && (!meta?.address || Number(meta.decimals) !== F.units[token])) return null;
    const key = balanceKey(provider,addr,token);
    let entry = balanceDedup[key];
    if (entry?.pending && (!force || entry.force)) return entry.pending;
    if (!force && entry?.raw !== undefined && Date.now()-entry.at < 15000) return entry.raw;
    entry = balanceDedup[key] = {force};
    const fetch = async () => {
      const actual = Number(provider.send ? await provider.send('eth_chainId',[]) : (await provider.getNetwork()).chainId);
      if (actual !== net || actual !== 5042) return null;
      const raw = native ? await provider.getBalance(addr) : await new ethers.Contract(meta.address,ERC20_ABI,provider).balanceOf(addr);
      if (typeof raw !== 'bigint' || raw < 0n || !current(stamp) || key !== balanceKey(provider,addr,token)) return null;
      return raw;
    };
    let timer;
    const timeout = new Promise(resolve=>{timer = setTimeout(()=>resolve(null),8000);});
    entry.pending = Promise.race([fetch(),timeout]).catch(()=>null).then(raw=>{
      clearTimeout(timer);
      if (!current(stamp) || balanceDedup[key] !== entry) return null;
      delete entry.pending;
      if (raw === null) {
        delete balanceDedup[key];
        if (native) nativeCache = {at:0,bal:null};
        return null;
      }
      entry.raw = raw; entry.at = Date.now();
      entry.val = Number(F.format(raw,native ? 18 : meta.decimals));
      if (native) nativeCache = {at:entry.at,bal:entry.val,key};
      return raw;
    });
    return entry.pending;
  }
  async function tokenBalance(addr,token) {
    const raw = await readAtoms(addr,token,false);
    return raw === null ? null : Number(F.format(raw,F.units[token]));
  }
  async function nativeBalance(addr,force) {
    const raw = await readAtoms(addr,'native',force);
    return raw === null ? null : Number(F.format(raw,18));
  }

  function logGas(hash, cost) {
    if (!hash || !isFinite(cost) || cost <= 0) return;
    if (gasLog.some(function (g) { return g.hash === hash; })) return;
    gasLog.unshift({ at: Date.now(), hash: hash, cost: cost });
    gasLog = gasLog.slice(0, 300);
    lsSave(K.gaslog, gasLog);
  }

  async function recordReceiptGas(hash) {
    try {
      const provider = getProvider();
      if (!provider || !hash) return;
      const rc = await provider.getTransactionReceipt(hash);
      if (rc && rc.gasUsed) {
        const price = rc.gasPrice || rc.effectiveGasPrice || 0n;
        logGas(hash, Number(ethers.formatUnits(rc.gasUsed * price, 18)));
      }
    } catch (_e) { /* ignore */ }
  }

  function gasSums() {
    const now = Date.now();
    const sum = function (ms) {
      return gasLog.reduce(function (s, g) { return g.at >= now - ms ? s + g.cost : s; }, 0);
    };
    return { today: sum(86400000), week: sum(604800000), month: sum(2592000000) };
  }

  function avgGasPerTx() {
    if (!gasLog.length) return null;
    const take = gasLog.slice(0, 20);
    return take.reduce(function (s, g) { return s + g.cost; }, 0) / take.length;
  }

  async function gasStatus(force) {
    const raw = await readAtoms(agentAddr(),'native',force);
    const bal = raw === null ? null : Number(F.format(raw,18));
    const reserve = F.atomic(gasCfg.minReserve,18);
    let status = 'unknown';
    if (bal !== null) {
      if (raw===0n || raw * 2n < reserve) status = 'critical';
      else if (raw < reserve) status = 'warning';
      else status = 'healthy';
    }
    const avg = avgGasPerTx();
    const sums = gasSums();
    const daily7 = gasLog.length ? Math.max(sums.week / 7, 0.000001) : null;
    return {
      bal: bal,
      status: status,
      avgPerTx: avg,
      capacity: (bal !== null && avg && avg > 0) ? Math.floor(Math.max(0, bal - gasCfg.minReserve) / avg) : null,
      runtimeDays: (bal !== null && daily7) ? Math.floor(bal / daily7) : null,
      sums: sums
    };
  }

  /* ══════════════════════════════════════════════════════════════════
     AI WALLET VAULT — internal allocation ledger over real balances.
     operational = real − locked − automation − treasury (derived, ≥0).
     AI may spend ONLY operational + automation. Locked & gas reserve
     are untouchable.
     ══════════════════════════════════════════════════════════════════ */
  /** [A5 FIX] Get REAL on-chain balance — prefer fresh RPC over portfolio cache */
  function agentRealBal(token) {
    // Try fresh on-chain via balanceDedup cache first
    var addr = agentAddr();
    const provider = getProvider();
    const dedup = addr && provider && balanceDedup[balanceKey(provider,addr,token)];
    if (dedup?.raw !== undefined && Date.now() - dedup.at < 15000) return dedup.raw;
    if (!addr || portfolioCache.provider !== provider || portfolioCache.scope !== owner || Date.now()-portfolioCache.at > 30000) return null;
    // Fallback to portfolio cache
    var row = portfolioCache.rows.find(function (r) { return r.tag === 'agent'; });
    if (!row) return null;
    var t = row.tokens.find(function (x) { return x.sym === token; });
    return t ? F.atomic(t.exact,F.units[token]) : null;
  }

  function vaultView(token) {
    const v = vault[token] || { locked: 0, automation: 0, treasury: 0 };
    const real = agentRealBal(token);
    const digits = F.units[token];
    const buckets = ['locked','automation','treasury'].reduce((sum,k)=>sum+F.atomic(v[k] || 0,digits),0n);

    return {
      real: real === null ? null : Number(F.format(real,digits)),
      locked: Number(v.locked || 0),
      automation: Number(v.automation || 0),
      treasury: Number(v.treasury || 0),
      operational: real === null ? null : Number(F.format(real < buckets ? 0n : real-buckets,digits)),
      overAllocated: real !== null && buckets > real
    };
  }

  async function setVaultAlloc() {
    if (emergencyStop) { notify('Emergency Stop active — vault allocations are frozen', 'error'); return; }
    const token = ($id('aiw-vault-token') || {}).value || 'USDC';
    const digits = F.units[token];
    const num = id=>{
      try { return F.decimal($id(id)?.value || '0',digits,true); }
      catch(e) {notify(e.message,'error');return null;}
    };
    const locked = num('aiw-vault-locked');
    const automation = num('aiw-vault-automation');
    const treasury = num('aiw-vault-treasury');
    if ([locked,automation,treasury].includes(null)) return;
    const raw = await readAtoms(agentAddr(),token,true);
    const real = raw === null ? null : Number(F.format(raw,digits));
    if (real === null) { notify('Cannot verify on-chain balance (RPC) — allocation aborted', 'error'); return; }
    if (F.atomic(locked,digits)+F.atomic(automation,digits)+F.atomic(treasury,digits)>raw) {
      notify('Allocation exceeds real balance (' + real.toFixed(2) + ' ' + token + ') — reduce amounts', 'error');
      return;
    }
    vault[token] = { locked: locked, automation: automation, treasury: treasury };
    lsSave(K.vault, vault);
    pushHistory({ kind: 'vault', status: 'allocated', reason: token + ' locked ' + locked + ' · automation ' + automation + ' · treasury ' + treasury });
    notify('Vault allocation saved for ' + token, 'success');
    renderVaultPanel(); renderPortfolioIntelligence(); renderHistory();
  }

  /* ══════════════════════════════════════════════════════════════════
     AUTO TOP-UP — never moves funds without explicit authorization.
     personal source requires the user's signature (manual approval).
     ══════════════════════════════════════════════════════════════════ */
  function saveGasCfg() {
    const num = (id,def) => {
      try {return F.decimal($id(id)?.value,18,true);}
      catch(e) {notify(e.message,'error'); return def;}
    };
    const reserveField=$id('aiw-gas-minreserve');
    if (reserveField) {
      if (reserveField.validity?.badInput) return notify('Invalid gas reserve','error');
      try {changeReserve(reserveField.value);} catch(e){return notify(e.message,'error');}
    }
    gasCfg.topupThreshold = num('aiw-topup-threshold', gasCfg.topupThreshold);
    gasCfg.topupAmount = num('aiw-topup-amount', gasCfg.topupAmount);
    gasCfg.topupSource = ($id('aiw-topup-source') || {}).value || gasCfg.topupSource;
    gasCfg.topupPolicy = ($id('aiw-topup-policy') || {}).value || gasCfg.topupPolicy;
    lsSave(K.gas, gasCfg);
    pushHistory({ kind: 'settings', status: 'gas_config_updated' });
    notify('Gas / Auto Top-Up configuration saved', 'success');
    renderVaultPanel(); renderHistory();
  }

  function toggleTopup() {
    gasCfg.topupEnabled = !gasCfg.topupEnabled;
    lsSave(K.gas, gasCfg);
    pushHistory({ kind: 'settings', status: gasCfg.topupEnabled ? 'topup_enabled' : 'topup_disabled' });
    renderVaultPanel();
  }

  async function checkAutoTopup() {
    if (!gasCfg.topupEnabled || emergencyStop) return;
    const bal = await nativeBalance(agentAddr(), true);
    if (bal === null || bal >= gasCfg.topupThreshold) return;
    if (Date.now() - topupLastNotify < 3600000) return;
    topupLastNotify = Date.now();
    pushHistory({ kind: 'gas', status: 'topup_needed', reason: 'gas ' + bal.toFixed(4) + ' < threshold ' + gasCfg.topupThreshold });
    notify('Gas low (' + bal.toFixed(4) + ' USDC). Auto Top-Up requires your approval — open AI Smart Wallet → Vault & Gas → Top Up Now', 'error');
    renderVaultPanel(); renderHistory();
  }

  async function topupNow() {
    if (emergencyStop) { notify('Emergency Stop active — Auto Top-Up frozen', 'error'); return; }
    if (gasCfg.topupSource === 'personal') {
      await depositToAgent('USDC', gasCfg.topupAmount);
      renderVaultPanel();
    } else if (gasCfg.topupSource === 'vault') {
      notify('Treasury Vault withdrawals stay in the existing Treasury page flow — withdraw there, then deposit here', 'info');
    } else {
      const vv = vaultView('USDC');
      notify('On Arc, USDC is the gas token — your Operational Balance (' + (vv.operational === null ? '—' : vv.operational.toFixed(2)) + ' USDC) already backs gas. Keep it above the ' + gasCfg.minReserve + ' USDC reserve.', 'info');
    }
  }


  /* ══════════════════════════════════════════════════════════════════
     INTENT LIFECYCLE
     [C3 FIX] Nonce with timestamp + random for replay protection
     ══════════════════════════════════════════════════════════════════ */
  function existingSchedule(it) {
    if (typeof ScheduleEngine === 'undefined') return null;
    const id = it.schedId || 'SCH-' + it.id;
    return ScheduleEngine.getById?.(id) || ScheduleEngine.getAll?.().find(s=>s.id === id);
  }
  function findIntent(id) { return intents.find(x=>x.id === id); }
  function persisted(id) { return lsLoad(K.intents,[]).find(x=>x.id === id); }
  function expired(it) {
    return !Number.isSafeInteger(it.deadline) || it.ttlMs <= 0 ||
      it.deadline !== it.createdAt + it.ttlMs || Date.now() >= it.deadline;
  }
  function active(it,stamp) {
    if (!current(stamp) || it !== findIntent(it.id) || !['validating','dispatching'].includes(it.status)) return false;
    const saved = persisted(it.id);
    if (!saved || saved.revision !== it.revision || saved.status !== it.status) {
      if (saved) Object.assign(it,saved);
      return false;
    }
    if (expired(it) || emergencyStop || lsLoad(K.estop,false)) {
      it.status = expired(it) ? 'expired' : 'interrupted';
      saveIntents(it); renderExecutions();
      return false;
    }
    return true;
  }
  function submitIntent(raw) {
    syncOwner();
    const stamp = epoch, created = Date.now(), ttlMs = settings.deadlineMinutes * 60000;
    const sym = F.token(raw.token);
    let exact;
    try { exact = F.decimal(raw.amount,F.units[sym]); }
    catch (e) { notify(e.message,'error'); return null; }
    const callId = raw.idempotencyKey || raw.toolCallId;
    const descriptor = JSON.stringify([raw.op || 'payment',exact,sym,raw.to,raw.recipients,raw.network,raw.toNetwork,raw.swapToToken,raw.freq,raw.startAt,...(raw.calendar?[raw.calendar]:[])]);
    if (callId) {
      const previous = lsLoad(K.intents,[]).find(it=>it.callId === callId);
      if (previous) {
        if (previous.descriptor !== descriptor) { notify('Conflicting request ID','error'); return null; }
        if (!findIntent(previous.id)) intents.unshift(previous);
        // A definitive local refusal has no schedule, receipt or broadcast.
        // Re-review only the same payload and nonce under explicit new consent.
        if(previous.status==='rejected' && !previous.schedId && raw.manualConfirmation===true &&
           previous.manualConfirmation && !expired(previous) && !existingSchedule(previous) &&
           !lsLoad(K.usedNonces,{})[previous.nonce]){
          const it=findIntent(previous.id);
          if(it.revision===previous.revision && it.status==='rejected'){
            it.authId=raw.authId;it.gasCeiling=raw.gasCeiling;
            if(!saveIntents(it))return null;
          }
        }
        return previous.id;
      }
    }
    if (emergencyStop) { notify('Emergency Stop active — intent rejected', 'error'); return null; }
    // Independent nonce, request identity and absolute deadline.
    nonceCounter += 1; lsSave(K.nonce, nonceCounter);
    const nonce = crypto.randomUUID();
    const uuid = callId && window.ethers?.id ? window.ethers.id(JSON.stringify([owner,callId])).slice(2) : crypto.randomUUID();
    var instDetect = String(raw.name || '').toLowerCase() + ' ' + String(raw.source || '');
    var isInstant = /execute now|pay now|immediat|instant|multisend now|crosschain now|batch payment now|payroll now|send now/i.test(instDetect);
    var batchOps = ['multisend', 'payroll', 'batchPayment', 'crosschainBatch'];
    var execMode = raw.executionMode || (isInstant ? 'instant' : 'scheduled');
    if (batchOps.indexOf(String(raw.op || 'payment')) !== -1 && raw.freq === 'once' && !raw.executionMode) {
      execMode = isInstant ? 'instant' : 'scheduled';
    }
    var it = {
      id: 'AIW-' + uuid, scope:owner, callId, descriptor, ttlMs,
      op: String(raw.op || 'payment'),
      name: plain(raw.name || ''),
      amount: exact,
      token: sym,
      to: String(raw.to || ''),
      recipients: Array.isArray(raw.recipients) ? raw.recipients.map(r=>({...r})) : [],
      network: String(raw.network || 'Arc_Mainnet'),
      toNetwork: String(raw.toNetwork || 'Base'),
      swapToToken: raw.swapToToken || undefined,
      freq: String(raw.freq || 'once'),
      startAt: raw.startAt || null,
      ...(raw.calendar?{calendar:{...raw.calendar}}:{}),
      executionMode: execMode,
      authId:raw.authId, gasCeiling:raw.gasCeiling, manualConfirmation:raw.manualConfirmation===true,
      source: String(raw.source || 'user'),
      nonce,
      nonceCounter: nonceCounter,                        // [C3] Sequential counter for ordering
      deadline: created + ttlMs,
      status: 'validating',
      checks: [],
      schedId: null,
      createdAt: created
    };
    intents.unshift(it);
    if (!saveIntents(it)) { intents.shift(); return null; }
    renderExecutions();
    pushHistory({ kind: 'intent', status: 'received', intentId: it.id, op: it.op, amount: it.amount, token: it.token, source: it.source });
    const job = validateIntent(it).then(function (res) {
      if (it.status !== 'validating' || !active(it,stamp)) return;
      let auto = false;
      it.checks = res.checks;
      it.status = res.valid ? 'approved' : 'rejected';
      if (!res.valid) {
        it.reason = res.checks.filter(function (c) { return !c.passed; }).map(function (c) { return c.name+': '+c.reason; }).join(', ');
        pushHistory({ kind: 'validation', status: 'rejected', intentId: it.id, reason: it.reason });
      } else {
        pushHistory({ kind: 'validation', status: 'approved', intentId: it.id });
        var batchOps = ['multisend', 'payroll', 'batchPayment', 'crosschainBatch'];
        if (!it.manualConfirmation && (settings.autoExecute || (it.executionMode === 'instant' && batchOps.indexOf(it.op) !== -1))) {
          auto = true;
        }
      }
      saveIntents(it); renderExecutions(); renderHistory();
      if (auto) return executeIntent(it.id);
      // Emit status to Autonoma via shared bridge
      try {
        if (typeof FinancialContext !== 'undefined' && FinancialContext.emitStatus) {
          FinancialContext.emitStatus({
            type: 'intent_validation',
            intentId: it.id,
            op: it.op,
            amount: it.amount,
            token: it.token,
            status: it.status,
            passed: res.checks.filter(function(c){return c.passed;}).length,
            total: res.checks.length,
            valid: res.valid,
            timestamp: Date.now()
          });
        }
      } catch (_e) {}
    }).catch(e=>{
      if (active(it,stamp)) { it.status='failed'; it.reason=e.message; saveIntents(it); renderExecutions(); }
    }).finally(()=>{ if (current(stamp)) validations.delete(it.id); });
    validations.set(it.id,job);
    return it.id;
  }

  async function whenValidated(id) {
    const stamp = epoch;
    await validations.get(id);
    return current(stamp) && findIntent(id) ? {...findIntent(id)} : null;
  }

  async function executeIntent(id) {
    syncOwner();
    const it = findIntent(id), stamp = epoch;
    if (!it || it.scope !== owner || it.schedId || dispatches.has(id) ||
        !['approved','interrupted','rejected','failed'].includes(it.status)) return false;
    // Claim synchronously, then serialize across same-origin tabs. Persistence
    // and the backend occurrence key survive interruption and device retries.
    dispatches.add(id);
    const run = () => dispatchIntent(it,stamp);
    try {
      return await (window.navigator?.locks ? navigator.locks.request('aiw:'+owner+':'+id,run) : run());
    } catch (e) {
      if (current(stamp) && it.status === 'dispatching') { it.status='interrupted'; it.reason=e.message; saveIntents(it); }
      return false;
    } finally { dispatches.delete(id); }
  }

  async function dispatchIntent(it,stamp) {
    if (!current(stamp)) return false;
    const saved = persisted(it.id);
    if (!saved || saved.schedId || !['approved','failed','interrupted','rejected','dispatching','validating'].includes(saved.status)) return false;
    const prior = existingSchedule(it);
    if (prior) {
      it.status = 'executing'; it.schedId = prior.id; saveIntents(it); return false;
    }
    if (saved.revision !== it.revision || !['approved','interrupted','rejected','failed'].includes(it.status)) return false;
    if (expired(it)) { it.status='expired'; saveIntents(it); return false; }
    it.status = 'dispatching';
    if (!saveIntents(it)) return false;
    const res = await validateIntent(it,true);
    if (it.status !== 'dispatching' || !active(it,stamp)) return false;
    it.checks = res.checks;
    if (!res.valid) {
      it.status = 'rejected';
      it.reason = res.checks.filter(function (c) { return !c.passed; }).map(function (c) { return c.name + ': ' + c.reason; }).join(' | ');
      saveIntents(it); renderExecutions();
      notify('Execution aborted — validation failed (' + it.reason.split('|')[0].trim() + ')', 'error');
      pushHistory({ kind: 'execution', status: 'aborted', intentId: it.id, reason: it.reason });
      return false;
    }

    // Preserve the verified conversion used by the wallet policy in case
    // the price feed goes offline while waiting for a transfer receipt.
    if(res.usdAtoms)it.reviewedUsdAtoms=res.usdAtoms;
    usedNonces = lsLoad(K.usedNonces,{});
    if (usedNonces[it.nonce] || existingSchedule(it)) return false;

    /* Hand off to the EXISTING Agent Wallet execution layer via ScheduleEngine */
    try {
      if (it.calendar && (!(Date.parse(it.startAt)>Date.now()) || it.startAt!==it.calendar.startAt || it.calendar.freq!==it.freq))
        throw Error('Verify schedule time');
      if(it.manualConfirmation && it.startAt && (!it.calendar||it.executionMode!=='scheduled'||
         it.op!=='payment'||it.freq!=='once'||!it.authId||res.permission?.auth?.id!==it.authId))
        throw Error('Review scheduled payment permission');
      const schedType = OP_TO_SCHED[it.op] || 'payment';
      const sched = ScheduleEngine.create({
        id:'SCH-'+it.id, intentId:it.id, scope:owner, agentAddress:agentAddr(),
        immediatePayment:it.manualConfirmation===true && !it.startAt, authId:it.authId,
        type: schedType,
        name: 'AIW · ' + (it.name || it.op) + ' · ' + it.id,
        token: it.token,
        amount: it.amount,
        total: it.amount,
        network: it.network,
        fromNetwork: it.network,
        toNetwork: it.toNetwork,
        swapToToken: it.swapToToken,
        recipients: it.recipients.length ? it.recipients : (it.to ? [{ addr: it.to, amount: it.amount }] : []),
        address: it.to || '',
        freq: it.freq === 'once' ? 'once' : it.freq,
        nextRun: new Date(it.startAt || it.createdAt).toISOString(),
        ...(it.calendar?{calendar:it.calendar}:{}),
        createdBy: 'aiwallet',
        status: 'Active'
      });
      it.schedId = sched.id;
      it.status = 'executing';
      usedNonces[it.nonce] = Date.now();
      lsSave(K.usedNonces, usedNonces);
      saveIntents(it); renderExecutions();
      pushHistory({ kind: 'execution', status: 'dispatched', intentId: it.id, schedId: sched.id, op: it.op, amount: it.amount, token: it.token, amountUsd: it.reviewedUsdAtoms?Number(F.format(BigInt(it.reviewedUsdAtoms),36)):(Number(it.amount) || 0) * usdRate(it.token) });
      if(!it.manualConfirmation||!it.startAt)notify('Intent ' + it.id + ' dispatched to Circle AI Smart Wallet executor', 'success');
      /* Trigger the existing scheduler tick for immediate pickup */
      if(it.manualConfirmation && !it.startAt && window.AgentScheduleExecutor?.runConfirmedPayment) {
        window.AgentScheduleExecutor.runConfirmedPayment(sched.id).catch(()=>{
          if(current(stamp))notify('Check transaction status before retrying','warning');
        });
      } else try { if (!it.startAt && typeof window._agentCheckSchedules === 'function') setTimeout(window._agentCheckSchedules, 400); } catch (_e) { /* next 60s tick */ }
      /* Also notify BatchExecutionEngine for instant multisend/batch intents */
      try {
        if (!it.manualConfirmation && it.executionMode === 'instant' && (schedType === 'multisend' || schedType === 'payment') && typeof BatchExecutionEngine !== 'undefined') {
          setTimeout(function() { BatchExecutionEngine.poll(); }, 600);
        }
      } catch (_e) {}
      return true;
    } catch (e) {
      const recovered = existingSchedule(it);
      if (recovered) {
        it.schedId = recovered.id; it.status='executing'; saveIntents(it);
        return true;
      }
      it.status = 'failed';
      it.reason = 'Dispatch error: ' + (e.message || e);
      saveIntents(it); renderExecutions();
      pushHistory({ kind: 'execution', status: 'failed', intentId: it.id, reason: it.reason });
      notify('Dispatch failed: ' + (e.message || e), 'error');
      return false;
    }
  }

  function cancelIntent(id) {
    const it = intents.find(function (x) { return x.id === id; });
    if (!it || ['executed','expired','cancelled'].includes(it.status)) return;
    const saved = persisted(id);
    if (saved) Object.assign(it,saved);
    if (it.status === 'executed') return;
    const scheduled = existingSchedule(it);
    if (scheduled) {
      if(ScheduleEngine.individual?.(scheduled)&&!scheduled.immediatePayment)
        return window.autScheduleAction(scheduled.id,'cancel');
      it.schedId = scheduled.id;
      ScheduleEngine.update(it.schedId,{status:'Paused'});
      it.status = 'reconciliation_pending';
    } else it.status = 'cancelled';
    saveIntents(it); renderExecutions();
    pushHistory({ kind:'intent',status:it.status,intentId:id,schedId:it.schedId });
  }

  /* Link schedule execution results back to intents (event-driven, read-only) */
  function onScheduleUpdated(detail) {
    if (!detail || !detail.item) return;
    const s = detail.item;
    if(s.scheduleHistory?.length)scheduleIntent(s,true);
    const it = intents.find(function (x) { return x.schedId === s.id; });
    if (it && ['executing','reconciliation_pending'].includes(it.status) && it.scope === owner) {
      const latestHist = s.executionHistory?.[0];
      if (!latestHist || it.lastEvidence === latestHist.txHash && latestHist.txHash) return;
      reviewedFees.delete(s.id+'|once');
      if (latestHist.status !== 'executed' || !latestHist.txHash || !latestHist.confirmed ||
          (['crosschain','bridge'].includes(it.op) && !latestHist.destinationConfirmed)) {
        if (latestHist.status === 'failed') it.status = 'failed';
        else if (latestHist.txHash) it.status = 'reconciliation_pending';
        saveIntents(it); renderExecutions(); return;
      }
      balanceDedup={}; nativeCache={at:0,bal:null}; portfolioCache={at:0,rows:[]};
      it.confirmed = true;
      it.txHash = it.lastEvidence = latestHist.txHash;
      it.destinationConfirmed = latestHist.destinationConfirmed;
      it.status = it.freq === 'once' || s.status === 'Completed' ? 'executed' : 'executing';
      it.executedAt = Date.now();
      saveIntents(it);
      const confirmedUsd=it.reviewedUsdAtoms?BigInt(it.reviewedUsdAtoms):usdAtoms(it.amount,it.token);
      var execEntry = {
        kind: 'execution', status: 'executed', intentId: it.id, schedId: s.id, usdAtoms:confirmedUsd.toString(),
        op: it.op, amount: it.amount, token: it.token, amountUsd: Number(F.format(confirmedUsd,36)),
        sender: latestHist ? latestHist.sender : null,
        recipient: latestHist ? latestHist.recipient : (it.to || null),
        txHash: latestHist ? latestHist.txHash : null,
        gasUsed: latestHist ? latestHist.gasUsed : null,
        executor: latestHist ? latestHist.executor : 'agent_wallet',
        ts: latestHist ? latestHist.ts : null
      };
      pushHistory(execEntry);
      window.dispatchEvent?.(new CustomEvent('agent:confirmed',{detail:{id:it.id}}));
      notify('Intent ' + it.id + ' executed by Circle AI Smart Wallet', 'success');
      renderExecutions(); renderHistory();
      // Emit status update to Autonoma via shared bridge
      try {
        if (typeof FinancialContext !== 'undefined' && FinancialContext.emitStatus) {
          FinancialContext.emitStatus({
            type: 'intent_executed', intentId: it.id, schedId: s.id, amount: it.amount, token: it.token, status: 'executed', timestamp: Date.now(),
            txHash: latestHist ? latestHist.txHash : null, gasUsed: latestHist ? latestHist.gasUsed : null
          });
        }
      } catch (_e) {}
    }
    renderScheduled();
  }

  /* Observe intents created elsewhere (Autonoma / user) — read-only mirror */
  function onScheduleCreated(detail) {
    if (!detail || detail.createdBy === 'aiwallet') { renderScheduled(); return; }
    pushHistory({ kind: 'observed', status: 'created', schedId: detail.id, source: detail.createdBy || 'user', op: detail.type, amount: detail.amount, token: detail.token });
    renderScheduled(); renderHistory();
  }

  /* ══════════════════════════════════════════════════════════════════
     EMERGENCY STOP — scoped strictly to AI Smart Wallet automations
     ══════════════════════════════════════════════════════════════════ */
  function setEmergencyStop(on) {
    emergencyStop = !!on;
    if (on) for (const it of intents) {
      if (['dispatching','validating'].includes(it.status)) { it.status='interrupted'; saveIntents(it); }
    }
    lsSave(K.estop, emergencyStop);
    if (emergencyStop) {
      stopPausedIds = [];
      try {
        if (typeof ScheduleEngine !== 'undefined') {
          ScheduleEngine.getAll().forEach(function (s) {
            if (s.createdBy === 'aiwallet' && s.status === 'Active') {
              stopPausedIds.push(s.id);
              ScheduleEngine.update(s.id, { status: 'Paused' });
            }
          });
        }
      } catch (_e) { /* ignore */ }
      lsSave(K.stopPaused, stopPausedIds);
      pushHistory({ kind: 'security', status: 'emergency_stop_on', paused: stopPausedIds.length });
      notify('EMERGENCY STOP — ' + stopPausedIds.length + ' AI automation(s) paused. Rest of the app unaffected.', 'error');
    } else {
      try {
        if (typeof ScheduleEngine !== 'undefined') {
          stopPausedIds.forEach(function (sid) {
            const s = ScheduleEngine.getById(sid);
            if (s && s.status === 'Paused') ScheduleEngine.update(sid, { status: 'Active' });
          });
        }
      } catch (_e) { /* ignore */ }
      pushHistory({ kind: 'security', status: 'emergency_stop_off', resumed: stopPausedIds.length });
      stopPausedIds = [];
      lsSave(K.stopPaused, stopPausedIds);
      notify('Emergency Stop lifted — AI automations resumed', 'success');
    }
    renderStatus(); renderScheduled(); renderSecurity(); renderVaultPanel(); renderPortfolioIntelligence();
  }

  /* ══════════════════════════════════════════════════════════════════
     FUNDING SYSTEM — real on-chain transfers only (no mocks)
     Personal → AI (deposit, signed by the user's connected wallet)
     AI → Personal (withdraw) · AI → address (transfer) · AI → Treasury Vault
     ══════════════════════════════════════════════════════════════════ */
  let fundingBusy = false;

  function vaultAddress() {
    try { if (typeof TREASURY_VAULT_ADDRESS !== 'undefined' && TREASURY_VAULT_ADDRESS) return TREASURY_VAULT_ADDRESS; } catch (_e) { /* ignore */ }
    return null;
  }

  function explorerTx(hash) {
    try {
      if (typeof getActiveChain === 'function' && getActiveChain() && getActiveChain().explorer) {
        return getActiveChain().explorer.replace(/\/$/, '') + '/tx/' + hash;
      }
    } catch (_e) { /* ignore */ }
    return 'https://explorer.arc.io/tx/' + hash;
  }

  /** [A6 FIX] Get AGENT_MAX_GAS_USD from system config */
  function _getMaxGasUsd() {
    var max = 5;
    try {
      if (typeof SystemConfig !== 'undefined' && SystemConfig.AGENT_MAX_GAS_USD) {
        max = Number(SystemConfig.AGENT_MAX_GAS_USD);
      }
    } catch(_e) {}
    return max;
  }

  /** [A6 FIX] Estimate gas with AGENT_MAX_GAS_USD enforcement */
  async function _estimateGasSafe(contract, method, args) {
    try {
      var gasEst = await contract[method].estimateGas.apply(contract, args);
      var maxGasUsd = _getMaxGasUsd();
      // On Arc, USDC is native (1 USDC ≈ 1 gas unit for estimation)
      var gasLimit = Number(gasEst);
      if (gasLimit > maxGasUsd * 1000000) { // heuristic: 1M gas units ≈ 1 USDC on Arc
        notify('Gas estimate exceeds max allowed (' + maxGasUsd + ' USDC) — transaction aborted', 'error');
        return { ok: false, gasEst: gasEst };
      }
      return { ok: true, gasEst: gasEst };
    } catch(_e) { return { ok: true, gasEst: null }; } // let ethers handle default
  }

  async function fundingSubmit() {
    if (fundingBusy) { notify('A funding operation is already in progress', 'info'); return; }
    const flow = ($id('aiw-fund-flow') || {}).value || 'deposit';
    const token = ($id('aiw-fund-token') || {}).value || 'USDC';
    let amount;
    try { amount = F.decimal($id('aiw-fund-amount')?.value,F.units[token]); }
    catch (e) { notify(e.message,'error'); return; }
    const destRaw = (($id('aiw-fund-dest') || {}).value || '').trim();
    if (!isFinite(amount) || amount <= 0) { notify('Enter a valid amount', 'error'); return; }
    fundingBusy = true;
    const btn = $id('aiw-fund-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Signing…'; }
    try {
      if (flow === 'deposit') await depositToAgent(token, amount);
      else if (flow === 'withdraw') await agentSend(token, amount, personalAddr(), 'withdraw');
      else if (flow === 'transfer') await agentSend(token, amount, destRaw, 'transfer');
      else if (flow === 'vault') await agentSend(token, amount, vaultAddress(), 'vault');
    } finally {
      fundingBusy = false;
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ti ti-arrows-transfer-down"></i>Execute On-Chain'; }
    }
  }

  async function depositToAgent(token, amount) {
    const stamp = epoch;
    const agent = agentAddr();
    if (!agent) { notify('AI Smart Wallet not created yet', 'error'); return false; }
    const from = personalAddr();
    let userSigner = null;
    try { if (typeof signer !== 'undefined') userSigner = signer; } catch (_e) { /* ignore */ }
    if (!from || !userSigner) { notify('Connect your Personal Wallet first (Connect button in the top bar)', 'error'); return false; }
    const meta = arcTokens()[token];
    if (!meta) { notify('Token not supported on Arc', 'error'); return false; }
    try {
      try { if (typeof ensureNetwork === 'function') { var _arcTarget = (typeof arcTargetChainId === 'function') ? arcTargetChainId() : 5042; await ensureNetwork(_arcTarget); } } catch (_e) { /* wallet may reject */ }
      try { if (typeof activeChainId !== 'undefined' && !(Number(activeChainId) === 5042 || Number(activeChainId) === 5042)) { notify('Switch your wallet to Arc first', 'error'); return false; } } catch (_e) { /* ignore */ }
      const c = new ethers.Contract(meta.address, ERC20_ABI, userSigner);
      // [A6 FIX] Gas limit enforcement
      var gasCheck = await _estimateGasSafe(c, 'transfer', [agent, ethers.parseUnits(String(amount), meta.decimals || 6)]);
      if(!gasCheck.ok) return false;
      if (!current(stamp) || from !== personalAddr() || agent !== agentAddr() ||
          Number((await userSigner.provider.getNetwork()).chainId) !== 5042 ||
          (await userSigner.getAddress()).toLowerCase() !== from.toLowerCase() || !current(stamp)) throw Error('Wallet or network changed');
      const tx = await c.transfer(agent, ethers.parseUnits(String(amount), meta.decimals || 6), gasCheck.gasEst ? { gasLimit: gasCheck.gasEst } : {});
      notify('Deposit submitted — waiting for confirmation…', 'info');
      if (!current(stamp)) return false;
      pushHistory({ kind: 'funding', status: 'submitted', op: 'deposit', amount: amount, token: token, txHash: tx.hash });
      renderHistory();
      const rc = await tx.wait();
      if (!current(stamp)) return false;
      const ok = !!(rc && rc.status === 1);
      pushHistory({ kind: 'funding', status: ok ? 'confirmed' : 'failed', op: 'deposit', amount: amount, token: token, txHash: tx.hash });
      notify(ok ? 'Deposit confirmed on-chain' : 'Deposit transaction failed', ok ? 'success' : 'error');
      refreshPortfolio(true); renderHistory(); renderHistoryStats();
      return ok;
    } catch (e) {
      const msg = (e && (e.shortMessage || e.message)) || String(e);
      if (!current(stamp)) return false;
      pushHistory({ kind: 'funding', status: 'failed', op: 'deposit', amount: amount, token: token, reason: msg.slice(0, 120) });
      notify('Deposit failed: ' + msg.slice(0, 90), 'error');
      renderHistory();
      return false;
    }
  }

  async function agentSend(token, amount, to, kind) {
    const stamp = epoch;
    // Identity: Circle Wallet is the canonical agent.
    // Signing: SecureSignerProvider (Circle mode) or AgentWalletManager (browser/dev fallback).
    // The identity check uses circleWalletAddr(), never AgentWalletManager.getAgentAddress().
    if (!agentAddr()) { notify('Circle AI Smart Wallet not configured', 'error'); return; }
    if (!to || (typeof ethers !== 'undefined' && !ethers.isAddress(to))) { notify(kind === 'vault' ? 'Treasury Vault address unavailable' : 'Enter a valid destination address', 'error'); return; }
    const isSelfWithdraw = kind === 'withdraw' && personalAddr() && to.toLowerCase() === String(personalAddr()).toLowerCase();
    if (emergencyStop && !isSelfWithdraw) { notify('Emergency Stop active — only withdrawals to your own Personal Wallet are allowed', 'error'); return; }
    // Pause check via SecureSignerProvider (Circle mode) or AWM (dev fallback) — does NOT affect identity
    var _isPaused = false;
    try {
      if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) _isPaused = SecureSignerProvider.isPaused();
      else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) _isPaused = AgentWalletManager.isPaused();
    } catch (_e) {}
    if (_isPaused && !isSelfWithdraw) { notify('Circle Agent is paused — resume it in Security or withdraw to your own wallet', 'error'); return; }
    const meta = arcTokens()[token];
    if (!meta) { notify('Token not supported on Arc', 'error'); return; }
    try {
      const raw = await readAtoms(agentAddr(),token,true);
      const bal = raw === null ? null : Number(F.format(raw,meta.decimals));
      if (bal === null) { notify('Balance check failed (RPC) — aborting', 'error'); return; }
      if (raw < F.atomic(amount,meta.decimals)) { notify('Insufficient Circle Agent balance: ' + bal.toFixed(4) + ' ' + token, 'error'); return; }
      // Resolve signer: Circle mode is the only production path.
      // FAIL-CLOSED: never fall back to AgentWalletManager (local key) when Circle mode is active.
      var aSigner = null;
      var _inCircleMode = typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isCircleMode && SecureSignerProvider.isCircleMode();
      if (_inCircleMode) {
        try { aSigner = await SecureSignerProvider.getSigner(); } catch(_se) {
          notify('Circle signer unavailable — ' + (_se && _se.message || 'check Circle Agent configuration'), 'error');
          return;
        }
      } else {
        // Non-Circle mode (dev/browser only) — AWM fallback permitted
        if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.getAgentSigner) {
          aSigner = AgentWalletManager.getAgentSigner();
        }
      }
      if (!aSigner) { notify('Agent signer unavailable — configure Circle Agent or enable browser wallet signing', 'error'); return; }

      // Circle mode: aSigner is a remote stub — use SecureSignerProvider.broadcast with a structured transfer request
      if (!current(stamp) || !agentAddr() || aSigner.address?.toLowerCase() !== agentAddr().toLowerCase()) {
        notify('Wallet changed','error'); return;
      }
      if (aSigner.isRemote) {
        var rawAmt = ethers.parseUnits(String(amount), meta.decimals || 6).toString();
        var rawTx  = { to: meta.address, data: '0x', value: '0' }; // placeholder; Circle server builds the real tx
        // [AUTONOMA-6C] The authorize step REQUIRES a valid executionId (>= 8 chars)
        // and an operation. Reuse the same executionId across retries so server-side
        // idempotency prevents duplicate payments for the same action.
        var _execId = 'aiw_' + kind + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
        var opts   = {
          operation: 'payment',
          executionId: _execId,manualReview:true,
          amount: String(amount),
          destination: to,
          circle: { type: 'transfer', tokenAddress: meta.address, to: to, amount: rawAmt }
        };
        var provider = getCachedProvider(_resolveRpcUrl('/api/rpc/arc'));
        notify(kind.charAt(0).toUpperCase() + kind.slice(1) + ' submitted — waiting for confirmation…', 'info');
        pushHistory({ kind: 'funding', status: 'submitted', op: kind, amount: amount, token: token, to: to });
        renderHistory();
        var result = await SecureSignerProvider.broadcast(aSigner, provider, rawTx, opts);
        var txHash = result && (result.txHash || result.hash || result);
        if (typeof txHash !== 'string') {
          throw new Error((result && result.error) || 'Broadcast returned no txHash');
        }
        // [ARC-STUDIO] txHash may be a real EVM hash OR a "pending:" marker (Circle
        // accepted the operation but the hash is not yet available). Reconcile via
        // SecureSignerProvider.waitReceipt, which polls the Circle status → EVM hash
        // → receipt, and NEVER reports a false "dropped" for a still-processing op.
        pushHistory({ kind: 'funding', status: 'pending', op: kind, amount: amount, token: token, to: to });
        renderHistory();
        notify(kind + ' submitted — waiting for confirmation…', 'info');
        var _rec = await SecureSignerProvider.waitReceipt(provider, txHash);
        if (!current(stamp)) return;
        // [ARC-STUDIO] Active follow-up: keep polling the Circle status while the
        // operation is still awaiting a receipt, so the Smart Wallet history reaches
        // 'confirmed' with the REAL EVM hash instead of staying 'pending' forever.
        var _swSettled = function(r){
          return !!(r && r.ok && r.receipt && r.receipt.status === 1) ||
                 !!(r && r.receipt && r.receipt.status === 0);
        };
        var _swOpKey = (typeof txHash === 'string' && txHash.indexOf('pending:') === 0) ? txHash.slice('pending:'.length) : null;
        if (!_swSettled(_rec) && _swOpKey) {
          for (var _swFu = 0; _swFu < 60; _swFu++) {
            await new Promise(function(r){ setTimeout(r, 5000); });
            if (!current(stamp)) return;
            var _swSt = null;
            try {
              if (typeof SecureSignerProvider !== 'undefined' && typeof SecureSignerProvider.getOperationStatus === 'function') {
                _swSt = await SecureSignerProvider.getOperationStatus(_swOpKey);
              }
            } catch(e){}
            if (_swSt && _swSt.ok) {
              if (_swSt.status === 'confirmed' && _swSt.txHash && /^0x[0-9a-fA-F]{64}$/.test(_swSt.txHash)) {
                _rec = { ok: true, txHash: _swSt.txHash, receipt: { status: 1, blockNumber: _swSt.blockNumber || null } };
                break;
              }
              if (_swSt.status === 'failed') {
                _rec = { ok: false, txHash: _swSt.txHash || null, receipt: { status: 0 } };
                break;
              }
              if (_swSt.txHash && /^0x[0-9a-fA-F]{64}$/.test(_swSt.txHash)) {
                try { _rec = await SecureSignerProvider.waitReceipt(provider, _swSt.txHash); }
                catch(e){ _rec = { ok: false, txHash: _swSt.txHash }; }
                if (_swSettled(_rec)) break;
              }
            }
          }
        }
        if (_rec && _rec.ok && _rec.receipt && _rec.receipt.status === 1) {
          pushHistory({ kind: 'funding', status: 'confirmed', op: kind, amount: amount, token: token, to: to, txHash: _rec.txHash || txHash });
          notify(kind + ' confirmed on-chain', 'success');
        } else if (_rec && _rec.receipt && _rec.receipt.status === 0) {
          pushHistory({ kind: 'funding', status: 'failed', op: kind, amount: amount, token: token, to: to });
          notify(kind + ' failed on-chain', 'error');
        } else {
          // Still processing — keep "pending", never mark failed/dropped.
          pushHistory({ kind: 'funding', status: 'pending', op: kind, amount: amount, token: token, to: to });
          notify(kind + ' submitted — awaiting on-chain confirmation', 'info');
        }
        refreshPortfolio(true); renderHistory(); renderHistoryStats();
        return;
      }

      // Browser/dev mode: use ethers signer directly
      const c = new ethers.Contract(meta.address, ERC20_ABI, aSigner);
      // [A6 FIX] Gas limit enforcement
      var agCheck = await _estimateGasSafe(c, 'transfer', [to, ethers.parseUnits(String(amount), meta.decimals || 6)]);
      if(!agCheck.ok) return;
      const tx = await c.transfer(to, ethers.parseUnits(String(amount), meta.decimals || 6), agCheck.gasEst ? { gasLimit: agCheck.gasEst } : {});
      notify(kind.charAt(0).toUpperCase() + kind.slice(1) + ' submitted — waiting for confirmation…', 'info');
      pushHistory({ kind: 'funding', status: 'submitted', op: kind, amount: amount, token: token, to: to, txHash: tx.hash });
      renderHistory();
      const rc = await tx.wait();
      recordReceiptGas(tx.hash);
      pushHistory({ kind: 'funding', status: rc && rc.status === 1 ? 'confirmed' : 'failed', op: kind, amount: amount, token: token, to: to, txHash: tx.hash });
      notify(rc && rc.status === 1 ? kind + ' confirmed on-chain' : kind + ' transaction failed', rc && rc.status === 1 ? 'success' : 'error');
      refreshPortfolio(true); renderHistory(); renderHistoryStats();
    } catch (e) {
      const msg = (e && (e.shortMessage || e.message)) || String(e);
      pushHistory({ kind: 'funding', status: 'failed', op: kind, amount: amount, token: token, reason: msg.slice(0, 120) });
      notify(kind + ' failed: ' + msg.slice(0, 90), 'error');
      renderHistory();
    }
  }

  function onFundFlowChange() {
    const flow = ($id('aiw-fund-flow') || {}).value || 'deposit';
    const destWrap = $id('aiw-fund-dest-wrap');
    if (destWrap) destWrap.style.display = flow === 'transfer' ? '' : 'none';
    const hint = $id('aiw-fund-hint');
    if (hint) {
      const map = {
        deposit: 'Personal Wallet → AI Smart Wallet. Signed by your connected wallet on Arc Mainnet.',
        withdraw: 'AI Smart Wallet → your Personal Wallet. Signed by the Circle AI Smart Wallet.',
        transfer: 'AI Smart Wallet → any address on Arc. Blocked while Emergency Stop is active.',
        vault: 'AI Smart Wallet → Treasury Vault (' + (vaultAddress() ? short(vaultAddress()) : 'unavailable') + '). Vault → AI flows are managed on the Treasury page.'
      };
      hint.textContent = map[flow] || '';
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     RECEIVE ASSETS — address, copy, QR, supported chains
     ══════════════════════════════════════════════════════════════════ */
  let qrRenderedFor = null;
  function circleStatus() {
    return window.CircleAgent?.readiness?.() || {label:'Checking',ready:false};
  }

  function renderReceive() {
    const box = $id('aiw-receive-body');
    if (!box) return;
    const addr = circleWalletAddr();
    const addrEl = $id('aiw-receive-addr');
    if (addrEl) addrEl.textContent = addr || ('Circle AI Smart Wallet · ' + circleStatus().label);
    const qrEl = $id('aiw-receive-qr');
    if (qrEl && !addr) { qrEl.textContent = ''; qrRenderedFor = null; }
    if (qrEl && addr && qrRenderedFor !== addr) {
      qrEl.innerHTML = '';
      try {
        if (typeof QRCode !== 'undefined') {
          new QRCode(qrEl, { text: addr, width: 108, height: 108, colorDark: '#000000', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
          qrRenderedFor = addr;
        } else {
          qrEl.innerHTML = '<div style="font-size:8.5px;color:var(--muted2)">QR library unavailable</div>';
        }
      } catch (_e) { /* ignore */ }
    }
  }

  function copyAgentAddress() {
    const addr = circleWalletAddr();
    if (!addr) { notify('AI Smart Wallet not created yet', 'error'); return; }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(addr).then(function () { notify('Address copied', 'success'); });
        return;
      }
    } catch (_e) { /* fallback below */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = addr; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); document.body.removeChild(ta);
      notify('Address copied', 'success');
    } catch (_e) { notify('Copy failed — address: ' + addr, 'info'); }
  }

  /* ══════════════════════════════════════════════════════════════════
     WALLET MANAGER — status + default executor (never touches the
     existing connection flow; connection stays in the app top bar)
     ══════════════════════════════════════════════════════════════════ */
  function renderWalletManager() {
    const box = $id('aiw-wm-body');
    if (!box) return;
    const p = personalAddr();
    let wtype = '';
    try { if (typeof activeWalletType !== 'undefined' && activeWalletType) wtype = ' · ' + activeWalletType; } catch (_e) { /* ignore */ }
    const a = agentAddr();
    let paused = false;
    try {
      if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) paused = SecureSignerProvider.isPaused();
      else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) paused = AgentWalletManager.isPaused();
    } catch (_e) { /* ignore */ }
    function wRow(label, connected, detail, extra) {
      return '<div style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;background:rgba(0,0,0,.15)">' +
        '<span style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:' + (connected ? 'var(--green)' : 'var(--muted)') + '"></span>' +
        '<div style="flex:1;min-width:0"><div style="font-size:10px;font-weight:600;color:var(--text)">' + esc(label) + '</div>' +
        '<div style="font-size:8.5px;color:var(--muted2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(detail) + '</div></div>' +
        '<span class="chip" style="border:1px solid var(--border);color:' + (connected ? 'var(--green)' : 'var(--muted2)') + '">' + (connected ? 'Connected' : 'Disconnected') + '</span>' + (extra || '') + '</div>';
    }
    box.innerHTML =
      wRow('Personal Wallet', !!p, p ? short(p) + wtype : 'Use the Connect button in the top bar') +
      wRow('AI Smart Wallet', !!a && !paused && circleStatus().ready,
        (a ? short(a) + ' · ' : '') + (paused ? 'Paused' : circleStatus().label),
        '<button class="btn" style="font-size:9px" onclick="CircleAgent.openPanel()">Wallet</button>') +
      '<div class="swap-label" style="margin-top:6px">Default Executor (AI operations)</div>' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px">' +
      ['personal', 'ai', 'hybrid'].map(function (m) {
        const lbl = m === 'personal' ? 'Personal Wallet' : m === 'ai' ? 'AI Smart Wallet' : 'Hybrid Mode';
        const on = mode === m;
        return '<button class="btn" style="font-size:8.5px;padding:3px 9px;' + (on ? 'border-color:var(--purple);color:var(--purple);background:rgba(167,139,250,.1)' : '') + '" onclick="AIWallet.setMode(\'' + m + '\')">' + lbl + (m === 'hybrid' ? ' ★' : '') + '</button>';
      }).join('') + '</div>' +
      '<div style="font-size:8px;color:var(--muted2);margin-top:6px">Personal = manual only · AI = autonomous authorized ops · Hybrid (recommended) = both. The existing connection flow is untouched.</div>';
  }

  /* ══════════════════════════════════════════════════════════════════
     PERMISSION GRANTS — thin UI over the EXISTING AgentAuthorization
     engine (no duplicated permission system)
     ══════════════════════════════════════════════════════════════════ */
  const GRANT_OPS = [
    { key: 'allowPayments', label: 'Payments' },
    { key: 'allowSwap', label: 'Swap' },
    { key: 'allowBridge', label: 'Bridge' },
    { key: 'allowCrosschain', label: 'Crosschain' },
    { key: 'allowScheduled', label: 'Scheduled Tasks' },
    { key: 'allowRecurring', label: 'Recurring' },
    { key: 'allowTreasury', label: 'Treasury' },
    { key: 'allowVault', label: 'Vault' }
  ];
  const grantSelection = { allowPayments: true, allowSwap: true, allowScheduled: true };

  function toggleGrantOp(el) {
    const key = el.getAttribute('data-aiw-grant');
    grantSelection[key] = !grantSelection[key];
    el.classList.toggle('on', !!grantSelection[key]);
    el.setAttribute('aria-pressed',String(!!grantSelection[key]));
    $id('aiw-grant-allocation')?.replaceChildren();
  }

  function renderGrantOps() {
    const box = $id('aiw-grant-ops');
    if (!box) return;
    const render=ops=>ops.map(function (o) {
      return '<button type="button" aria-pressed="'+!!grantSelection[o.key]+'" class="stg-toggle ' + (grantSelection[o.key] ? 'on' : '') + '" data-aiw-grant="' + o.key + '" style="font-size:8.5px;padding:4px 8px" onclick="AIWallet.toggleGrantOp(this)">' + o.label + '</button>';
    }).join('');
    const extra=$id('aiw-grant-extra'),tokens=$id('aiw-grant-tokens');
    if(!box.children.length)box.innerHTML=render(GRANT_OPS);
    if(extra&&!extra.children.length)extra.innerHTML=render(extraOps);
    if(tokens&&!tokens.children.length)tokens.innerHTML=['USDC','EURC','cirBTC'].map(t=>
      '<label><input type="checkbox" value="'+t+'" '+(limits.allowedTokens.includes(t)?'checked':'')+'> '+t+'</label>').join('');
  }

  const extraOps=[{key:'allowMulti',label:'Multisend'},{key:'allowX402',label:'x402'},{key:'allowContracts',label:'Contract'}];
  const allOps=GRANT_OPS.concat(extraOps);
  const grantOperations = {
    allowMulti:'multisend',allowX402:'x402',allowContracts:'contract',
    allowPayments:'payment', allowSwap:'swap', allowBridge:'bridge', allowCrosschain:'crosschain',
    allowScheduled:'scheduled', allowRecurring:'recurring', allowTreasury:'treasury', allowVault:'vault'
  };
  let granting=false, grantReview=null;
  const grantField=k=>$id('aiw-grant-'+k);
  function grantMode(){
    const once=grantField('mode').value==='once';
    const uses=grantField('uses');
    if(once&&!uses.disabled){uses.dataset.previous=uses.value;uses.value='1';}
    if(!once&&uses.disabled){uses.value=uses.dataset.previous||'';}
    uses.disabled=once;
    grantField('hours').disabled=!!grantField('until').value;
  }
  function resetGrant(){
    grantReview=null;
    for(const o of allOps)grantSelection[o.key]=['allowPayments','allowScheduled','allowSwap'].includes(o.key);
    for(const k of ['tokens','ops','extra','allocation','status'])grantField(k)?.replaceChildren();
    for(const k of ['max','daily','maxtx','hours','mode','uses','until','networks','recipients']){
      const el=grantField(k);
      el.value=el.defaultValue??'custom';
      el.disabled=false;
    }
    grantField('advanced').open=false;
    grantField('context').hidden=true;
    grantMode();
  }
  function beginGrant(id,request,preset){
    if(granting)return;
    syncOwner();
    const edit=id&&AgentAuthorization.getOwned().find(a=>a.id===id);
    const opts=edit||request?.payload?.grantOpts||preset;
    if(id&&!edit)return grantNotice('Refresh this permission before editing.','error');
    resetGrant();
    showTab('permissions');
    if(opts){
      grantReview={edit,request,scope:owner};
      for(const o of allOps)grantSelection[o.key]=opts.allowedOperations?.length?
        opts.allowedOperations.includes(grantOperations[o.key]):opts[o.key]===true;
    }
    renderGrantOps();
    if(!opts)return;
    const fields={max:opts.maxSpending||'',daily:opts.dailyLimit||'',maxtx:opts.maxPerTx||'',
      hours:(opts.durationMs||86400000)/3600000,mode:opts.mode||'custom',uses:opts.maxUses||'',
      networks:(opts.allowedNetworks||['Arc Mainnet']).join(', '),recipients:(opts.allowedRecipients||['*']).join(', ')};
    if(opts.expiresAt>Date.now()){
      const until=new Date(opts.expiresAt);
      fields.until=new Date(+until-until.getTimezoneOffset()*60000).toISOString().slice(0,-1);
    }
    for(const [k,value] of Object.entries(fields))grantField(k).value=value;
    for(const el of grantField('tokens').querySelectorAll('input'))el.checked=(opts.allowedTokens||limits.allowedTokens).includes(el.value);
    if(edit){
      grantField('mode').disabled=true;
      if(edit.automationId){
        for(const el of grantField('card').querySelectorAll('[data-aiw-grant],#aiw-grant-tokens input,#aiw-grant-recipients,#aiw-grant-networks'))el.disabled=true;
      }
    }
    grantMode();
    const context=grantField('context');
    context.hidden=false;
    context.querySelector('span').textContent=preset?'Review the requested access from Autonoma. No payment will be sent.':request?request.title:'Review '+(edit.remote?'account':'local')+' permission · '+edit.id+
      (edit.automationId?' · Restricted to the original automation.':' · Previous spending is retained.');
    grantField('advanced').open=true;
    grantField('card').scrollIntoView({block:'nearest'});
  }
  function grantNotice(message,kind){
    const label=$id('aiw-grant-status');
    if(label)label.textContent=message;
    notify(message,kind);
  }
  // Routes such as Swap still settle locally. Never give both authorities
  // the full cap or silently decide how much each may use.
  function allocateGrantCaps(account,local){
    const box=$id('aiw-grant-allocation');
    const caps=[['maxSpending','Total Cap'],['dailyLimit','Daily Limit'],['maxUses','Maximum transactions']].filter(([k])=>account[k]);
    if(!caps.length){box.replaceChildren();return;}
    if(box.dataset.caps!==JSON.stringify(caps)||!box.childElementCount){
      box.dataset.caps=JSON.stringify(caps);
      box.innerHTML='<div>Choose the Circle payment share. The remainder goes to local operations. No limits are duplicated.</div>'+
        caps.map(([key,label])=>'<label>Payment share of '+label+' <input class="cinput" type="number" step="any" min="0" style="width:90px" id="aiw-share-'+key+'"></label>').join(' ');
    }
    for(const [key,label] of caps){
      const input=$id('aiw-share-'+key);
      if(!input.value){input.focus();throw Error('Enter the payment share of the '+label+'.');}
      if(key==='maxUses'){
        const n=Number(input.value);
        if(!Number.isSafeInteger(n)||n<1||n>=account.maxUses)throw Error('Choose a positive transaction count for each share.');
        local.maxUses=account.maxUses-n;
        account.maxUses=n;
        continue;
      }
      const part=F.decimal(input.value,Math.max(...account.allowedTokens.map(t=>F.units[t])));
      const rest=F.atomic(account[key],18)-F.atomic(part,18);
      if(rest<=0n)throw Error('Leave a positive share of the '+label+' for local operations.');
      local[key]=F.format(rest,18);
      account[key]=part;
      if(key==='maxSpending'&&account.maxPerTx&&[part,local[key]].some(cap=>F.atomic(cap,18)<F.atomic(account.maxPerTx,18)))
        throw Error('Max Tx exceeds a share of Total Cap. Review the split or reduce Max Tx.');
    }
  }

  async function grantPermission() {
    if(granting)return;
    if(typeof AgentAuthorization==='undefined')return grantNotice('Permission engine unavailable','error');
    syncOwner();
    const started=Date.now(),scope=owner,stamp=epoch,session=window.AuthManager?.getSessionToken?.();
    const active=()=>current(stamp)&&session===window.AuthManager?.getSessionToken?.()&&!emergencyStop;
    const button=$id('aiw-grant-submit');
    granting=true;
    if(button)button.disabled=true;
    const label=$id('aiw-grant-status');
    if(label)label.textContent='';
    try{
      if(emergencyStop)throw Error('Emergency Stop active — lift it before granting permissions');
      const context=grantReview;
      const {edit,request}=context||{};
      if(context&&scope!==context.scope)throw Error('Wallet changed. Review permissions again.');
      const selection=()=>allOps.filter(o=>grantSelection[o.key]).map(o=>grantOperations[o.key]);
      const operations=selection();
      if(!operations.length)throw Error('Select at least one operation.');
      const tokens=Array.from(grantField('tokens').querySelectorAll('input:checked'),i=>i.value);
      if(tokens.some(t=>!limits.allowedTokens.includes(t)&&!edit?.allowedTokens.includes(t)))throw Error('Check allowed tokens in Spending Limits.');
      if(!tokens.length)throw Error('Choose at least one allowed token in Advanced options.');
      const digits=Math.max(...tokens.map(t=>F.units[t]));
      const read=name=>{
        const field=$id('aiw-grant-'+name);
        if(!field||field.validity?.badInput)throw Error('Check the entered limits.');
        const value=F.decimal(field.value||'0',digits,true);
        return value==='0'?null:value;
      };
      const maxSpending=read('max'),dailyLimit=read('daily'),maxPerTx=read('maxtx');
      if(maxSpending&&maxPerTx&&F.atomic(maxPerTx,18)>F.atomic(maxSpending,18))
        throw Error('Max Tx exceeds Total Cap. Lower Max Tx or increase Total Cap.');
      const hours=Number($id('aiw-grant-hours').value);
      const until=grantField('until').value;
      const end=until?Date.parse(until):null;
      if(until?!(end>Date.now()):hours<1||!Number.isSafeInteger(hours*3600000)||hours*3600000+Date.now()>8640000000000000)
        throw Error('Enter a future expiration or a duration of at least one hour.');
      const snapshot=()=>JSON.stringify([selection(),limits,settings.maxRisk,
        ...Array.from(grantField('card').querySelectorAll('input,select'),i=>[i.value,i.checked])]);
      const list=k=>[...new Set(grantField(k).value.split(',').map(x=>x.trim()).filter(Boolean))];
      const mode=grantField('mode').value;
      const uses=grantField('uses');
      const maxUses=mode==='once'?1:uses.value?Number(uses.value):null;
      if(!mode||uses.validity.badInput||maxUses!==null&&(!Number.isSafeInteger(maxUses)||maxUses<1))
        throw Error('Enter a positive whole number of transactions.');
      const start=snapshot();
      const fresh=()=>active()&&grantReview===context&&snapshot()===start&&
        (!request||lsLoad(K.approvals,[]).some(r=>r.id===request.id&&r.status==='pending'));
      const payments=operations.some(o=>['payment','multisend'].includes(o))||edit?.remote;
      if(payments){
        await window.AgentPayment.wallet(scope);
        const synced=await window.AgentSync?.refresh();
        if((edit?.remote||window.AgentSync?.required?.()||window.AgentSync?.remote())&&(!synced||!window.AgentSync.remote()))
          throw Error('Permission synchronization failed. Retry before saving.');
      }
      if(!fresh())throw Error('Wallet or form changed. Review again.');
      if(edit&&!AgentAuthorization.getOwned().some(g=>g.id===edit.id&&g.status===edit.status&&
        g.revision===edit.revision&&g.updatedAt===edit.updatedAt&&g.useCount===edit.useCount))
        throw Error('Permission changed. Refresh the original grant.');
      const distributed=payments&&window.AgentSync?.remote();
      const rules={mode,maxUses,maxSpending,dailyLimit,maxPerTx,allowedTokens:tokens,
        allowedRecipients:list('recipients').map(a=>a.toLowerCase()),allowedNetworks:list('networks'),
        maxRiskLevel:edit?.maxRiskLevel||request?.payload.grantOpts.maxRiskLevel||settings.maxRisk,
        timeWindow:edit?edit.timeWindow||null:limits.hourStart>0||limits.hourEnd<24?{start:limits.hourStart,end:limits.hourEnd}:null};
      if(!rules.allowedRecipients.length||!rules.allowedNetworks.length)throw Error('Choose recipients and source networks.');
      if(edit?.automationId){
        if(JSON.stringify([operations.slice().sort(),tokens.slice().sort(),rules.allowedNetworks,rules.allowedRecipients])!==
          JSON.stringify([edit.allowedOperations.slice().sort(),edit.allowedTokens.slice().sort(),edit.allowedNetworks,edit.allowedRecipients.map(a=>a.toLowerCase())]))
          throw Error('Keep the reviewed automation scope.');
        rules.automationId=edit.automationId;
        rules.allowedContracts=edit.allowedContracts;
      }
      if(edit?.bridgeDestinations&&!edit.bridgeDestinations.includes('*'))rules.bridgeDestinations=edit.bridgeDestinations;
      const accountOps=distributed?operations.filter(o=>['payment','scheduled','recurring','multisend'].includes(o)):[];
      const localOps=operations.filter(o=>!accountOps.includes(o));
      if(edit&&(edit.remote&&localOps.length||!edit.remote&&distributed))
        throw Error('Edit this permission in its original scope. Review a separate grant to change storage.');
      const account={...rules,allowedOperations:accountOps},local={...rules,allowedOperations:localOps};
      if(distributed&&localOps.length){
        if(maxUses===1)throw Error('A single transaction cannot be split across account and local operations. Choose one scope.');
        allocateGrantCaps(account,local);
      }else grantField('allocation').replaceChildren();
      const describe=(label,g)=>label+' · '+g.allowedOperations.join(', ')+'\nTotal '+(g.maxSpending||'No cap')+
        ' · Daily '+(g.dailyLimit||'No cap')+' · Max Tx '+(g.maxPerTx||'No cap')+' · Transactions '+(g.maxUses||'No cap');
      const description=[distributed&&describe('Circle account',account),localOps.length&&describe('Local',local),
        tokens.join(', ')+' · '+rules.allowedNetworks.join(', ')+' · '+rules.allowedRecipients.join(', '),
        mode+' · '+(until?new Date(end).toLocaleString('en-US'):hours+' hours'),
        edit&&'Update '+edit.id+' · existing usage retained',edit?.automationId,
        rules.timeWindow&&rules.timeWindow.start+'–'+rules.timeWindow.end+' UTC',
        'The permission ledger counts token units. Wallet policies still apply. No payment will be sent.'].filter(Boolean).join('\n');
      if(!window.confirm('Grant to AI Wallet?\n'+description))return;
      const fingerprint=JSON.stringify([scope,account,local,until||hours,request?.id,edit?.id,edit?.revision]);
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fingerprint));
      const key='aiw_grant_request_'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      const ids=[];
      const write=async()=>{
        if(!fresh())throw Error('Session, approval or settings changed. Review again.');
        // Only a creation key and expiry survive a dropped response. The
        // coordinator alone stores and enforces the account share.
        const previous=JSON.parse(localStorage.getItem(keyOf(key))||'null');
        if(previous&&!previous.done&&previous.expiresAt<=Date.now()){
          if(!window.confirm('The previous request expired. Review Active Grants. Start a new permission?'))return false;
        }
        if(!edit&&previous?.done&&previous.expiresAt>Date.now()){
          // A tab can have read the account before waiting for this lock.
          // The receipt prevents a second create, but never supplies authority.
          if(distributed&&!await window.AgentSync.refresh())throw Error('Refresh account permissions before retrying.');
          if(!fresh())throw Error('Session or form changed. Review permissions again.');
          if(previous.done>=started)throw Error('Permission already saved. Review Active Grants.');
          const exists=AgentAuthorization.getOwned().some(a=>(a.id===previous.id||a.creation===previous.id.slice(4))&&a.status==='active');
          if(exists&&request)throw Error('Permission already saved. Review Active Grants.');
          if(exists&&!window.confirm('An equivalent permission was already saved. Create a separate additional allowance?'))return false;
        }
        const attempt=previous&&!previous.done&&previous.expiresAt>Date.now()?previous:
          {id:'srv-'+crypto.randomUUID(),expiresAt:end||Date.now()+hours*3600000};
        if(attempt.expiresAt<=Date.now())throw Error('Permission request expired. Review the current grants and expiration.');
        account.expiresAt=local.expiresAt=attempt.expiresAt;
        if(localOps.length)AgentAuthorization.normalizedGrant(local);
        if(!edit&&(!lsSave(key,attempt)||localStorage.getItem(keyOf(key))!==JSON.stringify(attempt)))
          throw Error('Cannot save the retry reference. No permission requested.');
        if(distributed){
          try{await window.AgentSync.manage('configure',edit||null,account,fresh,edit?undefined:attempt.id);}
          catch(e){
            throw Error('Check account permissions before retrying. '+e.message);
          }
          ids.push(edit?.id||attempt.id);
        }
        if(!fresh())throw Error('Review the account permission. Session or form changed before completion.');
        if(localOps.length){
          try{ids.push(AgentAuthorization.configure(local,edit?.id,edit?undefined:attempt.id).id);}
          catch(e){
            if(!distributed)throw e;
            throw Error('Circle payment permission saved. Local permission not saved. Retry the same settings. '+e.message);
          }
        }
        if(request){
          approvals=lsLoad(K.approvals,[]);
          const pending=approvals.find(a=>a.id===request.id);
          if(pending?.status!=='pending')throw Error('Approval changed. Review saved grants.');
          Object.assign(pending,{status:'approved',result:'granted '+ids.join(', '),decidedAt:Date.now()});
          if(!lsSave(K.approvals,approvals))throw Error('Permission saved. Approval status could not be stored.');
          renderApprovals();updatePendingBadge();
        }
        const receipt={...attempt,done:Date.now()};
        if(!edit&&(!lsSave(key,receipt)||localStorage.getItem(keyOf(key))!==JSON.stringify(receipt)))
          throw Error('Permission saved. Check Active Grants before retrying.');
        return true;
      };
      if(!await (window.navigator?.locks?navigator.locks.request('aiw-grant:'+scope,write):write()))return;
      if(!active())return;
      if(context)resetGrant();
      renderGrantOps();
      pushHistory({kind:'security',status:'auth_granted',reason:ids.join(', ')+' · '+(until||hours+'h')});
      grantNotice('Permission saved for '+operations.join(', ')+'. No payment submitted.','success');
      renderHistory();
    }catch(e){
      if(current(stamp))grantNotice(e.message||'Check account permissions before retrying.','error');
    }finally{
      granting=false;
      if(button)button.disabled=false;
      renderPermissions();
    }
  }

  async function revokeAllPerms() {
    if (typeof AgentAuthorization === 'undefined') return;
    try {
      await window.AgentSync?.revokeAll();
      AgentAuthorization.revokeAll('AI Smart Wallet — Security Center');
      pushHistory({ kind: 'security', status: 'auth_revoked_all' });
      notify('All agent authorizations revoked', 'success');
    } catch (e) { notify('Revoke failed: ' + (e.message || e), 'error'); }
    renderPermissions(); renderSecurityCenter(); renderHistory();
  }

  /* ══════════════════════════════════════════════════════════════════
     SECURITY CENTER — engine status, pause AI wallet, sessions
     ══════════════════════════════════════════════════════════════════ */
  function togglePauseAgent() {
    // Pause/resume the execution layer. Identity (Circle Wallet) is unaffected.
    try {
      var _paused = false;
      try {
        if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) _paused = SecureSignerProvider.isPaused();
        else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) _paused = AgentWalletManager.isPaused();
      } catch (_e) {}
      if (_paused) {
        if (emergencyStop) { notify('Lift Emergency Stop before resuming', 'error'); return; }
        if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.resume) SecureSignerProvider.resume();
        else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.resume) AgentWalletManager.resume();
        pushHistory({ kind: 'security', status: 'ai_wallet_resumed' });
        notify('Circle Agent resumed', 'success');
      } else {
        if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.pause) SecureSignerProvider.pause();
        else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.pause) AgentWalletManager.pause();
        pushHistory({ kind: 'security', status: 'ai_wallet_paused' });
        notify('Circle Agent paused — autonomous executions halted', 'info');
      }
    } catch (e) { notify('Pause toggle failed: ' + (e.message || e), 'error'); }
    renderStatus(); renderSecurityCenter(); renderWalletManager(); renderAgentInfo(); renderHistory();
  }

  function renderSecurityCenter() {
    const eng = $id('aiw-sec-engines');
    if (eng) {
      function engRow(name, ok, detail) {
        return '<div style="display:flex;align-items:center;gap:7px;padding:4px 0;font-size:9.5px;border-bottom:1px solid rgba(255,255,255,.03)">' +
          '<span style="width:7px;height:7px;border-radius:50%;flex-shrink:0;background:' + (ok ? 'var(--green)' : 'var(--red)') + '"></span>' +
          '<span style="color:var(--text);min-width:120px">' + esc(name) + '</span>' +
          '<span style="color:var(--muted2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(detail) + '</span></div>';
      }
      let permDetail = 'unavailable';
      let permOk = false;
      try { if (typeof AgentAuthorization !== 'undefined') { const s = AgentAuthorization.getAuthSummary(); permOk = true; permDetail = s.count + ' active grant(s) · daily cap ' + s.dailyLabel; } } catch (_e) { /* ignore */ }
      let polDetail = 'unavailable';
      let polOk = false;
      try { if (typeof PolicyEngine !== 'undefined') { const d = PolicyEngine.getDefaults(); polOk = true; polDetail = 'max ' + d.maxDailyOps + ' ops/day · gas cap $' + d.maxGasUsd; } } catch (_e) { /* ignore */ }
      const riskOk = typeof RiskEngine !== 'undefined';
      const schedOk = typeof ScheduleEngine !== 'undefined';
      let audDetail = 'unavailable';
      let audOk = false;
      try { if (typeof AgentAudit !== 'undefined') { audOk = true; audDetail = (AgentAudit.count || 0) + ' audit record(s)'; } } catch (_e) { /* ignore */ }
      eng.innerHTML =
        engRow('Permission Engine', permOk, permDetail) +
        engRow('Policy Engine', polOk, polDetail) +
        engRow('Risk Engine', riskOk, riskOk ? 'max accepted: ' + settings.maxRisk : 'unavailable') +
        engRow('Schedule Engine', schedOk, schedOk ? 'executor: Circle Agent scheduler' : 'unavailable') +
        engRow('Audit Trail', audOk, audDetail);
    }
    const pauseBtn = $id('aiw-sec-pause-btn');
    if (pauseBtn) {
      let paused = false;
      try {
        if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) paused = SecureSignerProvider.isPaused();
        else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) paused = AgentWalletManager.isPaused();
      } catch (_e) { /* ignore */ }
      pauseBtn.innerHTML = paused ? '<i class="ti ti-player-play"></i>Resume Circle Agent' : '<i class="ti ti-player-pause"></i>Pause Circle Agent';
      pauseBtn.style.color = paused ? 'var(--green)' : 'var(--yellow)';
      pauseBtn.style.borderColor = paused ? 'rgba(34,197,94,.4)' : 'rgba(245,158,11,.4)';
    }
    const sess = $id('aiw-sec-session');
    if (sess) {
      let html = '';
      try {
        // Show Circle Agent session summary — no AWM-specific keys exposed
        const cAddr = agentAddr();
        if (cAddr) {
          html += '<div style="display:flex;justify-content:space-between;font-size:9px;padding:2px 0"><span style="color:var(--muted2)">Circle Wallet</span><span style="color:#2775ca;font-family:monospace">' + esc(short(cAddr)) + '</span></div>';
          html += '<div style="display:flex;justify-content:space-between;font-size:9px;padding:2px 0"><span style="color:var(--muted2)">Identity</span><span style="color:var(--green)">Canonical</span></div>';
        }
      } catch (_e) { /* ignore */ }
      if (!html) html = '<div style="font-size:9px;color:var(--muted2)">Session details unavailable.</div>';
      sess.innerHTML = html;
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     HISTORY DASHBOARD — read-only stats + real gas from receipts
     ══════════════════════════════════════════════════════════════════ */
  let gasCache = { at: 0, text: null, running: false };

  async function computeGasSpent() {
    const stamp=epoch;
    if (gasCache.running) return;
    if (Date.now() - gasCache.at < 120000 && gasCache.text) { const el = $id('aiw-stat-gas'); if (el) el.textContent = gasCache.text; return; }
    gasCache.running = true;
    try {
      const provider = getProvider();
      if (!provider) return;
      const hashes = [];
      history.forEach(function (h) { if (h.txHash && hashes.indexOf(h.txHash) === -1) hashes.push(h.txHash); });
      try {
        if (typeof AgentAudit !== 'undefined' && AgentAudit.getRecords) {
          (AgentAudit.getRecords(10) || []).forEach(function (r) { if (r.transactionHash && hashes.indexOf(r.transactionHash) === -1) hashes.push(r.transactionHash); });
        }
      } catch (_e) { /* ignore */ }
      const take = hashes.slice(0, 8);
      if (!take.length) { gasCache = { at: Date.now(), text: 'no local receipts', running: false }; const el0 = $id('aiw-stat-gas'); if (el0) el0.textContent = gasCache.text; return; }
      let total = 0n;
      let counted = 0;
      for (let i = 0; i < take.length; i++) {
        try {
          const rc = await provider.getTransactionReceipt(take[i]);
          if (rc && rc.gasUsed) {
            const price = rc.gasPrice || rc.effectiveGasPrice || 0n;
            total += rc.gasUsed * price;
            counted++;
          }
        } catch (_e) { /* skip */ }
      }
      if (!current(stamp)) return;
      const val = Number(ethers.formatUnits(total, 18));
      gasCache = { at: Date.now(), text: val.toFixed(6) + ' USDC · last ' + counted + ' tx', running: false };
      const el = $id('aiw-stat-gas');
      if (el) el.textContent = gasCache.text;
    } catch (_e) { /* ignore */ } finally { gasCache.running = false; }
  }

  function renderHistoryStats() {
    const box = $id('aiw-hist-stats');
    if (!box) return;
    const executed = intents.filter(function (i) { return i.status === 'executed'; }).length;
    const failed = intents.filter(function (i) { return i.status === 'failed' || i.status === 'rejected'; }).length;
    const pending = intents.filter(function (i) { return ['validating', 'approved', 'executing'].indexOf(i.status) !== -1; }).length;
    const onchain = history.filter(function (h) { return h.txHash; }).length;
    let auditTotal = 0;
    try { if (typeof AgentAudit !== 'undefined') auditTotal = AgentAudit.count || 0; } catch (_e) { /* ignore */ }
    function stat(label, value, color) {
      return '<div style="flex:1;min-width:90px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">' + esc(label) + '</div><div style="font-size:14px;font-weight:700;color:' + (color || 'var(--text)') + '">' + esc(String(value)) + '</div></div>';
    }
    box.innerHTML =
      stat('Total Intents', intents.length) +
      stat('Executed', executed, 'var(--green)') +
      stat('Failed / Rejected', failed, failed ? 'var(--red)' : 'var(--text)') +
      stat('Pending', pending, pending ? 'var(--yellow)' : 'var(--text)') +
      stat('Local On-chain Txs', onchain, 'var(--blue)') +
      stat('Agent Audit Ops', auditTotal, 'var(--purple)') +
      '<div style="flex:1.6;min-width:150px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">Gas Spent (real, from receipts)</div><div id="aiw-stat-gas" style="font-size:11px;font-weight:600;color:var(--teal);margin-top:2px">calculating…</div></div>';
    computeGasSpent();
  }


  /* ══════════════════════════════════════════════════════════════════
     PORTFOLIO (read-only)
     ══════════════════════════════════════════════════════════════════ */
  let portfolioRequest = 0;
  function portfolioTotal() {
    if (portfolioCache.scope !== owner || Date.now()-portfolioCache.at >= 30000 ||
        portfolioCache.provider !== getProvider()) return null;
    const connected = portfolioCache.rows.filter(r=>r.addr);
    if (!connected.length || connected.some(r=>!r.complete)) return null;
    const byAddress = new Map(connected.map(r=>[r.addr.toLowerCase(),r.totalUsd]));
    return [...byAddress.values()].reduce((total,n)=>total+n,0);
  }
  function portfolioLabel() {
    const usd = portfolioTotal();
    return usd === null ? '—' : fmtUsd(usd);
  }
  async function refreshPortfolio(force) {
    const stamp = epoch, rpc = getProvider();
    var box = $id('aiw-portfolio-body');
    if (!box) return;
    if (!force && portfolioTotal() !== null) { renderPortfolio(); return; }
    if (portfolioCache.rows.length) renderPortfolio();
    else if (box) box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">Loading portfolio data…</div>';
    var rows = [];
    var wallets = [
      { label: 'Personal Wallet', addr: personalAddr(), tag: 'personal' },
      { label: 'Circle AI Smart Wallet', addr: agentAddr(), tag: 'agent' }
    ];

    const ticket = ++portfolioRequest;
    const activeRead = ()=>current(stamp) && ticket === portfolioRequest && rpc === getProvider();
    // Reuse a read when one address fills both roles.
    for (var w = 0; w < wallets.length; w++) {
      var entry = { label: wallets[w].label, tag: wallets[w].tag, addr: wallets[w].addr, tokens: [], totalUsd: 0 };
      if (entry.addr) {
        const shared = rows.find(r=>r.addr?.toLowerCase() === entry.addr.toLowerCase());
        if (shared) {
          rows.push({...entry,tokens:shared.tokens,totalUsd:shared.totalUsd,complete:shared.complete});
          continue;
        }
        const tokens = arcTokens();
        const symbols = Object.keys(tokens);
        let batch;
        if (typeof Multicall !== 'undefined' && rpc && F.chain() === 5042 && symbols.length > 1) {
          try {
            const network = rpc.send ? await rpc.send('eth_chainId',[]) : (await rpc.getNetwork()).chainId;
            if (!activeRead()) return;
            if (Number(network) === 5042) batch = await Multicall.batchBalances(rpc,entry.addr,symbols.map(s=>tokens[s]));
          } catch (_) { /* readAtoms below independently verifies the provider */ }
        }
        for (const [i,sym] of symbols.entries()) {
          if (!activeRead()) return;
          const digits = Number(tokens[sym].decimals);
          const raw = batch?.length ? (batch[i]?.error ? null : batch[i]?.balance) : await readAtoms(entry.addr,sym,!!force);
          if (typeof raw !== 'bigint' || raw < 0n || !Number.isInteger(digits) || digits < 0 || digits > 77) continue;
          const exact = F.format(raw,digits), bal = Number(exact);
          const usd = bal * usdRate(sym);
          entry.tokens.push({sym,exact,bal,usd});
          entry.totalUsd += usd;
        }
        entry.complete = symbols.length > 0 && entry.tokens.length === symbols.length;
        if (!entry.complete) entry.totalUsd = null;
      }
      rows.push(entry);
    }
    if (!activeRead()) return;
    portfolioCache = { at: Date.now(), rows, scope:owner, provider:rpc };
    // Update FinancialContext bridge for Autonoma to read
    try {
      var snap = { personal: {}, agent: {}, totalUsd: portfolioTotal(), at: Date.now() };
      rows.forEach(function(r) {
        var target = r.tag === 'agent' ? snap.agent : snap.personal;
        r.tokens.forEach(function(tok) { target[tok.sym] = tok.bal; });
      });
      if (typeof FinancialContext !== 'undefined' && FinancialContext.updatePortfolioSnapshot) {
        FinancialContext.updatePortfolioSnapshot(snap);
      }
    } catch (_e) {}
    renderPortfolio(); renderMission(); renderPortfolioIntelligence();
  }

  /* ══════════════════════════════════════════════════════════════════
     FUND AI WALLET WIZARD — Personal → AI with allocation
     Steps: asset → amount → allocate → review → approve → transfer
     Reuses depositToAgent (no new funding flow).
     ══════════════════════════════════════════════════════════════════ */
  const wiz = { step: 0, asset: 'USDC', amount: 0, locked: 0, automation: 0, treasury: 0, approved: false, busy: false };

  function wizOpen() {
    if (emergencyStop) { notify('Emergency Stop active — funding wizard frozen', 'error'); return; }
    wiz.step = 1; wiz.asset = 'USDC'; wiz.amount = 0; wiz.locked = 0; wiz.automation = 0; wiz.treasury = 0; wiz.approved = false; wiz.busy = false;
    const m = $id('aiw-wiz-modal');
    if (m) m.classList.add('open');
    renderWizard();
  }
  function wizClose() {
    const m = $id('aiw-wiz-modal');
    if (m) m.classList.remove('open');
    wiz.step = 0;
  }
  function wizBack() { if (wiz.step > 1 && !wiz.busy) { wiz.step--; renderWizard(); } }
  async function wizNext() {
    if (wiz.busy) return;
    const stamp = epoch;
    if (wiz.step === 1) { wiz.asset = ($id('aiw-wiz-asset') || {}).value || 'USDC'; }
    if (wiz.step === 2) {
      try {wiz.amount = F.decimal($id('aiw-wiz-amount')?.value,F.units[wiz.asset]);}
      catch(e){notify(e.message,'error'); return;}
    }
    if (wiz.step === 3) {
      const digits = F.units[wiz.asset];
      try {
        for (const field of ['locked','automation','treasury'])
          wiz[field] = F.decimal($id('aiw-wiz-'+field)?.value || 0,digits,true);
      } catch(e){notify(e.message,'error');return;}
      const units = value=>F.atomic(value,digits);
      if (units(wiz.locked)+units(wiz.automation)+units(wiz.treasury)>units(wiz.amount)) { notify('Allocations exceed the deposit amount', 'error'); return; }
      // [A7 FIX] Validate on-chain personal wallet balance before proceeding to review
      wiz.step = 4; renderWizard(); // show review while loading
      const persBal = await readAtoms(personalAddr(),wiz.asset,true);
      if (!current(stamp)) return;
      if (persBal === null) { notify('Cannot verify Personal Wallet balance (RPC) — try again', 'error'); wiz.step = 3; renderWizard(); return; }
      if (persBal < units(wiz.amount)) { notify('Insufficient balance: ' + F.format(persBal,digits) + ' ' + wiz.asset + ' in Personal Wallet (need ' + wiz.amount + ')', 'error'); wiz.step = 3; renderWizard(); return; }
      return; // wizNext will be called again by user clicking Next on review
    }
    if (wiz.step === 5) {
      if (!wiz.approved) { notify('Tick the approval checkbox first', 'error'); return; }
      wiz.step = 6; renderWizard();
      wiz.busy = true;
      try {
        const ok = await depositToAgent(wiz.asset, wiz.amount);
        if (ok && current(stamp)) {
          const digits = F.units[wiz.asset];
          const plus = (a,b)=>F.format(F.atomic(a || 0,digits)+F.atomic(b,digits),digits);
          const v = vault[wiz.asset] || { locked: 0, automation: 0, treasury: 0 };
          vault[wiz.asset] = {
            locked: plus(v.locked,wiz.locked),
            automation: plus(v.automation,wiz.automation),
            treasury: plus(v.treasury,wiz.treasury)
          };
          lsSave(K.vault, vault);
          pushHistory({ kind: 'vault', status: 'wizard_funded', reason: wiz.amount + ' ' + wiz.asset + ' → locked ' + wiz.locked + ' / automation ' + wiz.automation + ' / treasury ' + wiz.treasury + ' / operational ' + (wiz.amount - wiz.locked - wiz.automation - wiz.treasury).toFixed(2) });
          renderVaultPanel(); renderPortfolioIntelligence(); renderHistory();
        } else {
          notify('Allocation NOT applied — the deposit did not confirm', 'error');
        }
      } finally { wiz.busy = false; }
      wizClose();
      return;
    }
    wiz.step = Math.min(6, wiz.step + 1);
    renderWizard();
  }
  function wizApprove(el) { wiz.approved = !!(el && el.checked); }

  function renderWizard() {
    const box = $id('aiw-wiz-body');
    const stepEl = $id('aiw-wiz-step');
    if (!box) return;
    if (stepEl) stepEl.textContent = 'Step ' + wiz.step + ' of 6';
    const opBal = wiz.amount - wiz.locked - wiz.automation - wiz.treasury;
    const steps = {
      1: '<div class="swap-label">Select Asset</div><select class="cinput" id="aiw-wiz-asset" style="width:100%;cursor:pointer"><option' + (wiz.asset === 'USDC' ? ' selected' : '') + '>USDC</option><option' + (wiz.asset === 'EURC' ? ' selected' : '') + '>EURC</option><option' + (wiz.asset === 'cirBTC' ? ' selected' : '') + '>cirBTC</option></select><div style="font-size:8.5px;color:var(--muted2);margin-top:6px">USDC and EURC are the primary assets. Deposits run on Arc Mainnet.</div>',
      2: '<div class="swap-label">Enter Amount (' + esc(wiz.asset) + ')</div><input class="cinput" id="aiw-wiz-amount" type="number" min="0" step="0.01" value="' + (wiz.amount || '') + '" placeholder="0.00" style="width:100%"/>',
      3: '<div class="swap-label">Allocate Funds (' + esc(String(wiz.amount)) + ' ' + esc(wiz.asset) + ')</div>' +
        '<div style="display:flex;flex-direction:column;gap:6px;margin-top:4px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span style="font-size:9.5px;color:var(--muted2)">Locked Balance (AI cannot spend)</span><input class="cinput" id="aiw-wiz-locked" type="number" min="0" value="' + wiz.locked + '" style="width:90px"/></div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span style="font-size:9.5px;color:var(--muted2)">Automation Balance (schedules only)</span><input class="cinput" id="aiw-wiz-automation" type="number" min="0" value="' + wiz.automation + '" style="width:90px"/></div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span style="font-size:9.5px;color:var(--muted2)">Treasury Allocation</span><input class="cinput" id="aiw-wiz-treasury" type="number" min="0" value="' + wiz.treasury + '" style="width:90px"/></div>' +
        '<div style="font-size:8.5px;color:var(--muted2)">Remainder becomes <b style="color:var(--text)">Operational Balance</b> (AI spendable). Gas reserve is managed in Vault &amp; Gas.</div></div>',
      4: '<div class="swap-label">Review</div><div style="font-size:10px;display:flex;flex-direction:column;gap:4px;margin-top:4px">' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Flow</span><span style="color:var(--text)">Personal Wallet → AI Smart Wallet</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Asset / Amount</span><span style="color:var(--text)">' + esc(String(wiz.amount)) + ' ' + esc(wiz.asset) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Operational</span><span style="color:var(--green)">' + opBal.toFixed(2) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Locked</span><span style="color:var(--text)">' + String(wiz.locked) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Automation</span><span style="color:var(--text)">' + String(wiz.automation) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Treasury</span><span style="color:var(--text)">' + String(wiz.treasury) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Destination</span><span style="color:var(--text);font-family:monospace">' + esc(short(agentAddr() || '—')) + '</span></div></div>',
      5: '<div class="swap-label">Approve</div><label style="display:flex;gap:8px;align-items:flex-start;font-size:9.5px;color:var(--muted2);cursor:pointer;margin-top:4px"><input type="checkbox" onchange="AIWallet.wizApprove(this)" style="margin-top:2px"/> I authorize transferring ' + esc(String(wiz.amount)) + ' ' + esc(wiz.asset) + ' from my Personal Wallet to the AI Smart Wallet with the allocation above. My wallet will ask for a signature.</label>',
      6: '<div style="font-size:10px;color:var(--text);display:flex;align-items:center;gap:8px"><i class="ti ti-loader" style="color:var(--yellow)"></i>Transferring on-chain — confirm in your wallet…</div>'
    };
    box.innerHTML = steps[wiz.step] || '';
    const back = $id('aiw-wiz-back');
    const next = $id('aiw-wiz-next');
    if (back) back.style.visibility = wiz.step > 1 && wiz.step < 6 ? 'visible' : 'hidden';
    if (next) {
      next.style.display = wiz.step === 6 ? 'none' : '';
      next.textContent = wiz.step === 5 ? 'Approve & Transfer' : 'Next';
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 3 RENDERS — Vault & Gas panel, Portfolio Intelligence,
     Schedule dashboard, Automation stats (all real data)
     ══════════════════════════════════════════════════════════════════ */
  function renderVaultPanel() {
    const vb = $id('aiw-vault-body');
    if (vb) {
      const token = ($id('aiw-vault-token') || {}).value || 'USDC';
      const vv = vaultView(token);
      const fmtB = function (n) { return n === null ? '—' : n.toFixed(2) + ' ' + token; };
      function bRow(label, val, color, note) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px solid rgba(255,255,255,.03);font-size:10px">' +
          '<span style="color:var(--muted2)">' + esc(label) + ' <span style="font-size:8px">' + esc(note || '') + '</span></span>' +
          '<span style="font-weight:700;color:' + color + '">' + esc(val) + '</span></div>';
      }
      vb.innerHTML =
        bRow('Real On-Chain Balance', fmtB(vv.real), 'var(--text)', '') +
        bRow('Operational Balance', fmtB(vv.operational), 'var(--green)', '· AI spendable') +
        bRow('Locked Balance', fmtB(vv.locked), 'var(--red)', '· AI cannot spend') +
        bRow('Automation Balance', fmtB(vv.automation), 'var(--blue)', '· schedules only') +
        bRow('Treasury Allocation', fmtB(vv.treasury), 'var(--purple)', '· treasury ops only') +
        (vv.overAllocated ? '<div style="font-size:8.5px;color:var(--red);margin-top:5px"><i class="ti ti-alert-triangle"></i> Allocations exceed the real balance — reduce them.</div>' : '') +
        '<div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:8px">' +
        '<div><div class="swap-label">Locked</div><input class="cinput" id="aiw-vault-locked" type="number" min="0" value="' + vv.locked + '" style="width:80px"/></div>' +
        '<div><div class="swap-label">Automation</div><input class="cinput" id="aiw-vault-automation" type="number" min="0" value="' + vv.automation + '" style="width:80px"/></div>' +
        '<div><div class="swap-label">Treasury</div><input class="cinput" id="aiw-vault-treasury" type="number" min="0" value="' + vv.treasury + '" style="width:80px"/></div>' +
        '<button class="btn primary" style="font-size:9px;align-self:flex-end" onclick="AIWallet.setVaultAlloc()">Save Allocation</button></div>' +
        '<div style="font-size:8px;color:var(--muted2);margin-top:5px">Allocations are validated against the real on-chain balance before saving. Frozen while Emergency Stop is active.</div>';
    }
    const gb = $id('aiw-gas-body');
    if (gb) {
      gb.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">Reading on-chain gas balance…</div>';
      gasStatus(false).then(function (g) {
        const el = $id('aiw-gas-body');
        if (!el) return;
        const stColor = { healthy: 'var(--green)', warning: 'var(--yellow)', critical: 'var(--red)', unknown: 'var(--muted2)' }[g.status];
        el.innerHTML =
          '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
          '<div style="flex:1;min-width:110px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">Gas Balance (native)</div><div style="font-size:13px;font-weight:700;color:var(--text)">' + (g.bal === null ? 'RPC unavailable' : g.bal.toFixed(4) + ' USDC') + '</div></div>' +
          '<div style="flex:1;min-width:90px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">Gas Health</div><div style="font-size:13px;font-weight:700;color:' + stColor + ';text-transform:capitalize">' + esc(g.status) + '</div></div>' +
          '<div style="flex:1;min-width:90px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">Min Reserve</div><div style="font-size:13px;font-weight:700;color:var(--text)">' + (gasCfg.customReserve?esc(gasCfg.minReserve)+' USDC':'Auto · per transfer') + '</div></div>' +
          '<div style="flex:1;min-width:110px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">Est. Capacity</div><div style="font-size:13px;font-weight:700;color:var(--text)">' + (g.capacity === null ? 'no tx data yet' : '~' + g.capacity + ' txs') + '</div></div>' +
          '<div style="flex:1;min-width:110px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">Est. Runtime</div><div style="font-size:13px;font-weight:700;color:var(--text)">' + (g.runtimeDays === null ? 'no tx data yet' : '~' + g.runtimeDays + ' days') + '</div></div></div>' +
          '<div style="font-size:9px;color:var(--muted2)">Consumption (real receipts): today <b style="color:var(--text)">' + g.sums.today.toFixed(6) + '</b> · week <b style="color:var(--text)">' + g.sums.week.toFixed(6) + '</b> · month <b style="color:var(--text)">' + g.sums.month.toFixed(6) + '</b> USDC</div>' +
          '<div style="display:flex;gap:7px;align-items:flex-end;margin-top:7px;flex-wrap:wrap">' +
          '<div><div class="swap-label">Extra reserve (USDC) · blank for auto</div><input class="cinput" id="aiw-gas-minreserve" type="number" min="0" step="any" placeholder="Auto" value="' + (gasCfg.customReserve?esc(gasCfg.minReserve):'') + '" style="width:90px"/></div>' +
          '<button class="btn" style="font-size:9px" onclick="AIWallet.saveGasCfg()">Save</button>' +
          '<span style="font-size:8px;color:var(--muted2)">Supported chains: Arc Mainnet (agent executes here) · cross-chain via existing Bridge</span></div>';
      });
    }
    const tb = $id('aiw-topup-body');
    if (tb) {
      tb.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 0">' +
        '<span style="font-size:10px;color:var(--muted2)">Auto Top-Up</span>' +
        '<span class="stg-toggle ' + (gasCfg.topupEnabled ? 'on' : '') + '" style="min-width:44px" onclick="AIWallet.toggleTopup()"></span></div>' +
        '<div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:5px">' +
        '<div><div class="swap-label">Threshold (USDC)</div><input class="cinput" id="aiw-topup-threshold" type="number" min="0" step="0.1" value="' + gasCfg.topupThreshold + '" style="width:90px"/></div>' +
        '<div><div class="swap-label">Top-Up Amount</div><input class="cinput" id="aiw-topup-amount" type="number" min="0" step="0.1" value="' + gasCfg.topupAmount + '" style="width:90px"/></div>' +
        '<div><div class="swap-label">Source</div><select class="cinput" id="aiw-topup-source" style="width:150px;cursor:pointer">' +
        '<option value="personal"' + (gasCfg.topupSource === 'personal' ? ' selected' : '') + '>Personal Wallet</option>' +
        '<option value="vault"' + (gasCfg.topupSource === 'vault' ? ' selected' : '') + '>Treasury Vault</option>' +
        '<option value="reserve"' + (gasCfg.topupSource === 'reserve' ? ' selected' : '') + '>AI Wallet Reserve</option></select></div>' +
        '<div><div class="swap-label">Policy</div><select class="cinput" id="aiw-topup-policy" style="width:140px;cursor:pointer">' +
        '<option value="manual"' + (gasCfg.topupPolicy === 'manual' ? ' selected' : '') + '>Manual Approval</option>' +
        '<option value="notify"' + (gasCfg.topupPolicy === 'notify' || gasCfg.topupPolicy === 'automatic' ? ' selected' : '') + '>Notify Only (no auto-move)</option></select></div></div>' +
        '<div style="display:flex;gap:6px;margin-top:8px">' +
        '<button class="btn" style="font-size:9px" onclick="AIWallet.saveGasCfg()">Save Config</button>' +
        '<button class="btn primary" style="font-size:9px" onclick="AIWallet.topupNow()"><i class="ti ti-gas-station"></i>Top Up Now</button></div>' +
        '<div style="font-size:8px;color:var(--muted2);margin-top:5px">Funds never move without your authorization — Personal Wallet top-ups always require your signature. Balances are validated before execution. Frozen under Emergency Stop.</div>';
    }
  }

  function renderPortfolioIntelligence() {
    const box = $id('aiw-pi-body');
    if (!box) return;
    const vUS = vaultView('USDC');
    const vEU = vaultView('EURC');
    const aiAvail = (vUS.operational === null ? 0 : vUS.operational * usdRate('USDC')) + (vEU.operational === null ? 0 : vEU.operational * usdRate('EURC'));
    const lockedUsd = vUS.locked * usdRate('USDC') + vEU.locked * usdRate('EURC');
    let scheds = [];
    try { if (typeof ScheduleEngine !== 'undefined') scheds = ScheduleEngine.getAll(); } catch (_e) { /* ignore */ }
    const now = Date.now();
    const week = scheds.filter(function (s) { return s.status === 'Active' && s.nextRun && new Date(s.nextRun).getTime() <= now + 604800000; });
    const upcomingUsd = week.reduce(function (s, x) { return s + (Number(x.total || x.amount) || 0) * usdRate(x.token || 'USDC'); }, 0);
    const mine = scheds.filter(function (s) { return s.createdBy === 'aiwallet'; });
    const activeAuto = mine.filter(function (s) { return s.status === 'Active'; }).length;
    const monthCost = mine.filter(function (s) { return s.status === 'Active' && s.freq !== 'once'; }).reduce(function (s, x) {
      const per = (Number(x.amount) || 0) * usdRate(x.token || 'USDC');
      const mult = { daily: 30, weekly: 4.3, biweekly: 2.15, monthly: 1 }[x.freq] || 1;
      return s + per * mult;
    }, 0);
    let healthPts = 0;
    try { if (agentAddr()) healthPts += 25; } catch (_e) { /* ignore */ }
    try {
      var _hPaused = false;
      if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) _hPaused = SecureSignerProvider.isPaused();
      else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) _hPaused = AgentWalletManager.isPaused();
      if (!_hPaused && agentAddr()) healthPts += 20;
    } catch (_e) { /* ignore */ }
    try { if (typeof AgentAuthorization !== 'undefined' && AgentAuthorization.getAuthSummary().hasAuthorization) healthPts += 20; } catch (_e) { /* ignore */ }
    if (!emergencyStop) healthPts += 15;
    if (nativeCache.bal !== null && nativeCache.bal >= gasCfg.minReserve) healthPts += 20;
    function pi(label, value, color) {
      return '<div style="flex:1;min-width:105px;background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px"><div class="st-lbl">' + esc(label) + '</div><div style="font-size:12.5px;font-weight:700;color:' + (color || 'var(--text)') + '">' + esc(String(value)) + '</div></div>';
    }
    box.innerHTML =
      pi('Total Portfolio', portfolioLabel(), 'var(--green)') +
      pi('AI Available', vUS.operational === null || vEU.operational === null ? '—' : fmtUsd(aiAvail), 'var(--blue)') +
      pi('Locked', fmtUsd(lockedUsd), 'var(--red)') +
      pi('Gas Balance', nativeCache.bal === null ? '—' : nativeCache.bal.toFixed(4) + ' USDC', 'var(--teal)') +
      pi('Upcoming 7d', fmtUsd(upcomingUsd) + ' · ' + week.length + ' ops', 'var(--yellow)') +
      pi('Monthly Automation Cost', fmtUsd(monthCost), 'var(--purple)') +
      pi('Monthly Spending', fmtUsd(spentUsdSince(2592000000))) +
      pi('AI Health Score', healthPts + '/100', healthPts >= 70 ? 'var(--green)' : healthPts >= 40 ? 'var(--yellow)' : 'var(--red)') +
      pi('Automations', activeAuto + ' active' + (emergencyStop ? ' · FROZEN' : ''), emergencyStop ? 'var(--red)' : 'var(--text)');
  }

  function renderSchedDash() {
    const box = $id('aiw-sched-dash');
    if (!box) return;
    let all = [];
    try { if (typeof ScheduleEngine !== 'undefined') all = ScheduleEngine.getAll(); } catch (_e) { /* ignore */ }
    const now = new Date();
    const endToday = new Date(now); endToday.setHours(23, 59, 59, 999);
    const endTomorrow = new Date(endToday.getTime() + 86400000);
    const active = all.filter(function (s) { return s.status === 'Active' && s.nextRun; });
    const groups = {
      "Today's Tasks": active.filter(function (s) { return new Date(s.nextRun) <= endToday; }),
      "Tomorrow's Tasks": active.filter(function (s) { const d = new Date(s.nextRun); return d > endToday && d <= endTomorrow; }),
      'Upcoming Tasks': active.filter(function (s) { return new Date(s.nextRun) > endTomorrow; })
    };
    const avg = avgGasPerTx();
    let html = '';
    Object.keys(groups).forEach(function (label) {
      const list = groups[label];
      html += '<div class="st-lbl" style="margin-top:6px">' + esc(label) + ' (' + list.length + ')</div>';
      if (!list.length) { html += '<div style="font-size:8.5px;color:var(--muted2);padding:3px 0">None.</div>'; return; }
      list.slice(0, 6).forEach(function (s) {
        html += '<div style="display:flex;align-items:center;gap:7px;padding:5px 8px;border:1px solid var(--border);border-radius:6px;margin-top:4px;background:rgba(0,0,0,.15);font-size:9px">' +
          '<span style="color:var(--text);font-weight:600">' + esc(String(s.amount)) + ' ' + esc(s.token) + '</span>' +
          '<span style="color:var(--muted2)">' + esc(s.type) + '</span>' +
          '<span style="color:var(--muted2)">' + esc(new Date(s.nextRun).toLocaleString()) + '</span>' +
          '<span class="chip" style="border:1px solid var(--border);color:var(--purple)">' + (s.createdBy === 'aiwallet' ? 'AI Smart Wallet' : 'Circle AI Smart Wallet') + '</span>' +
          '<span style="margin-left:auto;color:var(--muted2)">gas ' + (avg ? '~' + avg.toFixed(6) : '—') + '</span></div>';
      });
    });
    const failed = [];
    const completed = [];
    all.forEach(function (s) {
      (s.executionHistory || []).slice(-5).forEach(function (h) {
        (h.status === 'executed' ? completed : failed).push({ s: s, h: h });
      });
    });
    html += '<div class="st-lbl" style="margin-top:8px">Recent Executions (' + completed.length + ' ok · ' + failed.length + ' failed)</div>';
    completed.slice(-4).reverse().forEach(function (x) {
      html += '<div style="font-size:8.5px;color:var(--muted2);padding:2px 0"><span style="color:var(--green)">✓</span> ' + esc(x.h.amount + ' ' + x.h.token + ' · ' + x.h.type + ' · ' + new Date(x.h.timestamp).toLocaleString()) + (x.h.agent ? ' · by ' + esc(short(x.h.agent)) : '') + '</div>';
    });
    if (!completed.length) html += '<div style="font-size:8.5px;color:var(--muted2)">No executions recorded yet.</div>';
    box.innerHTML = html;
  }

  const TIMELINE_STEPS = ['Created', 'Authorized', 'Queued', 'Executing', 'Completed'];
  function timelineIdx(status) {
    return { validating: 0, approved: 1, executing: 3, executed: 4, rejected: 1, failed: 3, cancelled: 1 }[status] || 0;
  }
  function timelineHtml(it) {
    const idx = timelineIdx(it.status);
    const dead = it.status === 'rejected' || it.status === 'failed' || it.status === 'cancelled';
    return '<div style="display:flex;align-items:center;gap:3px;margin-top:4px;flex-wrap:wrap">' + TIMELINE_STEPS.map(function (s, i) {
      let color = 'var(--muted)';
      if (i < idx) color = 'var(--green)';
      else if (i === idx) color = dead ? 'var(--red)' : (it.status === 'executed' ? 'var(--green)' : 'var(--yellow)');
      return '<span style="font-size:7.5px;color:' + color + '">' + s + '</span>' + (i < TIMELINE_STEPS.length - 1 ? '<span style="font-size:7.5px;color:var(--muted)">→</span>' : '');
    }).join('') + '</div>';
  }

  function renderAutoStats() {
    const box = $id('aiw-autostats');
    if (!box) return;
    let mine = [];
    try { if (typeof ScheduleEngine !== 'undefined') mine = ScheduleEngine.getAll().filter(function (s) { return s.createdBy === 'aiwallet'; }); } catch (_e) { /* ignore */ }
    const cats = [
      { label: 'Recurring Payments', match: function (s) { return s.type === 'payment' && s.freq !== 'once'; } },
      { label: 'Payroll / MultiSend', match: function (s) { return s.type === 'multisend'; } },
      { label: 'Scheduled Swaps', match: function (s) { return s.type === 'swap'; } },
      { label: 'Crosschain / Bridge', match: function (s) { return s.type === 'bridge' || s.type === 'crosschain'; } },
      { label: 'One-time / Custom', match: function (s) { return s.type === 'payment' && s.freq === 'once'; } }
    ];
    const vUS = vaultView('USDC');
    let html = '';
    cats.forEach(function (c) {
      const list = mine.filter(c.match);
      if (!list.length) return;
      const totalRuns = list.reduce(function (s, x) { return s + (x.execCount || 0); }, 0);
      const processed = list.reduce(function (s, x) {
        return s + (x.executionHistory || []).reduce(function (a, h) { return a + (Number(h.amount) || 0); }, 0);
      }, 0);
      const next = list.filter(function (x) { return x.status === 'Active' && x.nextRun; }).map(function (x) { return new Date(x.nextRun).getTime(); }).sort()[0];
      const last = list.map(function (x) { return x.lastExecuted ? new Date(x.lastExecuted).getTime() : 0; }).sort().reverse()[0];
      let permOk = false;
      try { if (typeof AgentAuthorization !== 'undefined') permOk = AgentAuthorization.hasOperationAuth(list[0].type === 'multisend' ? 'multisend' : list[0].type === 'payment' ? 'payment' : list[0].type); } catch (_e) { /* ignore */ }
      html += '<div style="border:1px solid var(--border);border-radius:6px;padding:8px;margin-bottom:6px;background:rgba(0,0,0,.15)">' +
        '<div style="display:flex;align-items:center;gap:6px"><span style="font-size:10px;font-weight:600;color:var(--text)">' + esc(c.label) + '</span>' +
        '<span class="chip" style="border:1px solid var(--border);color:' + (permOk ? 'var(--green)' : 'var(--yellow)') + '">' + (permOk ? 'authorized' : 'no grant') + '</span>' +
        '<span style="margin-left:auto;font-size:8.5px;color:var(--muted2)">' + list.length + ' automation(s)</span></div>' +
        '<div style="font-size:8.5px;color:var(--muted2);margin-top:3px">Runs: ' + totalRuns + ' · Processed: ' + processed.toFixed(2) + ' · Allocation avail: ' + (vUS.automation + (vUS.operational || 0)).toFixed(2) + ' USDC · Daily cap: ' + fmtUsd(limits.dailyUsd) +
        ' · Next: ' + (next ? new Date(next).toLocaleString() : '—') + ' · Last: ' + (last ? new Date(last).toLocaleString() : 'never') + '</div></div>';
    });
    if (!html) html = '<div style="font-size:9px;color:var(--muted2)">No AI Smart Wallet automations yet — create one below.</div>';
    box.innerHTML = html;
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 4 · AI APPROVAL CENTER — centralizes every request that
     needs explicit user approval. Never bypasses security layers.
     ══════════════════════════════════════════════════════════════════ */
  function saveApprovals() {
    if (approvals.length > 50) approvals.length = 50;
    lsSave(K.approvals, approvals);
  }

  function queueApproval(type, title, detail, payload) {
    const a = {
      id: 'APR-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      type: type, title: title, detail: detail, payload: payload || {},
      status: 'pending', createdAt: Date.now()
    };
    approvals.unshift(a);
    saveApprovals();
    pushHistory({ kind: 'approval', status: 'queued', reason: title });
    renderApprovals(); renderMission(); updatePendingBadge();
    return a.id;
  }

  const deciding = new Set();
  async function approveRequest(id) {
    if (deciding.has(id)) return;
    deciding.add(id);
    try {
      const stamp = epoch;
      const run = ()=>current(stamp) && applyRequest(id,stamp);
      return await (window.navigator?.locks ? navigator.locks.request('aiw-approval:'+owner+':'+id,run) : run());
    } finally { deciding.delete(id); }
  }
  async function applyRequest(id,stamp) {
    if (lsLoad(K.approvals,[]).find(x=>x.id===id)?.status !== 'pending') return;
    const a = approvals.find(function (x) { return x.id === id; });
    if (!a || a.status !== 'pending') return;
    if (emergencyStop) { notify('Emergency Stop active — approvals frozen', 'error'); return; }
    try {
      if (a.type === 'permission_change') {
        if (typeof AgentAuthorization === 'undefined') { notify('Permission engine unavailable', 'error'); return; }
        return beginGrant(null,a);
      } else if (a.type === 'intent_execute') {
        if (!await executeIntent(a.payload.intentId) || !current(stamp)) return;
        a.result = 'scheduled';
      } else if (a.type === 'vault_change') {
        const p = a.payload;
        if (!await vaultApply(p.token, p.changes, 'approved via Approval Center') || !current(stamp)) return;
        a.result = 'vault updated';
      } else if (a.type === 'schedule_create') {
        if (typeof ScheduleEngine === 'undefined') { notify('ScheduleEngine unavailable', 'error'); return; }
        const s = ScheduleEngine.create(Object.assign({ createdBy: 'aiwallet' }, a.payload.sched));
        a.result = 'schedule ' + s.id + ' created';
        pushHistory({ kind: 'observed', status: 'created', schedId: s.id, source: 'approval-center', op: s.type, amount: s.amount, token: s.token });
      } else if (a.type === 'pause_automations') {
        let n = 0;
        try {
          ScheduleEngine.getAll().forEach(function (s) {
            if (s.createdBy === 'aiwallet' && s.status === 'Active') { ScheduleEngine.update(s.id, { status: 'Paused' }); n++; }
          });
        } catch (_e) { /* ignore */ }
        a.result = n + ' automation(s) paused';
        pushHistory({ kind: 'security', status: 'ai_wallet_paused', reason: 'assistant request — ' + n + ' automations' });
      } else if (a.type === 'workflow_run') {
        const acts = a.payload.actions || [];
        const outs = [];
        for (const [step,ac] of acts.entries()) {
          if (!current(stamp) || emergencyStop) return;
          const key = a.id + '-' + step;
          if (ac.type === 'create_intent') {
            const iid = submitIntent({...ac.intent,idempotencyKey:key});
            outs.push(iid ? 'intent ' + iid : 'intent rejected');
          } else if (ac.type === 'vault_allocate') {
            const updated = await vaultApply(ac.token, ac.changes, 'workflow ' + a.payload.workflowId);
            if (!current(stamp)) return;
            outs.push(updated ? 'vault updated' : 'allocation not applied');
          } else if (ac.type === 'create_schedule' && typeof ScheduleEngine !== 'undefined') {
            const ns = ScheduleEngine.create({...ac.sched,createdBy:'aiwallet',id:'SCH-'+key,scope:owner});
            outs.push(ns ? 'schedule ' + ns.id : 'schedule not created');
          } else outs.push('action unavailable');
        }
        a.result = outs.join(' · ') || 'no transactional actions';
        wfLog(a.payload.workflowId, 'approval results: ' + a.result);
      }
      a.status = 'approved'; a.decidedAt = Date.now();
      saveApprovals();
      notify('Request ' + a.id + ' approved', 'success');
    } catch (e) { notify('Approval failed: ' + (e.message || e), 'error'); }
    renderApprovals(); renderPermissions(); renderMission(); renderTimeline(); updatePendingBadge();
    renderVaultPanel(); renderScheduled(); renderWorkflows();
  }

  function rejectRequest(id) {
    if (deciding.has(id)) return;
    const a = approvals.find(function (x) { return x.id === id; });
    if (!a || a.status !== 'pending') return;
    a.status = 'rejected'; a.decidedAt = Date.now();
    saveApprovals();
    pushHistory({ kind: 'approval', status: 'rejected', reason: a.title });
    renderApprovals(); renderMission(); renderTimeline(); updatePendingBadge();
  }

  function renderApprovals() {
    // [L5 FIX] Auto-expire pending approvals older than 48 hours
    var cutoff = Date.now() - 172800000; // 48h
    var expiredCount = 0;
    for(var i = approvals.length - 1; i >= 0; i--){
      if(approvals[i].status === 'pending' && approvals[i].createdAt < cutoff){
        approvals[i].status = 'expired';
        approvals[i].decidedAt = Date.now();
        expiredCount++;
      }
    }
    if(expiredCount > 0){
      saveApprovals();
      pushHistory({ kind: 'approval', status: 'auto_expired', reason: expiredCount + ' approval(s) expired (>48h)' });
    }
    const box = $id('aiw-approvals-body');
    if (!box) return;
    const pendingAppr = approvals.filter(function (a) { return a.status === 'pending'; });
    const awaitingIntents = intents.filter(function (i) { return i.status === 'approved'; });
    const validatingIntents = intents.filter(function (i) { return i.status === 'validating'; });
    let html = '';
    if (pendingAppr.length) {
      html += '<div class="st-lbl">Pending Requests (' + pendingAppr.length + ')</div>';
      pendingAppr.forEach(function (a) {
        html += '<div style="border:1px solid var(--border);border-radius:6px;padding:8px;margin-top:5px;background:rgba(0,0,0,.15)">' +
          '<div style="display:flex;align-items:center;gap:6px"><span class="chip chip-p">' + esc(a.type.replace('_', ' ')) + '</span>' +
          '<span style="font-size:10px;font-weight:600;color:var(--text)">' + esc(a.title) + '</span>' +
          '<span style="margin-left:auto;display:flex;gap:4px">' +
          '<button class="btn" style="font-size:8.5px;padding:2px 9px;border-color:rgba(34,197,94,.4);color:var(--green)" onclick="AIWallet.approveRequest(\'' + esc(a.id) + '\')">Approve</button>' +
          '<button class="btn" style="font-size:8.5px;padding:2px 9px;border-color:rgba(239,68,68,.4);color:var(--red)" onclick="AIWallet.rejectRequest(\'' + esc(a.id) + '\')">Reject</button></span></div>' +
          '<div style="font-size:8.5px;color:var(--muted2);margin-top:3px">' + esc(a.detail) + ' · ' + new Date(a.createdAt).toLocaleString() + '</div></div>';
      });
    }
    if (awaitingIntents.length) {
      html += '<div class="st-lbl" style="margin-top:8px">Validated Intents Awaiting Execution (' + awaitingIntents.length + ')</div>';
      awaitingIntents.forEach(function (i) {
        html += '<div style="border:1px solid var(--border);border-radius:6px;padding:8px;margin-top:5px;background:rgba(0,0,0,.15)">' +
          '<div style="display:flex;align-items:center;gap:6px"><span class="chip chip-b">' + esc(i.op) + '</span>' +
          '<span style="font-size:10px;font-weight:600;color:var(--text)">' + esc(String(i.amount)) + ' ' + esc(i.token) + (i.to ? ' → ' + esc(short(i.to)) : '') + '</span>' +
          (i.riskLevel ? '<span style="font-size:8px;color:var(--muted2)">risk ' + esc(i.riskLevel) + '</span>' : '') +
          '<span style="margin-left:auto;display:flex;gap:4px">' +
          '<button class="btn" style="font-size:8.5px;padding:2px 9px;border-color:rgba(34,197,94,.4);color:var(--green)" onclick="AIWallet.executeIntent(\'' + esc(i.id) + '\')">Approve &amp; Execute</button>' +
          '<button class="btn" style="font-size:8.5px;padding:2px 9px;border-color:rgba(239,68,68,.4);color:var(--red)" onclick="AIWallet.cancelIntent(\'' + esc(i.id) + '\')">Reject</button></span></div>' +
          '<div style="font-size:8.5px;color:var(--muted2);margin-top:3px">' + esc(i.id) + ' · src ' + esc(i.source) + ' · all ' + (i.checks || []).length + ' validations passed · deadline ' + new Date(i.deadline).toLocaleTimeString() + '</div></div>';
      });
    }
    if (validatingIntents.length) {
      html += '<div class="st-lbl" style="margin-top:8px">In Validation (' + validatingIntents.length + ')</div>' +
        validatingIntents.map(function (i) { return '<div style="font-size:8.5px;color:var(--muted2);padding:2px 0">⏳ ' + esc(i.op + ' · ' + i.amount + ' ' + i.token + ' · ' + i.id) + '</div>'; }).join('');
    }
    const decided = approvals.filter(function (a) { return a.status !== 'pending'; }).slice(0, 5);
    if (decided.length) {
      html += '<div class="st-lbl" style="margin-top:8px">Recent Decisions</div>' +
        decided.map(function (a) {
          return '<div style="font-size:8.5px;color:var(--muted2);padding:2px 0"><span style="color:' + (a.status === 'approved' ? 'var(--green)' : 'var(--red)') + '">' + esc(a.status) + '</span> · ' + esc(a.title) + (a.result ? ' · ' + esc(a.result) : '') + '</div>';
        }).join('');
    }
    if (!html) html = '<div style="font-size:9.5px;color:var(--muted2)">No pending AI requests. Intents, permission changes and automation requests that need your approval will appear here.</div>';
    box.innerHTML = html;
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 4 · AI SIMULATION CENTER — full pipeline dry-run.
     Reuses validateIntent + engines. NEVER executes.
     ══════════════════════════════════════════════════════════════════ */
  let lastSim = null;

  async function runSimulation() {
    const val = function (id) { const el = $id(id); return el ? el.value : ''; };
    const op = val('aiw-sim-op') || 'payment';
    const amount = parseFloat(val('aiw-sim-amount'));
    const token = val('aiw-sim-token') || 'USDC';
    const to = (val('aiw-sim-to') || '').trim();
    const box = $id('aiw-sim-result');
    if (!box) return;
    if (!isFinite(amount) || amount <= 0) { notify('Enter a valid amount to simulate', 'error'); return; }
    box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)"><i class="ti ti-loader"></i> Running full validation pipeline (read-only)…</div>';
    const cand = {
      op: op, name: 'simulation', amount: amount, token: token, to: to,
      recipients: to ? [{ addr: to, amount: amount }] : [],
      network: 'Arc_Mainnet', toNetwork: 'Base', freq: op === 'recurring' ? 'monthly' : 'once',
      source: 'simulation', nonce: nonceCounter + 1, deadline: Date.now() + 900000
    };
    const res = await validateIntent(cand);
    const balNow = await tokenBalance(agentAddr(), token);
    const v = vault[token] || { locked: 0, automation: 0, treasury: 0 };
    const operationalNow = balNow === null ? null : Math.max(0, balNow - (v.locked || 0) - (v.automation || 0) - (v.treasury || 0));
    const avg = avgGasPerTx();
    let avgDur = null;
    try {
      if (typeof AgentAudit !== 'undefined' && AgentAudit.getRecords) {
        const recs = (AgentAudit.getRecords(20) || []).filter(function (r) { return isFinite(r.duration) && r.duration > 0; });
        if (recs.length) avgDur = recs.reduce(function (s, r) { return s + r.duration; }, 0) / recs.length;
      }
    } catch (_e) { /* ignore */ }
    lastSim = { cand: cand, res: res };
    function vRow(label, value, ok) {
      return '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid rgba(255,255,255,.03);font-size:9.5px">' +
        '<span style="color:var(--muted2)">' + esc(label) + '</span>' +
        '<span style="font-weight:600;color:' + (ok === undefined ? 'var(--text)' : ok ? 'var(--green)' : 'var(--red)') + '">' + esc(String(value)) + '</span></div>';
    }
    let html = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">' +
      '<span style="font-size:11px;font-weight:700;color:' + (res.valid ? 'var(--green)' : 'var(--red)') + '">' + (res.valid ? 'SIMULATION PASSED' : 'SIMULATION FAILED') + '</span>' +
      (cand.riskLevel ? '<span class="chip" style="border:1px solid var(--border);color:var(--yellow)">Risk: ' + esc(cand.riskLevel) + '</span>' : '') +
      '<span style="margin-left:auto;font-size:8px;color:var(--muted2)">read-only · nothing was executed</span></div>';
    html += vRow('Operation', op + ' · ' + amount + ' ' + token + (to ? ' → ' + short(to) : ''));
    html += vRow('Estimated Gas Cost', avg ? avg.toFixed(6) + ' USDC (avg of real receipts)' : 'no execution data yet');
    html += vRow('Estimated Execution Time', avgDur ? (avgDur / 1000).toFixed(1) + 's (real avg) + scheduler tick ≤60s' : 'next scheduler tick ≤60s');
    html += vRow('Balance Now / After', balNow === null ? 'RPC unavailable' : balNow.toFixed(2) + ' → ' + (balNow - amount).toFixed(2) + ' ' + token, balNow !== null && balNow >= amount);
    html += vRow('Vault Impact (operational)', operationalNow === null ? '—' : operationalNow.toFixed(2) + ' → ' + Math.max(0, operationalNow - amount).toFixed(2) + ' ' + token, operationalNow !== null && operationalNow >= amount);
    html += '<div class="st-lbl" style="margin-top:7px">Validation Results (' + res.checks.filter(function (c) { return c.passed; }).length + '/' + res.checks.length + ')</div>';
    res.checks.forEach(function (c) {
      html += '<div style="display:flex;gap:6px;font-size:8.5px;padding:2px 0"><span style="color:' + (c.passed ? 'var(--green)' : 'var(--red)') + ';width:44px;flex-shrink:0">' + (c.passed ? 'PASSED' : 'FAILED') + '</span><span style="color:var(--text);width:110px;flex-shrink:0">' + esc(c.name) + '</span><span style="color:var(--muted2)">' + esc(c.reason) + '</span></div>';
    });
    html += '<div style="display:flex;gap:6px;margin-top:8px">' +
      (res.valid ? '<button class="btn primary" style="font-size:9px" onclick="AIWallet.simToIntent()"><i class="ti ti-send"></i>Submit as Real Intent</button>' : '') +
      '</div>';
    box.innerHTML = html;
  }

  function simToIntent() {
    if (!lastSim) return;
    const c = lastSim.cand;
    const id = submitIntent({ op: c.op, name: 'from simulation', amount: c.amount, token: c.token, to: c.to, network: c.network, freq: c.freq, source: 'simulation-center' });
    if (id) { notify('Intent ' + id + ' submitted through the full pipeline', 'info'); showTab('approvals'); }
  }

  function onSimOpChange() {
    const op = ($id('aiw-sim-op') || {}).value || 'payment';
    const wrap = $id('aiw-sim-to-wrap');
    if (wrap) wrap.style.display = ['payment', 'transfer', 'recurring', 'multisend', 'treasury', 'vault_allocation'].indexOf(op) !== -1 ? '' : 'none';
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 4 · AI PROFILES — templates only. Limits/settings are local
     overlay config; engine permission changes ALWAYS go through the
     Approval Center (never auto-granted).
     ══════════════════════════════════════════════════════════════════ */
  const PROFILES = {
    conservative: {
      label: 'Conservative', icon: 'ti-shield-lock', color: 'var(--green)',
      desc: 'Low limits · LOW risk only · manual approval for everything · payments only',
      limits: { perOpUsd: 50, dailyUsd: 200, monthlyUsd: 2000, allowedOps: ['payment', 'transfer'] },
      settings: { maxRisk: 'LOW', autoExecute: false },
      grant: { allowPayments: true, allowSwap: false, allowBridge: false, allowCrosschain: false, allowScheduled: false, allowRecurring: false, allowTreasury: false, maxSpending: 200, dailyLimit: 100, durationMs: 86400000, maxRiskLevel: 'LOW' }
    },
    balanced: {
      label: 'Balanced', icon: 'ti-scale', color: 'var(--blue)',
      desc: 'Moderate limits · MEDIUM risk · payments, swaps and schedules',
      limits: { perOpUsd: 250, dailyUsd: 1000, monthlyUsd: 10000, allowedOps: ['payment', 'transfer', 'swap', 'recurring', 'multisend'] },
      settings: { maxRisk: 'MEDIUM', autoExecute: false },
      grant: { allowPayments: true, allowSwap: true, allowBridge: false, allowCrosschain: false, allowScheduled: true, allowRecurring: true, allowTreasury: false, maxSpending: 1000, dailyLimit: 500, durationMs: 172800000, maxRiskLevel: 'MEDIUM' }
    },
    business: {
      label: 'Business', icon: 'ti-building-bank', color: 'var(--purple)',
      desc: 'Treasury + payroll + scheduled payments · MEDIUM risk',
      limits: { perOpUsd: 1000, dailyUsd: 5000, monthlyUsd: 50000, allowedOps: ['payment', 'transfer', 'recurring', 'payroll', 'multisend', 'treasury', 'swap'] },
      settings: { maxRisk: 'MEDIUM', autoExecute: false },
      grant: { allowPayments: true, allowSwap: true, allowBridge: true, allowCrosschain: true, allowScheduled: true, allowRecurring: true, allowTreasury: true, maxSpending: 5000, dailyLimit: 2500, durationMs: 259200000, maxRiskLevel: 'MEDIUM' }
    },
    aggressive: {
      label: 'Aggressive', icon: 'ti-flame', color: 'var(--red)',
      desc: 'High limits · HIGH risk tolerance · auto-execution · all operations',
      limits: { perOpUsd: 2500, dailyUsd: 10000, monthlyUsd: 100000, allowedOps: ['payment', 'transfer', 'recurring', 'payroll', 'multisend', 'swap', 'bridge', 'crosschain', 'treasury'] },
      settings: { maxRisk: 'HIGH', autoExecute: true },
      grant: { allowPayments: true, allowSwap: true, allowBridge: true, allowCrosschain: true, allowScheduled: true, allowRecurring: true, allowTreasury: true, maxSpending: 10000, dailyLimit: 5000, durationMs: 604800000, maxRiskLevel: 'HIGH' }
    },
    custom: {
      label: 'Custom', icon: 'ti-adjustments', color: 'var(--teal)',
      desc: 'Fully configurable — manage everything in Limits & Policies and AI Permissions',
      limits: null, settings: null, grant: null
    }
  };

  function applyProfile(name) {
    const p = PROFILES[name];
    if (!p) return;
    if (emergencyStop) { notify('Emergency Stop active — profile changes frozen', 'error'); return; }
    activeProfile = name;
    lsSave(K.profile, name);
    if (p.limits) {
      Object.assign(limits, p.limits);
      lsSave(K.limits, limits);
    }
    if (p.settings) {
      Object.assign(settings, p.settings);
      lsSave(K.settings, settings);
    }
    pushHistory({ kind: 'profile', status: 'applied', reason: p.label });
    if (p.grant) {
      const g = Object.assign({ allowedTokens: limits.allowedTokens.slice(), allowedNetworks: ['Arc Mainnet'], purpose: 'Profile: ' + p.label }, p.grant);
      queueApproval('permission_change', p.label + ' profile — permission grant',
        'Grant: cap ' + g.maxSpending + ' token units · daily ' + g.dailyLimit + ' token units' + ' · ' + Math.round(g.durationMs / 3600000) + 'h · risk ≤ ' + g.maxRiskLevel + '. Requires your explicit approval.',
        { grantOpts: g });
      notify('Profile "' + p.label + '" applied to local limits. The permission grant is waiting in the Approval Center.', 'info');
    } else {
      notify('Custom profile active — configure Limits & Policies manually', 'info');
    }
    renderProfiles(); renderLimits(); renderSecurity(); renderStatus(); renderTimeline(); renderHistory();
  }

  function renderProfiles() {
    const box = $id('aiw-profiles-body');
    if (!box) return;
    box.innerHTML = Object.keys(PROFILES).map(function (k) {
      const p = PROFILES[k];
      const active = activeProfile === k;
      return '<div style="border:1px solid ' + (active ? p.color : 'var(--border)') + ';border-radius:7px;padding:10px;background:rgba(0,0,0,.15);display:flex;flex-direction:column;gap:5px">' +
        '<div style="display:flex;align-items:center;gap:7px"><i class="ti ' + p.icon + '" style="color:' + p.color + ';font-size:14px"></i>' +
        '<span style="font-size:11px;font-weight:700;color:var(--text)">' + esc(p.label) + '</span>' +
        (active ? '<span class="chip" style="margin-left:auto;border:1px solid var(--border);color:' + p.color + '">active</span>' : '') + '</div>' +
        '<div style="font-size:8.5px;color:var(--muted2);line-height:1.5">' + esc(p.desc) + '</div>' +
        (p.limits ? '<div style="font-size:8px;color:var(--muted2)">Per-op ' + fmtUsd(p.limits.perOpUsd) + ' · daily ' + fmtUsd(p.limits.dailyUsd) + ' · monthly ' + fmtUsd(p.limits.monthlyUsd) + '</div>' : '') +
        '<button class="btn' + (active ? '' : ' primary') + '" style="font-size:8.5px;align-self:flex-start" ' + (active ? 'disabled' : '') + ' onclick="AIWallet.applyProfile(\'' + k + '\')">' + (active ? 'Active' : 'Apply Template') + '</button></div>';
    }).join('') ;
    const note = $id('aiw-profiles-note');
    if (note) note.innerHTML = 'Profiles are <b style="color:var(--text)">templates only</b>: they set local spending limits and preferences instantly, but every permission grant goes to the <b style="color:var(--text)">Approval Center</b> for your explicit approval. Nothing is granted automatically.';
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 4 · AI FINANCIAL TIMELINE — chronological, read-only,
     merged from real sources (module history, audit, auth history,
     schedule executions).
     ══════════════════════════════════════════════════════════════════ */
  const EV_LABELS = {
    'funding:confirmed': { t: 'Funds Moved', c: 'var(--green)' },
    'funding:submitted': { t: 'Transfer Submitted', c: 'var(--yellow)' },
    'funding:failed': { t: 'Transfer Failed', c: 'var(--red)' },
    'vault:allocated': { t: 'Vault Allocation Updated', c: 'var(--purple)' },
    'vault:wizard_funded': { t: 'Received Funds (Wizard)', c: 'var(--green)' },
    'intent:received': { t: 'AI Intent Received', c: 'var(--blue)' },
    'validation:approved': { t: 'AI Decision — Approved', c: 'var(--green)' },
    'validation:rejected': { t: 'AI Decision — Rejected', c: 'var(--red)' },
    'execution:dispatched': { t: 'Execution Queued', c: 'var(--yellow)' },
    'execution:executed': { t: 'Transaction Executed', c: 'var(--green)' },
    'execution:failed': { t: 'Execution Failed', c: 'var(--red)' },
    'execution:aborted': { t: 'Execution Aborted', c: 'var(--red)' },
    'security:emergency_stop_on': { t: 'Emergency Stop Activated', c: 'var(--red)' },
    'security:emergency_stop_off': { t: 'Emergency Stop Lifted', c: 'var(--green)' },
    'security:auth_granted': { t: 'Permission Granted', c: 'var(--green)' },
    'security:auth_revoked': { t: 'Permission Revoked', c: 'var(--yellow)' },
    'security:auth_revoked_all': { t: 'All Permissions Revoked', c: 'var(--red)' },
    'security:ai_wallet_paused': { t: 'AI Wallet Paused', c: 'var(--yellow)' },
    'security:ai_wallet_resumed': { t: 'AI Wallet Resumed', c: 'var(--green)' },
    'profile:applied': { t: 'Profile Updated', c: 'var(--purple)' },
    'gas:topup_needed': { t: 'Gas Reserve Alert', c: 'var(--yellow)' },
    'settings:gas_config_updated': { t: 'Gas Reserve Updated', c: 'var(--teal)' },
    'approval:queued': { t: 'Approval Requested', c: 'var(--yellow)' },
    'approval:rejected': { t: 'Approval Rejected', c: 'var(--red)' },
    'observed:created': { t: 'Schedule Created', c: 'var(--blue)' }
  };

  function buildTimeline() {
    const events = [];
    history.forEach(function (h) {
      const key = h.kind + ':' + h.status;
      const meta = EV_LABELS[key] || { t: h.kind + ' · ' + h.status, c: 'var(--muted2)' };
      events.push({
        at: h.at, label: meta.t, color: meta.c,
        desc: (h.op ? h.op + ' · ' : '') + (h.amount ? h.amount + ' ' + (h.token || '') + ' · ' : '') + (h.intentId || h.schedId || '') + (h.reason ? ' · ' + h.reason : ''),
        status: h.status, txHash: h.txHash || null
      });
    });
    try {
      if (typeof AgentAudit !== 'undefined' && AgentAudit.getRecords) {
        (AgentAudit.getRecords(20) || []).forEach(function (r) {
          events.push({
            at: r.timestamp || 0, label: r.result === 'success' ? 'Automation Executed' : 'Automation Failed',
            color: r.result === 'success' ? 'var(--green)' : 'var(--red)',
            desc: (r.operation || '') + ' · ' + (r.amount || '') + ' ' + (r.asset || '') + ' · ' + (r.chain || ''),
            status: r.result || '', txHash: r.transactionHash || null
          });
        });
      }
    } catch (_e) { /* ignore */ }
    try {
      if (typeof AgentAuthorization !== 'undefined' && AgentAuthorization.getAuthHistory) {
        (AgentAuthorization.getAuthHistory(20) || []).forEach(function (r) {
          events.push({
            at: r.timestamp || 0,
            label: r.action === 'CREATED' ? 'Permission Granted' : r.action === 'REVOKED' || r.action === 'REVOKED_ALL' ? 'Permission Revoked' : 'Permission ' + r.action,
            color: r.action === 'CREATED' ? 'var(--green)' : 'var(--yellow)',
            desc: (r.authId || '') + (typeof r.details === 'string' ? ' · ' + r.details : ''),
            status: r.action, txHash: null
          });
        });
      }
    } catch (_e) { /* ignore */ }
    try {
      if (typeof ScheduleEngine !== 'undefined') {
        ScheduleEngine.getAll().slice(0, 15).forEach(function (s) {
          if (s.created) events.push({ at: new Date(s.created).getTime(), label: 'Schedule Created', color: 'var(--blue)', desc: (s.name || s.type) + ' · ' + s.amount + ' ' + s.token + ' · ' + s.freq + ' · by ' + (s.createdBy || 'user'), status: s.status, txHash: null });
        });
      }
    } catch (_e) { /* ignore */ }
    events.sort(function (a, b) { return b.at - a.at; });
    return events.slice(0, 60);
  }

  function renderTimeline() {
    const box = $id('aiw-timeline-body');
    if (!box) return;
    const events = buildTimeline();
    if (!events.length) { box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">No financial activity recorded yet.</div>'; return; }
    box.innerHTML = '<div style="border-left:2px solid var(--border);margin-left:6px;padding-left:14px;display:flex;flex-direction:column;gap:9px">' +
      events.map(function (e) {
        const txLink = (e.txHash && /^0x[0-9a-fA-F]{64}$/.test(e.txHash))
          ? ' · <a href="' + explorerTx(e.txHash) + '" target="_blank" rel="noopener" style="color:var(--blue);text-decoration:none">' + esc(short(e.txHash)) + '</a>' : '';
        return '<div style="position:relative">' +
          '<span style="position:absolute;left:-19px;top:3px;width:8px;height:8px;border-radius:50%;background:' + e.color + ';border:2px solid var(--card)"></span>' +
          '<div style="font-size:8px;color:var(--muted2)">' + (e.at ? new Date(e.at).toLocaleString() : '—') + '</div>' +
          '<div style="font-size:10px;font-weight:600;color:' + e.color + '">' + esc(e.label) + '</div>' +
          '<div style="font-size:8.5px;color:var(--muted2)">' + esc(e.desc) + txLink + '</div></div>';
      }).join('') + '</div>';
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 4 · AI MISSION CONTROL — real-time read-only overview
     ══════════════════════════════════════════════════════════════════ */
  function renderMission() {
    const box = $id('aiw-mission-body');
    if (!box) return;
    const vv = vaultView('USDC');
    let authCount = 0, authDaily = 'None';
    try { if (typeof AgentAuthorization !== 'undefined') { const s = AgentAuthorization.getAuthSummary(); authCount = s.count; authDaily = s.dailyLabel; } } catch (_e) { /* ignore */ }
    let scheds = [];
    try { if (typeof ScheduleEngine !== 'undefined') scheds = ScheduleEngine.getAll(); } catch (_e) { /* ignore */ }
    const activeScheds = scheds.filter(function (s) { return s.status === 'Active'; });
    const pending = intents.filter(function (i) { return ['validating', 'approved'].indexOf(i.status) !== -1; }).length;
    const running = intents.filter(function (i) { return i.status === 'executing'; }).length;
    const done = intents.filter(function (i) { return i.status === 'executed'; }).length;
    const pendAppr = approvals.filter(function (a) { return a.status === 'pending'; }).length;
    let paused = false;
    try {
      if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) paused = SecureSignerProvider.isPaused();
      else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) paused = AgentWalletManager.isPaused();
    } catch (_e) { /* ignore */ }
    const upcoming = activeScheds.filter(function (s) { return s.nextRun; })
      .sort(function (a, b) { return new Date(a.nextRun) - new Date(b.nextRun); }).slice(0, 3);
    const recentTx = history.filter(function (h) { return h.txHash; }).slice(0, 3);
    function tile(label, value, color, onclickTab) {
      return '<div ' + (onclickTab ? 'onclick="AIWallet.showTab(\'' + onclickTab + '\')" style="cursor:pointer;"' : 'style=""') + ' class="aiw-mc-tile">' +
        '<div class="st-lbl">' + esc(label) + '</div><div style="font-size:13px;font-weight:700;color:' + (color || 'var(--text)') + ';margin-top:2px">' + value + '</div></div>';
    }
    let html = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px">' +
      tile('Portfolio Value', esc(portfolioLabel()), 'var(--green)', 'overview') +
      tile('Vault · Operational USDC', vv.operational === null ? '—' : esc(vv.operational.toFixed(2)), 'var(--blue)', 'vault') +
      tile('Vault · Locked USDC', esc(String(vv.locked.toFixed(2))), 'var(--red)', 'vault') +
      tile('Gas', '<span id="aiw-mc-gas">reading…</span>', 'var(--teal)', 'vault') +
      tile('Permissions', authCount + ' grant(s) · daily cap ' + esc(authDaily), authCount ? 'var(--green)' : 'var(--yellow)', 'permissions') +
      tile('Schedules', activeScheds.length + ' active / ' + scheds.length, 'var(--yellow)', 'scheduled') +
      tile('Pending Approvals', String(pendAppr), pendAppr ? 'var(--yellow)' : 'var(--text)', 'approvals') +
      tile('Tasks P / R / C', pending + ' / ' + running + ' / ' + done, 'var(--purple)', 'executions') +
      tile('AI Wallet', emergencyStop ? 'EMERGENCY STOP' : paused ? 'Paused' : circleStatus().label, emergencyStop ? 'var(--red)' : paused || !circleStatus().ready ? 'var(--yellow)' : 'var(--green)', 'security') +
      tile('Profile', esc(PROFILES[activeProfile] ? PROFILES[activeProfile].label : 'Custom'), 'var(--purple)', 'profiles') +
      '</div>';
    html += '<div class="aiw-grid2" style="margin-top:10px">';
    html += '<div><div class="st-lbl">Upcoming Executions</div>' +
      (upcoming.length ? upcoming.map(function (s) {
        return '<div style="font-size:8.5px;color:var(--muted2);padding:3px 0">▸ ' + esc(new Date(s.nextRun).toLocaleString() + ' · ' + s.amount + ' ' + s.token + ' · ' + s.type) + '</div>';
      }).join('') : '<div style="font-size:8.5px;color:var(--muted2);padding:3px 0">None scheduled.</div>') + '</div>';
    html += '<div><div class="st-lbl">Recent Local Transactions</div>' +
      (recentTx.length ? recentTx.map(function (h) {
        return '<div style="font-size:8.5px;color:var(--muted2);padding:3px 0">▸ ' + esc(new Date(h.at).toLocaleTimeString() + ' · ' + (h.op || h.kind) + ' · ' + (h.amount || '') + ' ' + (h.token || '')) +
          ' <a href="' + explorerTx(h.txHash) + '" target="_blank" rel="noopener" style="color:var(--blue);text-decoration:none">' + esc(short(h.txHash)) + '</a></div>';
      }).join('') : '<div style="font-size:8.5px;color:var(--muted2);padding:3px 0">No local transactions.</div>') + '</div>';
    html += '</div>';
    box.innerHTML = html;
    gasStatus(false).then(function (g) {
      const el = $id('aiw-mc-gas');
      if (el) el.textContent = g.bal === null ? 'RPC unavailable' : g.bal.toFixed(4) + ' USDC · ' + g.status;
    });
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 5 · shared helper — programmatic vault change (approval path)
     ══════════════════════════════════════════════════════════════════ */
  async function vaultApply(token, changes, why) {
    const stamp = epoch, digits = F.units[token];
    const raw = await readAtoms(agentAddr(),token,true);
    if (!current(stamp) || emergencyStop || lsLoad(K.estop,false)) return false;
    if (raw === null) { notify('Vault change aborted — cannot verify on-chain balance', 'error'); return false; }
    const v = {};
    let allocated = 0n;
    for (const k of ['locked','automation','treasury']) {
      const change = changes?.[k] ?? 0;
      const delta = String(change).startsWith('-') ? -F.atomic(String(change).slice(1),digits) : F.atomic(change,digits);
      const next = F.atomic(vault[token]?.[k] || 0,digits) + delta;
      if (next < 0n) { notify('Allocation cannot be negative','error'); return false; }
      allocated += next;
      v[k] = F.format(next,digits);
    }
    if (allocated > raw) { notify('Vault change exceeds real balance — rejected', 'error'); return false; }
    if (!lsSave(K.vault,{...vault,[token]:v})) return false;
    vault[token] = v;
    pushHistory({ kind: 'vault', status: 'allocated', reason: token + ' adjusted (' + (why || 'approved') + ')' });
    renderVaultPanel(); renderPortfolioIntelligence();
    return true;
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 5 · AI FINANCIAL ASSISTANT — financial specialist inside the
     AI Smart Wallet. Rule-based (same approach as the app). It NEVER
     executes: every action becomes an intent or an approval request.
     Autonoma remains the general conversational AI — untouched.
     ══════════════════════════════════════════════════════════════════ */
  function asstPush(role, html) {
    chatLog.push({ role: role, html: html, at: Date.now() });
    if (chatLog.length > 50) chatLog.shift();
    renderAssistant();
  }

  function renderAssistant() {
    const box = $id('aiw-asst-log');
    if (!box) return;
    if (!chatLog.length) {
      box.innerHTML = '<div style="font-size:9px;color:var(--muted2);line-height:1.7">Financial specialist for your AI Smart Wallet. Try:<br>' +
        ['How much can I spend today?', 'What payments are scheduled this week?', 'Move 100 USDC to treasury', 'Send 25 USDC to 0x…', 'Simulate a payment of 50 USDC', 'Generate a monthly report', 'Pause all automations', 'Gas status', 'Recommendations']
          .map(function (s) { return '<span class="chip chip-b" style="cursor:pointer;margin:2px" onclick="AIWallet.asstQuick(this.textContent)">' + esc(s) + '</span>'; }).join(' ') + '</div>';
      return;
    }
    box.innerHTML = chatLog.map(function (m) {
      return '<div style="display:flex;gap:7px;margin-bottom:7px;' + (m.role === 'user' ? 'flex-direction:row-reverse' : '') + '">' +
        '<div style="max-width:82%;background:' + (m.role === 'user' ? 'rgba(79,142,247,.12)' : 'rgba(0,0,0,.2)') + ';border:1px solid var(--border);border-radius:8px;padding:7px 9px;font-size:9.5px;color:var(--text);line-height:1.6">' + m.html + '</div></div>';
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  function asstQuick(msg) { const inp = $id('aiw-asst-input'); if (inp) inp.value = msg; assistantSend(); }

  function assistantSend() {
    const inp = $id('aiw-asst-input');
    if (!inp) return;
    const msg = (inp.value || '').trim();
    if (!msg) return;
    inp.value = '';
    asstPush('user', esc(msg));
    try { asstProcess(msg); } catch (e) { asstPush('ai', 'Error: ' + esc(e.message || e)); }
  }

  function asstProcess(msg) {
    const m = msg.toLowerCase();
    const assistantEpoch = epoch;
    const addr = (function () { const x = msg.match(/0x[a-fA-F0-9]{40}/); return x ? x[0] : null; })();

    /* read-only queries — always available */
    if (/spend|gastar|quanto posso/.test(m) && /today|hoje|day/.test(m)) {
      const spent = spentUsdSince(86400000);
      const left = Math.max(0, limits.dailyUsd - spent);
      const vv = vaultView('USDC');
      asstPush('ai', 'Daily limit: <b>' + esc(fmtUsd(limits.dailyUsd)) + '</b> · spent today: <b>' + esc(fmtUsd(spent)) + '</b> · remaining: <b style="color:var(--green)">' + esc(fmtUsd(left)) + '</b>.<br>Per-op cap: ' + esc(fmtUsd(limits.perOpUsd)) + ' · Operational USDC: <b>' + (vv.operational === null ? '—' : esc(vv.operational.toFixed(2))) + '</b> (real on-chain minus locked/automation/treasury).');
      return;
    }
    if (/(scheduled|schedule|agendad)/.test(m) && /(week|semana|this)/.test(m)) {
      let list = [];
      try { list = ScheduleEngine.getAll().filter(function (s) { return s.status === 'Active' && s.nextRun && new Date(s.nextRun).getTime() <= Date.now() + 604800000; }); } catch (_e) { /* ignore */ }
      asstPush('ai', list.length ? 'Scheduled in the next 7 days (' + list.length + '):<br>' + list.slice(0, 8).map(function (s) { return '▸ ' + esc(new Date(s.nextRun).toLocaleString() + ' — ' + s.amount + ' ' + s.token + ' · ' + s.type + ' · by ' + (s.createdBy || 'user')); }).join('<br>') : 'No schedules due in the next 7 days.');
      return;
    }
    if (/portfolio|balance|saldo/.test(m) && !/after|impact/.test(m)) {
      refreshPortfolio(true).then(function () {
        if (!current(assistantEpoch)) return;
        const lines = [];
        portfolioCache.rows.forEach(function (r) {
          lines.push('<b>' + esc(r.label) + '</b>: ' + (r.tokens.length ? r.tokens.map(function (t) { return F.scheduleAmount(t.exact) + ' ' + t.sym; }).join(' · ') : '—'));
        });
        asstPush('ai', 'Total portfolio: <b style="color:var(--green)">' + esc(portfolioLabel()) + '</b><br>' + lines.join('<br>'));
      });
      asstPush('ai', 'Reading real on-chain balances…');
      return;
    }
    if (/gas/.test(m)) {
      gasStatus(true).then(function (g) {
        if (!current(assistantEpoch)) return;
        asstPush('ai', 'Gas (native USDC on Arc): <b>' + (g.bal === null ? 'RPC unavailable' : g.bal.toFixed(4)) + '</b> · health <b style="text-transform:capitalize">' + esc(g.status) + '</b> · reserve ' + gasCfg.minReserve + ' USDC · capacity ' + (g.capacity === null ? 'no data' : '~' + g.capacity + ' txs') + '.');
      });
      asstPush('ai', 'Checking gas…');
      return;
    }
    if (/recommend|recomenda|sugest/.test(m)) {
      const recs = buildRecommendations().slice(0, 5);
      asstPush('ai', recs.length ? recs.map(function (r) { return '▸ <b style="color:' + r.color + '">[' + esc(r.sev) + ']</b> ' + esc(r.text); }).join('<br>') : 'No recommendations right now — everything looks healthy.');
      return;
    }
    if (/report|relat[oó]rio/.test(m)) {
      const type = /month|mensal|mês/.test(m) ? 'monthly' : /week|semana/.test(m) ? 'weekly' : /portfolio/.test(m) ? 'portfolio' : /gas/.test(m) ? 'gas' : /security|seguran/.test(m) ? 'security' : 'daily';
      generateReport(type);
      asstPush('ai', 'Generated the <b>' + esc(type) + '</b> report from real historical data — open the <b>Reports</b> tab to view and export it.');
      showTab('reports');
      return;
    }

    /* actions — always approval-gated, frozen under Emergency Stop */
    if (emergencyStop && /(move|mover|send|pay|transfer|pause|aloca)/.test(m)) {
      asstPush('ai', '<b style="color:var(--red)">Emergency Stop is active</b> — actions are frozen. Read-only queries remain available.');
      return;
    }
    let amt, token;
    if (/(move|mover|aloca|send|pay|enviar|pagar|transfer|simulat)/.test(m)) {
      const parts = F.parts(msg);
      if (parts.amounts.length !== 1 || parts.names.length !== 1 || (msg.match(/0x/gi)||[]).length > 1) {
        asstPush('ai','Specify one amount and asset for this operation.');
        return;
      }
      token = parts.names[0];
      amt = F.decimal(parts.amounts[0],F.units[token]);
    }
    if (!/simulat/.test(m) && /(move|mover|aloca)/.test(m) && /(treasury|tesour|locked|automation|gas reserve)/.test(m) && amt) {
      const field = /locked/.test(m) ? 'locked' : /automation/.test(m) ? 'automation' : 'treasury';
      const ch = {}; ch[field] = amt;
      queueApproval('vault_change', 'Move ' + amt + ' ' + token + ' to ' + field + ' allocation', 'Requested via AI Financial Assistant. Validated against the real on-chain balance on approval.', { token: token, changes: ch });
      asstPush('ai', 'Queued: move <b>' + amt + ' ' + esc(token) + '</b> → <b>' + field + '</b>. Waiting for your approval in the <b>Approval Center</b>.');
      return;
    }
    if (!/simulat/.test(m) && /(send|pay|enviar|pagar|transfer)/.test(m) && amt) {
      if (!addr) { asstPush('ai', 'I need a destination address (0x…) to create the payment intent.'); return; }
      const id = submitIntent({ op: 'payment', name: 'assistant payment', amount: amt, token: token, to: addr, network: 'Arc_Mainnet', freq: 'once', source: 'financial-assistant' });
      asstPush('ai', id ? 'Intent <b>' + esc(id) + '</b> created: ' + amt + ' ' + esc(token) + ' → ' + esc(short(addr)) + '. It is passing the full validation pipeline; execution requires approval in the <b>Approval Center</b>.' : 'Intent not created. Check the validation result.');
      return;
    }
    if (/simulat|simular/.test(m) && amt) {
      const cand = { op: /payroll|multisend/.test(m) ? 'multisend' : 'payment', name: 'assistant simulation', amount: amt, token: token, to: addr || '', recipients: addr ? [{ addr: addr, amount: amt }] : [], network: 'Arc_Mainnet', toNetwork: 'Base', freq: 'once', source: 'simulation', nonce: nonceCounter + 1, deadline: Date.now() + 900000 };
      asstPush('ai', 'Running read-only simulation…');
      validateIntent(cand).then(function (res) {
        if (!current(assistantEpoch)) return;
        const failed = res.checks.filter(function (c) { return !c.passed; });
        asstPush('ai', (res.valid ? '<b style="color:var(--green)">SIMULATION PASSED</b>' : '<b style="color:var(--red)">SIMULATION FAILED</b>') + ' — ' + (res.checks.length - failed.length) + '/' + res.checks.length + ' validations' + (failed.length ? '<br>Failed: ' + esc(failed.map(function (c) { return c.name; }).join(', ')) : '') + '<br>Nothing was executed. Full details in the <b>Simulation</b> tab.');
      });
      return;
    }
    if (/pause/.test(m) && /(automa|all)/.test(m)) {
      queueApproval('pause_automations', 'Pause all AI Smart Wallet automations', 'Requested via AI Financial Assistant. Pauses only aiwallet-created schedules — the rest of the app is unaffected.', {});
      asstPush('ai', 'Queued: pause all AI Smart Wallet automations. Confirm in the <b>Approval Center</b>.');
      return;
    }
    if (/permission|permiss/.test(m)) {
      try {
        const s = AgentAuthorization.getAuthSummary();
        asstPush('ai', 'Active grants: <b>' + s.count + '</b> · total cap ' + esc(s.spendingLabel) + ' · daily cap ' + esc(s.dailyLabel) + ' · ops: ' + esc(Array.from(s.allowedOps || []).join(', ') || 'none') + '. Manage in <b>AI Permissions</b>.');
      } catch (_e) { asstPush('ai', 'Permission engine unavailable.'); }
      return;
    }
    asstPush('ai', 'I can help with: spending capacity, weekly schedules, portfolio/gas status, vault moves ("move 100 USDC to treasury"), payments ("send 25 USDC to 0x…"), simulations, reports, pausing automations, permissions. Every action goes through the approval pipeline.');
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 5 · AUTONOMOUS WORKFLOWS + BUILDER — definitions only.
     Triggers are monitored read-only; matched workflows bundle their
     transactional actions into ONE Approval Center request.
     ══════════════════════════════════════════════════════════════════ */
  function saveWorkflows() { if (workflows.length > 30) workflows.length = 30; lsSave(K.workflows, workflows); }
  function saveWfState() { lsSave(K.wfstate, wfState); }
  function wfLog(id, text) {
    const wf = workflows.find(function (w) { return w.id === id; });
    if (!wf) return;
    wf.log = wf.log || [];
    wf.log.unshift({ at: Date.now(), text: String(text).slice(0, 160) });
    wf.log = wf.log.slice(0, 20);
    saveWorkflows();
  }

  const wfDraft = { conditions: [], actions: [] };

  function wfAddCondition() {
    const field = ($id('aiw-wf-cond-field') || {}).value || 'amount';
    const op = ($id('aiw-wf-cond-op') || {}).value || '>';
    const value = parseFloat(($id('aiw-wf-cond-value') || {}).value);
    if (!isFinite(value)) { notify('Enter a condition value', 'error'); return; }
    wfDraft.conditions.push({ field: field, op: op, value: value });
    renderWfDraft();
  }

  function wfAddAction() {
    const type = ($id('aiw-wf-act-type') || {}).value || 'notify';
    const a = { type: type };
    const val = parseFloat(($id('aiw-wf-act-value') || {}).value);
    const dest = (($id('aiw-wf-act-dest') || {}).value || '').trim();
    const target = ($id('aiw-wf-act-target') || {}).value || 'treasury';
    const isPct = ($id('aiw-wf-act-mode') || {}).value === 'percent';
    if (type === 'create_intent') {
      if (!isFinite(val) || val <= 0) { notify('Action needs an amount', 'error'); return; }
      if (!/^0x[a-fA-F0-9]{40}$/.test(dest)) { notify('Action needs a valid destination address', 'error'); return; }
      a.amount = val; a.isPercent = isPct; a.to = dest; a.token = 'USDC';
    } else if (type === 'vault_allocate') {
      if (!isFinite(val) || val <= 0) { notify('Action needs an amount', 'error'); return; }
      a.amount = val; a.isPercent = isPct; a.target = target; a.token = 'USDC';
    } else if (type === 'create_schedule') {
      if (!isFinite(val) || val <= 0) { notify('Action needs an amount', 'error'); return; }
      if (!/^0x[a-fA-F0-9]{40}$/.test(dest)) { notify('Schedule action needs a valid address', 'error'); return; }
      a.amount = val; a.to = dest; a.token = 'USDC'; a.freq = 'monthly';
    }
    wfDraft.actions.push(a);
    renderWfDraft();
  }

  function wfRemoveCond(i) { wfDraft.conditions.splice(i, 1); renderWfDraft(); }
  function wfRemoveAct(i) { wfDraft.actions.splice(i, 1); renderWfDraft(); }

  function renderWfDraft() {
    const cb = $id('aiw-wf-conds');
    if (cb) cb.innerHTML = wfDraft.conditions.length ? wfDraft.conditions.map(function (c, i) {
      return '<span class="chip chip-b" style="margin:2px">' + esc(c.field + ' ' + c.op + ' ' + c.value) + ' <span style="cursor:pointer;color:var(--red)" onclick="AIWallet.wfRemoveCond(' + i + ')">×</span></span>';
    }).join('') : '<span style="font-size:8.5px;color:var(--muted2)">No conditions (always passes)</span>';
    const ab = $id('aiw-wf-acts');
    if (ab) ab.innerHTML = wfDraft.actions.length ? wfDraft.actions.map(function (a, i) {
      let txt = a.type;
      if (a.type === 'create_intent') txt = 'pay ' + a.amount + (a.isPercent ? '%' : ' USDC') + ' → ' + short(a.to);
      if (a.type === 'vault_allocate') txt = 'allocate ' + a.amount + (a.isPercent ? '%' : ' USDC') + ' → ' + a.target;
      if (a.type === 'create_schedule') txt = 'schedule ' + a.amount + ' USDC monthly → ' + short(a.to);
      return '<span class="chip chip-p" style="margin:2px">' + esc(txt) + ' <span style="cursor:pointer;color:var(--red)" onclick="AIWallet.wfRemoveAct(' + i + ')">×</span></span>';
    }).join('') : '<span style="font-size:8.5px;color:var(--muted2)">No actions yet</span>';
  }

  function wfOnActTypeChange() {
    const type = ($id('aiw-wf-act-type') || {}).value;
    const show = function (id, on) { const el = $id(id); if (el) el.style.display = on ? '' : 'none'; };
    show('aiw-wf-act-value-wrap', ['create_intent', 'vault_allocate', 'create_schedule'].indexOf(type) !== -1);
    show('aiw-wf-act-mode-wrap', ['create_intent', 'vault_allocate'].indexOf(type) !== -1);
    show('aiw-wf-act-dest-wrap', ['create_intent', 'create_schedule'].indexOf(type) !== -1);
    show('aiw-wf-act-target-wrap', type === 'vault_allocate');
  }

  function wfCreate() {
    if (emergencyStop) { notify('Emergency Stop active — workflow creation frozen', 'error'); return; }
    const name = (($id('aiw-wf-name') || {}).value || '').trim();
    if (!name) { notify('Name your workflow', 'error'); return; }
    if (!wfDraft.actions.length) { notify('Add at least one action', 'error'); return; }
    const trigType = ($id('aiw-wf-trigger') || {}).value || 'time_weekly';
    const trig = { type: trigType };
    if (trigType === 'time_weekly') trig.day = parseInt(($id('aiw-wf-trig-day') || {}).value, 10) || 5;
    if (trigType === 'gas_below') trig.threshold = parseFloat(($id('aiw-wf-trig-value') || {}).value) || gasCfg.topupThreshold;
    if (trigType === 'asset_received') trig.minAmount = parseFloat(($id('aiw-wf-trig-value') || {}).value) || 0;
    if (trigType === 'portfolio_drop') trig.percent = parseFloat(($id('aiw-wf-trig-value') || {}).value) || 10;
    const wf = {
      id: 'WF-' + Date.now().toString(36),
      name: plain(name),
      trigger: trig,
      conditions: wfDraft.conditions.slice(),
      actions: wfDraft.actions.slice(),
      approvalRequired: true,
      notifyUser: ($id('aiw-wf-notify') || {}).classList ? $id('aiw-wf-notify').classList.contains('on') : true,
      status: 'active', createdAt: Date.now(), runCount: 0, log: []
    };
    workflows.unshift(wf);
    saveWorkflows();
    wfDraft.conditions = []; wfDraft.actions = [];
    const nameEl = $id('aiw-wf-name'); if (nameEl) nameEl.value = '';
    pushHistory({ kind: 'workflow', status: 'created', reason: wf.name });
    notify('Workflow "' + wf.name + '" saved — definition only; every run waits for your approval', 'success');
    renderWfDraft(); renderWorkflows(); renderTimeline();
  }

  function wfToggle(id) {
    const wf = workflows.find(function (w) { return w.id === id; });
    if (!wf) return;
    if (wf.status !== 'active' && emergencyStop) { notify('Emergency Stop active — cannot resume workflows', 'error'); return; }
    wf.status = wf.status === 'active' ? 'paused' : 'active';
    saveWorkflows(); renderWorkflows();
  }
  function wfDelete(id) {
    const i = workflows.findIndex(function (w) { return w.id === id; });
    if (i !== -1) { pushHistory({ kind: 'workflow', status: 'deleted', reason: workflows[i].name }); workflows.splice(i, 1); saveWorkflows(); renderWorkflows(); }
  }

  function wfEvalConditions(wf, ctx) {
    return (wf.conditions || []).every(function (c) {
      let actual = null;
      if (c.field === 'amount') actual = ctx.amount || 0;
      else if (c.field === 'daily_spent') actual = spentUsdSince(86400000);
      else if (c.field === 'operational_usdc') { const vv = vaultView('USDC'); actual = vv.operational; }
      else if (c.field === 'gas_balance') actual = nativeCache.bal;
      else if (c.field === 'active_schedules') { try { actual = ScheduleEngine.getAll().filter(function (s) { return s.status === 'Active'; }).length; } catch (_e) { actual = 0; } }
      if (actual === null) return false;
      return c.op === '>' ? actual > c.value : c.op === '<' ? actual < c.value : Math.abs(actual - c.value) < 1e-9;
    });
  }

  function wfFire(wf, ctx) {
    if (emergencyStop) { wfLog(wf.id, 'trigger matched but frozen by Emergency Stop'); return; }
    if (!wfEvalConditions(wf, ctx)) { wfLog(wf.id, 'trigger matched · conditions failed'); return; }
    const transactional = [];
    (wf.actions || []).forEach(function (a) {
      const base = ctx.amount || 0;
      const amount = a.isPercent ? F.format((F.atomic(base,18)*F.atomic(a.amount,18)+5n*10n**35n)/10n**36n,2) : a.amount;
      if (a.type === 'create_intent') transactional.push({ type: 'create_intent', intent: { op: 'payment', name: 'workflow ' + wf.name, amount: amount, token: a.token || 'USDC', to: a.to, network: 'Arc_Mainnet', freq: 'once', source: 'workflow' } });
      else if (a.type === 'vault_allocate') { const ch = {}; ch[a.target || 'treasury'] = amount; transactional.push({ type: 'vault_allocate', token: a.token || 'USDC', changes: ch }); }
      else if (a.type === 'create_schedule') transactional.push({ type: 'create_schedule', sched: { type: 'payment', name: 'workflow ' + wf.name, token: a.token || 'USDC', amount: amount, address: a.to, recipients: [{ addr: a.to, amount: amount }], freq: a.freq || 'monthly', nextRun: new Date(Date.now() + 60000).toISOString(), status: 'Active' } });
      else if (a.type === 'generate_report') { generateReport('daily'); wfLog(wf.id, 'report generated'); }
      else if (a.type === 'simulate') { wfLog(wf.id, 'simulation requested — open Simulation tab'); }
      else if (a.type === 'pause_workflow') { wf.status = 'paused'; wfLog(wf.id, 'self-paused'); }
    });
    wf.runCount = (wf.runCount || 0) + 1;
    wf.lastRun = Date.now();
    if (transactional.length) {
      queueApproval('workflow_run', 'Workflow: ' + wf.name, 'Trigger fired (' + wf.trigger.type + (ctx.amount ? ' · amount ' + ctx.amount : '') + ') · ' + transactional.length + ' transactional action(s) awaiting your approval.', { workflowId: wf.id, actions: transactional });
      wfLog(wf.id, 'fired → ' + transactional.length + ' action(s) sent to Approval Center');
    } else {
      wfLog(wf.id, 'fired → read-only actions completed');
    }
    if (wf.notifyUser) notify('Workflow "' + wf.name + '" fired' + (transactional.length ? ' — waiting in Approval Center' : ''), 'info');
    saveWorkflows(); renderWorkflows(); renderTimeline();
  }

  async function checkWorkflows() {
    if (!workflows.length) return;
    const active = workflows.filter(function (w) { return w.status === 'active'; });
    if (!active.length) return;
    const now = new Date();
    /* asset_received: real balance delta on agent USDC */
    let balNow = null;
    if (active.some(function (w) { return w.trigger.type === 'asset_received'; })) {
      balNow = await tokenBalance(agentAddr(), 'USDC');
      if (balNow !== null && wfState.lastBalUSDC !== null && balNow > wfState.lastBalUSDC + 1e-9) {
        const received = +(balNow - wfState.lastBalUSDC).toFixed(6);
        active.forEach(function (w) {
          if (w.trigger.type === 'asset_received' && received >= (w.trigger.minAmount || 0)) wfFire(w, { amount: received });
        });
      }
      if (balNow !== null) { wfState.lastBalUSDC = balNow; saveWfState(); }
    }
    active.forEach(function (w) {
      const t = w.trigger || {};
      const key = w.id + ':' + t.type;
      if (t.type === 'time_weekly') {
        const period = now.getFullYear() + '-w' + Math.floor(now.getTime() / 604800000) + '-d' + t.day;
        if (now.getDay() === Number(t.day) && wfState.fired[key] !== period) { wfState.fired[key] = period; saveWfState(); wfFire(w, {}); }
      } else if (t.type === 'time_daily') {
        const dayKey = now.toISOString().slice(0, 10);
        if (wfState.fired[key] !== dayKey) { wfState.fired[key] = dayKey; saveWfState(); wfFire(w, {}); }
      } else if (t.type === 'gas_below') {
        if (nativeCache.bal !== null && nativeCache.bal < (t.threshold || 0)) {
          const hourKey = new Date().toISOString().slice(0, 13);
          if (wfState.fired[key] !== hourKey) { wfState.fired[key] = hourKey; saveWfState(); wfFire(w, { amount: nativeCache.bal }); }
        }
      } else if (t.type === 'portfolio_drop') {
        const total = portfolioTotal();
        if (total === null) return;
        if (wfState.lastPortfolioUsd && total > 0 && total < wfState.lastPortfolioUsd * (1 - (t.percent || 10) / 100)) {
          const dayKey2 = new Date().toISOString().slice(0, 10);
          if (wfState.fired[key] !== dayKey2) { wfState.fired[key] = dayKey2; saveWfState(); wfFire(w, { amount: total }); }
        }
        if (total > 0) { wfState.lastPortfolioUsd = total; saveWfState(); }
      }
    });
  }

  function onScheduleExecutedForWorkflows(detail) {
    if (!detail || !detail.item) return;
    workflows.filter(function (w) { return w.status === 'active' && w.trigger.type === 'schedule_executed'; })
      .forEach(function (w) { wfFire(w, { amount: Number(detail.item.amount) || 0 }); });
  }

  function renderWorkflows() {
    const box = $id('aiw-wf-list');
    if (!box) return;
    if (!workflows.length) { box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">No workflows yet — build one below. Workflows are definitions only: every transactional run waits in the Approval Center.</div>'; return; }
    box.innerHTML = workflows.map(function (w) {
      const trig = w.trigger.type + (w.trigger.day !== undefined ? ' (day ' + w.trigger.day + ')' : '') + (w.trigger.threshold ? ' < ' + w.trigger.threshold : '') + (w.trigger.minAmount ? ' ≥ ' + w.trigger.minAmount : '');
      return '<div style="border:1px solid var(--border);border-radius:6px;padding:8px;margin-bottom:6px;background:rgba(0,0,0,.15)">' +
        '<div style="display:flex;align-items:center;gap:6px">' +
        '<span style="width:7px;height:7px;border-radius:50%;background:' + (w.status === 'active' ? 'var(--green)' : 'var(--yellow)') + '"></span>' +
        '<span style="font-size:10px;font-weight:600;color:var(--text)">' + esc(w.name) + '</span>' +
        '<span class="chip" style="border:1px solid var(--border);color:var(--muted2)">' + esc(trig) + '</span>' +
        '<span style="margin-left:auto;display:flex;gap:4px">' +
        '<button class="btn" style="font-size:8px;padding:2px 7px" onclick="AIWallet.wfToggle(\'' + esc(w.id) + '\')">' + (w.status === 'active' ? 'Pause' : 'Resume') + '</button>' +
        '<button class="btn" style="font-size:8px;padding:2px 7px;border-color:rgba(239,68,68,.4);color:var(--red)" onclick="AIWallet.wfDelete(\'' + esc(w.id) + '\')">Delete</button></span></div>' +
        '<div style="font-size:8.5px;color:var(--muted2);margin-top:3px">' + (w.conditions || []).length + ' condition(s) · ' + (w.actions || []).length + ' action(s) · approval always required · runs ' + (w.runCount || 0) + (w.lastRun ? ' · last ' + new Date(w.lastRun).toLocaleString() : '') + '</div>' +
        ((w.log && w.log.length) ? '<div style="font-size:8px;color:var(--muted2);margin-top:3px">' + w.log.slice(0, 3).map(function (l) { return '▸ ' + esc(new Date(l.at).toLocaleTimeString() + ' ' + l.text); }).join('<br>') + '</div>' : '') +
        '</div>';
    }).join('');
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 5 · AI RECOMMENDATIONS — informational only, from real data
     ══════════════════════════════════════════════════════════════════ */
  function buildRecommendations() {
    const recs = [];
    function add(sev, color, text, tab) { recs.push({ sev: sev, color: color, text: text, tab: tab }); }
    if (nativeCache.bal !== null) {
      if (nativeCache.bal < gasCfg.minReserve * 0.5) add('CRITICAL', 'var(--red)', 'Gas balance ' + nativeCache.bal.toFixed(4) + ' USDC is far below your ' + gasCfg.minReserve + ' USDC reserve — executions will abort. Top up now.', 'vault');
      else if (nativeCache.bal < gasCfg.minReserve) add('WARNING', 'var(--yellow)', 'Gas Reserve is below recommended levels (' + nativeCache.bal.toFixed(4) + ' / ' + gasCfg.minReserve + ' USDC).', 'vault');
    }
    const vv = vaultView('USDC');
    if (vv.real !== null && vv.real > 0) {
      if (vv.locked + vv.automation + vv.treasury === 0) add('INFO', 'var(--blue)', 'No vault allocations set — 100% of the AI balance is operational. Consider locking a portion.', 'vault');
      if (vv.treasury === 0 && vv.real >= 100) add('INFO', 'var(--blue)', 'Treasury Allocation is unused with ' + vv.real.toFixed(0) + ' USDC on the agent.', 'vault');
      if (vv.overAllocated) add('CRITICAL', 'var(--red)', 'Vault allocations exceed the real on-chain balance — fix the allocation.', 'vault');
    }
    const thisMonth = spentUsdSince(2592000000);
    const prevMonth = (function () {
      const from = Date.now() - 5184000000, to = Date.now() - 2592000000;
      return history.reduce(function (s, h) { return (h.at >= from && h.at < to && h.kind === 'execution' && h.status === 'executed') ? s + (Number(h.amountUsd) || 0) : s; }, 0);
    })();
    if (prevMonth > 0 && thisMonth > prevMonth) add('WARNING', 'var(--yellow)', 'Monthly spending increased by ' + Math.round(((thisMonth - prevMonth) / prevMonth) * 100) + '% (' + fmtUsd(prevMonth) + ' → ' + fmtUsd(thisMonth) + ').', 'history');
    try {
      const active = AgentAuthorization.getActive();
      const expiring = active.filter(function (a) { return a.expiresAt - Date.now() < 604800000; });
      if (expiring.length) add('WARNING', 'var(--yellow)', expiring.length + ' authorization(s) expiring within 7 days — renew to keep automations running.', 'permissions');
      if (!active.length && workflows.length + intents.length > 0) add('WARNING', 'var(--yellow)', 'No active permission grants — intents will fail the Permission Engine check.', 'permissions');
    } catch (_e) { /* ignore */ }
    try {
      const scheds = ScheduleEngine.getAll();
      const stale = scheds.filter(function (s) { return s.status === 'Active' && s.nextRun && new Date(s.nextRun).getTime() < Date.now() - 3600000; });
      if (stale.length) add('INFO', 'var(--blue)', stale.length + ' schedule(s) past due — the agent scheduler will pick them up, or run them manually.', 'scheduled');
    } catch (_e) { /* ignore */ }
    if (emergencyStop) add('CRITICAL', 'var(--red)', 'Emergency Stop is active — all AI operations are frozen.', 'security');
    let autoScore = 100;
    const failedRuns = intents.filter(function (i) { return i.status === 'failed'; }).length;
    const okRuns = intents.filter(function (i) { return i.status === 'executed'; }).length;
    if (failedRuns + okRuns > 0) autoScore -= Math.round((failedRuns / (failedRuns + okRuns)) * 40);
    if (nativeCache.bal !== null && nativeCache.bal < gasCfg.minReserve) autoScore -= 25;
    if (emergencyStop) autoScore -= 20;
    try { if (!AgentAuthorization.getActive().length) autoScore -= 15; } catch (_e) { /* ignore */ }
    add(autoScore >= 80 ? 'GOOD' : autoScore >= 50 ? 'WARNING' : 'CRITICAL', autoScore >= 80 ? 'var(--green)' : autoScore >= 50 ? 'var(--yellow)' : 'var(--red)', 'Automation Health Score: ' + Math.max(0, autoScore) + '/100 (derived from real executions, gas, grants and stop state).', 'mission');
    return recs;
  }

  function renderRecommendations() {
    const box = $id('aiw-recs-body');
    if (!box) return;
    const recs = buildRecommendations();
    box.innerHTML = recs.map(function (r) {
      return '<div style="display:flex;gap:8px;align-items:flex-start;border:1px solid var(--border);border-radius:6px;padding:8px;margin-bottom:6px;background:rgba(0,0,0,.15)">' +
        '<span class="chip" style="border:1px solid var(--border);color:' + r.color + ';flex-shrink:0">' + esc(r.sev) + '</span>' +
        '<span style="font-size:9.5px;color:var(--text);line-height:1.5;flex:1">' + esc(r.text) + '</span>' +
        (r.tab ? '<button class="btn" style="font-size:8px;padding:2px 8px;flex-shrink:0" onclick="AIWallet.showTab(\'' + r.tab + '\')">Open</button>' : '') + '</div>';
    }).join('') + '<div style="font-size:8px;color:var(--muted2)">Informational only — recommendations never change configurations, grant permissions or execute operations.</div>';
  }

  /* ══════════════════════════════════════════════════════════════════
     PHASE 5 · AI REPORTS CENTER — read-only, real historical data
     ══════════════════════════════════════════════════════════════════ */
  let lastReport = null;

  function reportWindowMs(type) {
    return type === 'daily' ? 86400000 : type === 'weekly' ? 604800000 : 2592000000;
  }

  function generateReport(type) {
    const since = Date.now() - reportWindowMs(type);
    const inWindow = history.filter(function (h) { return h.at >= since; });
    const txs = inWindow.filter(function (h) { return h.txHash; });
    const schedActivity = [];
    try {
      ScheduleEngine.getAll().forEach(function (s) {
        (s.executionHistory || []).forEach(function (e) {
          if (new Date(e.timestamp).getTime() >= since) schedActivity.push({ name: s.name || s.type, amount: e.amount, token: e.token, status: e.status, at: e.timestamp, by: s.createdBy });
        });
      });
    } catch (_e) { /* ignore */ }
    let authChanges = [];
    try { authChanges = (AgentAuthorization.getAuthHistory(50) || []).filter(function (r) { return r.timestamp >= since; }); } catch (_e) { /* ignore */ }
    const decisions = inWindow.filter(function (h) { return h.kind === 'validation'; });
    const security = inWindow.filter(function (h) { return h.kind === 'security'; });
    const gs = gasSums();
    const vaultSnap = { USDC: vaultView('USDC'), EURC: vaultView('EURC') };
    lastReport = {
      type: type, generatedAt: new Date().toISOString(), window: type,
      financialSummary: {
        spentUsd: spentUsdSince(reportWindowMs(type)),
        fundingOps: inWindow.filter(function (h) { return h.kind === 'funding'; }).length,
        onchainTxs: txs.length,
        portfolioUsd: portfolioTotal()
      },
      transactions: txs.slice(0, 25),
      vaultAllocations: vaultSnap,
      scheduleActivity: schedActivity.slice(0, 25),
      automationActivity: { workflows: workflows.map(function (w) { return { name: w.name, status: w.status, runs: w.runCount || 0 }; }), intentsExecuted: intents.filter(function (i) { return i.status === 'executed' && i.executedAt >= since; }).length },
      aiDecisions: { approved: decisions.filter(function (d) { return d.status === 'approved'; }).length, rejected: decisions.filter(function (d) { return d.status === 'rejected'; }).length },
      permissionChanges: authChanges.slice(0, 15),
      securityEvents: security.slice(0, 15),
      gas: { today: gs.today, week: gs.week, month: gs.month, balance: nativeCache.bal },
      healthScores: { ai: null, recommendations: buildRecommendations().map(function (r) { return '[' + r.sev + '] ' + r.text; }) }
    };
    renderReports();
    pushHistory({ kind: 'report', status: 'generated', reason: type });
    return lastReport;
  }

  function renderReports() {
    const box = $id('aiw-reports-body');
    if (!box) return;
    if (!lastReport) { box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">Pick a report above — assembled read-only from real historical data (module history, schedules, audit, auth history, receipts).</div>'; return; }
    const r = lastReport;
    function sec(title, inner) { return '<div class="st-lbl" style="margin-top:8px">' + esc(title) + '</div>' + inner; }
    let html = '<div style="display:flex;align-items:center;gap:8px"><span style="font-size:11px;font-weight:700;color:var(--text);text-transform:capitalize">' + esc(r.type) + ' Report</span><span style="font-size:8px;color:var(--muted2)">' + esc(new Date(r.generatedAt).toLocaleString()) + '</span>' +
      '<button class="btn" style="font-size:8px;padding:2px 8px;margin-left:auto" onclick="AIWallet.exportReport()"><i class="ti ti-download"></i>Export JSON</button></div>';
    html += sec('Financial Summary', '<div style="font-size:9px;color:var(--muted2)">Spent: <b style="color:var(--text)">' + fmtUsd(r.financialSummary.spentUsd) + '</b> · Funding ops: ' + r.financialSummary.fundingOps + ' · On-chain txs: ' + r.financialSummary.onchainTxs + ' · Portfolio: <b style="color:var(--green)">' + fmtUsd(r.financialSummary.portfolioUsd) + '</b></div>');
    html += sec('Vault Allocations (USDC)', '<div style="font-size:9px;color:var(--muted2)">Operational ' + (r.vaultAllocations.USDC.operational === null ? '—' : r.vaultAllocations.USDC.operational.toFixed(2)) + ' · Locked ' + r.vaultAllocations.USDC.locked.toFixed(2) + ' · Automation ' + r.vaultAllocations.USDC.automation.toFixed(2) + ' · Treasury ' + r.vaultAllocations.USDC.treasury.toFixed(2) + '</div>');
    html += sec('Transactions (' + r.transactions.length + ')', r.transactions.length ? r.transactions.slice(0, 8).map(function (t) {
      return '<div style="font-size:8.5px;color:var(--muted2)">▸ ' + esc(new Date(t.at).toLocaleString() + ' · ' + (t.op || t.kind) + ' · ' + (t.amount || '') + ' ' + (t.token || '')) + ' <a href="' + explorerTx(t.txHash) + '" target="_blank" rel="noopener" style="color:var(--blue)">' + esc(short(t.txHash)) + '</a></div>';
    }).join('') : '<div style="font-size:8.5px;color:var(--muted2)">None in window.</div>');
    html += sec('Schedule Activity (' + r.scheduleActivity.length + ')', r.scheduleActivity.length ? r.scheduleActivity.slice(0, 6).map(function (s) { return '<div style="font-size:8.5px;color:var(--muted2)">▸ ' + esc(s.name + ' · ' + s.amount + ' ' + s.token + ' · ' + s.status + ' · ' + new Date(s.at).toLocaleString()) + '</div>'; }).join('') : '<div style="font-size:8.5px;color:var(--muted2)">None.</div>');
    html += sec('Automation & Workflows', '<div style="font-size:8.5px;color:var(--muted2)">Intents executed: ' + r.automationActivity.intentsExecuted + (r.automationActivity.workflows.length ? '<br>' + r.automationActivity.workflows.map(function (w) { return '▸ ' + esc(w.name + ' · ' + w.status + ' · ' + w.runs + ' runs'); }).join('<br>') : '') + '</div>');
    html += sec('AI Decisions', '<div style="font-size:8.5px;color:var(--muted2)">Approved: <b style="color:var(--green)">' + r.aiDecisions.approved + '</b> · Rejected: <b style="color:var(--red)">' + r.aiDecisions.rejected + '</b></div>');
    html += sec('Permission Changes (' + r.permissionChanges.length + ')', r.permissionChanges.length ? r.permissionChanges.slice(0, 5).map(function (p) { return '<div style="font-size:8.5px;color:var(--muted2)">▸ ' + esc(new Date(p.timestamp).toLocaleString() + ' · ' + p.action + ' · ' + p.authId) + '</div>'; }).join('') : '<div style="font-size:8.5px;color:var(--muted2)">None.</div>');
    html += sec('Security Events (' + r.securityEvents.length + ')', r.securityEvents.length ? r.securityEvents.slice(0, 5).map(function (s) { return '<div style="font-size:8.5px;color:var(--muted2)">▸ ' + esc(new Date(s.at).toLocaleString() + ' · ' + s.status + (s.reason ? ' · ' + s.reason : '')) + '</div>'; }).join('') : '<div style="font-size:8.5px;color:var(--muted2)">None.</div>');
    html += sec('Gas (real receipts)', '<div style="font-size:8.5px;color:var(--muted2)">Today ' + r.gas.today.toFixed(6) + ' · Week ' + r.gas.week.toFixed(6) + ' · Month ' + r.gas.month.toFixed(6) + ' USDC · Balance ' + (r.gas.balance === null ? '—' : r.gas.balance.toFixed(4)) + '</div>');
    html += sec('Recommendations', r.healthScores.recommendations.slice(0, 5).map(function (t) { return '<div style="font-size:8.5px;color:var(--muted2)">▸ ' + esc(t) + '</div>'; }).join(''));
    box.innerHTML = html;
  }

  function exportReport() {
    if (!lastReport) return;
    try {
      const blob = new Blob([JSON.stringify(lastReport, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'aiw-report-' + lastReport.type + '-' + Date.now() + '.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    } catch (e) { notify('Export failed: ' + (e.message || e), 'error'); }
  }



  /* ══════════════════════════════════════════════════════════════════
     RENDERING (all output escaped; renders only inside #page-aiwallet)
     ══════════════════════════════════════════════════════════════════ */
  function chip(text, color) {
    return '<span class="chip" style="border:1px solid var(--border);color:' + color + '">' + esc(text) + '</span>';
  }

  /* ── Internal tab menu (scoped to #page-aiwallet) ─────────────────── */
  const TABS = ['mission', 'assistant', 'overview', 'vault', 'approvals', 'simulate', 'workflows', 'automation', 'executions', 'scheduled', 'permissions', 'limits', 'profiles', 'insights', 'reports', 'history', 'timeline', 'security'];
  function showTab(name) {
    if (TABS.indexOf(name) === -1) name = 'mission';
    TABS.forEach(function (t) {
      const tab = $id('aiw-tab-' + t);
      const panel = $id('aiw-panel-' + t);
      if (tab) tab.classList.toggle('active', t === name);
      if (panel) panel.classList.toggle('active', t === name);
    });
    if(name==='permissions'){
      renderPermissions();
      const scope=F.scope();
      window.AgentSync?.refresh().then(()=>{
        if(scope===F.scope())renderPermissions();
      }).catch(()=>{if(scope===F.scope())grantNotice('Could not refresh Circle permissions. Check the connection and retry.','error');});
    }
    settings.lastTab = name;
    lsSave(K.settings, settings);
    if (name === 'overview' || name === 'mission') { refreshPortfolio(false); if (name === 'mission') renderMission(); }
    if (name === 'vault') renderVaultPanel();
    if (name === 'timeline') renderTimeline();
    if (name === 'approvals') renderApprovals();
    if (name === 'assistant') renderAssistant();
    if (name === 'workflows') { renderWorkflows(); renderWfDraft(); }
    if (name === 'insights') renderRecommendations();
    if (name === 'reports') renderReports();
  }

  function updatePendingBadge() {
    const badge = $id('aiw-badge-pending');
    if (badge) {
      const n = intents.filter(function (i) { return ['validating', 'approved', 'executing'].indexOf(i.status) !== -1; }).length;
      badge.textContent = String(n);
      badge.style.display = n > 0 ? '' : 'none';
    }
    const ab = $id('aiw-badge-approvals');
    if (ab) {
      const m = approvals.filter(function (a) { return a.status === 'pending'; }).length + intents.filter(function (i) { return i.status === 'approved'; }).length;
      ab.textContent = String(m);
      ab.style.display = m > 0 ? '' : 'none';
    }
  }

  function renderStatus() {
    const el = $id('aiw-status-bar');
    if (!el) return;
    let agentOk = false, paused = false;
    try {
      agentOk = !!agentAddr(); // uses circleWalletAddr() — canonical identity
      if (typeof SecureSignerProvider !== 'undefined' && SecureSignerProvider.isPaused) paused = SecureSignerProvider.isPaused();
      else if (typeof AgentWalletManager !== 'undefined' && AgentWalletManager.isPaused) paused = AgentWalletManager.isPaused();
    } catch (_e) { /* ignore */ }
    el.innerHTML =
      chip('Mode: ' + mode.toUpperCase(), mode === 'personal' ? 'var(--muted2)' : 'var(--purple)') +
      chip(emergencyStop ? 'EMERGENCY STOP' : paused ? 'Paused' : circleStatus().label, emergencyStop ? 'var(--red)' : paused || !circleStatus().ready ? 'var(--yellow)' : 'var(--green)') +
      chip('Circle Agent' + (agentOk ? ' ' + short(agentAddr()) : ''), agentOk && circleStatus().ready && !paused ? 'var(--green)' : 'var(--yellow)') +
      chip('v' + VERSION, 'var(--muted2)');
    const modeSel = $id('aiw-mode');
    if (modeSel && modeSel.value !== mode) modeSel.value = mode;
    const st = $id('aiw-estop-toggle');
    if (st) st.classList.toggle('on', emergencyStop);
  }

  function renderPortfolio() {
    const box = $id('aiw-portfolio-body');
    if (!box) return;
    if (!portfolioCache.rows.length) { box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">No portfolio data yet — loading from chain…</div>'; return; }
    let html = '';
    portfolioCache.rows.forEach(function (r) {
      html += '<div style="background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:9px;margin-bottom:7px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">' +
        '<span style="font-size:10px;font-weight:600;color:var(--text)">' + esc(r.label) + '</span>' +
        '<span style="font-size:9px;color:var(--muted2)">' + (r.addr ? esc(short(r.addr)) : 'not connected') + '</span></div>';
      if (!r.addr) html += '<div style="font-size:9px;color:var(--muted2)">—</div>';
      else if (!r.tokens.length) html += '<div style="font-size:9px;color:var(--muted2)">Balance unavailable (RPC)</div>';
      else r.tokens.forEach(function (t) {
        html += '<div style="display:flex;justify-content:space-between;font-size:9.5px;padding:2px 0">' +
          '<span style="color:var(--muted2)">' + esc(t.sym) + '</span>' +
          '<span style="color:var(--text)">' + F.scheduleAmount(t.exact) + ' <span style="color:var(--muted2)">(' + fmtUsd(t.usd) + ')</span></span></div>';
      });
      html += '</div>';
    });
    box.innerHTML = '<div style="display:flex;justify-content:space-between;margin-bottom:8px"><span class="st-lbl">Total Portfolio Value</span><span style="font-size:15px;font-weight:700;color:var(--green)">' + portfolioLabel() + '</span></div>' + html +
      '<div style="font-size:8px;color:var(--muted2)">Read-only · balances on Arc Mainnet · updated ' + new Date(portfolioCache.at).toLocaleTimeString() + '</div>';
  }

  function statusColor(s) {
    return { validating: 'var(--yellow)', approved: 'var(--blue)', executing: 'var(--purple)', executed: 'var(--green)', rejected: 'var(--red)', failed: 'var(--red)', cancelled: 'var(--muted2)' }[s] || 'var(--muted2)';
  }

  function renderExecutions() {
    const pend = $id('aiw-pending-body');
    const done = $id('aiw-completed-body');
    if (!pend || !done) return;
    const pending = intents.filter(function (i) { return ['validating', 'approved', 'executing'].indexOf(i.status) !== -1; });
    const completed = intents.filter(function (i) { return ['executed', 'rejected', 'failed', 'cancelled'].indexOf(i.status) !== -1; });
    function row(it, withActions) {
      let checksHtml = '';
      if (it.checks && it.checks.length) {
        const failed = it.checks.filter(function (c) { return !c.passed; });
        checksHtml = '<div style="font-size:8px;color:var(--muted2);margin-top:2px">' +
          it.checks.filter(function (c) { return c.passed; }).length + '/' + it.checks.length + ' validations passed' +
          (failed.length ? ' · <span style="color:var(--red)">' + esc(failed.map(function (c) { return c.name; }).join(', ')) + '</span>' : '') + '</div>';
      }
      let actions = '';
      if (withActions) {
        if (['approved','interrupted'].includes(it.status)) actions += '<button class="btn primary" style="font-size:8.5px;padding:2px 8px" onclick="AIWallet.executeIntent(\'' + esc(it.id) + '\')">Execute</button>';
        if (it.status !== 'executing') actions += '<button class="btn" style="font-size:8.5px;padding:2px 8px" onclick="AIWallet.cancelIntent(\'' + esc(it.id) + '\')">Cancel</button>';
        else actions += '<button class="btn" style="font-size:8.5px;padding:2px 8px" onclick="AIWallet.cancelIntent(\'' + esc(it.id) + '\')">Halt</button>';
      }
      return '<div style="background:rgba(0,0,0,.18);border:1px solid var(--border);border-radius:6px;padding:8px;margin-bottom:6px">' +
        '<div style="display:flex;align-items:center;gap:6px">' +
        '<span style="font-size:9px;font-weight:700;color:' + statusColor(it.status) + ';text-transform:uppercase">' + esc(it.status) + '</span>' +
        '<span style="font-size:9.5px;color:var(--text);font-weight:600">' + esc(it.op) + ' · ' + esc(String(it.amount)) + ' ' + esc(it.token) + '</span>' +
        (it.riskLevel ? '<span style="font-size:8px;color:var(--muted2)">risk ' + esc(it.riskLevel) + '</span>' : '') +
        '<span style="margin-left:auto;display:flex;gap:4px">' + actions + '</span></div>' +
        '<div style="font-size:8.5px;color:var(--muted2);margin-top:3px">' + esc(it.id) + ' · src: ' + esc(it.source) + ' · nonce #' + it.nonce +
        (it.to ? ' · to ' + esc(short(it.to)) : '') + (it.recipients && it.recipients.length > 1 ? ' · ' + it.recipients.length + ' recipients' : '') + '</div>' +
        (it.status === 'validating' && typeof ExecutionWatchdog !== 'undefined' ? ExecutionWatchdog.buildStageProgressHTML(it) : '') +
        (it.reason ? '<div style="font-size:8px;color:var(--red);margin-top:2px">' + esc(it.reason) + '</div>' : '') +
        checksHtml + timelineHtml(it) + '</div>';
    }
    pend.innerHTML = pending.length ? pending.map(function (i) { return row(i, true); }).join('') : '<div style="font-size:9.5px;color:var(--muted2)">No pending executions.</div>';
    done.innerHTML = completed.length ? completed.slice(0, 12).map(function (i) { return row(i, false); }).join('') : '<div style="font-size:9.5px;color:var(--muted2)">Nothing completed yet.</div>';
    updatePendingBadge();
  }

  function renderScheduled() {
    const box = $id('aiw-scheduled-body');
    if (!box) return;
    let all = [];
    try { if (typeof ScheduleEngine !== 'undefined') all = ScheduleEngine.getAll(); } catch (_e) { /* ignore */ }
    if (!all.length) { box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">No scheduled tasks.</div>'; return; }
    box.innerHTML = all.slice(0, 15).map(function (s) {
      const mine = s.createdBy === 'aiwallet';
      const src = mine ? 'AI Smart Wallet' : (s.createdBy === 'user' ? 'Schedule page' : esc(s.createdBy || 'user'));
      const latestHist = (s.executionHistory && s.executionHistory.length) ? s.executionHistory[0] : null;
      let actions = '';
      if (mine) {
        if (s.status === 'Active') actions += '<button class="btn" style="font-size:8px;padding:2px 7px" onclick="AIWallet.pauseSchedule(\'' + esc(s.id) + '\')">Pause</button>';
        if (s.status === 'Paused') actions += '<button class="btn" style="font-size:8px;padding:2px 7px" onclick="AIWallet.resumeSchedule(\'' + esc(s.id) + '\')">Resume</button>';
        actions += '<button class="btn" style="font-size:8px;padding:2px 7px" onclick="AIWallet.deleteSchedule(\'' + esc(s.id) + '\')">Delete</button>';
      }
      var histSuffix = '';
      if (latestHist && latestHist.txHash) {
        histSuffix = ' · last tx: <a href="' + explorerTx(latestHist.txHash) + '" target="_blank" rel="noopener" style="color:var(--blue);text-decoration:none">' + esc(short(latestHist.txHash)) + '</a>';
        if (latestHist.gasUsed) histSuffix += ' · gas: ' + Number(latestHist.gasUsed).toLocaleString();
        if (latestHist.status) histSuffix += ' · <span style="color:' + (latestHist.status === 'executed' ? 'var(--green)' : 'var(--red)') + '">' + esc(latestHist.status) + '</span>';
      }
      return '<div style="display:flex;align-items:center;gap:7px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:5px;background:rgba(0,0,0,.15)">' +
        '<span style="width:7px;height:7px;border-radius:50%;flex-shrink:0;background:' + (s.status === 'Active' ? 'var(--green)' : s.status === 'Paused' ? 'var(--yellow)' : 'var(--muted)') + '"></span>' +
        '<div style="flex:1;min-width:0"><div style="font-size:9.5px;font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(s.name || s.type) + '</div>' +
        '<div style="font-size:8px;color:var(--muted2)">' + esc(s.type) + ' · ' + esc(String(s.amount)) + ' ' + esc(s.token) + ' · ' + esc(s.freq) + ' · next ' + (s.nextRun ? esc(new Date(s.nextRun).toLocaleString()) : '—') + ' · by ' + src + ' · runs ' + (s.execCount || 0) + histSuffix + '</div></div>' +
        '<span style="display:flex;gap:4px">' + actions + '</span></div>';
    }).join('') + '<div style="font-size:8px;color:var(--muted2)">Tasks created elsewhere are shown read-only. Executor: existing Circle AI Smart Wallet scheduler.</div>';
  }

  function renderPermissions() {
    const box = $id('aiw-permissions-body');
    if (!box) return;
    if (typeof AgentAuthorization === 'undefined') {
      box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">AgentAuthorization engine unavailable.</div>';
      return;
    }
    try {
      const active = AgentAuthorization.getActive();
      const inactive=AgentAuthorization.getOwned().filter(a=>!active.some(g=>a.id===g.id));
      const group=a=>a.creation?'srv-'+a.creation:a.id;
      const groups=new Map();
      for(const a of active){
        const key=group(a);
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(a);
      }
      let html = '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:8px">' +
        '<div><div class="st-lbl">Active Grants</div><div class="st-val" style="font-size:15px">' + groups.size + '</div></div>' +
        '<div><div class="st-lbl">Total Spend Cap</div><div class="st-val" style="font-size:15px">' + 'By grant' + '</div></div>' +
        '<div><div class="st-lbl">Daily Cap</div><div class="st-val" style="font-size:15px">' + 'By grant' + '</div></div></div>';
      if (!active.length) {
        html += '<div style="font-size:9px;color:var(--muted2)">No active authorizations. Use Grant Permission to review access.</div>';
      }
      const renderGrant=(a,enabled)=>{
          const canEdit=a.version===2&&['active','expired'].includes(a.status);
          const operation=enabled?'Edit permissions':'Renew authorization';
          const {reserved}=window.AgentPayment.remaining(a);
          const state=window.AgentPayment.availability(a);
          const source=a.remote?'Circle account':a.allowPayments&&window.AgentSync?.remote()?'Local · not valid for Circle account payments':'Local';
          const restriction=a.automationId?(a.automationId.startsWith('doc1.')?'Document only · ':'Automation only · ')+a.automationId:'';
          html += '<div style="overflow-wrap:anywhere;min-width:0;border:1px solid var(--border);border-radius:6px;padding:7px 9px;margin-bottom:5px;background:rgba(0,0,0,.15)">' +
            '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px"><span style="font-size:9.5px;font-weight:600;color:var(--text)">' + esc(a.id) + '</span>' +
            '<span style="font-size:8px;color:var(--muted2)">expires ' + esc(AgentAuthorization.fmtTimeLeft(a.expiresAt)) + '</span>' +
            (canEdit?'<button class="btn" data-review="'+esc(a.id)+'">'+operation+'</button>':'')+
            (a.status==='active'?'<button class="btn" style="margin-left:auto;font-size:8px;padding:2px 7px" data-revoke="'+esc(a.id)+'">Revoke</button>':'')+'</div>'+
            '<div>'+esc(a.mode||'Legacy')+' · '+esc(enabled?'Active':a.status==='active'?a.expiresAt<=Date.now()?'Expired':'Not yet active':a.status)+
            ' · '+esc(new Date(a.expiresAt).toLocaleString('en-US'))+' · token units</div>'+
            '<div style="font-size:8.5px;color:var(--muted2);margin-top:3px">Ops: ' + esc(a.allowedOperations?.length?a.allowedOperations.join(', '):AgentAuthorization.fmtAllowedOps(a)) +
            ' · Max ' + (a.maxSpending?esc(a.maxSpending):'No cap') + ' · Daily ' + (a.dailyLimit?esc(a.dailyLimit):'No cap') + ' (used ' + esc(a.dailyUsed || 0) + ') · Max Tx '+esc(a.maxPerTx||'No cap')+'</div>'+
            '<div style="font-size:9px">'+esc(source+(state?' · '+state:'')+' · '+a.allowedTokens.join(', ')+' · '+a.allowedNetworks.join(', '))+
            (restriction?'<br>'+esc(restriction):'')+'<br>Recipients · '+esc(a.allowedRecipients.join(', '))+
            (a.allowedContracts&&!a.allowedContracts.includes('*')?'<br>Contracts · '+esc(a.allowedContracts.join(', ')):'')+
            (a.timeWindow?'<br>'+esc(a.timeWindow.start+'–'+a.timeWindow.end+' UTC'):'')+
            '<br>Used '+esc(a.usedSpending||0)+' · Reserved '+esc(reserved)+' · Uses '+esc(a.useCount||0)+' / '+esc(a.maxUses||'Unlimited')+
            '<br>Remaining · '+esc(window.AgentPayment.allowance(a))+'</div></div>';
      };
      for(const grants of groups.values()){
        if(grants.length>1)html+='<div>Combined permission · separate shares. Actions affect only the selected share.';
        for(const g of grants)renderGrant(g,true);
        if(grants.length>1)html+='</div>';
      }
      if(inactive.length){
        html+='<details><summary>Permission history ('+inactive.length+')</summary>';
        for(const g of inactive)renderGrant(g,false);
        html+='</details>';
      }
      const template=document.createElement('template');
      template.innerHTML=html;
      const details=box.querySelector('details');
      if(details?.open)template.content.querySelector('details')?.setAttribute('open','');
      if(box.innerHTML!==template.innerHTML)box.replaceChildren(template.content);
      box.onclick=e=>{
        if(e.target.dataset.review)beginGrant(e.target.dataset.review);
        if(e.target.dataset.revoke)revokeAuth(e.target.dataset.revoke);
      };
    } catch (e) {
      box.innerHTML = '<div style="font-size:9.5px;color:var(--red)">Permission engine error: ' + esc(e.message || e) + '</div>';
    }
  }

  function renderLimits() {
    const ids = { 'aiw-lim-perop': limits.perOpUsd, 'aiw-lim-daily': limits.dailyUsd, 'aiw-lim-monthly': limits.monthlyUsd, 'aiw-lim-hstart': limits.hourStart, 'aiw-lim-hend': limits.hourEnd };
    Object.keys(ids).forEach(function (id) { const el = $id(id); if (el) el.value = ids[id]; });
    const spent = $id('aiw-lim-spent');
    if (spent) spent.innerHTML = 'Spent via AI Smart Wallet: <b style="color:var(--text)">' + fmtUsd(spentUsdSince(86400000)) + '</b> today · <b style="color:var(--text)">' + fmtUsd(spentUsdSince(2592000000)) + '</b> this month';
    document.querySelectorAll('[data-aiw-op]').forEach(function (el) {
      el.classList.toggle('on', limits.allowedOps.indexOf(el.getAttribute('data-aiw-op')) !== -1);
    });
    document.querySelectorAll('[data-aiw-token]').forEach(function (el) {
      el.classList.toggle('on', limits.allowedTokens.indexOf(el.getAttribute('data-aiw-token')) !== -1);
    });
  }

  function renderPolicies() {
    const box = $id('aiw-policies-body');
    if (!box) return;
    if (typeof PolicyEngine === 'undefined') { box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">PolicyEngine unavailable.</div>'; return; }
    try {
      const d = PolicyEngine.getDefaults();
      box.innerHTML =
        '<div class="stg-row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;padding:5px 0"><span style="color:var(--muted2)">Max daily operations</span><input class="cinput" style="width:80px" type="number" id="aiw-pol-maxops" value="' + Number(d.maxDailyOps || 50) + '"/></div>' +
        '<div class="stg-row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;padding:5px 0"><span style="color:var(--muted2)">Max gas per op (USD)</span><input class="cinput" style="width:80px" type="number" id="aiw-pol-maxgas" value="' + Number(d.maxGasUsd || 5) + '"/></div>' +
        '<div class="stg-row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;padding:5px 0"><span style="color:var(--muted2)">Require risk check</span><span class="stg-toggle ' + (d.requireRiskCheck ? 'on' : '') + '" style="min-width:44px" id="aiw-pol-risk" onclick="AIWallet.togglePolicy(\'requireRiskCheck\',this)"></span></div>' +
        '<div class="stg-row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;padding:5px 0"><span style="color:var(--muted2)">Require authorization</span><span class="stg-toggle ' + (d.requireAuthorization ? 'on' : '') + '" style="min-width:44px" id="aiw-pol-auth" onclick="AIWallet.togglePolicy(\'requireAuthorization\',this)"></span></div>' +
        '<button class="btn primary" style="font-size:9px;margin-top:6px" onclick="AIWallet.savePolicies()">Save Policies</button>' +
        '<div style="font-size:8px;color:var(--muted2);margin-top:5px">Stored in the shared PolicyEngine — the same rules govern Autonoma executions.</div>';
    } catch (e) {
      box.innerHTML = '<div style="font-size:9.5px;color:var(--red)">Policy engine error: ' + esc(e.message || e) + '</div>';
    }
  }

  function renderAgentInfo() {
    const box = $id('aiw-agent-body');
    if (!box) return;
    try {
      const addr = agentAddr(); // circleWalletAddr() — Circle Wallet is the canonical identity
      if (!addr) {
        box.innerHTML = '<div style="font-size:9.5px;color:var(--muted2)">Circle AI Smart Wallet not yet configured. Set up the Circle Agent in settings to enable AI Smart Wallet execution.</div>';
        return;
      }
      // Auth summary
      var authCount = 0;
      try { if (typeof AgentAuthorization !== 'undefined') authCount = AgentAuthorization.getAuthSummary().count; } catch (_e) {}
      box.innerHTML =
        '<div style="font-size:9.5px;display:flex;flex-direction:column;gap:5px">' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Circle Wallet</span><span style="color:#2775ca;font-family:monospace">' + esc(short(addr)) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Type</span><span style="color:var(--text)">Circle Developer Wallet</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Execution chain</span><span style="color:var(--text)">Arc Mainnet · 5042</span></div>' +
        '<div style="display:flex;justify-content:space-between"><span style="color:var(--muted2)">Active authorizations</span><span style="color:' + (authCount > 0 ? 'var(--green)' : 'var(--muted2)') + '">' + authCount + '</span></div>' +
        '</div><div style="font-size:8px;color:var(--muted2);margin-top:7px">Circle AI Smart Wallet. The AI Smart Wallet never stores or exports keys — all execution is gated by AgentAuthorization.</div>';
    } catch (e) {
      box.innerHTML = '<div style="font-size:9.5px;color:var(--red)">Agent info error: ' + esc(e.message || e) + '</div>';
    }
  }

  function renderHistory() {
    const box = $id('aiw-history-body');
    if (!box) return;
    let audit = [];
    try { if (typeof AgentAudit !== 'undefined' && AgentAudit.getRecords) audit = AgentAudit.getRecords(10) || []; } catch (_e) { /* ignore */ }
    let html = '';
    history.slice(0, 25).forEach(function (h) {
      const col = h.status === 'executed' || h.status === 'approved' || h.status === 'confirmed' ? 'var(--green)' : (h.status === 'rejected' || h.status === 'failed' || h.status === 'aborted' ? 'var(--red)' : 'var(--muted2)');
      const txLink = (h.txHash && /^0x[0-9a-fA-F]{64}$/.test(h.txHash))
        ? ' <a href="' + explorerTx(h.txHash) + '" target="_blank" rel="noopener" style="color:var(--blue);text-decoration:none">' + esc(short(h.txHash)) + '</a>'
        : '';
      var extraMeta = '';
      if (h.sender) extraMeta += ' · from ' + esc(short(h.sender));
      if (h.recipient) extraMeta += ' · to ' + esc(short(String(h.recipient)));
      if (h.gasUsed != null) extraMeta += ' · gas ' + Number(h.gasUsed).toLocaleString();
      if (h.executor) extraMeta += ' · ' + esc(h.executor);
      var tsDisplay = h.ts ? new Date(h.ts).toLocaleString() : new Date(h.at).toLocaleTimeString();
      html += '<div style="display:flex;gap:6px;font-size:8.5px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,.03)">' +
        '<span style="color:var(--muted2);flex-shrink:0">' + tsDisplay + '</span>' +
        '<span style="color:' + col + ';text-transform:uppercase;flex-shrink:0">' + esc(h.kind + ':' + h.status) + '</span>' +
        '<span style="color:var(--muted2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc((h.intentId || h.schedId || h.op || '') + (h.op && h.intentId ? ' · ' + h.op : '') + (h.amount ? ' · ' + h.amount + ' ' + (h.token || '') : '') + extraMeta + (h.reason ? ' · ' + h.reason : '')) + txLink + '</span></div>';
    });
    if (!html) html = '<div style="font-size:9.5px;color:var(--muted2)">No local AI wallet activity.</div>';
    html = '<button class="btn" type="button" style="font-size:9px" onclick="CircleAgent.openHistory()">Circle transaction history</button>' + html;
    if (audit.length) {
      html += '<div class="st-lbl" style="margin-top:8px">Agent Audit Trail (shared engine)</div>';
      audit.forEach(function (r) {
        html += '<div style="display:flex;gap:6px;font-size:8.5px;padding:3px 0;color:var(--muted2)">' +
          '<span>' + esc(r.timestamp ? new Date(r.timestamp).toLocaleTimeString() : '') + '</span>' +
          '<span style="color:' + (r.result === 'success' ? 'var(--green)' : 'var(--red)') + '">' + esc(r.result || '') + '</span>' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc((r.operation || '') + ' · ' + (r.amount || '') + ' ' + (r.asset || '') + (r.transactionHash ? ' · ' + short(r.transactionHash) : '')) + '</span></div>';
      });
    }
    box.innerHTML = html;
  }

  function renderSecurity() {
    const auto = $id('aiw-sec-autoexec');
    if (auto) auto.classList.toggle('on', !!settings.autoExecute);
    const risk = $id('aiw-sec-maxrisk');
    if (risk && risk.value !== settings.maxRisk) risk.value = settings.maxRisk;
    const est = $id('aiw-estop-toggle');
    if (est) est.classList.toggle('on', emergencyStop);
    const lbl = $id('aiw-estop-label');
    if (lbl) {
      lbl.textContent = emergencyStop ? 'EMERGENCY STOP ACTIVE — AI executions disabled' : 'Emergency Stop (AI Smart Wallet scope only)';
      lbl.style.color = emergencyStop ? 'var(--red)' : 'var(--muted2)';
    }
  }

  function renderAll() {
    renderStatus(); renderExecutions(); renderScheduled(); renderPermissions();
    renderLimits(); renderPolicies(); renderAgentInfo(); renderHistory(); renderSecurity();
    renderWalletManager(); renderReceive(); renderGrantOps(); renderSecurityCenter(); renderHistoryStats();
    renderVaultPanel(); renderPortfolioIntelligence(); renderSchedDash(); renderAutoStats();
    renderMission(); renderApprovals(); renderProfiles(); renderTimeline();
    renderAssistant(); renderWorkflows(); renderWfDraft(); renderRecommendations(); renderReports();
    renderPortfolio(); renderMission(); renderPortfolioIntelligence();
  }

  /* ══════════════════════════════════════════════════════════════════
     UI ACTIONS (exposed)
     ══════════════════════════════════════════════════════════════════ */
  function setMode(m) {
    if (['personal', 'ai', 'hybrid'].indexOf(m) === -1) return;
    mode = m; lsSave(K.mode, mode);
    pushHistory({ kind: 'settings', status: 'mode_' + m });
    notify('Wallet mode: ' + m.toUpperCase() + (m === 'personal' ? ' — autonomous execution off' : ''), 'info');
    renderStatus(); renderHistory();
  }

  function saveLimits() {
    const num = function (id, def) { const el = $id(id); const v = parseFloat(el && el.value); return isFinite(v) && v >= 0 ? v : def; };
    limits.perOpUsd = num('aiw-lim-perop', limits.perOpUsd);
    limits.dailyUsd = num('aiw-lim-daily', limits.dailyUsd);
    limits.monthlyUsd = num('aiw-lim-monthly', limits.monthlyUsd);
    limits.hourStart = Math.min(23, Math.max(0, num('aiw-lim-hstart', limits.hourStart)));
    limits.hourEnd = Math.min(24, Math.max(1, num('aiw-lim-hend', limits.hourEnd)));
    lsSave(K.limits, limits);
    pushHistory({ kind: 'settings', status: 'limits_updated' });
    notify('Spending limits saved', 'success');
    renderLimits(); renderHistory();
  }

  function toggleOp(el) {
    const op = el.getAttribute('data-aiw-op');
    const i = limits.allowedOps.indexOf(op);
    if (i === -1) limits.allowedOps.push(op); else limits.allowedOps.splice(i, 1);
    lsSave(K.limits, limits); renderLimits();
  }
  function toggleToken(el) {
    const tk = el.getAttribute('data-aiw-token');
    const i = limits.allowedTokens.indexOf(tk);
    if (i === -1) limits.allowedTokens.push(tk); else limits.allowedTokens.splice(i, 1);
    // Removing a wallet token must not leave it selected in a new grant.
    if(!grantReview&&i!==-1){
      const token=Array.from(grantField('tokens')?.querySelectorAll('input')||[]).find(x=>x.value===tk);
      if(token)token.checked=false;
    }
    lsSave(K.limits, limits); renderLimits();
  }

  function toggleAutoExec() {
    settings.autoExecute = !settings.autoExecute;
    lsSave(K.settings, settings);
    pushHistory({ kind: 'settings', status: settings.autoExecute ? 'autoexec_on' : 'autoexec_off' });
    renderSecurity(); renderHistory();
  }
  function setMaxRisk(v) {
    if (['LOW', 'MEDIUM', 'HIGH'].indexOf(v) === -1) return;
    settings.maxRisk = v; lsSave(K.settings, settings);
    renderSecurity();
  }

  const pendingPolicy = {};
  function togglePolicy(key, el) {
    if (typeof PolicyEngine === 'undefined') return;
    const cur = key in pendingPolicy ? pendingPolicy[key] : !!PolicyEngine.getDefaults()[key];
    pendingPolicy[key] = !cur;
    if (el) el.classList.toggle('on', !cur);
  }
  function savePolicies() {
    if (typeof PolicyEngine === 'undefined') return;
    try {
      const ops = parseFloat(($id('aiw-pol-maxops') || {}).value);
      const gas = parseFloat(($id('aiw-pol-maxgas') || {}).value);
      if (isFinite(ops) && ops > 0) PolicyEngine.setDefault('maxDailyOps', ops);
      if (isFinite(gas) && gas > 0) PolicyEngine.setDefault('maxGasUsd', gas);
      Object.keys(pendingPolicy).forEach(function (k) { PolicyEngine.setDefault(k, pendingPolicy[k]); });
      pushHistory({ kind: 'settings', status: 'policies_updated' });
      notify('Policies saved to shared PolicyEngine', 'success');
    } catch (e) { notify('Policy save failed: ' + (e.message || e), 'error'); }
    renderPolicies(); renderHistory();
  }

  async function revokeAuth(id) {
    if (typeof AgentAuthorization === 'undefined') return;
    try {
      if(id.startsWith('srv-'))await window.AgentSync.manage('revoke',window.AgentSync.project().find(g=>g.id===id));
      else AgentAuthorization.revokeAuthorization(id);
      pushHistory({ kind: 'security', status: 'auth_revoked', reason: id });
      notify('Authorization ' + id + ' revoked', 'success');
    } catch (e) { notify('Revoke failed: ' + (e.message || e), 'error'); }
    renderPermissions(); renderHistory();
  }

  function pauseSchedule(id) {
    try { const s = ScheduleEngine.getById(id); if (s && s.createdBy === 'aiwallet') ScheduleEngine.update(id, { status: 'Paused' }); } catch (_e) { /* ignore */ }
    renderScheduled();
  }
  function resumeSchedule(id) {
    if (emergencyStop) { notify('Emergency Stop active — cannot resume', 'error'); return; }
    try { const s = ScheduleEngine.getById(id); if (s && s.createdBy === 'aiwallet') ScheduleEngine.update(id, { status: 'Active' }); } catch (_e) { /* ignore */ }
    renderScheduled();
  }
  function deleteSchedule(id) {
    try { const s = ScheduleEngine.getById(id); if (s && s.createdBy === 'aiwallet') ScheduleEngine.remove(id); } catch (_e) { /* ignore */ }
    renderScheduled();
  }

  function parseStartAt(v) {
    if (!v) return null;
    try {
      if (typeof parseDateTimeAsUTC === 'function') {
        const d = parseDateTimeAsUTC(v);
        if (d && isFinite(d.getTime())) return d.getTime();
      }
    } catch (_e) { /* fall through */ }
    const t = new Date(v).getTime();
    return isFinite(t) ? t : null;
  }

  /* Automation Center form */
  function createAutomation() {
    const val = function (id) { const el = $id(id); return el ? el.value : ''; };
    const op = val('aiw-auto-type') || 'payment';
    let amount;
    try { amount = F.decimal(val('aiw-auto-amount'),F.units[val('aiw-auto-token')]); }
    catch(e) {notify(e.message,'error'); return;}
    if (!isFinite(amount) || amount <= 0) { notify('Enter a valid amount', 'error'); return; }
    const to = (val('aiw-auto-to') || '').trim();
    const needsAddr = ['payment', 'transfer', 'recurring', 'payroll', 'multisend', 'treasury'].indexOf(op) !== -1;
    if (needsAddr && !/^0x[a-fA-F0-9]{40}$/.test(to)) { notify('Enter a valid recipient address (0x…)', 'error'); return; }
    const raw = {
      op: op,
      name: (val('aiw-auto-name') || (op + ' automation')).trim(),
      amount: amount,
      token: val('aiw-auto-token') || 'USDC',
      to: to,
      network: 'Arc_Mainnet',
      toNetwork: val('aiw-auto-tonet') || 'Base',
      swapToToken: op === 'swap' ? (val('aiw-auto-swapto') || 'EURC') : undefined,
      freq: val('aiw-auto-freq') || 'once',
      startAt: parseStartAt(val('aiw-auto-start')),
      source: 'automation-center'
    };
    const id = submitIntent(raw);
    if (id) { notify('Automation submitted — intent ' + id + ' entering validation', 'info'); showTab('executions'); }
  }

  function onAutoTypeChange() {
    const op = ($id('aiw-auto-type') || {}).value || 'payment';
    const showTo = ['payment', 'transfer', 'recurring', 'payroll', 'multisend', 'treasury'].indexOf(op) !== -1;
    const toWrap = $id('aiw-auto-to-wrap'); if (toWrap) toWrap.style.display = showTo ? '' : 'none';
    const swapWrap = $id('aiw-auto-swap-wrap'); if (swapWrap) swapWrap.style.display = op === 'swap' ? '' : 'none';
    const netWrap = $id('aiw-auto-tonet-wrap'); if (netWrap) netWrap.style.display = (op === 'bridge' || op === 'crosschain') ? '' : 'none';
  }

  function exportHistory() {
    try {
      const blob = new Blob([JSON.stringify({ version: VERSION, exportedAt: new Date().toISOString(), history: history, intents: intents }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'ai-smart-wallet-history.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    } catch (e) { notify('Export failed: ' + (e.message || e), 'error'); }
  }

  function onShow() {
    syncOwner();
    showTab(settings.lastTab || 'mission');
    renderAll();
    refreshPortfolio(false);
  }

  function runStuckIntentCheck() {
    if (typeof ExecutionWatchdog === 'undefined') return;
    var stuck = ExecutionWatchdog.findStuckIntents(intents);
    if (!stuck.length) return;
    stuck.forEach(function(it) {
      if (!it._watchdog) return;
      it._watchdog.healthStatus = it._watchdog.healthStatus || 'stuck_validation';
      if (it._watchdog.stageName && it._watchdog.stageName.indexOf('Balance') !== -1) {
        it._watchdog.healthStatus = 'rpc_timeout';
        it._watchdog.lastRPCError = 'RPC unresponsive';
      }
    });
  }

  /* ── Init (passive — waits for DOM, never touches other modules) ─── */
  function init() {
    const page = $id('page-aiwallet');
    if (!page) return;
    try {
      const obs = new MutationObserver(function () {
        if (page.classList.contains('active')) onShow();
      });
      obs.observe(page, { attributes: true, attributeFilter: ['class'] });
    } catch (_e) { /* ignore */ }
    document.addEventListener('SCHEDULE_UPDATED', function (e) {
      onScheduleUpdated(e.detail);
      try { if (e.detail && e.detail.changes && e.detail.changes.execCount !== undefined) onScheduleExecutedForWorkflows(e.detail); } catch (_e) { /* ignore */ }
    });
    document.addEventListener('SCHEDULE_CREATED', function (e) { onScheduleCreated(e.detail); });
    document.addEventListener('SCHEDULE_DELETED', function () { renderScheduled(); });
    onAutoTypeChange();
    onFundFlowChange();
    if (!monitorTimer) {
      monitorTimer = setInterval(function () {
        var pg = $id('page-aiwallet');
        if (!pg || !pg.classList.contains('active')) return;
        checkAutoTopup();
        checkWorkflows();
        runStuckIntentCheck();
        renderExecutions(); renderScheduled(); renderStatus(); renderSchedDash();
        try {
          if (typeof FinancialContext !== 'undefined') {
            if (FinancialContext.updateWorkflowsList) FinancialContext.updateWorkflowsList(workflows);
            if (FinancialContext.updateRecommendations) FinancialContext.updateRecommendations(buildRecommendations());
          }
        } catch (_e) {}
      }, 60000);
    }
    if (typeof ExecutionWatchdog !== 'undefined' && !ExecutionWatchdog.isHealthCheckRunning()) {
      ExecutionWatchdog.startHealthCheck(15000, function() { return intents; });
    }
    if (page.classList.contains('active')) onShow();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /* ── Public API ───────────────────────────────────────────────────── */
  window.AIWallet = {
    VERSION: VERSION,
    /* intent engine */
    submitIntent: submitIntent,
    changeReserve, paymentBalance, reviewPayment, scheduleIntent, immediateIntent, recheckPayment, paymentFee, renderPermissions,
    whenValidated,
    executeIntent: executeIntent,
    cancelIntent: cancelIntent,
    validateIntent: validateIntent,
    recordCircleRow(s,key,row,txHash) {
      syncOwner();
      const state=s.documentPayment||s.batch;
      if(!state || s.scope!==owner || !state.items.some(i=>i.key===key&&i.rowId===row.rowId) ||
         !/^0x[a-f0-9]{64}$/i.test(txHash))throw Error('Check the payment receipt.');
      if(!lsLoad(K.history,history).some(e=>e.kind==='execution'&&e.txHash===txHash)){
        const usd=usdAtoms(row.amount,row.token);
        pushHistory({kind:'execution',status:'executed',op:'payment',network:'Arc_Mainnet',source:'autonoma',
          schedId:s.id,intentId:key,txHash,to:row.addr,token:row.token,amount:row.amount,
          usdAtoms:String(usd),amountUsd:Number(F.format(usd,36))});
      }
      if(!lsLoad(K.history,[]).some(e=>e.kind==='execution'&&e.txHash===txHash))throw Error('Check wallet history storage.');
    },
    recordReviewedOperation(o) {
      syncOwner();
      if (o.scope!==owner || o.wallet!=='circle' || !window.AgentRouteReview?.verified(o) ||
        o.submitted?.phase!=='transfer' || !o.sourceConfirmed)throw Error('Unverified operation');
      const txHash=o.submitted.hash,amount=o.review.required;
      const seen=lsLoad(K.history,history).some(e=>e.txHash===txHash&&e.kind==='execution');
      if(!seen)pushHistory({kind:'execution',status:'executed',intentId:o.id,txHash,op:o.op==='batch'?'multisend':o.op,
        amount,token:o.token,usdAtoms:String(usdAtoms(amount,o.token)),amountUsd:Number(F.format(usdAtoms(amount,o.token),36)),
        network:'Arc_Mainnet',source:'autonoma',stage:'source'});
    },
    /* modes & security */
    setMode: setMode,
    setEmergencyStop: setEmergencyStop,
    toggleEmergencyStop: function () { setEmergencyStop(!emergencyStop); },
    isEmergencyStopped: function () { return emergencyStop; },
    getMode: function () { return mode; },
    toggleAutoExec: toggleAutoExec,
    setMaxRisk: setMaxRisk,
    /* limits & policies & permissions */
    saveLimits: saveLimits,
    toggleOp: toggleOp,
    toggleToken: toggleToken,
    togglePolicy: togglePolicy,
    savePolicies: savePolicies,
    revokeAuth: revokeAuth,
    /* schedules */
    pauseSchedule: pauseSchedule,
    resumeSchedule: resumeSchedule,
    deleteSchedule: deleteSchedule,
    /* automation center */
    createAutomation: createAutomation,
    onAutoTypeChange: onAutoTypeChange,
    /* internal menu */
    showTab: showTab,
    /* funding (real on-chain) */
    fundingSubmit: fundingSubmit,
    onFundFlowChange: onFundFlowChange,
    copyAgentAddress: copyAgentAddress,
    /* permission grants (existing engine) */
    toggleGrantOp: toggleGrantOp,
    grantPermission: grantPermission, beginGrant, grantMode,
    revokeAllPerms: revokeAllPerms,
    /* security center */
    togglePauseAgent: togglePauseAgent,
    /* vault & gas (phase 3) */
    setVaultAlloc: setVaultAlloc,
    saveGasCfg: saveGasCfg,
    toggleTopup: toggleTopup,
    topupNow: topupNow,
    renderVaultPanel: renderVaultPanel,
    /* fund wizard */
    wizOpen: wizOpen,
    wizClose: wizClose,
    wizNext: wizNext,
    wizBack: wizBack,
    wizApprove: wizApprove,
    /* phase 4 — approval center, simulation, profiles, timeline */
    approveRequest: approveRequest,
    rejectRequest: rejectRequest,
    runSimulation: runSimulation,
    simToIntent: simToIntent,
    onSimOpChange: onSimOpChange,
    applyProfile: applyProfile,
    /* phase 5 — assistant, workflows, insights, reports */
    assistantSend: assistantSend,
    asstQuick: asstQuick,
    wfAddCondition: wfAddCondition,
    wfAddAction: wfAddAction,
    wfRemoveCond: wfRemoveCond,
    wfRemoveAct: wfRemoveAct,
    wfOnActTypeChange: wfOnActTypeChange,
    wfCreate: wfCreate,
    wfToggle: wfToggle,
    wfDelete: wfDelete,
    generateReport: generateReport,
    exportReport: exportReport,
    /* autonoma bridge (opt-in, additive) */
    receiveAutonomaIntent: function(intent) {
      return submitIntent(intent);
    },
    /* portfolio & misc */
    refreshPortfolio: function () { return refreshPortfolio(true); },
    exportHistory: exportHistory,
    onShow: onShow,
    /* [M6 FIX] Stop monitoring on page unload / navigation */
    stopMonitor: function() { if(monitorTimer){ clearInterval(monitorTimer); monitorTimer = null; } },
    getIntents: function () { return intents.slice(); },
    getHistory: function () { return history.slice(); },
    getWorkflows: function () { return workflows.slice(); },
    getRecommendations: function () { return buildRecommendations(); },
    /* context bridge (read-only for FinancialContext & Autonoma) */
    _portfolioData: function() {
      return { totalUsd: portfolioTotal(), wallets: portfolioCache.rows.slice(), cacheAge: Date.now() - portfolioCache.at };
    },
    // Read-only projection of the same exact reserves used by validateIntent.
    async readOperational(token) {
      const addr=agentAddr(), stamp=epoch, digits=F.units[token];
      if (!addr || !digits || F.chain()!==5042) return null;
      const [raw,gas]=await Promise.all([readAtoms(addr,token,true),readAtoms(addr,'native',true)]);
      if(raw===null || gas===null || !current(stamp) || agentAddr()!==addr)return null;
      const reserve=F.atomic(gasCfg.minReserve,18);
      const v=vault[token]||{};
      const allocated=['locked','automation','treasury'].reduce((sum,k)=>sum+F.atomic(v[k]||0,digits),0n);
      if(gas<reserve || raw<allocated)return {available:0n,reserve,allocated};
      // Native and ERC-20 views overlap. A discrepancy cannot increase
      // operational liquidity, even across two adjacent RPC blocks.
      const nativeLimit=(gas-reserve)/10n**12n;
      const limit=token==='USDC' && nativeLimit<raw?nativeLimit:raw;
      return {available:limit<allocated?0n:limit-allocated,reserve,allocated};
    },

    _vaultView: function(token) { return vaultView(token || 'USDC'); },
    _getGasCfg: function() { return gasCfg; },
    _getGasStatus: function() { return gasStatus(false); },
    _getGasLog: function() { return gasLog.slice(); },
    _getLimits: function() { return Object.assign({}, limits); },
    _getSpendingCapacity: function() {
      var spent = spentUsdSince(86400000);
      var vv = vaultView('USDC');
      return {
        dailyLimit: limits.dailyUsd,
        spentToday: spent,
        remaining: Math.max(0, limits.dailyUsd - spent),
        perOpMax: limits.perOpUsd,
        monthlyLimit: limits.monthlyUsd,
        spentMonth: spentUsdSince(2592000000),
        operationalUSDC: vv.operational,
        gasBalance: nativeCache.bal
      };
    }
  };
  for (const [name,method] of Object.entries(window.AIWallet)) {
    if (typeof method === 'function') window.AIWallet[name] = function (...args) {
      syncOwner();
      return method.apply(this,args);
    };
  }
  if (window.addEventListener) {
    window.addEventListener('autonoma:identity',()=>syncOwner(true));
    window.addEventListener('agent:identity',()=>syncOwner());
    window.addEventListener('agent:permissions',()=>renderPermissions());
    window.addEventListener('focus',()=>{
      if($id('aiw-panel-permissions')?.classList.contains('active'))renderPermissions();
    });
    window.addEventListener('circle:status',()=>{
      if ($id('page-aiwallet')?.classList?.contains('active')) {
        renderStatus(); renderWalletManager(); renderReceive(); renderMission();
      }
    });
    window.addEventListener('storage',e=>{
      if (e.key === keyOf(K.estop)) emergencyStop = lsLoad(K.estop,false);
      if ([K.limits,K.gas,K.vault,K.settings,K.mode].some(k=>e.key===keyOf(k))) syncOwner(true);
      if (e.key === keyOf(K.intents)) {
        for (const saved of lsLoad(K.intents,[])) {
          const it = findIntent(saved.id);
          if (!it) intents.push(saved);
          else if (saved.revision > it.revision) Object.assign(it,saved);
        }
      }
    });
  }
})();
