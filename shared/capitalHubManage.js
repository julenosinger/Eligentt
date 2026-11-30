/**
 * Capital Hub — Manage Funds (Phase 0: UI foundation).
 *
 * PRESENTATION ONLY. Five Quick Actions and one operation panel (form · details · steps).
 * Nothing here signs, sends, burns, mints or calls a financial endpoint. The primary buttons are
 * intentionally disabled until native execution is connected in a later phase; the EXISTING flows
 * stay reachable through a clearly labelled secondary button (the same launchers the Overview uses).
 *
 * Reads only what the app already exposes: Gateway cache (CapitalHub.gateway), wallet balances
 * (UB state) and the Gateway-supported chain list (_UB_GW_DEP_CHAINS). Unknown values show "Not available".
 */
(function () {
  'use strict';
  var CH = window.CapitalHub, UI = window.CapitalHubUI;
  if (!CH || !UI || UI.__manage) return;
  UI.__manage = true;
  var esc = UI.esc;
  var NA = '<span class="ch-dim">Not available</span>';

  var ACTS = [
    { k: 'deposit',    t: 'Deposit',        s: 'Add funds',        ic: 'download',        d: 'Fund your unified balance with assets from your EVM wallet.', btn: 'Review deposit', ex: 'Use existing deposit window' },
    { k: 'send',       t: 'Send',           s: 'Transfer funds',   ic: 'send',            d: 'Send from your Gateway balance to another address.',          btn: 'Review transfer', ex: 'Use existing flow (Send Assets)' },
    { k: 'crosschain', t: 'Cross-chain',    s: 'Move capital',     ic: 'arrows-exchange', d: 'Move Gateway capital to another supported network.',          btn: 'Review cross-chain transfer', ex: 'Use existing flow (Send Assets)' },
    { k: 'charge',     t: 'Charge in USDC', s: 'Request payment',  ic: 'receipt-2',       d: 'Create a USDC payment request that someone can pay.',         btn: 'Create payment request', ex: 'Create in Billing (Payment Links)' },
    { k: 'withdraw',   t: 'Withdraw',       s: 'Return funds',     ic: 'upload',          d: 'Return Gateway funds to your connected wallet.',              btn: 'Review withdrawal', ex: 'Use existing flow (Send Assets)' }
  ];
  var STEPS = {
    deposit:    [['Review', 'Check amount, network and fees.'], ['Sign', 'Approve and deposit in your wallet.'], ['Processing', 'The deposit confirms on the source network.'], ['Confirm', 'The credit appears in your Gateway balance.']],
    send:       [['Review', 'Check recipient, network and fees.'], ['Sign', 'Sign the transfer in your wallet.'], ['Processing', 'Circle Gateway processes the transfer.'], ['Confirm', 'Funds are minted on the destination network.']],
    crosschain: [['Review', 'Check destination, recipient and fees.'], ['Sign', 'Sign the transfer in your wallet.'], ['Processing', 'Circle Gateway processes the transfer.'], ['Confirm', 'Funds are minted on the destination network.']],
    charge:     [['Review', 'Check amount, network, beneficiary and fee.'], ['Create Request', 'The payment request is created (no funds move, no signature needed).'], ['Await Payment', 'The customer pays the link or invoice.'], ['Confirm Payment', 'A payment counts only after on-chain verification.'], ['Settlement', 'Paid to the beneficiary wallet (not credited to Gateway).']],
    withdraw:   [['Review', 'Check network, wallet and fees.'], ['Sign', 'Sign the transfer in your wallet.'], ['Processing', 'Circle Gateway processes the transfer.'], ['Confirm', 'Funds arrive in your wallet.']]
  };
  var M = {
    act: 'deposit', anim: false, run: null,
    f: { deposit: { asset: 'USDC', net: 0, amount: '' }, send: { asset: 'USDC', net: 0, to: '', amount: '' }, crosschain: { asset: 'USDC', net: 0, to: null, amount: '' },
         charge: { type: 'link', net: 0, to: null, name: '', email: '', desc: '', ref: '', exp: '', amount: '' }, withdraw: { asset: 'USDC', net: 0, amount: '' } }
  };
  var KEYROWS = ['You will deposit', 'Amount', 'Net amount', 'Charge amount', 'Customer pays'];   // presentation only
  var TOK = { USDC: '#2775ca', EURC: '#3b82f6', cirBTC: '#f59e0b' };

  function actOf(k) { for (var i = 0; i < ACTS.length; i++) if (ACTS[i].k === k) return ACTS[i]; return ACTS[0]; }
  function chains(asset) {
    var m = window._UB_GW_DEP_CHAINS;
    return (m && m[asset]) ? m[asset] : [];
  }
  function activeId() { try { return Number(activeChainId); } catch (_) { return 0; } }
  function pickNet(f, asset) {
    var list = chains(asset);
    if (!list.some(function (c) { return c.id === f.net; })) {
      var a = activeId(), hit = list.filter(function (c) { return c.id === a; })[0] || list.filter(function (c) { return c.id === 5042; })[0] || list[0];
      f.net = hit ? hit.id : 0;
    }
    return f.net;
  }
  function chainName(asset, id) { var c = chains(asset).filter(function (x) { return x.id === id; })[0]; return c ? c.name : null; }
  var TOK_IMG = { USDC: '/assets/tokens/usdc-coin.svg', EURC: '/assets/tokens/eurc-coin.svg', cirBTC: '/assets/tokens/cirbtc/Logos/PNG/cirBTC_Icon.png' };
  // Official token icon already shipped with the app; the coloured initial is the fallback if the image fails.
  function tok(sym) {
    var src = TOK_IMG[sym];
    return '<span class="ch-tok" style="background:' + (TOK[sym] || '#64748b') + '"><b>' + esc(String(sym).charAt(0)) + '</b>' +
      (src ? '<img src="' + src + '" alt="" onload="this.parentNode.classList.add(\'ok\')" onerror="this.remove()">' : '') + '</span>';
  }
  function chainLogo(id) { try { var r = window.CHAIN_REGISTRY && window.CHAIN_REGISTRY[id]; if (r && typeof _nsChainLogo === 'function') return '<span class="ch-logo">' + _nsChainLogo(r) + '</span>'; } catch (_) {} return ''; }
  function isAddr(s) { return /^0x[0-9a-fA-F]{40}$/.test(String(s || '')); }
  function shortAddr(a) { return a && a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : (a || ''); }

  // Balances: Gateway (unified, from the shared cache) and wallet (independent RPC).
  function gwAvail(g, asset) {
    if (!UI.usable(g)) return null;
    var e = g.assets[asset]; if (!e || e.error) return null;
    return CH.total(g, asset);
  }
  // Deposit wallet balance: queried via RPC on the SELECTED source network,
  // independent of the wallet's active chain (GATE B — avoids stale activeChainId).
  function depositBal(k) { var f = M.f[k]; return (f && f.bal != null) ? f.bal : null; }
  function depBalHtml(k) {
    var f = M.f[k];
    if (f.balLoading) return '<span class="ch-dim">Loading balance…</span>';
    if (f.bal != null) return '<b>' + esc(CH.fmt(f.bal, CH.DEC[f.asset], CH.DEC[f.asset])) + '</b> ' + esc(f.asset);
    return '<span class="ch-dim">Balance unavailable on this network</span>';
  }
  function setAria(btn, ready) { if (ready) btn.removeAttribute('aria-disabled'); else btn.setAttribute('aria-disabled', 'true'); }   // keep a11y in sync with .disabled
  function updateDepBal(k) {
    var el = document.getElementById('ch-dep-bal');
    if (el) el.innerHTML = depBalHtml(k);
    var btn = document.querySelector('[data-ch-exec="' + k + '"]');
    if (btn) { var ready = isReady(k, CH.gateway()); btn.disabled = !ready; setAria(btn, ready); }
  }
  function refreshDepositBal(k) {
    var f = M.f[k];
    var w = CH.wallet();
    if (!f || k !== 'deposit' || !w) return;
    var asset = f.asset, net = pickNet(f, asset);
    var key = w + ':' + asset + ':' + net;       // isolated per wallet+asset+chain
    if (f.balFor === key) return;               // already fetched or in-flight for this wallet+asset+chain
    f.balFor = key; f.bal = null; f.balLoading = true;
    updateDepBal(k);
    if (typeof CH.walletBalanceOnChain !== 'function') { f.balLoading = false; updateDepBal(k); return; }
    CH.walletBalanceOnChain(asset, net).then(function (r) {
      if (M.f[k] !== f || f.balFor !== key) return;  // stale response guard
      f.balLoading = false;
      f.bal = (r && r.atomic != null) ? r.atomic : null;
      updateDepBal(k);
    }).catch(function () { if (f.balFor !== key) return; f.balLoading = false; updateDepBal(k); });
  }
  function invalidateDepBal() {   // refetch on wallet/chain change or after an operation
    try { M.f.deposit.balFor = null; } catch (_) {}
    if (M.act === 'deposit') { try { refreshDepositBal('deposit'); } catch (_) {} }
  }
  function floorStr(n, dec) {       // truncated (never rounded up) decimal string
    var s = Number(n).toFixed(dec + 4), i = s.indexOf('.');
    var out = i === -1 ? s : s.slice(0, i + 1 + dec).replace(/\.?0+$/, '');
    return out === '' || out === '-0' ? '0' : out;
  }

  // ── Validation (display only) ─────────────────────────────────────────
  function check(k, g) {
    var f = M.f[k], asset = k === 'charge' ? 'USDC' : f.asset, dec = CH.DEC[asset] || 6;
    if (!CH.wallet()) return ['info', 'Connect your wallet to prepare this operation.'];
    if (k !== 'charge' && !chains(asset).length) return ['warn', 'No supported networks are available for ' + asset + '.'];
    if ((k === 'send' || k === 'crosschain') && f.to !== null && f.to !== '' && !isAddr(f.to)) return ['err', 'Enter a valid EVM address (0x…).'];
    if (k === 'charge' && f.to && !isAddr(f.to)) return ['err', 'Enter a valid beneficiary address (0x…).'];
    if (!f.amount) return ['', ''];
    var a = CH.toAtomic(f.amount, dec);
    if (a == null) return ['err', 'Enter a valid amount (up to ' + dec + ' decimals).'];
    if (a === 0n) return ['err', 'Amount must be greater than zero.'];
    if (k === 'deposit') { var wb = depositBal(k); if (wb != null && a > wb) return ['err', 'Exceeds your wallet balance.']; }
    else if (k !== 'charge') { var av = gwAvail(g, asset); if (av != null && a > av) return ['err', 'Exceeds your available Gateway balance.']; }
    return ['', ''];
  }

  // ── Transaction details (real values only) ────────────────────────────────
  function amountText(k) { var f = M.f[k]; return f.amount ? esc(f.amount) + ' ' + (k === 'charge' ? 'USDC' : esc(f.asset)) : '<span class="ch-dim">0.00</span>'; }
  // Circle Gateway does not expose a fee-estimation endpoint; the burn intent
  // authorizes a conservative maxFee ceiling (USDC/EURC 2.01, cirBTC 0.000021).
  function feeCeil(asset) { return asset === 'cirBTC' ? '≤ 0.000021 ' + asset : '≤ 2.01 ' + asset; }
  function details(k) {
    var f = M.f[k], asset = k === 'charge' ? 'USDC' : f.asset, net = chainName(asset, pickNet(f, asset)), w = CH.wallet();
    var recip = recipientOf(k);
    var rows;
    if (k === 'deposit') rows = [['Estimated fee', NA], ['Estimated time', NA], ['You will deposit', amountText(k)], ['Gateway credit', 'After confirmation and finality']];
    else if (k === 'charge') {
      var feeBps = 200;
      try { var EF = (typeof window !== 'undefined' && window.ElligenteFees) ? window.ElligenteFees : null; feeBps = EF ? (f.type === 'invoice' ? (EF.INVOICE_FEE_BPS || 200) : (EF.PAYLINK_FEE_BPS || 200)) : 200; } catch (_) {}
      var gross = f.amount ? CH.toAtomic(f.amount, 6) : 0n;
      var feeAmt = (gross * BigInt(feeBps)) / 10000n;
      // GATE C: the fee is ADDITIONAL. Beneficiary receives `gross`; customer pays `gross + fee`.
      rows = [
        ['Payment type', f.type === 'invoice' ? 'Invoice' : 'Payment Link'],
        ['Charge amount', amountText(k)],
        ['Settlement network', net ? esc(net) : NA],
        ['Beneficiary', recip ? esc(shortAddr(recip)) : NA],
        ['Platform fee', (feeBps / 100) + '% ≈ ' + esc(CH.fmt(feeAmt, 6, 6)) + ' USDC'],
        ['Customer pays', esc(CH.fmt(gross + feeAmt, 6, 6)) + ' USDC'],
        ['Expiration', f.exp && f.exp !== 'never' ? esc(f.exp) : 'Never'],
        ['Settlement', 'Paid to the beneficiary wallet (not credited to Gateway)']
      ];
    }
    else {
      rows = [['Amount', amountText(k)], [k === 'withdraw' ? 'Destination network' : 'Destination', net ? esc(net) : NA]];
      if (k === 'crosschain') rows.unshift(['Source of funds', 'Unified Gateway balance']);
      if (k === 'withdraw') rows.push(['Wallet', w ? esc(shortAddr(w)) : NA]);
      rows.push(['Estimated fee', feeCeil(asset)], ['Estimated time', 'Typically under 30s'], ['Net amount', amountText(k)], ['Settlement', k === 'withdraw' ? 'Gateway transfer to your own wallet. Not a trustless withdrawal.' : 'Minted on the destination network']);
    }
    return rows.map(function (r) { return '<div class="ch-kv' + (KEYROWS.indexOf(r[0]) !== -1 ? ' ch-kv-key' : '') + '"><span>' + r[0] + '</span><span>' + r[1] + '</span></div>'; }).join('');
  }
  var HINT_IC = { err: 'alert-circle', warn: 'alert-triangle', info: 'info-circle' };
  function hint(k, g) { var h = check(k, g); return h[1] ? '<span class="ch-h-' + h[0] + '"><i class="ti ti-' + (HINT_IC[h[0]] || 'info-circle') + '"></i>' + esc(h[1]) + '</span>' : ''; }

  // ── Native execution readiness (Phase 1.0.1D.2) ─────────────────────────
  // A Gateway transfer (send/cross-chain/withdraw) is ready only when the wallet is
  // connected, the amount is a valid positive value within the available Gateway
  // balance, and (for send/cross-chain) the recipient is a valid EVM address.
  function recipientOf(k) {
    var f = M.f[k], w = CH.wallet();
    if (k === 'withdraw') return w;
    return (f.to === null || String(f.to).trim() === '') ? w : String(f.to).trim();
  }
  function isReady(k, g) {
    if (k !== 'send' && k !== 'crosschain' && k !== 'withdraw' && k !== 'deposit' && k !== 'charge') return false;
    if (!CH.wallet()) return false;
    var f = M.f[k], asset = k === 'charge' ? 'USDC' : f.asset, dec = CH.DEC[asset] || 6;
    if (!f.amount) return false;
    var a = CH.toAtomic(f.amount, dec);
    if (a == null || a === 0n) return false;
    if (k === 'charge') { if (!isAddr(recipientOf(k))) return false; return true; }
    if (k === 'send' || k === 'crosschain') { var r = recipientOf(k); if (!isAddr(r)) return false; }
    if (k === 'deposit') {
      // Deposit spends the connected wallet balance on the selected source network
      // (never the Gateway balance). The balance is queried via RPC independently of
      // the wallet's active chain (GATE B), so a stale activeChainId never blocks it.
      var wb = depositBal(k);
      if (wb == null) return false;
      if (a > wb) return false;
      return true;
    }
    var av = gwAvail(g, asset);
    if (av != null && a > av) return false;
    return true;
  }
  function execState() {
    var d = document.getElementById('ch-exec-state');
    return d ? d : null;
  }
  function showExecState(k, cls, msg) {
    var d = document.getElementById('ch-exec-state');
    if (!d) return;
    d.className = 'ch-exec-state ch-h-' + cls;
    d.innerHTML = msg;
  }

  // Idempotent op id (matches the installHooks recorder so the two merge, never duplicate).
  function gwOpId(res) { return 'gw:' + (res && (res.salt || res.transferId) ? (res.salt || res.transferId) : ('t' + Date.now())); }

  // Execute a native Gateway operation (deposit / send / cross-chain / withdraw)
  // inside the Capital Hub. Deposit reuses the existing Gateway deposit engine (modal);
  // send / cross-chain / withdraw reuse the existing saExecGateway engine.
  UI.qaExec = async function (k) {
    var f = M.f[k]; if (!f) return;
    var g = CH.gateway();
    if (!isReady(k, g)) return;
    if (k === 'deposit') {
      // Native deposit: open the existing Gateway deposit engine pre-filled with the
      // selected asset + source network + amount. No redirect out of Manage Funds.
      trk('deposit', 0, 'active', false);   // the existing deposit window is the review/sign surface
      try { if (typeof UI.launch === 'function') UI.launch('deposit', f.asset, pickNet(f, f.asset), f.amount); } catch (_) {}
      return;
    }
    if (k === 'charge') {
      // Native Charge: reuse the existing Payment Links / Invoices engines (no redirect,
      // no financial movement, no signature). Creating a charge only creates a request.
      var cType = f.type === 'invoice' ? 'invoice' : 'link';
      var cRecipient = recipientOf('charge');
      var cNet = pickNet(f, 'USDC');
      var cChain = chainName('USDC', cNet) || 'Arc Mainnet';
      var CHC = (typeof window !== 'undefined' && window.CapitalHubCharge) ? window.CapitalHubCharge : null;
      if (!CHC || typeof CHC.create !== 'function') { trk('charge', 0, 'error', false); showExecState('charge', 'err', 'Billing engine unavailable.'); return; }
      trk('charge', 0, 'active', true);

      // GATE B: wallet connection ≠ authenticated session. Check the session first; if
      // absent, open the existing auth modal and preserve the filled form (in-memory).
      if (typeof CHC.session === 'function') {
        var sess = await CHC.session();
        if (!sess || !sess.auth) {
          trk('charge', 0, 'warn', false);
          showExecState('charge', 'warn', 'Log in to create payment requests. Your form will be kept.');
          try { if (typeof authOpen === 'function') authOpen(); } catch (_) {}
          return;
        }
      }

      // GATE E: disable the button during creation (no double submit).
      var cBtn = document.querySelector('[data-ch-exec="charge"]');
      if (cBtn) { cBtn.disabled = true; var _cHtml = cBtn.innerHTML; cBtn.innerHTML = '<i class="ti ti-loader-2" style="animation:spin 1s linear infinite"></i> Creating…'; }
      trk('charge', 1, 'active', true);
      showExecState('charge', 'info', 'Creating payment request…');
      try {
        var cr = await CHC.create({ type: cType, amount: f.amount, recipient: cRecipient, label: f.ref || 'Payment', desc: f.desc, token: 'USDC', chain: cChain, expiry: f.exp || 'never', customerName: f.name, num: f.ref || null });
        if (cr && cr.ok) {
          try {
            CH.record({ id: 'chg:' + cr.id, kind: 'charge', type: 'Charge', asset: 'USDC', amount: String(f.amount).trim(),
              dstChainId: cNet, recipient: cRecipient, dstName: cChain, chargeId: cr.id, status: 'Processing', ts: Date.now() });
          } catch (_) {}
          var isInv = cr.type === 'invoice';
          var cHtml = '<div class="ch-kv"><span>Charge ID</span><span class="ch-mono">' + esc(cr.id) + '</span></div>' +
            '<div class="ch-kv"><span>Payment link</span><span class="ch-mono" style="word-break:break-all">' + esc(cr.url) + '</span></div>' +
            '<div class="ch-kv"><span>Status</span><span>' + UI.pill('Awaiting Payment', 'blue') + '</span></div>' +
            '<div class="ch-charge-actions">' +
              '<button type="button" class="ch-act ch-ca" data-ch-charge="copy" data-ch-charge-url="' + esc(cr.url) + '"><i class="ti ti-copy"></i>Copy link</button>' +
              '<button type="button" class="ch-act ch-ca" data-ch-charge="share" data-ch-charge-url="' + esc(cr.url) + '" data-ch-charge-title="' + esc(isInv ? 'Invoice ' + cr.id : 'Payment link ' + cr.id) + '"><i class="ti ti-share"></i>Share</button>' +
              '<button type="button" class="ch-act ch-ca" data-ch-charge="qr" data-ch-charge-url="' + esc(cr.url) + '"><i class="ti ti-qrcode"></i>QR code</button>' +
              (isInv ? '<button type="button" class="ch-act ch-ca" data-ch-charge="pdf" data-ch-charge-id="' + esc(cr.id) + '"><i class="ti ti-file-download"></i>PDF</button>' : '') +
              '<button type="button" class="ch-act ch-ca" data-ch-charge="billing" data-ch-charge-id="' + esc(cr.id) + '" data-ch-charge-type="' + esc(cr.type || 'link') + '"><i class="ti ti-file-invoice"></i>View in Billing</button>' +
              '<button type="button" class="ch-act ch-ca" data-ch-charge="another"><i class="ti ti-plus"></i>Create another</button>' +
            '</div>';
          var detEl = document.getElementById('ch-op-det');
          if (detEl) detEl.innerHTML = cHtml;
          trk('charge', 2, 'active', false);   // request exists; payment is NOT confirmed until verified on-chain
          showExecState('charge', 'info', 'Payment request created. Copy the link to share.');
          try { if (typeof toast === 'function') toast('Payment request created', 'success'); } catch (_) {}
        } else if (cr && cr.error === 'auth_required') {
          trkErr('charge', 'warn');
          showExecState('charge', 'warn', 'Your session expired. Log in and retry — your form is kept.');
          try { if (typeof authOpen === 'function') authOpen(); } catch (_) {}
        } else {
          trkErr('charge', 'error');
          showExecState('charge', 'err', 'Create failed: ' + (cr && cr.error ? cr.error : 'unknown'));
        }
      } catch (e) {
        trkErr('charge', 'error');
        showExecState('charge', 'err', 'Create failed: ' + (e && e.message ? e.message : String(e)));
      } finally {
        trkEnd('charge');
        if (cBtn) { cBtn.disabled = false; cBtn.innerHTML = _cHtml; }
      }
      return;
    }
    var w = CH.wallet(), asset = f.asset;
    var recipient = recipientOf(k);
    var srcChainId = activeId(), destChainId = f.net;

    // GATE F: non-financial RPC preflight — verify the destination chain's RPC and
    // server-side confirmation capability BEFORE the BurnIntent signature.
    trk(k, 0, 'active', true);
    if (typeof CH.rpcReady === 'function') {
      var pf = await CH.rpcReady(destChainId);
      if (pf && pf.ok !== true) {
        trkErr(k, 'error');
        showExecState(k, 'err', 'Destination network is not ready for server-side confirmation (' + (pf.error || 'unavailable') + '). Try another network or retry shortly.');
        return;
      }
    }

    var btn = document.querySelector('[data-ch-exec="' + k + '"]');
    if (btn) { btn.disabled = true; var _c = btn.innerHTML; btn.innerHTML = '<i class="ti ti-loader-2" style="animation:spin 1s linear infinite"></i> Processing…'; }
    trk(k, 1, 'active', true);      // preflight passed -> awaiting wallet signature / submission
    showExecState(k, 'info', 'Signing and submitting the transfer…');
    try {
      var res = (typeof saExecGateway === 'function')
        ? await saExecGateway({ recipient: recipient, amount: f.amount, asset: asset, chainId: srcChainId, destChainId: destChainId })
        : { status: 'error', error: 'gateway_engine_unavailable' };

      if (res && res.status === 'pending' && res.attestation && res.operatorSig) {
        // Second wallet interaction (the mint on the destination chain).
        var opId = gwOpId(res);
        // Persist the recovery material (kind/type/source/dest + attestation/signature)
        // so a failed/interrupted mint can be completed without re-signing/re-submitting.
        var _kindType = { send: 'Send', crosschain: 'Cross-chain', withdraw: 'Withdraw' }[k] || 'Transfer';
        try {
          CH.record({ id: opId, kind: k, type: _kindType, asset: asset, amount: String(f.amount).trim(),
            srcChainId: srcChainId, dstChainId: destChainId, recipient: recipient,
            salt: res.salt || null, transferId: res.transferId || null,
            attestation: res.attestation, operatorSig: res.operatorSig, txHash: null, status: 'Processing', ts: Date.now() });
        } catch (_) {}
        trk(k, 2, 'active', true, { opId: opId });   // attestation received -> mint approval / settlement
        showExecState(k, 'info', 'Submitted to Circle — approve the mint transaction in your wallet…');
        try {
          var mintResult = (typeof CH.finishMint === 'function')
            ? await CH.finishMint(opId, res.attestation, res.operatorSig, destChainId)
            : { status: 'error', error: 'mint_engine_unavailable' };
          if (mintResult && mintResult.status === 'confirmed') {
            trkDone(k);
            showExecState(k, 'info', 'Minted on destination — tx ' + String(mintResult.txHash || '').slice(0, 10) + '…');
          } else if (mintResult && mintResult.status === 'pending') {
            trk(k, 2, 'active', false, { opId: opId });
            showExecState(k, 'info', 'Mint submitted — awaiting on-chain confirmation (tx ' + String(mintResult.txHash || '').slice(0, 10) + '…). Do not resubmit.');
          } else {
            trkErr(k, 'error');
            showExecState(k, 'err', 'Mint failed: ' + (mintResult && mintResult.error ? mintResult.error : 'reverted'));
          }
        } catch (mintErr) {
          trkErr(k, 'error');
          showExecState(k, 'err', 'Mint failed: ' + (mintErr && mintErr.message ? mintErr.message : String(mintErr)));
        }
      } else if (res && res.status === 'pending') {
        trk(k, 2, 'warn', false);
        showExecState(k, 'info', 'Submitted — no attestation returned yet. Do not resubmit; it will be reconciled.');
      } else if (res && res.status === 'ambiguous') {
        trkErr(k, 'warn');
        showExecState(k, 'warn', 'Transfer result is indeterminate (' + (res.error || 'unknown') + '). Do not resubmit — it will be reconciled.');
      } else {
        trkErr(k, 'error');
        showExecState(k, 'err', 'Transfer failed: ' + (res && res.error ? res.error : 'unknown error'));
      }
    } catch (e) {
      trkErr(k, 'error');
      showExecState(k, 'err', 'Transfer failed: ' + (e && e.message ? e.message : 'unknown error'));
    } finally {
      trkEnd(k);
      if (btn) { btn.disabled = false; btn.innerHTML = _c; }
      try { if (typeof ubGatewaySyncRefresh === 'function') ubGatewaySyncRefresh(); } catch (_) {}
    }
  };

  // ── Recovery: complete a pending mint without re-signing/re-submitting ──
  // (Phase 1.0.1D.2.6). Used from the Operations list ("Complete mint") for a
  // transfer that is Processing/Requires Review. The heavy lifting (attestation
  // re-fetch + mint executor + duplicate-mint guard) lives in CapitalHub.recoverMint.
  UI.recoverMint = function (opId) {
    if (typeof CH.recoverMint === 'function') return CH.recoverMint(opId);
    return Promise.resolve();
  };

  // ── Settlement verification (GATE G) ────────────────────────────────────────
  // A Processing transfer with a txHash is settled via the server-verified /confirm —
  // never by re-signing or re-minting. The heavy lifting lives in CapitalHub.verifySettlement.
  UI.verifySettlement = function (opId) {
    if (typeof CH.verifySettlement === 'function') return CH.verifySettlement(opId);
    return Promise.resolve();
  };

  // ── Form ──────────────────────────────────────────────────────────────────
  function sel(id, opts, cur, lead) {
    return '<div class="ch-selw">' + (lead || '') + '<select class="ch-sel' + (lead ? ' ch-sel-lead' : '') + '" id="' + id + '">' + opts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(cur) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></div>';
  }
  function fld(label, html, cls) { return '<div class="ch-fld' + (cls ? ' ' + cls : '') + '"><label class="ch-lbl">' + label + '</label>' + html + '</div>'; }
  function amountField(k, sym, max) {
    return '<div class="ch-amt"><input class="ch-in" id="ch-qf-' + k + '-amount" inputmode="decimal" autocomplete="off" placeholder="0.00" value="' + esc(M.f[k].amount) + '" aria-label="Amount">' +
      '<span class="ch-amt-sym">' + esc(sym) + '</span>' + (max ? '<button type="button" class="ch-max" data-ch-max="' + k + '">MAX</button>' : '') + '</div>';
  }
  function form(k, g) {
    var f = M.f[k], w = CH.wallet(), asset = k === 'charge' ? 'USDC' : f.asset, net = pickNet(f, asset), A = actOf(k);
    var assetSel = sel('ch-qf-' + k + '-asset', CH.ASSETS.map(function (a) { return [a, a]; }), f.asset, tok(f.asset));
    var netOpts = chains(asset).map(function (c) { return [c.id, c.name]; });
    var netSel = function (label) { return fld(label, sel('ch-qf-' + k + '-net', netOpts, net, chainLogo(net))); };
    var out = '<div class="ch-ff">';
    if (k === 'deposit') {
      out += fld('Asset', assetSel) + netSel('Source network') + fld('Amount', amountField(k, asset, true)) +
        fld('Wallet balance', '<div class="ch-balv"><i class="ti ti-wallet ch-bal-ic"></i><span id="ch-dep-bal">' + depBalHtml(k) + '</span></div>');
    } else {
      var av = gwAvail(g, asset), avHtml = av != null ? '<b>' + esc(CH.fmt(av, CH.DEC[asset], CH.DEC[asset])) + '</b> ' + esc(asset) : (g.state === 'loading' ? UI.skel(90) : '<span class="ch-dim">Not available</span>');
      if (k === 'charge') {
        out += fld('Payment type', sel('ch-qf-charge-type', [['link', 'Payment Link'], ['invoice', 'Invoice']], f.type, '')) +
          fld('Amount', amountField(k, 'USDC', false));
        out += netSel('Settlement network') +
          fld('Beneficiary', '<input class="ch-in ch-in-b" id="ch-qf-charge-to" autocomplete="off" spellcheck="false" placeholder="0x…" value="' + esc(f.to === null ? (w || '') : f.to) + '" aria-label="Beneficiary address">', 'full');
        out += fld('Customer name', '<input class="ch-in" id="ch-qf-charge-name" maxlength="120" autocomplete="off" placeholder="Optional" value="' + esc(f.name) + '" aria-label="Customer name">') +
          fld('Customer email', '<input class="ch-in" id="ch-qf-charge-email" type="email" maxlength="120" autocomplete="off" placeholder="Optional" value="' + esc(f.email) + '" aria-label="Customer email">');
        out += fld('Description', '<input class="ch-in ch-in-b" id="ch-qf-charge-desc" maxlength="120" autocomplete="off" placeholder="Optional reference" value="' + esc(f.desc) + '" aria-label="Description">') +
          fld('Reference ID', '<input class="ch-in" id="ch-qf-charge-ref" maxlength="64" autocomplete="off" placeholder="Optional" value="' + esc(f.ref) + '" aria-label="Reference ID">');
        out += fld('Expiration', sel('ch-qf-charge-exp', [['never', 'Never'], ['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']], f.exp || 'never', ''));
      } else {
        // Layout (Phase 1.0.1D.2.4): row 1 Asset | Gateway available; row 2
        // Destination network | Amount; row 3 Recipient address full-width.
        out += fld('Asset', assetSel) + fld('Gateway available', '<div class="ch-balv"><i class="ti ti-stack-2 ch-bal-ic"></i><span>' + avHtml + '</span></div>');
        out += netSel(k === 'withdraw' ? 'Destination network' : 'Destination network') + fld('Amount', amountField(k, asset, true));
        if (k === 'withdraw') out += fld('Connected wallet', '<div class="ch-balv ch-mono" title="' + esc(w || '') + '">' + (w ? esc(shortAddr(w)) : '<span class="ch-dim">Not connected</span>') + '</div>', 'full');
        else out += fld('Recipient address', '<input class="ch-in ch-in-b" id="ch-qf-' + k + '-to" autocomplete="off" spellcheck="false" placeholder="0x…" value="' + esc(f.to === null ? (w || '') : f.to) + '" aria-label="Recipient address">', 'full');
      }
    }
    var native = (k === 'deposit' || k === 'send' || k === 'crosschain' || k === 'withdraw' || k === 'charge');
    var ready = native && isReady(k, g);
    out += '</div><div class="ch-hint" id="ch-qf-hint" aria-live="polite">' + hint(k, g) + '</div>';
    if (native) {
      out += '<button type="button" class="ch-act ch-act-primary ch-wide" data-ch-exec="' + k + '"' + (ready ? '' : ' disabled aria-disabled="true"') + '><i class="ti ti-' + A.ic + '"></i>' + A.btn + '</button>' +
        '<div class="ch-exec-state" id="ch-exec-state" aria-live="polite"></div>';
    } else {
      out += '<button type="button" class="ch-act ch-act-primary ch-wide" disabled aria-disabled="true"><i class="ti ti-' + A.ic + '"></i>' + A.btn + '</button>' +
        '<div class="ch-pending"><i class="ti ti-info-circle"></i><span>' + (k === 'charge' ? 'Payment links are created in Billing today.' : 'The existing flow still works:') + '</span>' +
        (A.ex ? '<button type="button" class="ch-link" data-ch-qa-open="' + k + '">' + A.ex + '</button>' : '') + '</div>';
    }
    return out;
  }
  // -- Execution steps: live, evidence-driven ---------------------------------
  // M.run is set ONLY by the real events of the existing executors (see qaExec below) and by the
  // Capital Hub journal (CH.on). Nothing here advances on a timer. No run = every step neutral.
  function stepState(k, i) {
    var r = M.run;
    if (!r || r.k !== k) return 'idle';
    if (r.done) return 'done';
    if (i < r.idx) return 'done';
    if (i === r.idx) return r.tone;
    return 'idle';
  }
  var STEP_IC = { done: 'check', error: 'x', warn: 'alert-triangle' };
  function stepsHtml(k) {
    return STEPS[k].map(function (s, i) {
      var st = stepState(k, i), ic = STEP_IC[st];
      var lab = { done: 'completed', active: 'in progress', error: 'failed', warn: 'needs attention' }[st] || '';
      return '<li class="ch-step" data-st="' + st + '"' + (st === 'active' ? ' aria-current="step"' : '') + '><span class="ch-step-n">' +
        (ic ? '<i class="ti ti-' + ic + '"></i>' : (i + 1)) + '</span><div><div class="ch-step-t">' + s[0] + (lab ? '<span class="ch-sr"> (' + lab + ')</span>' : '') + '</div><div class="ch-step-d">' + s[1] + '</div></div></li>';
    }).join('');
  }
  function steps(k) {
    var busy = M.run && M.run.k === k && M.run.busy;
    return '<ol class="ch-steps' + (busy ? ' is-busy' : '') + '" id="ch-steps">' + stepsHtml(k) + '</ol>' +
      '<div class="ch-card-f">Each step reflects the real on-chain state \u2014 nothing is reported completed without verifiable confirmation.</div>';
  }
  function repaintSteps() {
    var el = document.getElementById('ch-steps'); if (!el) return;
    el.innerHTML = stepsHtml(M.act);
    el.classList.toggle('is-busy', !!(M.run && M.run.k === M.act && M.run.busy));
  }
  function trk(k, idx, tone, busy, extra) {   // only called from real executor events
    var r = (M.run && M.run.k === k && !M.run.final) ? M.run : (M.run = { k: k, t0: Date.now() });
    r.idx = idx; r.tone = tone || 'active'; r.busy = !!busy; r.done = false;
    if (extra) for (var x in extra) r[x] = extra[x];
    repaintSteps();
  }
  function trkDone(k) { if (!M.run || M.run.k !== k) return; M.run.done = true; M.run.busy = false; M.run.final = true; repaintSteps(); }
  function trkEnd(k) { if (M.run && M.run.k === k) { M.run.busy = false; repaintSteps(); } }
  function trkErr(k, tone) { if (M.run && M.run.k === k) { M.run.tone = tone || 'error'; M.run.busy = false; repaintSteps(); } }
  function trkReset() { if (M.run && !M.run.busy) { M.run = null; repaintSteps(); } }
  // Journal evidence (deposit credit, mint settlement) - the same events the Transactions tab uses.
  function onJournal() {
    var r = M.run; if (!r || r.final) return;
    try {
      var ops = (typeof CH.ops === 'function') ? CH.ops() : [], op = null;
      if (r.opId) op = ops.filter(function (o) { return o.id === r.opId; })[0];
      else if (r.k === 'deposit') op = ops.filter(function (o) { return o.kind === 'deposit' && o.ts >= r.t0; })[0];
      if (!op) return;
      if (op.status === 'Confirmed') { trkDone(r.k); return; }
      if (op.status === 'Failed') { r.idx = Math.max(r.idx, 2); trkErr(r.k, 'error'); return; }
      if (op.status === 'Requires Review') { r.idx = Math.max(r.idx, 2); trkErr(r.k, 'warn'); return; }
      if (r.k === 'deposit' && r.idx < 2) { r.idx = 2; r.tone = 'active'; r.busy = false; repaintSteps(); }
    } catch (_) {}
  }
  try { if (typeof CH.on === 'function') CH.on(onJournal); } catch (_) {}

  UI.tabs.manage = function (g) {
    var k = M.act, A = actOf(k), anim = M.anim; M.anim = false;
    if (k === 'deposit') queueMicrotask(function () { refreshDepositBal('deposit'); });
    return UI.stateBanner(g) +
      '<div class="ch-qa-head"><i class="ti ti-bolt"></i><b>Quick Actions</b><span>Manage your capital with Circle Gateway</span></div>' +
      '<div class="ch-qa-grid" role="tablist" aria-label="Quick actions">' + ACTS.map(function (a) {
        return '<button type="button" role="tab" class="ch-qa' + (a.k === k ? ' on' : '') + '" aria-selected="' + (a.k === k) + '" data-ch-qa="' + a.k + '"><span class="ch-qa-ic"><i class="ti ti-' + a.ic + '"></i></span><span class="ch-qa-t"><b>' + a.t + '</b><small>' + a.s + '</small></span></button>';
      }).join('') + '</div>' +
      '<section class="ch-op' + (anim ? ' ch-op-in' : '') + '" role="tabpanel" aria-label="' + A.t + '">' +
        '<div class="ch-op-head"><span class="ch-op-ic"><i class="ti ti-' + A.ic + '"></i></span><div class="ch-op-hd"><div class="ch-panel-t">' + A.t + '</div><div class="ch-panel-s">' + A.d + '</div></div>' +
          '<span class="ch-op-chip"><i class="ti ti-' + (k === 'charge' ? 'receipt-2' : 'shield-check') + '"></i>' + (k === 'charge' ? 'No funds move' : 'Signed by your wallet') + '</span></div>' +
        '<div class="ch-op-grid"><div class="ch-op-main"><div class="ch-op-form">' + form(k, g) + '</div>' +
        '<div class="ch-op-det"><div class="ch-op-dt"><i class="ti ti-stack-2"></i>Transaction details</div><div id="ch-op-det">' + details(k) + '</div></div></div>' +
        '<div class="ch-op-steps"><div class="ch-op-dt"><i class="ti ti-list-details"></i>Execution steps</div>' + steps(k) + '</div></div>' +
      '</section>' +
      '<div class="ch-secure"><i class="ti ti-shield-check"></i><span>Secure execution · Every operation is signed by your wallet · Powered by <b>Circle Gateway</b></span></div>';
  };

  // ── Interaction (state + light repaint only) ──────────────────────────────
  function sync() {
    var g = CH.gateway(), d = document.getElementById('ch-op-det'), h = document.getElementById('ch-qf-hint');
    if (d) d.innerHTML = details(M.act);
    if (h) h.innerHTML = hint(M.act, g);
    // Reactive: update the native button's disabled state as the user types or
    // changes values (send/cross-chain/withdraw only).
    var btn = document.querySelector('[data-ch-exec="' + M.act + '"]');
    if (btn) { var ready = isReady(M.act, g); if (btn.disabled === ready) btn.disabled = !ready; setAria(btn, ready); }
  }
  UI.qaSelect = function (k) { if (!M.f[k] || M.act === k) return; M.act = k; M.anim = true; UI.render(); };
  // Internal navigation (Phase 1.0.1D.4.1.2): switch to Manage Funds and select the
  // operation — no signing, no transaction, no redirect outside the Capital Hub.
  UI.openManage = function (k) {
    if (k && M.f[k]) { M.act = k; M.anim = true; }
    try { UI.setTab('manage'); } catch (_) {}
    UI.render();
    try { if (typeof UI.syncTabUrl === 'function') UI.syncTabUrl(); } catch (_) {}
  };
  UI.qaInput = function (id, v) {
    var m = /^ch-qf-([a-z]+)-([a-z]+)$/.exec(id); if (!m || !M.f[m[1]]) return;
    var f = M.f[m[1]], key = m[2];
    trkReset();
    if (key === 'amount') f.amount = String(v).trim();
    else if (key === 'to') f.to = String(v).trim();
    else if (key === 'desc') f.desc = String(v).slice(0, 120);
    else if (key === 'name') f.name = String(v).slice(0, 120);
    else if (key === 'email') f.email = String(v).slice(0, 120);
    else if (key === 'ref') f.ref = String(v).slice(0, 64);
    sync();
  };
  UI.qaChange = function (id, v) {
    var m = /^ch-qf-([a-z]+)-([a-z]+)$/.exec(id); if (!m || !M.f[m[1]]) return;
    var f = M.f[m[1]];
    // Text fields are already handled live by qaInput; re-rendering on blur would replace the button
    // between mousedown and mouseup and swallow the click on "Review ...".
    if (['asset', 'net', 'type', 'exp'].indexOf(m[2]) === -1) return;
    trkReset();
    if (m[2] === 'asset' && CH.ASSETS.indexOf(v) !== -1) { f.asset = v; f.amount = ''; f.net = 0; }
    else if (m[2] === 'net') f.net = Number(v);
    else if (m[2] === 'type') f.type = (v === 'invoice') ? 'invoice' : 'link';
    else if (m[2] === 'exp') f.exp = String(v);
    UI.render();
  };
  UI.qaMax = function (k) {
    var g = CH.gateway(), f = M.f[k]; if (!f) return;
    var asset = f.asset, dec = CH.DEC[asset];
    trkReset();
    if (k === 'deposit') { var wb = depositBal(k); if (wb == null) return; f.amount = CH.fmt(wb, dec, dec).replace(/,/g, ''); }
    else { var av = gwAvail(g, asset); if (av == null) return; f.amount = CH.fmt(av, dec, dec).replace(/,/g, ''); }
    var i = document.getElementById('ch-qf-' + k + '-amount'); if (i) i.value = f.amount;
    sync();
  };
  UI.qaOpen = function (k) {      // existing flows only (same launchers as the Overview)
    var f = M.f[k]; if (!f) return;
    UI.launch(k === 'deposit' ? 'deposit' : k === 'withdraw' ? 'withdraw' : k === 'charge' ? 'charge' : 'transfer', f.asset);
  };

  // ── Deposit balance reactivity (GATE A/E) ───────────────────────────────────
  // Refetch the deposit wallet balance on wallet/chain change and after any Gateway
  // operation (so a cross-chain/withdraw that spends funds invalidates the cache).
  try { if (typeof CH.on === 'function') CH.on(invalidateDepBal); } catch (_) {}
  try {
    if (typeof window !== 'undefined' && window.ethereum && window.ethereum.on) {
      window.ethereum.on('accountsChanged', invalidateDepBal);
      window.ethereum.on('chainChanged', invalidateDepBal);
    }
  } catch (_) {}
  try { document.addEventListener('WALLET_CONNECTED', invalidateDepBal); } catch (_) {}

  // ── Post-creation actions (GATE G) ─────────────────────────────────────────
  // The module only RENDERS the action buttons and DISPATCHES the clicks. The
  // actual implementations (copy/share/QR/PDF/view-in-billing) live in
  // window.CapitalHubChargeActions (index.html), which owns navigation, timers
  // and the QR surface — keeping this module free of navigation, timers and
  // network calls (those live in index.html).
  // "Create another" resets only the form; it never mutates the created charge.
  function chargeAnother() {
    try {
      var cf = M.f.charge;
      cf.amount = ''; cf.desc = ''; cf.ref = ''; cf.name = ''; cf.email = '';
      M.anim = true;
      UI.render();
    } catch (_) {}
  }
  function bindChargeActions() {
    var sec = document.getElementById('trs-capital-hub');
    if (!sec || sec.__chChargeBound) return;
    sec.__chChargeBound = true;
    sec.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-ch-charge]') : null;
      if (!t || t.disabled) return;
      var act = t.getAttribute('data-ch-charge');
      if (act === 'another') { chargeAnother(); return; }
      var CA = (typeof window !== 'undefined' && window.CapitalHubChargeActions) || null;
      if (!CA || typeof CA[act] !== 'function') return;
      CA[act]({
        url: t.getAttribute('data-ch-charge-url'),
        id: t.getAttribute('data-ch-charge-id'),
        type: t.getAttribute('data-ch-charge-type'),
        title: t.getAttribute('data-ch-charge-title'),
      });
    });
  }
  try { bindChargeActions(); } catch (_) {}
})();
