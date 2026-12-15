/**
 * One personal Circle identity for Autonoma and AI Smart Wallet.
 * A connected EVM provider does not authenticate a Circle account.
 */
(function () {
  'use strict';

  const pt = {
    'Checking':'Verificando','Sign in':'Entrar','Session expired':'Sessão expirada',
    'Sign in again':'Entre novamente','Account not found':'Conta não encontrada',
    'Sign in / Create Account':'Entrar / Criar conta',
    'Sign in to activate your AI Wallet. Your connected EVM wallet stays connected.':'Entre para ativar sua carteira de IA. Sua carteira EVM continuará conectada.',
    'Circle not configured':'Circle sem configuração','Circle access unavailable':'Acesso à Circle indisponível',
    'Wallet verification required':'Confirme o vínculo da carteira','Provisioning':'Preparando carteira',
    'Wallet mismatch':'Carteira divergente','Network mismatch':'Rede divergente',
    'Verification required':'Verificação necessária','Session service unavailable':'Serviço de acesso indisponível',
    'Circle unavailable':'Circle indisponível','Network unavailable':'Rede indisponível',
    'Not provisioned':'Sem carteira','Provisioning unavailable':'Criação indisponível',
    'Paused':'Em pausa','Frozen':'Congelada','Not active':'Inativa','Balances unavailable':'Saldos indisponíveis',
    'Signer unavailable':'Assinatura indisponível','Ready':'Pronta','Not ready':'Indisponível',
    'No personal Circle wallet is linked to this account.':'Nenhuma carteira Circle individual vinculada a esta conta.',
    'Unable to verify your personal wallet. Refresh to check again.':'Não foi possível verificar a carteira. Atualize para tentar novamente.',
    'Setup failed. Refresh and try again.':'Falha ao preparar a carteira. Atualize e tente novamente.',
    'Wallet setup in progress.':'Preparando sua carteira.','Create My Wallet':'Criar minha carteira',
    'Copy address':'Copiar endereço','No balances':'Sem saldos','Deposit':'Depositar','Withdraw':'Sacar',
    'Transfer':'Transferir','History':'Histórico','Refresh':'Atualizar','Restore link':'Restaurar vínculo',
    'Loading history…':'Carregando histórico…','History unavailable. Please refresh.':'Histórico indisponível. Atualize.',
    'Recent transactions':'Transações recentes','No transactions':'Sem transações',
    'Checking Circle wallet…':'Verificando carteira Circle…','Checking…':'Verificando…',
    'Wallet link could not be confirmed. Refresh to check its status.':'Vínculo não confirmado. Atualize para verificar.',
    'Personal Circle wallet verified':'Carteira Circle individual verificada','Address copied':'Endereço copiado',
    'Copy unavailable. Select the wallet address.':'Cópia indisponível. Selecione o endereço da carteira.'
  };
  const tr = text => /^pt\b/i.test(window.AutonomaConversation?.language?.() || window.document?.documentElement?.lang || window.navigator?.language || '') ? pt[text] || text : text;
  const cacheMs = 15000;
  let owner, session, generation = 0, cache = {}, expiry, pendingCreate;
  const auth = () => window.AuthManager;
  const profileId = () => auth()?.getProfile?.()?.id;
  const emit = name => window.dispatchEvent?.(new Event(name));
  const mounts = () => document.querySelectorAll('.caw-mount');
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[c]);

  function identity() {
    const key = window.AgentFinance?.identity() || profileId() || '';
    const token = auth()?.getSessionToken?.();
    if (owner !== key || session !== token) {
      owner = key;
      session = token;
      reset();
    }
    return generation;
  }
  function reset() {
    generation++;
    pendingCreate = null;
    if (cache.retry) clearTimeout(cache.retry);
    cache = {};
    if (expiry) clearTimeout(expiry);
    if (generation > 1) {
      mounts().forEach(el=>{ el.textContent = tr('Checking Circle wallet…'); });
      indicators();
      // Let the caller finish a login/logout or network switch first.
      const stamp = generation;
      Promise.resolve().then(()=>{
        if (stamp !== generation) return;
        emit('agent:identity');
        if (mounts().length) getStatus();
      });
    }
  }
  window.addEventListener?.('autonoma:identity',identity);

  async function call(path,method='GET') {
    const stamp = identity();
    const headers = {Accept:'application/json'};
    if (session) headers.Authorization = 'Bearer '+session;
    try {
      const options = {headers,method,credentials:'same-origin',cache:'no-store',redirect:'error'};
      if (method==='GET' && window.AbortSignal?.timeout) options.signal = window.AbortSignal.timeout(35000);
      const res = await fetch('/api/agent/'+path,options);
      const data = await res.json();
      if (stamp !== identity()) return {ok:false,error:'session_changed'};
      if (!res.ok || data?.ok!==true)
        return {ok:false,sessionState:data?.sessionState,error:res.status===401 ? 'invalid_session' : data?.error || 'network_unavailable'};
      return data;
    } catch (_) {
      return {ok:false,error:'network_unavailable'};
    }
  }

  function personal(s) {
    return !!(s?.ok && s.isPerUser===true && !s.needsProvision && s.userId && s.userId===profileId() &&
      s.expiresAt>Date.now() && s.walletId && s.chainId===5042 && s.wallet?.id===s.walletId &&
      s.wallet.blockchain==='ARC' && /^0x[0-9a-f]{40}$/i.test(s.walletAddress) &&
      s.walletAddress.toLowerCase()===s.wallet.address?.toLowerCase());
  }

  function _readCachedAddress() {
    identity();
    return personal(cache.status) ? cache.status.walletAddress : null;
  }

  async function readStatus(current) {
    const a = auth();
    // Only retry reads. Never replay a failed creation, proof or transfer.
    let s = await call('status');
    if (current !== cache) return {ok:false,error:'session_changed'};
    if (s.error==='invalid_session' && a?.canRestoreSession?.()) {
      const restored = await a.validateSession();
      if (current !== cache) return {ok:false,error:'session_changed'};
      if (restored) s = await call('status');
      else if (a.canRestoreSession()) s = {ok:false,error:'identity_storage_unavailable'};
    } else if (s.ok && !profileId() && a?.restoreAgentSession) {
      const restored = await a.restoreAgentSession(s.userId);
      if (!restored) s = {ok:false,error:'invalid_session'};
    }
    identity();
    if (current !== cache) return {ok:false,error:'session_changed'};
    if (s.ok && (!s.userId || s.userId!==profileId() || !(s.expiresAt>Date.now()))) {
      s = {ok:false,error:'invalid_session'};
    }
    if (s.ok && !personal(s) && !(s.isPerUser===false && s.needsProvision && !s.walletId && !s.walletAddress)) {
      s = {ok:false,error:'wallet_identity_conflict'};
    }
    const previous = current.status?.walletAddress;
    const waiting = s.error==='wallet_provisioning' || (s.ok && s.needsProvision && a?.provisioningRequested?.());
    if (current.retry) clearTimeout(current.retry);
    if (waiting && (current.retries || 0)<4) {
      current.retries = (current.retries || 0)+1;
      current.retry = setTimeout(()=>{
        if (current===cache && mounts().length) getStatus(true);
      }, 2000 * current.retries);
      s = {ok:false,error:'wallet_provisioning'};
    } else if (!waiting) current.retries = 0;
    current.status = s;
    current.at = Date.now();
    if (expiry) clearTimeout(expiry);
    if (s.ok) expiry = setTimeout(()=>{
      if (current === cache) reset();
    }, Math.max(1,s.expiresAt-Date.now()));
    if (previous !== s.walletAddress) emit('agent:identity');
    indicators();
    if (mounts().length) paint();
    emit('circle:status');
    return s;
  }

  function getStatus(force) {
    identity();
    if (cache.inflight) return cache.inflight;
    const s = cache.status;
    if (!force && s && Date.now()-cache.at<cacheMs && (!s.ok || s.expiresAt>Date.now())) return Promise.resolve(s);
    const current = cache;
    current.inflight = readStatus(current).finally(()=>{ delete current.inflight; });
    return current.inflight;
  }
  async function resolveAddress() {
    await getStatus();
    return _readCachedAddress();
  }
  function getCachedAddress() {
    const addr = _readCachedAddress();
    if (!cache.status || (!addr && Date.now()-cache.at>=cacheMs)) getStatus();
    return addr;
  }

  async function walletRead(path) {
    const s = await getStatus();
    if (!personal(s)) return s.ok ? {ok:false,error:'wallet_unavailable'} : s;
    const current = cache;
    if (path==='balance' && Array.isArray(s.balances)) return s;
    if (!current[path]) current[path] = call(path).finally(()=>{ delete current[path]; });
    const data = await current[path];
    if (current !== cache || s!==cache.status || !personal(s)) return {ok:false,error:'session_changed'};
    if (!data.ok) {
      if (data.error==='invalid_session') await getStatus(true);
      return data;
    }
    if (!data.isPerUser || data.userId!==s.userId || data.walletId!==s.walletId ||
        data.walletAddress!==s.walletAddress || data.chainId!==s.chainId) {
      await getStatus(true);
      return {ok:false,error:'wallet_identity_conflict'};
    }
    return data;
  }
  // Capital Hub consumes a list of quantities to aggregate. When Circle
  // supplies both Arc USDC views, retain the gas detail outside that sum.
  function aggregateRows(rows) {
    const token = rows.find(b=>b.token?.symbol?.toUpperCase()==='USDC' && !b.token.isNative);
    return token ? rows.filter(b=>!(b.token?.isNative && b.token.symbol?.toUpperCase()==='USDC')) : rows;
  }
  async function getBalance() {
    const data = await walletRead('balance');
    if (!data.ok || !Array.isArray(data.balances)) return data;
    return {...data,balances:aggregateRows(data.balances),nativeGas:data.balances.find(b=>b.token.isNative) || null};
  }
  const getTransactions = () => walletRead('transactions');
  function formatBalance(data) {
    const amounts = Object.create(null);
    for (const row of aggregateRows(data?.tokenBalances || data?.balances || [])) {
      if (row?.token?.symbol && /^\d+(\.\d+)?$/.test(row.amount)) amounts[row.token.symbol] = row.amount;
    }
    return amounts;
  }

  function readiness() {
    identity();
    const s = cache.status;
    let label = 'Checking', ready = false, needsProvision = false, signIn = false;
    if (s) {
      if (s.error==='invalid_session' || (s.ok && (!profileId() || s.expiresAt<=Date.now()))) {
        label = ({expired:'Session expired',account_missing:'Account not found',invalid:'Sign in again'})[s.sessionState] || 'Sign in';
        signIn = true;
      } else if (s.error) {
        label = ({
          circle_not_configured:'Circle not configured',circle_credentials_rejected:'Circle access unavailable',
          circle_record_unavailable:'Wallet verification required',wallet_provisioning:'Provisioning',
          wallet_identity_conflict:'Wallet mismatch',wallet_network_mismatch:'Network mismatch',
          wallet_reconciliation_required:'Verification required',identity_storage_unavailable:'Session service unavailable',
          circle_unavailable:'Circle unavailable',circle_response_invalid:'Circle unavailable'
        })[s.error] || 'Network unavailable';
      } else if (s.isPerUser === false && s.needsProvision) {
        label = s.provisioningConfigured ? 'Not provisioned' : 'Provisioning unavailable';
        needsProvision = true;
      } else if (!personal(s)) label = 'Verification required';
      else if (s.paused) label = 'Paused';
      else if (s.wallet.state!=='LIVE') label = s.wallet.state==='FROZEN' ? 'Frozen' : 'Not active';
      else if (!Array.isArray(s.balances)) label = 'Balances unavailable';
      else if (!s.signerConfigured) label = 'Signer unavailable';
      else if (s.ready===true) { label = 'Ready'; ready = true; }
      else label = 'Not ready';
    }
    return {label:tr(label),ready,needsProvision,signIn};
  }
  function indicators() {
    const r = readiness();
    document.querySelectorAll('.aut-agent-label').forEach(el=>{
      el.textContent = 'Circle Agent · '+r.label;
      el.parentElement.style.color = r.ready ? 'var(--green)' : 'var(--muted2)';
      const dot = el.previousElementSibling;
      if (dot) dot.style.animation = r.ready ? '' : 'none';
    });
  }
  function button(key,label) {
    return '<button type="button" class="btn" data-circle="'+key+'" onclick="CircleAgent.action(this)">'+tr(label)+'</button>';
  }
  function card() {
    const s = cache.status, r = readiness();
    const addr = _readCachedAddress();
    const actions = [];
    let details = '';
    if (r.signIn) {
      details = tr('Sign in to activate your AI Wallet. Your connected EVM wallet stays connected.');
      actions.push(button('signin','Sign in / Create Account'));
    } else if (r.needsProvision) {
      details = tr('No personal Circle wallet is linked to this account.');
      if (s.provisioningConfigured) actions.push(button('create','Create My Wallet'));
    } else if (addr) {
      const balances = s.balances?.map(b=>'<span class="caw-bal"><b>'+esc(b.amount)+'</b> '+esc(b.token.symbol)+(b.token.isNative ? ' · Gas' : '')+'</span>').join('');
      details = '<div class="caw-card-addr"><span>'+esc(addr)+'</span>'+button('copy','Copy address')+
        '<a href="https://explorer.arc.io/address/'+addr+'" target="_blank" rel="noopener noreferrer">Explorer ↗</a></div>'+
        '<div class="caw-card-bals">'+(balances || tr(s.balances ? 'No balances' : 'Balances unavailable'))+'</div>';
      actions.push(button('deposit','Deposit'),button('withdraw','Withdraw'),button('transfer','Transfer'),button('history','History'));
      if (s.associationRecovered) actions.push(button('restore','Restore link'));
    } else if (s?.error==='wallet_provisioning') details = tr('Wallet setup in progress.');
    else if (s) details = tr('Unable to verify your personal wallet. Refresh to check again.');
    actions.push(button('refresh','Refresh'));
    return '<div class="caw-card '+(r.ready?'caw-live':'caw-paused')+'"><div class="caw-card-icon"><i class="ti ti-wallet"></i></div>'+
      '<div class="caw-card-body"><div class="caw-card-title">Circle AI Smart Wallet <span class="caw-badge '+(r.ready?'live':'pending')+'">'+esc(r.label)+'</span></div>'+
      '<div class="caw-card-sub">Arc Mainnet · 5042</div><div class="caw-card-sub">'+details+'</div>'+
      '<div class="caw-actions">'+actions.join('')+'</div><div class="caw-history" aria-live="polite"></div></div></div>';
  }
  async function statusHTML(force) {
    await getStatus(force);
    return card();
  }
  function paint() {
    const html = card();
    mounts().forEach(el=>{ el.innerHTML = html; });
  }
  async function refreshCard() {
    await getStatus(true);
  }
  async function mount(selector) {
    const el = typeof selector==='string' ? document.querySelector(selector) : selector;
    if (!el) return;
    el.classList.add('caw-mount');
    el.innerHTML = '<div class="caw-card-sub">'+tr('Checking Circle wallet…')+'</div>';
    const stamp = identity();
    const html = await statusHTML();
    if (stamp===identity()) el.innerHTML = html;
  }
  function openPanel() {
    let modal = document.getElementById('circle-agent-details');
    if (!modal) {
      modal = document.createElement('dialog');
      modal.id = 'circle-agent-details';
      modal.setAttribute('aria-label','Circle AI Smart Wallet');
      modal.innerHTML = '<form method="dialog"><button class="btn" aria-label="Close">×</button></form><div></div>';
      document.body.appendChild(modal);
    }
    modal.showModal();
    mount(modal.lastElementChild);
  }
  async function history(btn) {
    const target = btn.closest('.caw-card').querySelector('.caw-history');
    if (target.hasChildNodes()) { target.textContent = ''; return; }
    btn.disabled = true;
    target.textContent = tr('Loading history…');
    const s = cache.status;
    const data = await getTransactions();
    btn.disabled = false;
    if (cache.status !== s || !target.isConnected) return;
    if (!data.ok || !Array.isArray(data.transactions)) {
      target.textContent = tr('History unavailable. Please refresh.');
      return;
    }
    target.textContent = tr(data.transactions.length ? 'Recent transactions' : 'No transactions');
    for (const t of data.transactions) {
      const row = document.createElement('div');
      row.textContent = [t.createDate,t.transactionType,t.state,Array.isArray(t.amounts) && t.amounts.join(', '),t.token?.symbol].filter(Boolean).join(' · ');
      if (/^0x[a-fA-F0-9]{64}$/.test(t.txHash)) {
        const link = document.createElement('a');
        link.href = 'https://explorer.arc.io/tx/'+t.txHash;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = ' Explorer ↗';
        row.appendChild(link);
      }
      target.appendChild(row);
    }
  }

  // Explicit user gesture only. Both recovery and first-time creation are
  // reconciled by the server. Never create automatically on lookup failure.
  function provision(restore=false) {
    identity();
    const s = cache.status;
    if (pendingCreate) return pendingCreate;
    const eligible = restore ? personal(s) && s.associationRecovered : readiness().needsProvision && s.provisioningConfigured;
    if (!eligible) return Promise.resolve({ok:false,error:'wallet_verification_required'});
    const stamp = generation;
    pendingCreate = call(restore ? 'provision?mode=restore' : 'provision','POST').finally(()=>{ if (stamp===generation) pendingCreate = null; });
    return pendingCreate;
  }
  async function _handleCreate(btn,restore=false) {
    const stamp = identity();
    if (btn) btn.disabled = true;
    try {
      const res = await provision(restore);
      if (stamp!==identity()) return;
      if (res.ok && !res.alreadyProvisioned) window.AgentAuthorization?.revokeAll?.('circle_wallet_provisioned');
      await refreshCard();
      if (stamp!==identity()) return;
      if (res.error==='wallet_provisioning_failed') window.toast?.(tr('Setup failed. Refresh and try again.'),'error');
      else if (!res.ok || res.address?.toLowerCase()!==_readCachedAddress()?.toLowerCase() || !res.address)
        window.toast?.(tr('Wallet link could not be confirmed. Refresh to check its status.'),'error');
      else window.toast?.(tr('Personal Circle wallet verified'),'success');
    } finally { if (btn) btn.disabled = false; }
  }

  async function action(btn) {
    const key = btn.dataset.circle;
    const close = () => btn.closest('dialog')?.close();
    if (key==='signin') { close(); window.authOpen(true); return; }
    if (key==='refresh') {
      btn.disabled = true; btn.textContent = tr('Checking…');
      await refreshCard();
      return;
    }
    if (key==='create' || key==='restore') return _handleCreate(btn,key==='restore');
    const address = _readCachedAddress();
    if (!address) return refreshCard();
    if (key==='history') return history(btn);
    if (key==='copy') {
      try { await navigator.clipboard.writeText(address); window.toast?.(tr('Address copied'),'success'); }
      catch (_) { window.toast?.(tr('Copy unavailable. Select the wallet address.'),'error'); }
    }
    if (['deposit','withdraw','transfer'].includes(key)) {
      close();
      window.showPage('aiwallet');
      window.AIWallet.showTab('overview');
      const flow = document.getElementById('aiw-fund-flow');
      flow.value = key;
      window.AIWallet.onFundFlowChange();
      flow.scrollIntoView({block:'center'});
      flow.focus({preventScroll:true});
    }
  }
  /* ── CSS (injected once) ─────────────────────────────── */
  function _injectCSS() {
    if (document.getElementById('caw-styles')) return;
    var style = document.createElement('style');
    style.id = 'caw-styles';
    style.textContent = [
      '.caw-card{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:rgba(0,0,0,.18)}',
      '.caw-card.caw-live{border-color:rgba(39,117,202,.3);background:rgba(39,117,202,.06)}',
      '.caw-card.caw-paused{border-color:rgba(245,158,11,.3);background:rgba(245,158,11,.05)}',
      '.caw-card.caw-unconfigured{border-color:var(--border);opacity:.7}',
      '.caw-card-body,.caw-history{overflow-wrap:anywhere}.caw-card-title,.caw-card-addr,.caw-actions{display:flex;flex-wrap:wrap;gap:5px;align-items:center}',
      '.caw-actions{margin-top:4px}.caw-card .btn,#circle-agent-details .btn{font-size:9px;padding:4px 7px;display:inline-flex;width:auto}',
      '.caw-history{font-size:9px;max-height:155px;overflow:auto}.caw-history>div{padding:4px 0;border-top:1px solid var(--border)}',
      '.caw-card a{color:var(--blue);font-size:9px}#circle-agent-details{background:var(--card);color:var(--text);width:min(440px,90vw);border:1px solid var(--border);border-radius:10px}#circle-agent-details form{text-align:right}#circle-agent-details::backdrop{background:rgba(0,0,0,.65)}',
      '.caw-card-icon{font-size:22px;flex-shrink:0}',
      '.caw-card-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.caw-card-title{font-size:10px;font-weight:700;color:var(--text);display:flex;align-items:center;gap:6px}',
      '.caw-card-sub{font-size:8.5px;color:var(--muted2)}',
      '.caw-card-addr{font-size:8.5px;color:var(--muted2);font-family:"JetBrains Mono",monospace;display:flex;align-items:center;gap:3px}',
      '.caw-card-bals{font-size:9px;color:var(--text);display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}',
      '.caw-bal{color:var(--teal)}.caw-bal.muted{color:var(--muted2)}',
      '.caw-badge{font-size:7.5px;padding:2px 6px;border-radius:3px;font-weight:600}',
      '.caw-badge.live{background:rgba(34,197,94,.12);color:var(--green)}',
      '.caw-badge.frozen{background:rgba(239,68,68,.12);color:var(--red)}',
      '.caw-badge.pending{background:rgba(245,158,11,.12);color:var(--yellow)}',
      '.caw-badge.paused{background:rgba(245,158,11,.12);color:var(--yellow)}',
    ].join('');
    document.head.appendChild(style);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _injectCSS);
  } else {
    _injectCSS();
  }

  window.CircleAgent = {
    getStatus, getBalance, getTransactions, formatBalance, statusHTML,
    peekAddress:_readCachedAddress, getCachedAddress, resolveAddress,
    refreshCard, mount, provision, _handleCreate, readiness, action, openPanel
  };
})();
