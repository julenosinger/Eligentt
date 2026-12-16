/**
 * LiFiAdapter — frontend bridge to the LI.FI routing API (server-side proxy).
 * ═══════════════════════════════════════════════════════════════════════
 * Calls the server-side proxy (/api/lifi/quote) which guards the optional
 * LIFI_API_KEY. LI.FI returns a signed-agnostic Step with a `transactionRequest`
 * (to / data / value / chainId / gas) that the wallet signs directly.
 *
 * This adapter is an INDEPENDENT routing provider (LI.FI aggregates bridges +
 * DEXes). It NEVER executes on its own and NEVER self-declares executability —
 * the SwapAggregator / Send Assets flow finalizes executability from full route
 * validity (calldata / target / chain / token / amount / recipient).
 *
 * getQuote() returns a normalized shape compatible with TowerAdapter / LocalAdapter:
 *   { source:'lifi', ok, tokenIn, tokenOut, fromChainId, toChainId, amountInRaw,
 *     expectedOutRaw, minOutRaw, priceImpactBps, feeBps, route, calldata, to,
 *     spender, value, expiresAt, executionType:'lifi', executable:false,
 *     toAddress, lifiRouteId, transactionId }
 *
 * LI.FI calldata is UNTRUSTED external data: validateRoute() must pass before
 * any signature. Do not sign arbitrary calldata returned by LI.FI.
 *
 * Attached to window.LiFiAdapter
 */
