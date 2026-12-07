/**
 * UniswapAdapter - Uniswap v3 + v4 on Arc mainnet as a QUOTE-ONLY liquidity source.
 * -----------------------------------------------------------------------------
 * Phase 1: read-only. It finds live v3/v4 pools for a same-chain Arc pair,
 * quotes every pool that holds liquidity, and returns the best quote in the
 * normalized shape used by SwapAggregator. It NEVER signs, approves or sends a
 * transaction, and the quote it returns is always executable=false (a
 * "Reference" route in the UI) until an execution phase is built and reviewed.
 *
 * Rules applied (Uniswap on Arc integration notes):
 *   - Arc mainnet only (chain 5042). Anything else returns an error quote.
 *   - Contract addresses are the verified Arc mainnet deployments below. They
 *     are never taken from a quote, a user message or another chain.
 *   - Quote live every time; skip pools with zero liquidity; compare v3 and
 *     v4 single-pool routes (no mixed v3+v4 route exists on Arc).
 *   - Price impact is measured against the fee-free mid price (sqrtPriceX96),
 *     not the pool fee. The fee is reported separately (feeBps).
 *   - The 0x0 native sentinel is rejected. USDC is the ERC-20 at 0x3600...
 *   - A Quoter revert means "this pool cannot fill the size" (skipped). Any
 *     other RPC error is reported as an error, never as "no route".
 *
 * Attached to window.UniswapAdapter
 */
