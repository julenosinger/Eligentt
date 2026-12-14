/**
 * Capital Hub — data layer (Treasury › Capital Hub)
 * ─────────────────────────────────────────────────────────────────────────────
 * A management VIEW over the existing Circle Gateway infrastructure. It owns no
 * balances, signs nothing, sends nothing and has no execution engine.
 *
 *  Reads (never its own balance fetch):
 *    - Gateway balances  → the shared Unified Balance cache (_ubGwCache), refreshed
 *                          through the existing ubGatewayFetch() (single in-flight, seq-guarded)
 *    - EVM wallet        → UB.state.assets (active network only)
 *    - Treasury Vault    → VaultStore.get().chainBalances (kept separate, never added)
 *  Operation journal:
 *    - A bounded, per-wallet, per-environment activity journal of Gateway operations that were
 *      started from THIS browser (deposit confirmation hook + Gateway transfer result). It records
 *      what the existing flows already reported — it is not a ledger and holds no balances.
 *  Status truth:
 *    - Deposit: "Confirmed" only when a later Gateway balance read shows the credit (balance >=
 *      balance-before + amount). A confirmed SOURCE transaction is "Processing".
 *    - Transfer: "Confirmed" only when the existing /api/gateway/transfer record reports it.
 *  Exposes window.CapitalHub. No timers, no polling.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.CapitalHub) return;

  var ASSETS = ['USDC', 'EURC', 'cirBTC'];
  var DEC = { USDC: 6, EURC: 6, cirBTC: 8 };
  // Circle Gateway domain → EVM chain id (only domains whose chain id is already known to the app).
  var DOMAIN_CHAIN = { 0: 1, 1: 43114, 2: 10, 3: 42161, 6: 8453, 7: 137, 14: 480, 26: 5042 };
  var LOG_KEY = 'elligentt_capital_hub_ops_v1';
  var LOG_MAX = 300;
  var FRESH_MS = 90000;           // same freshness window as ubGetGatewayBalance()
  var REVIEW_AFTER_MS = 60 * 60 * 1000;
  var STATUS = ['Pending', 'Processing', 'Confirmed', 'Failed', 'Requires Review'];

  var _listeners = [];
  var _seq = 0;

  // ── exact decimal helpers (no float) ──────────────────────────────────────
  function toAtomic(str, dec) {
    var s = str == null ? '' : String(str).trim();
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    var p = s.split('.');
    var frac = p[1] || '';
    if (frac.length > dec) { if (/[1-9]/.test(frac.slice(dec))) return null; frac = frac.slice(0, dec); }
    return BigInt(p[0] + frac.padEnd(dec, '0'));
  }
  function fmt(atomic, dec, maxFrac) {
    if (atomic == null) return '—';
    var neg = atomic < 0n; var a = neg ? -atomic : atomic;
    var s = a.toString().padStart(dec + 1, '0');
    var whole = s.slice(0, s.length - dec), frac = s.slice(s.length - dec);
    var keep = maxFrac == null ? dec : Math.min(maxFrac, dec);
    frac = frac.slice(0, keep).replace(/0+$/, '');
    whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
  }
  // USD-style display: truncated (never rounded up) to exactly 2 decimals.
  function fmtMin2(atomic, dec) {
    var v = fmt(atomic, dec, 2);
    if (v === '—') return v;
    var i = v.indexOf('.');
    if (i === -1) return v + '.00';
    return v.length - i - 1 < 2 ? v + '0' : v;
  }

  // ── environment / wallet ──────────────────────────────────────────────────
  function wallet() {
    var a = (typeof walletAddress !== 'undefined' ? walletAddress : '') || '';
    if (a.indexOf(':') !== -1) a = a.split(':').pop();
    return /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : null;
  }
  function env() {
    try {
      var c = (typeof getActiveChain === 'function') ? getActiveChain() : null;
      if (c) return { label: c.testnet ? 'Testnet' : 'Mainnet', chainId: c.chainId, name: c.name };
    } catch (_) {}
    return { label: 'Unknown', chainId: null, name: '' };
  }
  function registry(chainId) {
    try { return (typeof CHAIN_REGISTRY !== 'undefined' && CHAIN_REGISTRY[chainId]) || null; } catch (_) { return null; }
  }
  function chainOfDomain(domain) { return DOMAIN_CHAIN[domain] != null ? DOMAIN_CHAIN[domain] : null; }
  function domainOfChain(chainId) {
    for (var d in DOMAIN_CHAIN) { if (DOMAIN_CHAIN[d] === Number(chainId)) return Number(d); }
    return null;
  }
  function explorerTx(chainId, hash) {
    var c = registry(chainId);
    return (c && c.explorer && /^0x[0-9a-fA-F]{64}$/.test(hash || '')) ? c.explorer.replace(/\/$/, '') + '/tx/' + hash : null;
  }

  // ── Operation classification (Phase 1.0.1D.3) ──────────────────────────────
  // `kind` records the SPECIFIC action ('send'|'crosschain'|'withdraw'|'deposit'|
  // 'charge'); older records without a kind keep their legacy `type` (never invented).
  function opType(o) {
    if (o && o.kind) {
      if (o.kind === 'send') return 'Send';
      if (o.kind === 'crosschain') return 'Cross-chain';
      if (o.kind === 'withdraw') return 'Withdraw';
      if (o.kind === 'deposit') return 'Deposit';
      if (o.kind === 'charge') return 'Charge';
    }
    return (o && o.type) || 'Transfer';
  }
  function isTransferLike(o) {
    var t = opType(o);
    return t === 'Transfer' || t === 'Send' || t === 'Cross-chain' || t === 'Withdraw';
  }

  // ── Gateway balances (shared cache, read-only) ────────────────────────────
  function cache() { try { return (typeof _ubGwCache !== 'undefined') ? _ubGwCache : null; } catch (_) { return null; } }
  function gateway() {
    var w = wallet();
    var out = { state: 'nowallet', ts: 0, assets: {}, domains: [], errAssets: [] };
    if (!w) return out;
    var c = cache();
    if (!c) { out.state = 'unavailable'; return out; }
    if (c.addr && c.addr.toLowerCase() !== w) { out.state = 'idle'; return out; }   // cache belongs to another wallet
    out.ts = c.ts || 0;
    if (c.status === 'loading') out.state = c.data ? 'loading' : 'loading';
    else if (c.status === 'error') out.state = 'error';
    else if (c.status === 'idle' || (c.status === 'empty' && !c.data)) out.state = 'idle';
    else out.state = (c.ts && (Date.now() - c.ts) > FRESH_MS) ? 'stale' : 'ok';
    if (!c.data || out.state === 'nowallet') return out;
    var seen = {};
    ASSETS.forEach(function (sym) {
      var rows = c.data[sym];
      var err = c.data.errors && c.data.errors[sym];
      var entry = { error: err || (rows ? null : 'unavailable'), rows: [] };
      if (Array.isArray(rows)) {
        rows.forEach(function (r) {
          var at = toAtomic(r.balance == null ? '0' : r.balance, DEC[sym]);
          entry.rows.push({ domain: Number(r.domain), name: String(r.domainName || r.domain), atomic: at });
          seen[r.domain] = String(r.domainName || r.domain);
        });
      }
      out.assets[sym] = entry;
    });
    out.errAssets = ASSETS.filter(function (a) { return out.assets[a] && out.assets[a].error; });
    out.domains = Object.keys(seen).map(Number).sort(function (a, b) { return (a === 26 ? -1 : b === 26 ? 1 : a - b); });
    out.domainNames = seen;
    return out;
  }
  function total(g, sym) {
    var e = g.assets[sym];
    if (!e || e.error || !e.rows.length) return null;
    var t = 0n;
    for (var i = 0; i < e.rows.length; i++) { if (e.rows[i].atomic == null) return null; t += e.rows[i].atomic; }
    return t;
  }
  function balanceAt(g, sym, domain) {
    var e = g.assets[sym];
    if (!e || e.error) return null;
    for (var i = 0; i < e.rows.length; i++) { if (e.rows[i].domain === domain) return e.rows[i].atomic; }
    return null;
  }
  // Per-network view. An asset is "supported" on a network only if the Gateway API returned a row for it there.
  function networks(g) {
    var list = [];
    g.domains.forEach(function (d) {
      var chainId = chainOfDomain(d);
      var n = { domain: d, name: g.domainNames[d], chainId: chainId, reg: chainId ? registry(chainId) : null, assets: {} };
      ASSETS.forEach(function (sym) {
        var e = g.assets[sym];
        if (!e) return;
        if (e.error) return;     // per-network support is unknown while the asset could not be read
        var row = null; e.rows.forEach(function (r) { if (r.domain === d) row = r; });
        if (row) n.assets[sym] = { supported: true, atomic: row.atomic };
      });
      list.push(n);
    });
    return list;
  }

  // ── Other capital sources (kept separate; never added to the unified balance) ──
  function walletBalances() {
    var out = {};
    try {
      var as = (typeof UB !== 'undefined' && UB.state && UB.state.assets) ? UB.state.assets : null;
      if (!as) return null;
      as.forEach(function (a) { if (a && a.token) out[a.token] = (out[a.token] || 0) + (Number(a.balance) || 0); });
      return out;
    } catch (_) { return null; }
  }
  function vaultBalances() {
    if (typeof VaultAccounting !== 'undefined' && VaultAccounting.getAssetMetrics) {
      const result={timestamps:{}};
      for(const a of ['usdc','eurc','cirbtc']){
        const m=VaultAccounting.getAssetMetrics(a);
        result[a]=m.spendable?m.available:null;
        result.timestamps[a]=m.success??null;
      }
      return {...result,ts:result.timestamps.usdc};
    }
    try {
      var s = (typeof VaultStore !== 'undefined') ? VaultStore.get() : null;
      if (!s || !s.chainBalances || !s.lastChainFetch) return null;
      return { usdc: s.chainBalances.usdc, eurc: s.chainBalances.eurc, cirbtc: s.chainBalances.cirbtc, ts: s.lastChainFetch };
    } catch (_) { return null; }
  }

  // ── Independent network balance (GATE B) ──────────────────────────────────
  // Query the connected wallet's token balance on a SELECTED chain via the chain RPC
  // proxy, independent of the wallet's currently-active chain (avoids stale activeChainId
  // after a cross-chain). Returns { atomic, decimals } or null. Read-only.
  var _WALLET_RPC = { 5042: '/api/rpc/arc', 1: '/api/rpc/ethereum', 8453: '/api/rpc/base', 42161: '/api/rpc/arbitrum', 10: '/api/rpc/optimism', 137: '/api/rpc/polygon' };
  function walletBalanceOnChain(asset, chainId) {
    if (typeof fetch !== 'function') return Promise.resolve(null);
    var w = wallet();
    if (!w || asset == null || chainId == null) return Promise.resolve(null);
    var rpc = _WALLET_RPC[Number(chainId)];
    if (!rpc) return Promise.resolve(null);
    return fetch('/api/gateway/deposit-params?token=' + encodeURIComponent(asset) + '&chainId=' + encodeURIComponent(chainId))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) {
        if (!p || !p.tokenAddress) return null;
        var paddedAddr = '000000000000000000000000' + w.slice(2).toLowerCase();
        var callData = '0x70a08231' + paddedAddr; // balanceOf(address)
        return fetch(rpc, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: p.tokenAddress, data: callData }, 'latest'] }),
        }).then(function (r2) { return r2.json(); })
          .then(function (res) {
            if (!res || res.error || !res.result || res.result === '0x') return null;
            try { return { atomic: BigInt(res.result), decimals: p.decimals || DEC[asset] || 6, asset: asset, chainId: Number(chainId) }; }
            catch (_) { return null; }
          });
      })
      .catch(function () { return null; });
  }

  // ── Operation journal ─────────────────────────────────────────────────────
  function readAll() {
    try { var a = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; }
  }
  function writeAll(a) { try { localStorage.setItem(LOG_KEY, JSON.stringify(a.slice(0, LOG_MAX))); } catch (_) {} }
  function ops() {
    var w = wallet(), e = env().label;
    if (!w) return [];
    return readAll().filter(function (o) { return o.wallet === w && o.env === e; });
  }
  function emit() { _listeners.slice().forEach(function (f) { try { f(); } catch (_) {} }); }
  function on(fn) { if (typeof fn === 'function' && _listeners.indexOf(fn) === -1) _listeners.push(fn); }

  // Idempotent by id: the same operation is updated, never duplicated.
  function record(op) { return recordFor(op,wallet(),env().label); }
  // Async completions belong to the original journal, even if the active
  // wallet or network changes while the server verifies the receipt.
  function recordFor(op,w,environment) {
    if (!w || !op || !op.id) return null;
    var all = readAll();
    var idx = -1;
    for (var i = 0; i < all.length; i++) { if (all[i].id === op.id && all[i].wallet === w && all[i].env === environment) { idx = i; break; } }
    var base = idx >= 0 ? all[idx] : { id: String(op.id), wallet: w, env: environment, ts: Date.now() };
    var next = Object.assign({}, base, op, { wallet: w, env: base.env });
    if (STATUS.indexOf(next.status) === -1) next.status = 'Processing';
    if (idx >= 0) all[idx] = next; else all.unshift(next);
    writeAll(all);
    emit();
    return next;
  }

  // Called from the existing deposit flow right after its source transaction is confirmed.
  function noteDeposit(info) {
    try {
      var sym = info.token, dec = DEC[sym];
      var domain = domainOfChain(info.chainId);
      var g = gateway();
      var pre = (g.state === 'ok' && domain != null) ? balanceAt(g, sym, domain) : null;
      record({
        id: 'dep:' + info.txHash, kind: 'deposit', type: 'Deposit', status: 'Processing', asset: sym, amount: String(info.amount),
        srcChainId: Number(info.chainId), srcName: info.chainName || '', dstName: 'Circle Gateway', domain: domain,
        txHash: info.txHash, preBalance: pre == null ? null : pre.toString(), ts: Date.now()
      });
    } catch (_) {}
  }

  // Compare a Processing deposit with the latest fresh Gateway read; promote only on real evidence.
  function reconcileDeposits() {
    var g = gateway();
    var all = readAll(), changed = false, w = wallet();
    all.forEach(function (o) {
      if (o.wallet !== w || o.type !== 'Deposit' || o.status === 'Confirmed' || o.status === 'Failed') return;
      var dec = DEC[o.asset];
      if (g.state === 'ok' && o.preBalance != null && o.domain != null) {
        var now = balanceAt(g, o.asset, o.domain), amt = toAtomic(o.amount, dec);
        if (now != null && amt != null && now >= BigInt(o.preBalance) + amt) { o.status = 'Confirmed'; o.confirmedAt = Date.now(); changed = true; return; }
      }
      if (o.status === 'Processing' && (Date.now() - o.ts) > REVIEW_AFTER_MS) { o.status = 'Requires Review'; changed = true; }
    });
    if (changed) { writeAll(all); emit(); }
  }

  // Ask the EXISTING server record (same endpoint the transfer flow uses) about open transfers.
  var _recBusy = false;
  function reconcileTransfers() {
    var w = wallet();
    if (!w || _recBusy || typeof fetch !== 'function') return Promise.resolve();
    var open = ops().filter(function (o) { return isTransferLike(o) && o.salt && (o.status === 'Processing' || o.status === 'Requires Review'); }).slice(0, 10);
    if (!open.length) return Promise.resolve();
    _recBusy = true;
    var token = ++_seq, environment = env().label;
    return Promise.all(open.map(function (o) {
      var ctrl = new AbortController(); var t = setTimeout(function () { ctrl.abort(); }, 10000);
      return fetch('/api/gateway/transfer?salt=' + encodeURIComponent(o.salt) + '&depositor=' + encodeURIComponent(w), { signal: ctrl.signal })
        .then(function (r) { clearTimeout(t); return r.ok ? r.json() : null; })
        .then(function (rec) { return { o: o, rec: rec }; })
        .catch(function () { clearTimeout(t); return { o: o, rec: null }; });
    })).then(function (res) {
      _recBusy = false;
      if (token !== _seq || wallet() !== w || env().label !== environment) return;                 // wallet changed / newer pass: discard stale answers
      res.forEach(function (x) {
        if (!x.rec) return;
        var s = x.rec.status, patch = null;
        if (s === 'confirmed') patch = { status: 'Confirmed', confirmedAt: Date.now(), txHash: x.rec.mintTxHash || x.rec.txHash || x.o.txHash || null, dstTx: x.rec.mintTxHash || null };
        else if (s === 'failed' || s === 'rejected' || s === 'expired') patch = { status: 'Failed' };
        else if (s === 'ambiguous') patch = { status: 'Requires Review' };
        else if (s === 'accepted' || s === 'submitting') patch = { status: 'Processing' };
        if (patch) record(Object.assign({ id: x.o.id }, patch));
      });
      // A confirmation (or failure) can change the unified balance — refresh it.
      if (res.some(function (x) { return x.rec && (x.rec.status === 'confirmed' || x.rec.status === 'failed' || x.rec.status === 'rejected' || x.rec.status === 'expired'); })) {
        try { if (typeof ubInvalidateGatewayCache === 'function') ubInvalidateGatewayCache(); } catch (_) {}
      }
    }).catch(function () { _recBusy = false; });
  }

  // ── Mint completion + recovery (Phase 1.0.1D.2.6) ─────────────────────────
  // The Circle Gateway transfer needs a SECOND wallet interaction: after the
  // BurnIntent is accepted and an attestation is returned, the caller must invoke
  // GatewayMinter.gatewayMint(attestation, signature) on the destination chain.
  // These helpers drive that mint and make an interrupted mint recoverable without
  // re-signing or re-submitting the BurnIntent.

  // The mint executor is closure-scoped inside UBScreen; it is reached through
  // UBScreen.gatewayMint (exposed for this). Fall back to a top-level executor.
  function mintExecutor() {
    try {
      if (typeof UBScreen !== 'undefined' && UBScreen && typeof UBScreen.gatewayMint === 'function') return UBScreen.gatewayMint;
    } catch (_) {}
    return (typeof _execGatewayMint === 'function') ? _execGatewayMint : null;
  }

  function opById(opId) {
    var o = null;
    ops().forEach(function (x) { if (x.id === opId) o = x; });
    return o;
  }

  // Server-side Gateway settlement endpoints (GATE D/F). These never run a mint on
  // their own — they only claim/release/verify, and never trust frontend evidence.
  function apiClaim(salt, w) {
    return fetch('/api/gateway/transfer/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salt: salt, depositor: w }) })
      .then(function (r) { return r.json().catch(function () { return null; }); });
  }
  function apiRelease(salt, w, claimToken) {
    return fetch('/api/gateway/transfer/release', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salt: salt, depositor: w, claimToken: claimToken }) })
      .then(function (r) { return r.json().catch(function () { return null; }); });
  }
  function apiConfirm(salt, w, txHash, chainId) {
    return fetch('/api/gateway/transfer/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salt: salt, depositor: w, txHash: txHash, dstChainId: chainId }) })
      .then(function (r) { return r.json().catch(function () { return null; }); });
  }

  // Non-financial RPC preflight (GATE F): verify the destination chain's RPC is
  // reachable and on the right chain before the BurnIntent signature.
  function rpcReady(chainId) {
    if (chainId == null || typeof fetch !== 'function') return Promise.resolve({ ok: false, error: 'preflight_unavailable' });
    return fetch('/api/gateway/rpc-ready?chainId=' + encodeURIComponent(chainId))
      .then(function (r) { return r.json().catch(function () { return { ok: false, error: 'preflight_invalid' }; }); })
      .catch(function () { return { ok: false, error: 'preflight_unreachable' }; });
  }

  // GATE E: build + sign a recovery-specific wallet-control challenge (personal_sign
  // over salt + nonce + timestamp). Returns { nonce, timestamp, signature } or null
  // if the wallet is unavailable or the user declines.
  function buildRecoveryAuth(w, salt) {
    var nonce = '';
    try {
      var b = new Uint8Array(16);
      crypto.getRandomValues(b);
      nonce = Array.from(b).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    } catch (_) { return Promise.resolve(null); }
    var timestamp = Date.now();
    var message = 'Elligentt Gateway Recovery\nsalt:' + salt + '\nnonce:' + nonce + '\ntimestamp:' + timestamp;
    if (!window.ethereum || !window.ethereum.request) return Promise.resolve(null);
    return window.ethereum.request({ method: 'personal_sign', params: [message, w] })
      .then(function (signature) { return { nonce: nonce, timestamp: String(timestamp), signature: signature }; })
      .catch(function () { return null; });
  }

  // Complete the mint for an accepted transfer (GATE D/F):
  //   1. atomic server-side claim (accepted → minting, single winner);
  //   2. invoke the wallet (gatewayMint);
  //   3. settle via the server-verified /confirm (never frontend-only evidence);
  //   4. release the claim on an explicit wallet rejection (no broadcast).
  function finishMint(opId, att, sig, destChainId) {
    var fn = mintExecutor();
    if (!fn) return Promise.resolve({ status: 'error', error: 'mint_engine_unavailable' });
    var w = wallet();
    var op = opById(opId);
    if (op && (op.txHash || op.status === 'Confirmed' || op.status === 'Failed')) {
      return Promise.resolve({status:op.status === 'Confirmed'?'confirmed':op.status === 'Failed'?'failed':'pending',txHash:op.txHash});
    }
    var salt = op && op.salt ? op.salt : null;
    var chainId = destChainId != null ? destChainId : ((op && op.dstChainId) != null ? op.dstChainId : null);

    // GATE C: a salt is mandatory — the operation identity (and the atomic claim) is keyed
    // by it. No salt → no mint, no wallet prompt.
    if (!salt) {
      return Promise.resolve({ status: 'error', error: 'missing_salt_mint_blocked' });
    }

    try { record({ id: opId, attestation: att, operatorSig: sig, dstChainId: destChainId, txHash: null, status: 'Processing', ts: Date.now() }); } catch (_) {}

    // GATE C/D: the atomic server-side claim is mandatory. No valid claim → no mint.
    return apiClaim(salt, w).catch(function () { return null; }).then(function (claim) {
      if (!claim || claim.ok !== true) {
        return { status: 'error', error: (claim && claim.error) || 'mint_already_claimed' };
      }
      var claimToken = claim.claimToken || null;
      // GATE C: `ok:true` without a real claim token is not an authorised claim — block.
      if (!claimToken || typeof claimToken !== 'string') {
        return { status: 'error', error: 'claim_token_missing' };
      }

      if (wallet() !== w || env().label !== op.env) {
        return apiRelease(salt,w,claimToken).then(function (rel) {
          return {status:'error',error:'session_changed',released:!!(rel && rel.ok)};
        }).catch(function () {return {status:'error',error:'session_changed',released:false};});
      }
      return fn({ attestation: att, signature: sig, destChainId: chainId }).then(function (mr) {
        if (!mr || !mr.txHash) {
          return { status: 'error', error: (mr && mr.error) || 'mint_no_txhash' };
        }
        recordFor({id:opId,status:"Processing",txHash:mr.txHash},w,op.env);
        // GATE D/F: settle via the server-verified /confirm. Never mark Confirmed/Failed
        // from local evidence alone.
        return apiConfirm(salt, w, mr.txHash, chainId).catch(function () { return null; }).then(function (cr) {
          if (cr && cr.ok === true && cr.status === 'confirmed') {
            try { recordFor({ id: opId, status: 'Confirmed', txHash: mr.txHash, confirmedAt: Date.now() },w,op.env); } catch (_) {}
            try { if (typeof ubInvalidateGatewayCache === 'function') ubInvalidateGatewayCache(); } catch (_) {}
            return { status: 'confirmed', txHash: mr.txHash };
          }
          if (cr && cr.ok === true && cr.status === 'failed') {
            try { recordFor({ id: opId, status: 'Failed', txHash: mr.txHash },w,op.env); } catch (_) {}
            return { status: 'failed', txHash: mr.txHash };
          }
          // Inconclusive / unavailable → keep Processing (recoverable); never Confirmed/Failed.
          try { recordFor({ id: opId, status: 'Processing', txHash: mr.txHash },w,op.env); } catch (_) {}
          return { status: 'pending', txHash: mr.txHash, confirmError: cr ? (cr.error || 'verification_pending') : 'confirm_unavailable' };
        });
      }).catch(function (e) {
        // GATE H: release the claim ONLY on an explicit EIP-1193 rejection (code 4001) — a
        // definitive pre-broadcast "no". Timeout / RPC / unknown / post-broadcast errors keep
        // the claim (reconcile-first resolves). Await + validate the release result.
        if (e && e.code === 4001) {
          return apiRelease(salt, w, claimToken).then(function (rel) {
            return { status: 'error', error: 'user_rejected', released: !!(rel && rel.ok === true) };
          }).catch(function () {
            return { status: 'error', error: 'user_rejected', released: false };
          });
        }
        return { status: 'error', error: e && e.message ? e.message : String(e) };
      });
    });
  }

  // Mint-claim lock (in-memory + localStorage) — best-effort cross-tab guard. The
  // on-chain GatewayMinter contract is the ultimate guard (a second mint of the same
  // attestation reverts), but this avoids a redundant wallet prompt from this browser.
  var _mintClaims = {};
  function mintClaimed(salt) {
    if (!salt) return false;
    try { if (_mintClaims[salt]) return true; } catch (_) {}
    try { var v = localStorage.getItem('elligentt_ch_mint_claim_' + salt); if (v && (Date.now() - Number(v)) < 30 * 60 * 1000) return true; } catch (_) {}
    return false;
  }
  function mintClaim(salt) {
    if (!salt) return;
    try { _mintClaims[salt] = true; } catch (_) {}
    try { localStorage.setItem('elligentt_ch_mint_claim_' + salt, String(Date.now())); } catch (_) {}
  }
  function mintRelease(salt) {
    if (!salt) return;
    try { delete _mintClaims[salt]; } catch (_) {}
    try { localStorage.removeItem('elligentt_ch_mint_claim_' + salt); } catch (_) {}
  }

  // Recover a pending transfer/withdraw (GATE C — strict reconcile-first):
  //   • reconcile with the server + Circle on-chain truth BEFORE any mint;
  //   • on ANY failure (timeout / non-2xx / invalid / unavailable) do NOT mint and do
  //     NOT sign — a locally-stored attestation is never a substitute;
  //   • never re-mint an already-finalized transfer; never re-sign nor re-submit.
  function recoverMint(opId) {
    var w = wallet();
    if (!w || !opId) return Promise.resolve();
    var op = opById(opId);
    if (!op) return Promise.resolve();
    if (op.status === 'Confirmed' || op.status === 'Failed') return Promise.resolve();
    if (op.txHash) { try { if (typeof toast === 'function') toast('A mint transaction was already submitted (tx ' + String(op.txHash).slice(0, 10) + '…). No duplicate mint.', 'warn'); } catch (_) {} return Promise.resolve(); }
    var fn = mintExecutor();
    if (!fn) { try { if (typeof toast === 'function') toast('Mint engine unavailable', 'error'); } catch (_) {} return Promise.resolve(); }
    if (op.salt && mintClaimed(op.salt)) { try { if (typeof toast === 'function') toast('A mint is already in progress for this operation. No duplicate mint.', 'warn'); } catch (_) {} return Promise.resolve(); }

    var att = op.attestation, sig = op.operatorSig;
    var destChainId = op.dstChainId || op.dstNet || null;

    function reconcileRec(rec) {
      if (!rec) return false;
      if (rec.minted === true || rec.status === 'confirmed') {
        try { record({ id: opId, status: 'Confirmed', confirmedAt: Date.now(), txHash: rec.transactionHash || rec.txHash || null }); } catch (_) {}
        try { if (typeof ubInvalidateGatewayCache === 'function') ubInvalidateGatewayCache(); } catch (_) {}
        try { if (typeof toast === 'function') toast('This transfer was already minted on-chain' + (rec.transactionHash ? ' (tx ' + String(rec.transactionHash).slice(0, 10) + '…)' : '') + '. Reconciled — no duplicate mint.', 'info'); } catch (_) {}
        return true;
      }
      if (rec.status === 'failed' || rec.status === 'expired') {
        try { record({ id: opId, status: 'Failed' }); } catch (_) {}
        try { if (typeof toast === 'function') toast('This transfer is ' + rec.status + ' on-chain. No mint is possible — reconciled as failed.', 'warn'); } catch (_) {}
        return true;
      }
      return false;
    }

    function applyRec(rec) {
      if (rec && rec.attestation && rec.signature) {
        att = rec.attestation; sig = rec.signature;
        if (rec.dstDomain != null && typeof chainOfDomain === 'function') { var cid = chainOfDomain(Number(rec.dstDomain)); if (cid != null) destChainId = cid; }
        if (destChainId == null && op.srcChainId != null) destChainId = op.srcChainId;
      }
      if (rec && rec.expirationBlock != null) { try { record({ id: opId, expirationBlock: String(rec.expirationBlock) }); } catch (_) {} }
      if (rec && rec.transferId && !op.transferId) { try { record({ id: opId, transferId: rec.transferId }); } catch (_) {} }
    }
    function run() {
      if (!att || !sig) { try { if (typeof toast === 'function') toast('No valid attestation is available yet. Nothing was re-signed or re-submitted — retry shortly.', 'warn'); } catch (_) {} return Promise.resolve(); }
      if (op.salt) mintClaim(op.salt);
      return finishMint(opId, att, sig, destChainId).then(function (mr) {
        if (op.salt) mintRelease(op.salt);
        if (mr && mr.status === 'confirmed') { try { if (typeof toast === 'function') toast('Mint confirmed — tx ' + String(mr.txHash || '').slice(0, 10) + '…', 'success'); } catch (_) {} }
        else if (mr && mr.status === 'pending') { try { if (typeof toast === 'function') toast('Mint submitted — awaiting independent on-chain confirmation.', 'info'); } catch (_) {} }
        else { try { if (typeof toast === 'function') toast('Mint failed: ' + (mr && mr.error ? mr.error : 'reverted'), 'error'); } catch (_) {} }
      }).catch(function (e) {
        if (op.salt) mintRelease(op.salt);
        try { if (typeof toast === 'function') toast('Mint failed: ' + (e && e.message ? e.message : String(e)), 'error'); } catch (_) {}
      });
    }

    // Reconcile-first (fail closed). A salt is mandatory (GATE C): without it the
    // operation identity cannot be verified and no mint can be authorised.
    if (!op.salt) {
      try { if (typeof toast === 'function') toast('Cannot verify the operation identity (missing salt). Nothing was signed or submitted.', 'error'); } catch (_) {}
      return Promise.resolve();
    }
    // GATE E: sign a recovery challenge proving wallet control before any recover fetch.
    return buildRecoveryAuth(w, op.salt).then(function (auth) {
      if (w !== wallet() || op.env !== env().label) return;
      if (!auth) {
        try { if (typeof toast === 'function') toast('Recovery requires a wallet signature to authorize the request. Nothing was re-signed or re-submitted.', 'warn'); } catch (_) {}
        return Promise.resolve();
      }
      var ctrl = new AbortController(); var t = setTimeout(function () { ctrl.abort(); }, 15000);
      // GATE D: the recovery signature travels in the POST body, never a URL.
      var recBody = { salt: op.salt, depositor: w, nonce: auth.nonce, timestamp: auth.timestamp, signature: auth.signature };
      if (op.transferId) recBody.transferId = op.transferId;
      return fetch('/api/gateway/transfer/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(recBody),
        signal: ctrl.signal,
      })
        .then(function (r) { clearTimeout(t); return r.ok ? r.json() : null; })
        .then(function (rec) {
          if (w !== wallet() || op.env !== env().label) return;
          if (!rec) {
            // Non-2xx / invalid response → verification unavailable → fail closed.
            try { if (typeof toast === 'function') toast('Could not verify the transfer state. Nothing was signed or submitted — retry shortly.', 'error'); } catch (_) {}
            return;
          }
          if (rec.requiresReview) {
            try { record({ id: opId, status: 'Requires Review' }); } catch (_) {}
            try { if (typeof toast === 'function') toast((rec.detail || 'The transfer id could not be verified against this operation.') + ' Nothing was re-signed or re-submitted.', 'warn'); } catch (_) {}
            return;
          }
          if (reconcileRec(rec)) return;
          if (!rec.attestation || !rec.signature) {
            try { if (typeof toast === 'function') toast('No valid attestation is available. Nothing was re-signed or re-submitted — retry shortly.', 'warn'); } catch (_) {}
            return;
          }
          applyRec(rec);
          return run();
        })
        .catch(function () {
          clearTimeout(t);
          // Timeout / network error → verification unavailable → fail closed, never mint.
          try { if (typeof toast === 'function') toast('Could not reach the verification service. Nothing was signed or submitted — retry shortly.', 'error'); } catch (_) {}
        });
    });
  }

  // ── Pending settlement recovery (GATE G) ──────────────────────────────────
  // A transfer that already has a txHash but remains Processing is settled by
  // re-running the server-verified /confirm — never by re-signing or re-minting.
  function verifySettlement(opId) {
    var w = wallet();
    if (!w || !opId) return Promise.resolve();
    var op = opById(opId);
    if (!op) return Promise.resolve();
    if (op.status === 'Confirmed' || op.status === 'Failed') return Promise.resolve();
    if (!op.salt || !op.txHash) return Promise.resolve();
    var chainId = op.dstChainId != null ? op.dstChainId : op.srcChainId;
    if (chainId == null) return Promise.resolve();

    return apiConfirm(op.salt, w, op.txHash, chainId).then(function (cr) {
      if (cr && cr.ok === true && cr.status === 'confirmed') {
        try { recordFor({ id: opId, status: 'Confirmed', txHash: op.txHash, confirmedAt: Date.now() },w,op.env); } catch (_) {}
        try { if (typeof ubInvalidateGatewayCache === 'function') ubInvalidateGatewayCache(); } catch (_) {}
        try { if (typeof toast === 'function') toast('Settlement verified on-chain — tx ' + String(op.txHash).slice(0, 10) + '…', 'success'); } catch (_) {}
        return { status: 'confirmed', txHash: op.txHash };
      }
      if (cr && cr.ok === true && cr.status === 'failed') {
        try { recordFor({ id: opId, status: 'Failed', txHash: op.txHash },w,op.env); } catch (_) {}
        try { if (typeof toast === 'function') toast('Settlement verified as reverted on-chain.', 'warn'); } catch (_) {}
        return { status: 'failed', txHash: op.txHash };
      }
      try { if (typeof toast === 'function') toast('Verification pending: ' + (cr && cr.error ? cr.error : 'unavailable'), 'info'); } catch (_) {}
      return { status: 'pending', confirmError: cr ? cr.error : 'unavailable' };
    }).catch(function () {
      try { if (typeof toast === 'function') toast('Verification unavailable — retry shortly.', 'error'); } catch (_) {}
      return { status: 'pending' };
    });
  }

  // ── observe the existing Gateway transfer flow (no change to its behaviour) ──
  function installHooks() {
    if (window.__capitalHubHooks) return;
    window.__capitalHubHooks = true;
    try {
      if (typeof saExecGateway === 'function') {
        var orig = saExecGateway;
        saExecGateway = function () {
          var o = arguments[0] || {};
          var recip = (o.recipient !== undefined) ? o.recipient : ((document.getElementById('sa-recipient') || {}).value || '');
          var amt = (o.amount !== undefined) ? String(o.amount) : ((document.getElementById('sa-amount') || {}).value || '');
          var asset = o.asset || (typeof saCurrentAsset !== 'undefined' ? saCurrentAsset : 'USDC');
          var chainId = (o.chainId != null) ? o.chainId : (typeof activeChainId !== 'undefined' ? activeChainId : null);
          var w = wallet();
          var environment = env().label;
          var r = orig.apply(this, arguments);
          Promise.resolve(r).then(function (res) {
            try {
              if (!res || !w || (res.status !== 'pending' && res.status !== 'ambiguous')) return;
              var id = 'gw:' + (res.salt || res.transferId || ('t' + Date.now()));
              var self = String(recip).toLowerCase() === w;
              recordFor({
                id: id, type: self ? 'Withdraw' : 'Transfer', asset: asset, amount: String(amt).trim(),
                srcChainId: chainId, srcName: 'Circle Gateway', dstName: self ? 'Own wallet' : recip, recipient: recip,
                salt: res.salt || null, transferId: res.transferId || null, txHash: null,
                status: res.status === 'ambiguous' ? 'Requires Review' : 'Processing', ts: Date.now()
              },w,environment);
            } catch (_) {}
          }, function () {});
          return r;
        };
      }
    } catch (_) {}
  }

  window.CapitalHub = {
    ASSETS: ASSETS, DEC: DEC, STATUS: STATUS,
    toAtomic: toAtomic, fmt: fmt, fmtMin2: fmtMin2,
    wallet: wallet, env: env, registry: registry, chainOfDomain: chainOfDomain, domainOfChain: domainOfChain, explorerTx: explorerTx,
    gateway: gateway, total: total, balanceAt: balanceAt, networks: networks,
    walletBalances: walletBalances, vaultBalances: vaultBalances,
    walletBalanceOnChain: walletBalanceOnChain,
    ops: ops, record: record, noteDeposit: noteDeposit, on: on, emit: emit,
    opType: opType, isTransferLike: isTransferLike,
    reconcileDeposits: reconcileDeposits, reconcileTransfers: reconcileTransfers, installHooks: installHooks,
    finishMint: finishMint, recoverMint: recoverMint, verifySettlement: verifySettlement, rpcReady: rpcReady
  };
})();