(function () {
  'use strict';

  if (typeof window !== 'undefined' && window.LiFiAdapter) return;

  var API = '/api/lifi/quote';
  var ROUTES_API = '/api/lifi/routes';
  var STEP_TX_API = '/api/lifi/step-transaction';
  var STATUS_API = '/api/lifi/status';
  var TOKENS_API = '/api/lifi/tokens';
  var QUOTE_TTL_MS = 60000; // conservative freshness window (ms)

  // In-memory token cache: { chainId: { tokens: TokenObject[], fetchedAt: ms } }
  var _tokCache = {};

  // Share only identical in-flight reads inside the current browser identity.
  // No successful quote, calldata, session or authorization is persisted.
  const pending=new Map(), retryAt=new Map();
  let epoch=0, previousSession, previousScope;
  function context() {
    const session=window.AuthManager?.getSessionToken?.();
    const scope=window.AgentFinance?.scope?.();
    if(session!==previousSession || scope!==previousScope) {
      epoch++; previousSession=session; previousScope=scope;
      for(const entry of pending.values())entry.controller?.abort();
      pending.clear();
    }
    return epoch;
  }
  function limited(path){
    const left=Math.ceil(((retryAt.get(path)||0)-Date.now())/1000);
    return left>0 ? {ok:false,code:'RATE_LIMIT',error:'Provider cooldown',retryAfter:left} : null;
  }
  async function _postJson(path, body, opts={}) {
    const revision=context();
    const cancelled={ok:false,code:'ABORTED',error:'Obsolete request'};
    if(opts.signal?.aborted)return cancelled;
    const pause=limited(path);
    if(pause)return pause;
    const payload=JSON.stringify(body||{});
    const key=JSON.stringify([revision,path,payload,opts.context||null]);
    let job=pending.get(key);
    if(!job){
      const controller=typeof AbortController==='function'?new AbortController():null;
      job={controller,users:0};
      pending.set(key,job);
      job.promise=(async()=>{
        let timer;
        try {
          if(controller && typeof setTimeout==='function')timer=setTimeout(()=>controller.abort(),10000);
          const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
            credentials:'same-origin',body:payload,...(controller?{signal:controller.signal}:{})});
          const result=await response.json().catch(()=>null);
          if(controller?.signal.aborted||context()!==revision)return cancelled;
          if(response.status===429||result?.code==='RATE_LIMIT'){
            const retry=Number(result?.retryAfter??response.headers?.get?.('Retry-After')??NaN);
            const wait=Number.isSafeInteger(retry)&&retry>=0?retry:2;
            retryAt.set(path,Math.max(retryAt.get(path)||0,Date.now()+wait*1000));
            return {ok:false,code:'RATE_LIMIT',error:'LI.FI request limit reached',retryAfter:wait};
          }
          if(!result||typeof result!=='object'||(response.ok===false&&result.ok))
            return {ok:false,error:'Invalid response',code:'BAD_RESPONSE'};
          return result;
        } catch {
          return {ok:false,error:'Provider read failed',code:controller?.signal.aborted?'TIMEOUT':'UPSTREAM_UNAVAILABLE'};
        } finally {
          if(timer!=null)clearTimeout(timer);
          if(pending.get(key)===job)pending.delete(key);
        }
      })();
    }
    job.users++;
    let cancel;
    try {
      const value=opts.signal?await Promise.race([job.promise,new Promise(resolve=>{
        cancel=()=>resolve(cancelled);
        opts.signal.addEventListener('abort',cancel,{once:true});
      })]):await job.promise;
      if(context()!==revision||opts.signal?.aborted)return cancelled;
      return JSON.parse(JSON.stringify(value));
    } finally {
      if(cancel)opts.signal.removeEventListener('abort',cancel);
      if(--job.users===0 && pending.get(key)===job){
        pending.delete(key);
        job.controller?.abort();
      }
    }
  }

  /**
   * Resolve a token address for a given chain.
   * Accepts:
   *   - A token object { address, chainId, symbol, decimals, ... }
   *   - A plain address string (0x...)
   *   - A symbol string — looked up in TOKEN_REGISTRY then CHAIN_REGISTRY
   */
  function _resolveTokenAddr(chainId, tokenOrSymbol) {
    if (!tokenOrSymbol) return null;
    // Token object with explicit address
    if (typeof tokenOrSymbol === 'object' && tokenOrSymbol.address) {
      return tokenOrSymbol.address;
    }
    // Plain address (0x...)
    if (typeof tokenOrSymbol === 'string' && /^0x[0-9a-fA-F]{40}$/.test(tokenOrSymbol)) {
      return tokenOrSymbol;
    }
    // Symbol string — try CHAIN_REGISTRY first, then TOKEN_REGISTRY fallback
    var sym = typeof tokenOrSymbol === 'string' ? tokenOrSymbol : (tokenOrSymbol && tokenOrSymbol.symbol);
    if (!sym) return null;
    try {
      if (typeof getTokenAddressForChain === 'function') {
        var a = getTokenAddressForChain(chainId, sym);
        if (a) return a;
      }
    } catch (_) {}
    // Fallback: TOKEN_REGISTRY (global, may not be chain-aware but covers Arc defaults)
    try {
      if (typeof TOKEN_REGISTRY !== 'undefined' && TOKEN_REGISTRY[sym] && TOKEN_REGISTRY[sym].address) {
        return TOKEN_REGISTRY[sym].address;
      }
    } catch (_) {}
    return null;
  }

  /**
   * Resolve decimals for a token (object or symbol).
   */
  function _resolveDecimals(chainId, tokenOrSymbol, fallback) {
    if (typeof tokenOrSymbol === 'object' && tokenOrSymbol != null && tokenOrSymbol.decimals != null) {
      return Number(tokenOrSymbol.decimals);
    }
    var sym = typeof tokenOrSymbol === 'string' ? tokenOrSymbol : (tokenOrSymbol && tokenOrSymbol.symbol);
    if (sym) {
      try {
        if (typeof TOKEN_REGISTRY !== 'undefined' && TOKEN_REGISTRY[sym] && TOKEN_REGISTRY[sym].decimals != null) {
          return Number(TOKEN_REGISTRY[sym].decimals);
        }
      } catch (_) {}
    }
    return fallback != null ? fallback : 18;
  }

  function _toStr(v) {
    if (v == null) return null;
    return (typeof v === 'bigint') ? v.toString() : String(v);
  }

  /** Availability check (no secret exposed). */
  async function isAvailable() {
    try {
      var r = await fetch(API, { method: 'GET', credentials: 'same-origin' });
      var d = await r.json().catch(function () { return null; });
      return !!(d && d.ok);
    } catch (_) {
      return false;
    }
  }

  /**
   * Fetch + normalize a LI.FI quote. Never throws — failures return { ok:false }.
   * @param {object} opts {
   *   tokenIn: symbol, tokenOut: symbol, amountInRaw: bigint,
   *   fromChainId: number, toChainId: number, slippageBps: number,
   *   fromAddress?: string, toAddress?: string
   * }
   */
  async function getQuote(opts) {
    opts = opts || {};
    var amountInRaw = opts.amountInRaw;
    var fromChainId = Number(opts.fromChainId);
    var toChainId = Number(opts.toChainId);
    var slippageBps = opts.slippageBps != null ? Number(opts.slippageBps) : 50;

    if (!Number.isFinite(fromChainId) || !Number.isFinite(toChainId)) {
      return { source: 'lifi', ok: false, error: 'INVALID_CHAIN_IDS' };
    }
    var fromToken = _resolveTokenAddr(fromChainId, opts.tokenIn);
    var toToken = _resolveTokenAddr(toChainId, opts.tokenOut);
    if (!fromToken || !toToken) {
      return { source: 'lifi', ok: false, error: 'TOKEN_NOT_REGISTERED', detail: 'fromToken=' + fromToken + ' toToken=' + toToken };
    }
    var fromDecimals = _resolveDecimals(fromChainId, opts.tokenIn, 18);
    var toDecimals   = _resolveDecimals(toChainId,   opts.tokenOut, 18);
    var amountStr = _toStr(amountInRaw);
    if (amountStr == null || !/^[0-9]+$/.test(amountStr)) {
      return { source: 'lifi', ok: false, error: 'INVALID_AMOUNT' };
    }
    var fromAddress = opts.fromAddress ||
      ((typeof walletAddress !== 'undefined' && walletAddress) ? walletAddress : null);
    if (!fromAddress) {
      return { source: 'lifi', ok: false, error: 'NO_FROM_ADDRESS' };
    }

    // Only an implicit bps value enables provider-selected slippage.
    var slippageParam = opts.slippageBps != null ? slippageBps / 10000 : 'auto';

    var started=Date.now(),res;
    if(!Number.isInteger(slippageBps)||slippageBps<0||slippageBps>10000)return {ok:false,source:'lifi',code:'INVALID_SLIPPAGE'};
    try {
      res = await _postJson(API, {
        fromChain: fromChainId,
        toChain: toChainId,
        fromToken: fromToken,
        toToken: toToken,
        ...(opts.exactOutput?{toAmount:amountStr}:{fromAmount: amountStr}),
        fromAddress: fromAddress,
        toAddress: opts.toAddress || null,
        slippage: slippageParam,
        integrator: 'elligentt',
        // Quote Simulation: ask LI.FI to pre-simulate and filter routes that
        // would revert, so only executable quotes reach the user.
        simulate: true,
        ...(opts.review===true?{review:true}:{}),
      },opts);
    } catch (e) {
      return { source: 'lifi', ok: false, error: (e && e.message) || String(e) };
    }

    if (!res || res.ok !== true || !res.data) {
      return { source: 'lifi', ok: false, error: (res && res.error) || 'LIFI_QUOTE_UNAVAILABLE', code: (res && res.code) || null, retryAfter:res?.retryAfter };
    }

    var step = res.data;
    if(opts.exactOutput){
      if(!/^[1-9]\d{0,77}$/.test(step.action?.fromAmount)||!/^[1-9]\d{0,77}$/.test(step.estimate?.toAmountMin)
        ||BigInt(step.estimate.toAmountMin)<BigInt(amountStr))return {ok:false,source:'lifi',code:'OUTPUT_NOT_GUARANTEED'};
      amountInRaw=BigInt(step.action.fromAmount);
    }
    if (!step || !step.transactionRequest || !step.estimate) {
      return { source: 'lifi', ok: false, error: 'MALFORMED_LIFI_STEP' };
    }

    var tr = step.transactionRequest;
    var est = step.estimate;
    var expectedOutRaw;
    try { expectedOutRaw = BigInt(String(est.toAmount)); } catch (_) {
      return { source: 'lifi', ok: false, error: 'INVALID_LIFI_OUTPUT' };
    }
    if (expectedOutRaw <= 0n) {
      return { source: 'lifi', ok: false, error: 'NON_POSITIVE_OUTPUT' };
    }

    // minOut comes from LI.FI's on-chain-enforced toAmountMin (authoritative for
    // LI.FI calldata). Fall back to local slippage math only if absent.
    var minOutRaw = null;
    if (est.toAmountMin != null) {
      try { minOutRaw = BigInt(String(est.toAmountMin)); } catch (_) { minOutRaw = null; }
    }
    if (minOutRaw == null || minOutRaw <= 0n) {
      minOutRaw = (typeof SwapMath !== 'undefined' && SwapMath.calcMinOut)
        ? SwapMath.calcMinOut(expectedOutRaw, slippageBps)
        : expectedOutRaw;
    }

    var feeBps = null;
    if (Array.isArray(est.feeCosts) && est.feeCosts.length) {
      let sum=0n,complete=true;
      for(const line of est.feeCosts){
        const m=/^(\d{1,4})(?:\.(\d{1,18}))?$/.exec(String(line?.percentage));
        if(!m){complete=false;break;}
        sum+=BigInt(m[1]+(m[2]||'').padEnd(18,'0'));
      }
      // Display only. The invoiced quantities come from each token's raw amount.
      if(complete && sum<=10n**18n)feeBps=Number((sum+5n*10n**13n)/10n**14n);
    }

    return {
      source: 'lifi',
      ok: true,
      tokenIn: opts.tokenIn || null,
      tokenOut: opts.tokenOut || null,
      tokenInAddr: fromToken,
      tokenOutAddr: toToken,
      fromDecimals: fromDecimals,
      toDecimals: toDecimals,
      fromChainId: fromChainId,
      toChainId: toChainId,
      amountInRaw: (typeof amountInRaw === 'bigint') ? amountInRaw : null,
      expectedOutRaw: expectedOutRaw,
      minOutRaw: minOutRaw,
      priceImpactBps: null,
      feeBps: feeBps,
      route: step,
      ...(opts.review===true?{review:res.review||null}:{}),
      calldata: (tr && tr.data) || null,
      to: (tr && tr.to) || null,
      spender: (est.approvalAddress) || null,
      value: tr && tr.value != null ? String(tr.value) : '0',
      approval: null,
      expiresAt: Math.min(started+QUOTE_TTL_MS,res.review?.expires??Infinity),
      executionType: 'lifi',
      executable: false, // finalized by the aggregator / send flow
      toAddress: opts.toAddress || fromAddress,
      lifiRouteId: step.id || null,
      transactionId: step.transactionId || null,
      tool: (step.toolDetails && step.toolDetails.key) || step.tool || null,
    };
  }

  /**
   * Validate a LI.FI Step against the requested operation. Rejects any mismatch
   * in chain / token / amount / recipient, and rejects missing/invalid tx data.
   * @param {object} step normalized LI.FI step (route)
   * @param {object} ctx { fromChainId, toChainId, fromToken, toToken, amountRaw, recipient }
   * @returns {{ok:boolean, reason?:string}}
   */
  function validateRoute(step, ctx) {
    ctx = ctx || {};
    if (!step || typeof step !== 'object') return { ok: false, reason: 'no_route' };
    var action = step.action || null;
    if (!action) return { ok: false, reason: 'no_action' };
    if (Number(action.fromChainId) !== Number(ctx.fromChainId)) return { ok: false, reason: 'from_chain_mismatch' };
    if (Number(action.toChainId) !== Number(ctx.toChainId)) return { ok: false, reason: 'to_chain_mismatch' };
    if (ctx.fromToken && action.fromToken && String(action.fromToken.address).toLowerCase() !== String(ctx.fromToken).toLowerCase()) {
      return { ok: false, reason: 'from_token_mismatch' };
    }
    if (ctx.toToken && action.toToken && String(action.toToken.address).toLowerCase() !== String(ctx.toToken).toLowerCase()) {
      return { ok: false, reason: 'to_token_mismatch' };
    }
    if (ctx.amountRaw != null && String(action.fromAmount) !== String(ctx.amountRaw)) {
      return { ok: false, reason: 'amount_mismatch' };
    }
    var tr = step.transactionRequest;
    if (!tr || !/^0x[0-9a-fA-F]{40}$/.test(tr.to || '') || tr.to === '0x0000000000000000000000000000000000000000') {
      return { ok: false, reason: 'invalid_target' };
    }
    if (!tr.data || !/^0x[0-9a-fA-F]+$/.test(tr.data)) {
      return { ok: false, reason: 'invalid_calldata' };
    }
    // transactionRequest.chainId must match the requested SOURCE chain (fail closed).
    if (ctx.fromChainId != null && tr.chainId != null && Number(tr.chainId) !== Number(ctx.fromChainId)) {
      return { ok: false, reason: 'transaction_chain_mismatch' };
    }
    // If LI.FI returns a `from`, it must be the connected wallet (never a third party).
    if (ctx.sender && tr.from && String(tr.from).toLowerCase() !== String(ctx.sender).toLowerCase()) {
      return { ok: false, reason: 'sender_mismatch' };
    }
    // Native value must be a valid non-negative integer; for ERC-20 bridges it must
    // match the expected value (0 unless the route explicitly requires otherwise).
    if (tr.value != null && String(tr.value) !== '') {
      var v = String(tr.value);
      if (!/^[0-9]+$/.test(v) && !/^0x[0-9a-fA-F]+$/.test(v)) return { ok: false, reason: 'invalid_value' };
      try { if (BigInt(v) < 0n) return { ok: false, reason: 'invalid_value' }; } catch (_) { return { ok: false, reason: 'invalid_value' }; }
      if (ctx.value != null && String(ctx.value) !== v) return { ok: false, reason: 'value_mismatch' };
    }
    if (ctx.recipient && action.toAddress && String(action.toAddress).toLowerCase() !== String(ctx.recipient).toLowerCase()) {
      return { ok: false, reason: 'recipient_mismatch' };
    }
    return { ok: true };
  }

  /** Poll the cross-chain status of a broadcast LI.FI transaction. */
  async function getStatus(txHash, opts) {
    opts = opts || {};
    try {
      return await _postJson(STATUS_API, {
        txHash: txHash,
        bridge: opts.bridge || null,
        fromChain: opts.fromChainId || null,
        toChain: opts.toChainId || null,
      });
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  /**
   * Fetch ALL available routes for a transfer via /advanced/routes.
   * Returns a normalized array of route objects, each containing:
   *   { ok, routeId, steps, toAmount, toAmountMin, gasCostUSD, feeCostUSD,
   *     executionDuration, toolDetails, _rawRoute }
   * Never throws — failures return { ok:false, routes:[] }.
   */
  async function getRoutes(opts) {
    opts = opts || {};
    var amountInRaw = opts.amountInRaw;
    var fromChainId = Number(opts.fromChainId);
    var toChainId   = Number(opts.toChainId);
    var slippageBps = opts.slippageBps != null ? Number(opts.slippageBps) : 50;

    if (!Number.isFinite(fromChainId) || !Number.isFinite(toChainId)) {
      return { ok: false, error: 'INVALID_CHAIN_IDS', routes: [] };
    }
    var fromToken = _resolveTokenAddr(fromChainId, opts.tokenIn);
    var toToken   = _resolveTokenAddr(toChainId,   opts.tokenOut);
    if (!fromToken || !toToken) {
      return { ok: false, error: 'TOKEN_NOT_REGISTERED', detail: 'fromToken=' + fromToken + ' toToken=' + toToken, routes: [] };
    }
    var amountStr = _toStr(amountInRaw);
    if (amountStr == null || !/^[0-9]+$/.test(amountStr)) {
      return { ok: false, error: 'INVALID_AMOUNT', routes: [] };
    }
    var fromAddress = opts.fromAddress ||
      ((typeof walletAddress !== 'undefined' && walletAddress) ? walletAddress : null);
    if (!fromAddress) {
      return { ok: false, error: 'NO_FROM_ADDRESS', routes: [] };
    }

    // Smart Slippage: same logic as getQuote — 'auto' unless caller sets explicit bps.
    var slippageParam = opts.slippageBps != null ? slippageBps / 10000 : 'auto';

    var started=Date.now(), res;
    if(!Number.isInteger(slippageBps)||slippageBps<0||slippageBps>10000)return {ok:false,routes:[],code:'INVALID_SLIPPAGE'};
    try {
      res = await _postJson(ROUTES_API, {
        fromChainId: fromChainId,
        toChainId: toChainId,
        fromTokenAddress: fromToken,
        toTokenAddress: toToken,
        fromAmount: amountStr,
        fromAddress: fromAddress,
        toAddress: opts.toAddress || fromAddress,
        slippage: slippageParam,
        integrator: 'elligentt',
        // Quote Simulation: filter routes that would revert before returning them.
        simulate: true,
        ...(opts.review===true?{review:true}:{}),
      },opts);
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e), routes: [] };
    }

    if (!res || res.ok !== true || !Array.isArray(res.routes)) {
      return { ok: false, error: (res && res.error) || 'LIFI_ROUTES_UNAVAILABLE', code: (res && res.code) || null, retryAfter:res?.retryAfter, routes: [] };
    }

    // Normalize each route into a shape compatible with the bridge UI
    var normalized = res.routes.map(function(r) {
      var firstStep = Array.isArray(r.steps) && r.steps.length > 0 ? r.steps[0] : null;
      var toolDetails = (firstStep && firstStep.toolDetails) || {};
      var toolName = toolDetails.name || (firstStep && firstStep.tool) || 'LI.FI';

      // Aggregate gas + fee costs across all steps
      var gasCostUSD = 0, feeCostUSD = 0;
      (r.steps || []).forEach(function(s) {
        var est = s.estimate || {};
        (est.gasCosts || []).forEach(function(g) { gasCostUSD += Number(g.amountUSD) || 0; });
        (est.feeCosts || []).forEach(function(f) { feeCostUSD += Number(f.amountUSD) || 0; });
      });

      var toAmount = r.toAmount || (r.steps && r.steps.length && r.steps[r.steps.length-1].estimate && r.steps[r.steps.length-1].estimate.toAmount) || '0';
      var toAmountMin = r.toAmountMin || toAmount;
      var execDuration = r.steps
        ? r.steps.reduce(function(s, step) { return s + (Number((step.estimate||{}).executionDuration)||0); }, 0)
        : null;

      var feeBps = null;
      var amtIn = Number(amountStr);
      if (feeCostUSD > 0 && amtIn > 0) {
        // approximate feeBps from USD cost — not exact but sufficient for display
        feeBps = null; // let UI show feeCostUSD directly
      }

      var routeId = r.id || ('route-' + Math.random().toString(36).substr(2,8));
      return {
        ok: true,
        source: 'lifi',        // overwritten by SwapAggregator to 'lifi-<routeId>'
        routeId: routeId,
        label: toolName,       // real tool name: 'Stargate', 'Across', 'CCTP', …
        protocol: 'LI.FI aggregator',
        available: true,
        steps: Array.isArray(r.steps) ? r.steps.length : 1,
        stepsData: r.steps || [],
        toAmount: toAmount,
        toAmountMin: toAmountMin,
        toAmountRaw: (function(){ try { return BigInt(String(toAmount)); } catch(_){ return 0n; } })(),
        toAmountMinRaw: (function(){ try { return BigInt(String(toAmountMin)); } catch(_){ return 0n; } })(),
        gasCostUSD: gasCostUSD || null,
        feeCostUSD: feeCostUSD || null,
        feeBps: feeBps,
        executionDuration: execDuration,
        toolDetails: toolDetails,
        _rawRoute: r,
        _fetchedAt: started,
        expiresAt:Math.min(started+QUOTE_TTL_MS,r.reviewTicket?.expires??Infinity),
      };
    }).filter(function(r) { return r.toAmountRaw > 0n; });

    // Propagate unavailableRoutes.filteredOut from the proxy so callers can
    // detect RWA policy blocks (LI.FI returns HTTP 200 + routes:[] +
    // unavailableRoutes.filteredOut when integrator policy is 'declined').
    // This is additive: existing consumers that only read .routes are unaffected.
    var unavailableRoutes = res.unavailableRoutes || null;
    return { ok: true, routes: normalized, count: normalized.length, unavailableRoutes: unavailableRoutes };
  }

  /**
   * Obtain the transactionRequest for a specific route step (selected by the user).
   * Called ONLY when the user has explicitly chosen a route.
   * @param {object} step  The step object from the selected route's stepsData[0]
   * @returns {object} { ok, step } where step.transactionRequest is populated
   */
  async function getStepTransaction(step,opts={}) {
    if (!step || !step.id || !step.action) {
      return { ok: false, error: 'INVALID_STEP' };
    }
    var res;
    try {
      res = await _postJson(STEP_TX_API, { step: step,...(opts.ticket?{ticket:opts.ticket}:{}) },opts);
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
    if (!res || res.ok !== true || !res.step) {
      return { ok: false, error: (res && res.error) || 'STEP_TX_UNAVAILABLE', code: (res && res.code) || null, retryAfter:res?.retryAfter };
    }
    return { ok: true, step: res.step, review:res.review, expires:res.expires };
  }

  /**
   * Fetch tokens available on given chains from the LI.FI token registry.
   * Results are cached in memory (10 min) to avoid repeated fetches.
   *
   * @param {number|number[]} chainIds  One or more Elligentt-supported chain IDs.
   * @returns {Promise<{ ok:boolean, tokens:{ [chainId]: TokenObject[] }, error?:string }>}
   *
   * TokenObject: { chainId, address, symbol, name, decimals, logoURI, priceUSD }
   */
  async function getTokens(chainIds) {
    var ids = Array.isArray(chainIds) ? chainIds : [chainIds];
    ids = ids.map(Number).filter(Number.isFinite);
    if (!ids.length) return { ok: false, error: 'NO_CHAIN_IDS', tokens: {} };

    var now = Date.now();
    var TTL_MS = 600000; // 10 min in-memory

    // Determine which chains are missing from the in-memory cache.
    var missingIds = ids.filter(function(id) {
      var c = _tokCache[id];
      return !c || (now - c.fetchedAt > TTL_MS);
    });

    if (missingIds.length > 0) {
      try {
        var url = TOKENS_API + '?chainId=' + missingIds.join(',');
        var res = await fetch(url, { credentials: 'same-origin' }).then(function(r) { return r.json(); });
        if (res && res.ok && res.tokens) {
          for (var cid in res.tokens) {
            _tokCache[Number(cid)] = { tokens: res.tokens[cid], fetchedAt: now };
          }
        }
      } catch (_) { /* network error — use whatever is cached */ }
    }

    var result = {};
    for (var i = 0; i < ids.length; i++) {
      var c2 = _tokCache[ids[i]];
      result[ids[i]] = (c2 && c2.tokens) ? c2.tokens : [];
    }
    return { ok: true, tokens: result };
  }

  window.LiFiAdapter = {
    isAvailable: isAvailable,
    getQuote: getQuote,
    getExactOutput: opts=>getQuote({...opts,exactOutput:true}),
    getRoutes: getRoutes,
    getStepTransaction: getStepTransaction,
    validateRoute: validateRoute,
    getStatus: getStatus,
    getTokens: getTokens,
    version: '1.3.0', // Smart Slippage + Quote Simulation (LI.FI Enterprise)
  };
})();
