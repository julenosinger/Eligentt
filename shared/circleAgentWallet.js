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
      if(stamp===identity()&&data?.ownershipVerified&&data.apiReachable)
        window.AgentSync?.note?.('circle',path,data.ok?'verified':'unavailable');
      if (stamp===identity())window.AgentSync?.note?.('backend',path,res.ok?'received':'unavailable');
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
    if (!sameWallet(s,current.status)) {
      current.views=new WeakMap();
      delete current.details;
    }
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

  function sameWallet(s,other) {
    return personal(s) && other?.ok && other.isPerUser===true && other.chainId===s.chainId &&
      other.userId===s.userId && other.walletId===s.walletId && other.walletAddress===s.walletAddress;
  }
  async function walletRead(path) {
    const s = await getStatus();
    if (!personal(s)) return s.ok ? {ok:false,error:'wallet_unavailable'} : s;
    const current = cache;
    if (path==='balance' && Array.isArray(s.balances)) {
      window.AgentSync?.note?.('cache','balance','available');
      return s;
    }
    const views=current.views;
    if (!current[path]) current[path] = call(path).finally(()=>{ delete current[path]; });
    const data = await current[path];
    if (current !== cache || views !== cache.views || !sameWallet(cache.status,s)) return {ok:false,error:'session_changed'};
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
  // Circle sometimes returns a hash and direction but omits the token or
  // amount. Resolve only an unambiguous transfer, solely for history display.
  const transferEvent = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const lower = x => typeof x==='string' ? x.toLowerCase() : '';
  function transferDetails(t, receipt, s) {
    const F = window.AgentFinance, hash = lower(t.txHash), who = lower(s.walletAddress);
    const outgoing = t.transactionType==='OUTBOUND';
    if (receipt?.status!==1 || lower(receipt.hash)!==hash || !Number.isSafeInteger(receipt.blockNumber) ||
        receipt.blockNumber<=0 || !Array.isArray(receipt.logs) || (outgoing && lower(receipt.from)!==who)) return t;
    const topic = '0x'+who.slice(2).padStart(64,'0');
    const logs = receipt.logs.filter(l=>lower(l?.topics?.[0])===transferEvent &&
      (lower(l.topics[1])===topic || lower(l.topics[2])===topic));
    // Arc emits EIP-7708 (18 decimals) alongside ERC-20 USDC (6).
    // Collapse only a proven pair and keep the contract log's index.
    const native='0xfffffffffffffffffffffffffffffffffffffffe';
    const contracts=logs.filter(l=>lower(l.address)!==native);
    if (contracts.length!==1 || logs.length>2) return t;
    const log=contracts[0], from=lower(log.topics[1]), to=lower(log.topics[2]);
    if (log.removed || log.topics.length!==3 || lower(log.transactionHash)!==hash ||
        !Number.isSafeInteger(log.index) || log.index<0 || (t.logIndex!=null && t.logIndex!==log.index) ||
        ![from,to].every(x=>/^0x0{24}[a-f0-9]{40}$/.test(x) && BigInt(x)!==0n) ||
        from===to || (outgoing?from:to)!==topic || !/^0x[a-f0-9]{64}$/i.test(log.data) ||
        (outgoing && lower(receipt.to)!==lower(log.address))) return t;
    const registry = typeof CHAIN_REGISTRY!=='undefined' ? CHAIN_REGISTRY : window.CHAIN_REGISTRY;
    const tokens=registry?.[5042]?.tokens;
    const symbol=['USDC','EURC','cirBTC'].find(k=>/^0x[a-f0-9]{40}$/.test(lower(log.address)) &&
      lower(tokens?.[k]?.address)===lower(log.address) && tokens[k].decimals===F.units[k]);
    if (!symbol) return t;
    const {address,decimals}=tokens[symbol], raw=BigInt(log.data);
    const mirror=logs.find(l=>lower(l.address)===native);
    if (mirror && (symbol!=='USDC' || mirror.removed || lower(mirror.transactionHash)!==hash ||
        !Number.isSafeInteger(mirror.index) || mirror.index<0 || mirror.index===log.index ||
        mirror.topics.length!==3 || lower(mirror.topics[1])!==from || lower(mirror.topics[2])!==to ||
        !/^0x[a-f0-9]{64}$/i.test(mirror.data) || BigInt(mirror.data)!==raw*10n**12n)) return t;
    const matches=t.tokenId ? s.balances?.filter(b=>b.token?.id===t.tokenId) : null;
    if (matches?.length>1) return t;
    const known=matches?.[0]?.token;
    if (known && (F.token(known.symbol)!==symbol || (known.blockchain && known.blockchain!=='ARC') ||
        (known.tokenAddress && lower(known.tokenAddress)!==lower(address)))) return t;
    // Circle can identify an Arc deposit by the native token ID and omit
    // the token object. Require both logs and the original 18-place value.
    // Keep the ERC-20 index as the single event key across the two views.
    if (known?.isNative) {
      if (outgoing || t.token!=null || !mirror || !raw || known.isNative!==true ||
          known.decimals!==18 || t.blockchain!=='ARC' ||
          lower(t.sourceAddress)!=='0x'+from.slice(-40) || lower(t.destinationAddress)!==who ||
          (t.blockHeight!=null && String(t.blockHeight)!==String(receipt.blockNumber)) ||
          (t.blockHash!=null && (!/^0x[a-f0-9]{64}$/.test(lower(t.blockHash)) ||
            lower(t.blockHash)!==lower(receipt.blockHash))) ||
          !Array.isArray(t.amounts) || t.amounts.length!==1 || typeof t.amounts[0]!=='string' ||
          !/^\d+(?:\.\d{1,18})?$/.test(t.amounts[0]) || F.atomic(t.amounts[0],18)!==BigInt(mirror.data)) return t;
      return {...t,logIndex:log.index,amounts:[F.format(BigInt(mirror.data),18)],amountSource:'arc_receipt',
        token:{symbol,decimals:18,isNative:true,blockchain:'ARC'}};
    }
    const token=t.token || {};
    if (!raw || (token.symbol && F.token(token.symbol)!==symbol) || token.isNative ||
        (token.blockchain && token.blockchain!=='ARC') || (token.decimals!=null && token.decimals!==decimals) ||
        (token.tokenAddress && lower(token.tokenAddress)!==lower(address)) ||
        (t.sourceAddress && lower(t.sourceAddress)!=='0x'+from.slice(-40)) ||
        (t.destinationAddress && lower(t.destinationAddress)!=='0x'+to.slice(-40)) ||
        (t.amounts!=null && (!Array.isArray(t.amounts) || t.amounts.length>1 ||
          (t.amounts.length && (typeof t.amounts[0]!=='string' || F.atomic(t.amounts[0],decimals)!==raw))))) return t;
    return {...t,logIndex:log.index,amounts:[F.format(raw,decimals)],amountSource:'arc_receipt',
      token:{...token,symbol,decimals,isNative:false,tokenAddress:address,blockchain:'ARC'}};
  }

  async function withAmounts(data,s,current) {
    const rows=data.transactions;
    const needs=t=>t?.walletId===s.walletId && (!t.blockchain || t.blockchain==='ARC') &&
      ['INBOUND','OUTBOUND'].includes(t.transactionType) && ['COMPLETE','CONFIRMED'].includes(t.state) &&
      /^0x[a-f0-9]{64}$/.test(lower(t.txHash)) && (!t.amounts?.length || !t.token?.symbol);
    if (!Array.isArray(rows) || rows.length>20 || !rows.some(needs) || window.AgentFinance?.chain()!==5042) return data;
    const views=current.views;
    const live=()=>current===cache && views===cache.views && sameWallet(cache.status,s) && window.AgentFinance.chain()===5042;
    let timer,done=false;
    const resolve=async()=>{
      const p=window.AgentWalletManager?.getAgentProvider?.();
      if (!p || Number(await p.send('eth_chainId',[]))!==5042) return data;
      const receipts=new Map(), transactions=rows.slice();
      let next=0;
      async function worker() {
        while (!done && next<rows.length && live()) {
          const i=next++,t=rows[i];
          if (!needs(t)) continue;
          const h=lower(t.txHash);
          try {
            if (!receipts.has(h)) {
              window.AgentSync?.note?.('rpc','receipt','requested');
              receipts.set(h,p.getTransactionReceipt(h));
            }
            transactions[i]=transferDetails(t,await receipts.get(h),s);
          } catch { /* Keep the original row. Missing amounts remain explicitly unavailable. */ }
        }
      }
      await Promise.all([worker(),worker(),worker()]);
      return {...data,transactions};
    };
    try {
      return await Promise.race([resolve(),new Promise(r=>{timer=setTimeout(()=>r(data),8000);})]);
    } catch { return data; } // Circle history remains readable during RPC outages.
    finally { done=true;clearTimeout(timer); }
  }
  async function getTransactions({resolveAmounts=true}={}) {
    const data=await walletRead('transactions');
    if (!data.ok || !resolveAmounts) return data;
    const s=cache.status, current=cache;
    if (!sameWallet(s,data)) return {ok:false,error:'session_changed'};
    const views=current.views;
    const task=current.details ||= withAmounts(data,s,current);
    const result=await task;
    if (task===current.details) delete current.details;
    identity();
    return current===cache && views===cache.views && sameWallet(cache.status,s) ? result : {ok:false,error:'session_changed'};
  }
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
  // Keep the open history node through same-wallet status updates, including
  // refreshes triggered by the history read itself. Never cross a session.
  function renderMount(el,html) {
    const target=cache.views?.get(el);
    const scroll=target?.scrollTop;
    el.innerHTML=html;
    if (target && personal(cache.status)) {
      el.querySelector('.caw-history').replaceWith(target);
      target.scrollTop=scroll;
    }
  }
  function paint() {
    const html = card();
    mounts().forEach(el=>renderMount(el,html));
  }
  async function refreshCard() {
    await getStatus(true);
  }
  async function mount(selector) {
    const el = typeof selector==='string' ? document.querySelector(selector) : selector;
    if (!el) return;
    el.classList.add('caw-mount');
    if (!cache.views?.has(el)) el.innerHTML = '<div class="caw-card-sub">'+tr('Checking Circle wallet…')+'</div>';
    const stamp = identity();
    const html = await statusHTML();
    if (stamp===identity()) renderMount(el,html);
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
    const root=modal.lastElementChild;
    cache.views?.delete(root);
    return mount(root).then(()=>modal.open ? root : null);
  }
  async function openHistory() {
    const stamp=identity();
    const root=await openPanel();
    const btn=root?.querySelector('[data-circle="history"]');
    if (btn && stamp===identity()) return history(btn);
  }
  async function history(btn) {
    const target = btn.closest('.caw-card').querySelector('.caw-history');
    const el=btn.closest('.caw-mount');
    if (!el || !personal(cache.status)) return;
    const views=cache.views;
    if (target.hasChildNodes()) {
      views.delete(el);
      target.replaceWith(target.cloneNode(false));
      return;
    }
    views.set(el,target);
    target.textContent = tr('Loading history…');
    const data = await getTransactions();
    if (views!==cache.views || views.get(el)!==target || !target.isConnected) return;
    if (!data.ok || !Array.isArray(data.transactions)) {
      target.textContent = tr('History unavailable. Please refresh.');
      return;
    }
    target.textContent = tr(data.transactions.length ? 'Recent transactions' : 'No transactions');
    for (const t of data.transactions) {
      const row = document.createElement('div');
      const value=Array.isArray(t.amounts) && t.amounts.length && t.token?.symbol
        ? t.amounts.join(', ')+' '+t.token.symbol : 'Amount unavailable';
      row.textContent = [t.createDate && 'Circle · '+t.createDate,t.transactionType,t.state,value,
        t.amountSource==='arc_receipt' && 'Arc receipt'].filter(Boolean).join(' · ');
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
    refreshCard, mount, provision, _handleCreate, readiness, action, openPanel, openHistory
  };
})();