(function () {
  'use strict';

  if (typeof window !== 'undefined' && window.UniswapAdapter) return;

  var ARC_CHAIN_ID = 5042;
  var ZERO_ADDR = '0x0000000000000000000000000000000000000000';
  var NATIVE_SENTINEL = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  var QUOTE_TTL_MS = 30000;
  var DEFAULT_RPC = 'https://rpc.mainnet.arc.io';

  // Verified Arc mainnet addresses (chain 5042). Do not change from outside sources.
  var ADDR = {
    V3_FACTORY:  '0xf0db7b58379503491d857dB50AC9ece64c653918',
    V3_QUOTER:   '0x7DfD4F31be6814D2906BDE155c3e1B146EAc1468',
    V4_QUOTER:   '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94',
    V4_STATE_VIEW: '0xF3334192D15450CdD385c8B70e03f9A6bD9E673b',
  };

  var V3_FEES = [100, 500, 3000, 10000];
  var V4_KEYS = [[100, 1], [500, 10], [3000, 60], [10000, 200]];

  var ABI_V3_FACTORY = ['function getPool(address,address,uint24) view returns (address)'];
  var ABI_V3_POOL = [
    'function liquidity() view returns (uint128)',
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)',
  ];
  var ABI_V3_QUOTER = [
    'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256)',
  ];
  var ABI_V4_STATE = [
    'function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)',
    'function getLiquidity(bytes32 poolId) view returns (uint128)',
  ];
  var ABI_V4_QUOTER = [
    'function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData)) returns (uint256 amountOut, uint256 gasEstimate)',
  ];

  var Q192 = 1n << 192n;
  var PIPS = 1000000n;

  function isAddr(a) { return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a); }

  function lower(a) { return String(a || '').toLowerCase(); }

  /** True when an ethers error is a contract revert (CALL_EXCEPTION), not an RPC failure. */
  function isRevert(e) {
    if (!e) return false;
    if (e.code === 'CALL_EXCEPTION') return true;
    var msg = String((e && (e.shortMessage || e.message)) || '');
    return /execution reverted|call revert exception/i.test(msg);
  }

  /** Resolve a token option (symbol string or {address}) to a lowercase-safe address, or null. */
  function resolveTokenAddress(t) {
    var addr = null;
    if (t && typeof t === 'object') addr = t.address || null;
    else if (typeof t === 'string') {
      if (isAddr(t)) addr = t;
      else if (typeof getTokAddr === 'function') { try { addr = getTokAddr(t); } catch (_) { addr = null; } }
    }
    if (!isAddr(addr)) return null;
    if (lower(addr) === ZERO_ADDR || lower(addr) === NATIVE_SENTINEL) return null; // native sentinel is not an ERC-20
    return addr;
  }

  /** keccak256(abi.encode(PoolKey)) - the v4 pool id. */
  function poolId(ethersLib, key) {
    var coder = ethersLib.AbiCoder.defaultAbiCoder();
    return ethersLib.keccak256(coder.encode(
      ['address', 'address', 'uint24', 'int24', 'address'],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]
    ));
  }

  /**
   * Expected output at the fee-free mid price, minus the pool fee, in integer math:
   *   zeroForOne  (tokenIn is currency0): out = in * sqrtP^2 / 2^192
   *   oneForZero:                         out = in * 2^192 / sqrtP^2
   * then * (1 - fee). feePips is the TOTAL fee in 1e-6 units.
   */
  function fairOutRaw(amountIn, sqrtPriceX96, zeroForOne, feePips) {
    var s2 = sqrtPriceX96 * sqrtPriceX96;
    if (s2 === 0n) return 0n;
    var mid = zeroForOne ? (amountIn * s2) / Q192 : (amountIn * Q192) / s2;
    return (mid * (PIPS - BigInt(feePips))) / PIPS;
  }

  /** Price impact in bps (integer, floor at 0) of quotedOut against the fair out. */
  function priceImpactBps(fairOut, quotedOut) {
    if (fairOut <= 0n) return null;
    if (quotedOut >= fairOut) return 0;
    return Number(((fairOut - quotedOut) * 10000n) / fairOut);
  }

  function v4TotalFeePips(slot0, zeroForOne) {
    var packed = BigInt(slot0.protocolFee != null ? slot0.protocolFee : slot0[2]);
    var lp = BigInt(slot0.lpFee != null ? slot0.lpFee : slot0[3]);
    var protocol = zeroForOne ? (packed & 0xfffn) : (packed >> 12n);
    return Number(protocol + lp - (protocol * lp) / PIPS);
  }

  /** Find live (initialized + non-empty) v3 and v4 single pools for the pair. */
  async function findRoutes(ctx, tokenIn, tokenOut) {
    var E = ctx.ethers, provider = ctx.provider;
    var inBig = BigInt(tokenIn), outBig = BigInt(tokenOut);
    var c0 = inBig < outBig ? tokenIn : tokenOut;
    var c1 = inBig < outBig ? tokenOut : tokenIn;
    var zeroForOne = lower(tokenIn) === lower(c0);

    var factory = new E.Contract(ADDR.V3_FACTORY, ABI_V3_FACTORY, provider);
    var state = new E.Contract(ADDR.V4_STATE_VIEW, ABI_V4_STATE, provider);

    var errors = [];
    function guard(p) { return p.catch(function (e) { errors.push(e); return null; }); }

    var v3 = V3_FEES.map(function (fee) { return guard((async function () {
      var pool = await factory.getPool(tokenIn, tokenOut, fee);
      if (!pool || lower(pool) === ZERO_ADDR) return null;
      var pc = new E.Contract(pool, ABI_V3_POOL, provider);
      var res = await Promise.all([pc.liquidity(), pc.slot0()]);
      var liq = BigInt(res[0]);
      var sqrt = BigInt(res[1][0] != null ? res[1][0] : res[1].sqrtPriceX96);
      if (liq === 0n || sqrt === 0n) return null;
      return { version: 'v3', fee: fee, feePips: fee, sqrtPriceX96: sqrt, zeroForOne: zeroForOne, pool: pool };
    })()); });

    var v4 = V4_KEYS.map(function (kv) { return guard((async function () {
      var key = { currency0: c0, currency1: c1, fee: kv[0], tickSpacing: kv[1], hooks: ZERO_ADDR };
      var id = poolId(E, key);
      var res = await Promise.all([state.getLiquidity(id), state.getSlot0(id)]);
      var liq = BigInt(res[0]);
      var sqrt = BigInt(res[1][0] != null ? res[1][0] : res[1].sqrtPriceX96);
      if (liq === 0n || sqrt === 0n) return null;
      return {
        version: 'v4', fee: kv[0], key: key, sqrtPriceX96: sqrt, zeroForOne: zeroForOne,
        feePips: v4TotalFeePips(res[1], zeroForOne),
      };
    })()); });

    var all = await Promise.all(v3.concat(v4));
    var live = all.filter(function (r) { return r !== null; });
    // Pools whose reads failed are dropped. When NOTHING is live and at least one read failed,
    // that is an RPC problem, not "no route" - surface it instead of hiding it.
    if (live.length === 0 && errors.length > 0) throw new Error('RPC_ERROR');
    return live;
  }

  /** Quote one route (exact-in). Returns amountOut or null when the pool cannot fill. */
  async function quoteRoute(ctx, route, tokenIn, tokenOut, amountIn) {
    var E = ctx.ethers, provider = ctx.provider;
    try {
      if (route.version === 'v3') {
        var q3 = new E.Contract(ADDR.V3_QUOTER, ABI_V3_QUOTER, provider);
        var r3 = await q3.quoteExactInputSingle.staticCall({
          tokenIn: tokenIn, tokenOut: tokenOut, amountIn: amountIn, fee: route.fee, sqrtPriceLimitX96: 0n,
        });
        return BigInt(r3[0]);
      }
      var q4 = new E.Contract(ADDR.V4_QUOTER, ABI_V4_QUOTER, provider);
      var r4 = await q4.quoteExactInputSingle.staticCall({
        poolKey: route.key, zeroForOne: route.zeroForOne, exactAmount: amountIn, hookData: '0x',
      });
      return BigInt(r4[0]);
    } catch (e) {
      if (isRevert(e)) return null;
      throw e;
    }
  }

  /** Best exact-in quote across all live v3 and v4 pools, or throws Error('NO_ROUTE'). */
  async function bestQuote(ctx, tokenIn, tokenOut, amountIn) {
    var routes = await findRoutes(ctx, tokenIn, tokenOut);
    var quoted = await Promise.all(routes.map(async function (route) {
      var out = await quoteRoute(ctx, route, tokenIn, tokenOut, amountIn);
      if (out === null || out <= 0n) return null;
      var fair = fairOutRaw(amountIn, route.sqrtPriceX96, route.zeroForOne, route.feePips);
      return { route: route, amountOut: out, priceImpactBps: priceImpactBps(fair, out) };
    }));
    var live = quoted.filter(function (q) { return q !== null; });
    if (live.length === 0) throw new Error('NO_ROUTE');
    live.sort(function (a, b) { return a.amountOut === b.amountOut ? 0 : (a.amountOut > b.amountOut ? -1 : 1); });
    return live[0];
  }

  var _providers = {};
  /** Read-only provider for quotes: static Arc network and no request batching (public RPCs reject large batches). */
  function quoteProvider(E, rpcUrl) {
    var url = rpcUrl || DEFAULT_RPC;
    if (!_providers[url]) {
      _providers[url] = new E.JsonRpcProvider(url, ARC_CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 });
    }
    return _providers[url];
  }

  function feeLabel(feePips) {
    var pct = feePips / 10000;
    return (Math.round(pct * 1000) / 1000) + '%';
  }

  /**
   * Aggregator-facing quote. Never throws.
   * @param {object} opts { tokenIn, tokenOut, amountInRaw: bigint, slippageBps, chainId?, fromChainId?, toChainId?,
   *                        provider?, ethers? (tests), rpcUrl? }
   */
  // Short-lived de-duplication: identical quotes requested again within CACHE_MS (the swap form re-quotes on
  // refresh, slippage edits and route re-renders) reuse the in-flight or just-finished result instead of
  // repeating ~25 read calls. Keyed by pair + amount + slippage; never reused past its own expiresAt.
  var CACHE_MS = 8000;
  var _cache = {};

  function getQuote(opts) {
    opts = opts || {};
    var key = null;
    try {
      var a = resolveTokenAddress(opts.tokenIn), b = resolveTokenAddress(opts.tokenOut);
      if (a && b && typeof opts.amountInRaw === 'bigint') {
        key = lower(a) + '>' + lower(b) + ':' + String(opts.amountInRaw) + ':' + String(opts.slippageBps) + ':' + String(opts.rpcUrl || '') + (opts.provider ? ':p' : '');
      }
    } catch (_) { key = null; }
    if (opts.provider || opts.noCache) key = null; // injected providers (tests) are never cached
    if (key) {
      var now = Date.now();
      for (var k in _cache) { if (now - _cache[k].at >= CACHE_MS) delete _cache[k]; } // keep the map small
      var hit = _cache[key];
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
    }
    var promise = _getQuoteUncached(opts);
    if (key) {
      _cache[key] = { at: Date.now(), promise: promise };
      promise.then(function (q) { if (!q || q.ok !== true) delete _cache[key]; }, function () { delete _cache[key]; });
    }
    return promise;
  }

  async function _getQuoteUncached(opts) {
    opts = opts || {};
    try {
      var chain = opts.chainId != null ? Number(opts.chainId)
        : (typeof activeChainId !== 'undefined' ? Number(activeChainId) : ARC_CHAIN_ID);
      var from = opts.fromChainId != null ? Number(opts.fromChainId) : chain;
      var to = opts.toChainId != null ? Number(opts.toChainId) : chain;
      if (chain !== ARC_CHAIN_ID || from !== ARC_CHAIN_ID || to !== ARC_CHAIN_ID) {
        return { source: 'uniswap', ok: false, error: 'UNISWAP_ARC_MAINNET_ONLY' };
      }
      var amountIn = opts.amountInRaw;
      if (typeof amountIn !== 'bigint' || amountIn <= 0n) {
        return { source: 'uniswap', ok: false, error: 'INVALID_AMOUNT' };
      }
      var tokenIn = resolveTokenAddress(opts.tokenIn);
      var tokenOut = resolveTokenAddress(opts.tokenOut);
      if (!tokenIn || !tokenOut) return { source: 'uniswap', ok: false, error: 'UNISWAP_TOKEN_UNSUPPORTED' };
      if (lower(tokenIn) === lower(tokenOut)) return { source: 'uniswap', ok: false, error: 'SAME_TOKEN' };

      var E = opts.ethers || (typeof ethers !== 'undefined' ? ethers : null);
      if (!E) return { source: 'uniswap', ok: false, error: 'UNISWAP_UNAVAILABLE' };
      var provider = opts.provider || quoteProvider(E, opts.rpcUrl);

      var best;
      try {
        best = await bestQuote({ ethers: E, provider: provider }, tokenIn, tokenOut, amountIn);
      } catch (e) {
        if (e && e.message === 'NO_ROUTE') return { source: 'uniswap', ok: false, error: 'NO_ROUTE_AVAILABLE' };
        if (e && e.message === 'RPC_ERROR') return { source: 'uniswap', ok: false, error: 'UNISWAP_RPC_ERROR' };
        return { source: 'uniswap', ok: false, error: 'UNISWAP_RPC_ERROR' };
      }

      // Reference minimum received. Slippage is bounded to 1% (100 bps) for Uniswap; the
      // user's own slippage setting still applies to executable sources.
      var slip = opts.slippageBps != null ? Number(opts.slippageBps) : 50;
      if (!Number.isInteger(slip) || slip < 0) slip = 50;
      if (slip > 100) slip = 100;
      var minOut = (best.amountOut * BigInt(10000 - slip)) / 10000n;
      if (minOut <= 0n) return { source: 'uniswap', ok: false, error: 'MIN_OUT_UNAVAILABLE' };

      var r = best.route;
      return {
        source: 'uniswap',
        ok: true,
        label: 'Uniswap ' + r.version,
        protocol: 'Uniswap ' + r.version + ' - ' + feeLabel(r.feePips),
        routeLabel: r.version + ' ' + feeLabel(r.feePips),
        version: r.version,
        tokenIn: opts.tokenIn || null,
        tokenOut: opts.tokenOut || null,
        tokenInAddr: tokenIn,
        tokenOutAddr: tokenOut,
        chainId: ARC_CHAIN_ID,
        amountInRaw: amountIn,
        expectedOutRaw: best.amountOut,
        minOutRaw: minOut,
        priceImpactBps: best.priceImpactBps,
        feeBps: Math.round(r.feePips / 100),
        calldata: null,
        to: null,
        spender: null,
        value: '0',
        expiresAt: Date.now() + QUOTE_TTL_MS,
        executionType: 'uniswap-reference',
        referenceOnly: true,
        // Quote-only phase: never executable from this adapter.
        executable: false,
      };
    } catch (e) {
      return { source: 'uniswap', ok: false, error: (e && e.message) || 'UNISWAP_QUOTE_FAILED' };
    }
  }

  window.UniswapAdapter = {
    getQuote: getQuote,
    // exposed for tests / future execution phase
    _bestQuote: bestQuote,
    _findRoutes: findRoutes,
    _poolId: poolId,
    _fairOutRaw: fairOutRaw,
    _priceImpactBps: priceImpactBps,
    _resolveTokenAddress: resolveTokenAddress,
    ADDRESSES: ADDR,
    version: '1.0.0-quote-only',
  };
})();
