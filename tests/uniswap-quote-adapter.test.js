/**
 * Uniswap on Arc - quote-only liquidity source (Phase 1).
 * Runs the REAL shared/UniswapAdapter.js, shared/SwapAggregator.js and shared/swapUiModes.js in a vm sandbox.
 * Only the RPC layer is faked (a Contract class that answers from a small in-memory "chain").
 * Guarantees: best of v3/v4 is chosen from live pools, empty or reverting pools are skipped, price impact is measured
 * against the mid price, nothing is ever executable, no signing/sending code exists, and the existing sources and
 * the Unified Balance / cross-chain flows are untouched.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const realEthers = require('ethers');
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const USDC = '0x3600000000000000000000000000000000000000';
const EURC = '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1';
const ZERO = '0x0000000000000000000000000000000000000000';
const Q96 = 1n << 96n;

const ADDR = {
  V3_FACTORY: '0xf0db7b58379503491d857dB50AC9ece64c653918',
  V3_QUOTER: '0x7DfD4F31be6814D2906BDE155c3e1B146EAc1468',
  V4_QUOTER: '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94',
  V4_STATE_VIEW: '0xF3334192D15450CdD385c8B70e03f9A6bD9E673b',
};

class Revert extends Error { constructor() { super('execution reverted'); this.code = 'CALL_EXCEPTION'; } }

/** Fake chain. world: { v3: {fee: {pool, liq, sqrt, out}}, v4: {fee: {liq, sqrt, protocolFee, lpFee, out}}, rpcDown } */
function makeEthers(world) {
  const calls = { constructed: 0, reads: 0 };
  class FakeContract {
    constructor(address, abi) {
      calls.constructed++;
      this.address = address;
      const a = address.toLowerCase();
      const guard = () => { calls.reads++; if (world.rpcDown) throw new Error('network error'); };
      if (a === ADDR.V3_FACTORY.toLowerCase()) {
        this.getPool = async (x, y, fee) => { guard(); const p = world.v3 && world.v3[fee]; return p ? p.pool : ZERO; };
      } else if (a === ADDR.V4_STATE_VIEW.toLowerCase()) {
        const byId = {};
        for (const [fee, p] of Object.entries(world.v4 || {})) {
          const key = { currency0: world.c0, currency1: world.c1, fee: Number(fee), tickSpacing: p.tickSpacing, hooks: ZERO };
          byId[realEthers.keccak256(realEthers.AbiCoder.defaultAbiCoder().encode(['address', 'address', 'uint24', 'int24', 'address'], [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]))] = p;
        }
        this.getLiquidity = async (id) => { guard(); const p = byId[id]; return p ? BigInt(p.liq) : 0n; };
        this.getSlot0 = async (id) => { guard(); const p = byId[id]; return p ? [BigInt(p.sqrt), 0, BigInt(p.protocolFee || 0), BigInt(p.lpFee)] : [0n, 0, 0n, 0n]; };
      } else if (a === ADDR.V3_QUOTER.toLowerCase()) {
        this.quoteExactInputSingle = { staticCall: async (params) => { guard(); const p = world.v3[params.fee]; if (!p || p.out === null) throw new Revert(); return [BigInt(p.out), 0n, 0, 0n]; } };
      } else if (a === ADDR.V4_QUOTER.toLowerCase()) {
        this.quoteExactInputSingle = { staticCall: async (params) => { guard(); const p = world.v4[params.poolKey.fee]; if (!p || p.out === null) throw new Revert(); return [BigInt(p.out), 0n]; } };
      } else {
        // a v3 pool
        const entry = Object.values(world.v3 || {}).find((p) => p.pool.toLowerCase() === a);
        this.liquidity = async () => { guard(); return BigInt(entry.liq); };
        this.slot0 = async () => { guard(); return [BigInt(entry.sqrt), 0, 0, 0, 0, 0, true]; };
      }
    }
  }
  class FakeProvider { constructor(url) { this.url = url; } }
  return { E: { Contract: FakeContract, JsonRpcProvider: FakeProvider, AbiCoder: realEthers.AbiCoder, keccak256: realEthers.keccak256 }, calls };
}

function loadAdapter() {
  const ctx = { console, Date, BigInt, Number, String, Promise, Error, Math, JSON, Array, Object, setTimeout, clearTimeout };
  ctx.window = ctx;
  ctx.getTokAddr = (sym) => ({ USDC, EURC }[sym]);
  vm.createContext(ctx);
  vm.runInContext(read('shared/UniswapAdapter.js'), ctx, { filename: 'UniswapAdapter.js' });
  return ctx;
}

// 1 USDC (6 dec) -> EURC (6 dec) at ~0.92: sqrt for token1/token0 = 0.92 (USDC is currency0 because 0x3600 < 0xbEf5)
const SQRT_092 = BigInt(Math.floor(Math.sqrt(0.92) * Number(Q96)));

const baseWorld = () => ({
  c0: USDC, c1: EURC,
  v3: {
    500: { pool: '0x1111111111111111111111111111111111111111', liq: 10n ** 12n, sqrt: SQRT_092, out: 919_000 },
    3000: { pool: '0x2222222222222222222222222222222222222222', liq: 10n ** 12n, sqrt: SQRT_092, out: 900_000 },
  },
  v4: {
    500: { tickSpacing: 10, liq: 10n ** 12n, sqrt: SQRT_092, protocolFee: 0, lpFee: 500, out: 919_500 },
  },
});

const baseOpts = (E, extra) => Object.assign({ tokenIn: 'USDC', tokenOut: 'EURC', amountInRaw: 1_000_000n, slippageBps: 50, chainId: 5042, ethers: E, provider: {} }, extra || {});

describe('UniswapAdapter - quoting', () => {
  it('picks the highest output across v3 and v4 live pools and reports the real route', async () => {
    const { E } = makeEthers(baseWorld());
    const q = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(q.ok).toBe(true);
    expect(q.version).toBe('v4');
    expect(q.expectedOutRaw).toBe(919_500n);
    expect(q.routeLabel).toBe('v4 0.05%');
    expect(q.source).toBe('uniswap');
    expect(q.tokenInAddr).toBe(USDC);
    expect(q.tokenOutAddr).toBe(EURC);
    expect(q.chainId).toBe(5042);
    expect(q.amountInRaw).toBe(1_000_000n);
  });

  it('prefers v3 when v3 quotes higher (winner changes with the numbers, not with the version)', async () => {
    const w = baseWorld(); w.v3[500].out = 920_000;
    const { E } = makeEthers(w);
    const q = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(q.version).toBe('v3');
    expect(q.expectedOutRaw).toBe(920_000n);
    expect(q.feeBps).toBe(5);
  });

  it('is ALWAYS reference-only: never executable, no calldata, no spender, value 0', async () => {
    const { E } = makeEthers(baseWorld());
    const q = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(q.executable).toBe(false);
    expect(q.referenceOnly).toBe(true);
    expect(q.calldata).toBeNull();
    expect(q.to).toBeNull();
    expect(q.spender).toBeNull();
    expect(q.value).toBe('0');
  });

  it('skips pools with zero liquidity and pools whose Quoter reverts', async () => {
    const w = baseWorld();
    w.v4[500].liq = 0n;               // empty v4 pool
    w.v3[3000].out = null;            // quoter reverts for this pool
    const { E } = makeEthers(w);
    const q = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(q.ok).toBe(true);
    expect(q.version).toBe('v3');
    expect(q.expectedOutRaw).toBe(919_000n);
  });

  it('reports "no route" only when no pool is live and the RPC answered', async () => {
    const { E } = makeEthers({ c0: USDC, c1: EURC, v3: {}, v4: {} });
    const q = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(q.ok).toBe(false);
    expect(q.error).toBe('NO_ROUTE_AVAILABLE');
  });

  it('reports an RPC error (never "no route") when reads fail', async () => {
    const w = baseWorld(); w.rpcDown = true;
    const { E } = makeEthers(w);
    const q = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(q.ok).toBe(false);
    expect(q.error).toBe('UNISWAP_RPC_ERROR');
  });

  it('measures price impact against the fee-free mid price, not the fee', async () => {
    const w = baseWorld();
    w.v4[500].out = 919_500; w.v3[500].out = 919_000;
    const { E } = makeEthers(w);
    const small = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E));
    expect(small.priceImpactBps).toBe(0); // quote at/above fair (mid * (1 - fee)) => no impact, even though the fee is 0.05%

    const w2 = baseWorld(); w2.v4[500].out = 460_000; w2.v3[500].out = 450_000; w2.v3[3000].out = 440_000; // half the fair output
    const { E: E2 } = makeEthers(w2);
    const big = await loadAdapter().UniswapAdapter.getQuote(baseOpts(E2));
    expect(big.priceImpactBps).toBeGreaterThan(4900);
    expect(big.priceImpactBps).toBeLessThan(5100);
  });

  it('computes the minimum received from the quote with slippage capped at 1%', async () => {
    const { E } = makeEthers(baseWorld());
    const a = loadAdapter().UniswapAdapter;
    const q50 = await a.getQuote(baseOpts(E, { slippageBps: 50 }));
    expect(q50.minOutRaw).toBe((919_500n * 9950n) / 10000n);
    const q500 = await a.getQuote(baseOpts(E, { slippageBps: 500 })); // user asks 5%: capped at 1% for Uniswap
    expect(q500.minOutRaw).toBe((919_500n * 9900n) / 10000n);
  });
});

describe('UniswapAdapter - guards', () => {
  const ad = () => loadAdapter().UniswapAdapter;
  const ok = () => makeEthers(baseWorld()).E;

  it('Arc mainnet only: any other chain (or a cross-chain request) is refused', async () => {
    const a = ad();
    expect((await a.getQuote(baseOpts(ok(), { chainId: 1 }))).error).toBe('UNISWAP_ARC_MAINNET_ONLY');
    expect((await a.getQuote(baseOpts(ok(), { chainId: 5042002 }))).error).toBe('UNISWAP_ARC_MAINNET_ONLY'); // Arc testnet is unsupported
    expect((await a.getQuote(baseOpts(ok(), { fromChainId: 5042, toChainId: 8453 }))).error).toBe('UNISWAP_ARC_MAINNET_ONLY');
  });

  it('rejects the 0x0 and 0xEeee native sentinels and unknown tokens', async () => {
    const a = ad();
    expect((await a.getQuote(baseOpts(ok(), { tokenIn: { address: ZERO } }))).error).toBe('UNISWAP_TOKEN_UNSUPPORTED');
    expect((await a.getQuote(baseOpts(ok(), { tokenOut: { address: '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeEeeeeE' } }))).error).toBe('UNISWAP_TOKEN_UNSUPPORTED');
    expect((await a.getQuote(baseOpts(ok(), { tokenIn: 'NOPE' }))).error).toBe('UNISWAP_TOKEN_UNSUPPORTED');
  });

  it('rejects same-token, zero and non-bigint amounts, and a missing ethers library', async () => {
    const a = ad();
    expect((await a.getQuote(baseOpts(ok(), { tokenOut: 'USDC' }))).error).toBe('SAME_TOKEN');
    expect((await a.getQuote(baseOpts(ok(), { amountInRaw: 0n }))).error).toBe('INVALID_AMOUNT');
    expect((await a.getQuote(baseOpts(ok(), { amountInRaw: 1000000 }))).error).toBe('INVALID_AMOUNT');
    expect((await a.getQuote(baseOpts(null))).error).toBe('UNISWAP_UNAVAILABLE');
  });

  it('never throws: a broken library still resolves to an error quote', async () => {
    const q = await ad().getQuote(baseOpts({ Contract: class { constructor() { throw new Error('boom'); } } }));
    expect(q.ok).toBe(false);
    expect(typeof q.error).toBe('string');
  });

  it('de-duplicates identical quotes inside the cache window (no repeated RPC reads)', async () => {
    const { E, calls } = makeEthers(baseWorld());
    const a = ad();
    const opts = { tokenIn: 'USDC', tokenOut: 'EURC', amountInRaw: 1_000_000n, slippageBps: 50, chainId: 5042, ethers: E, rpcUrl: 'https://unit.test' };
    const p1 = a.getQuote(opts);
    const p2 = a.getQuote(Object.assign({}, opts));
    expect(p2).toBe(p1);
    await p1;
    const after = calls.reads;
    await a.getQuote(Object.assign({}, opts));
    expect(calls.reads).toBe(after);
  });
});

describe('UniswapAdapter - source safety (quote-only)', () => {
  const src = read('shared/UniswapAdapter.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  it('contains no signing, sending, approving or key handling code', () => {
    for (const w of ['sendTransaction', 'signTypedData', 'signMessage', 'getSigner', 'eth_sendTransaction', 'approve(', 'privateKey', 'writeContract', 'BrowserProvider', 'window.ethereum']) {
      expect(src.includes(w), w).toBe(false);
    }
  });
  it('uses only the verified Arc mainnet Uniswap addresses and no testnet / fetch / secrets', () => {
    for (const a of Object.values(ADDR)) expect(src).toContain(a);
    expect(/fetch\(|XMLHttpRequest|localStorage|Authorization|api[-_ ]?key|5042002/i.test(src)).toBe(false);
  });
  it('is loaded by the app before the aggregator', () => {
    const html = read('index.html');
    const u = html.indexOf('<script src="/shared/UniswapAdapter.js"></script>');
    const g = html.indexOf('<script src="/shared/SwapAggregator.js"></script>');
    expect(u).toBeGreaterThan(-1);
    expect(u).toBeLessThan(g);
    expect(html.split('/shared/UniswapAdapter.js').length - 1).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('SwapAggregator + Uniswap reference source', () => {
  function loadAgg(adapters) {
    const ctx = Object.assign({ console, Date, BigInt, Number, String, Promise, Error, Math, JSON, Array, Object, setTimeout, clearTimeout }, adapters);
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(read('shared/SwapAggregator.js'), ctx, { filename: 'SwapAggregator.js' });
    return ctx.SwapAggregator;
  }
  const big = (n) => BigInt(n);
  const mk = (source, out, extra) => Object.assign({
    source, ok: true, tokenIn: 'USDC', tokenOut: 'EURC', chainId: 5042, amountInRaw: 1_000_000n,
    expectedOutRaw: big(out), minOutRaw: big(out) - 1000n, feeBps: 5,
  }, extra || {});
  const fail = (source) => ({ source, ok: false, error: 'X' });
  const req = (extra) => Object.assign({ tokenIn: 'USDC', tokenOut: 'EURC', amountInRaw: 1_000_000n, slippageBps: 50, chainId: 5042, fromChainId: 5042, toChainId: 5042, hasLocalPool: true }, extra || {});
  const lifiNone = { getQuote: async () => fail('lifi'), getRoutes: async () => ({ ok: false, routes: [] }) };

  it('adds the Uniswap quote as a reference route and never lets it become the executable one', async () => {
    const agg = loadAgg({
      TowerAdapter: { getQuote: async () => fail('tower') },
      LocalAdapter: { getQuote: async () => mk('local', 900_000, { executable: true }) },
      LiFiAdapter: lifiNone,
      UniswapAdapter: { getQuote: async () => mk('uniswap', 950_000, { routeLabel: 'v3 0.05%', executable: true /* adapters never decide executability */ }) },
    });
    const d = await agg.getBestQuote(req());
    const uni = d.quotes.find((q) => q.source === 'uniswap');
    expect(uni).toBeTruthy();
    expect(uni.executable).toBe(false);
    expect(d.best.source).toBe('uniswap');              // highest output is reported as the reference...
    expect(d.bestExecutable.source).toBe('local');       // ...but only an executable route can be executed
    expect(d.executable).toBe(true);
  });

  it('keeps Tower, local and LI.FI untouched when Uniswap is absent, fails or times out', async () => {
    const withFail = loadAgg({
      TowerAdapter: { getQuote: async () => mk('tower', 910_000, { calldata: '0x1234', to: '0x' + '1'.repeat(40), spender: '0x' + '2'.repeat(40) }) },
      LocalAdapter: { getQuote: async () => fail('local') },
      LiFiAdapter: lifiNone,
      UniswapAdapter: { getQuote: async () => { throw new Error('rpc down'); } },
    });
    const d = await withFail.getBestQuote(req({ hasLocalPool: false }));
    expect(d.bestExecutable.source).toBe('tower');
    expect(d.quotes.some((q) => q.source === 'uniswap')).toBe(false);

    const noAdapter = loadAgg({ TowerAdapter: { getQuote: async () => fail('tower') }, LocalAdapter: { getQuote: async () => mk('local', 900_000) }, LiFiAdapter: lifiNone });
    const d2 = await noAdapter.getBestQuote(req());
    expect(d2.bestExecutable.source).toBe('local');
  });

  it('does not quote Uniswap for the Unified Balance flow (excludeLocal) or cross-chain requests', async () => {
    let calls = 0;
    const agg = loadAgg({
      TowerAdapter: { getQuote: async () => fail('tower') },
      LocalAdapter: { getQuote: async () => fail('local') },
      LiFiAdapter: lifiNone,
      UniswapAdapter: { getQuote: async () => { calls++; return mk('uniswap', 950_000); } },
    });
    await agg.getBestQuote(req({ excludeLocal: true }));
    await agg.getBestQuote(req({ fromChainId: 5042, toChainId: 8453 }));
    await agg.getBestQuote(req({ excludeUniswap: true }));
    expect(calls).toBe(0);
    await agg.getBestQuote(req());
    expect(calls).toBe(1);
  });

  it('when Uniswap is the only quote the result is "no executable route", not "no route"', async () => {
    const agg = loadAgg({
      TowerAdapter: { getQuote: async () => fail('tower') },
      LocalAdapter: { getQuote: async () => fail('local') },
      LiFiAdapter: lifiNone,
      UniswapAdapter: { getQuote: async () => mk('uniswap', 950_000, { routeLabel: 'v3 0.05%' }) },
    });
    const d = await agg.getBestQuote(req({ hasLocalPool: false }));
    expect(d.ok).toBe(true);
    expect(d.executable).toBe(false);
    expect(d.bestExecutable).toBeNull();
    expect(d.reason).toBe('NO_EXECUTABLE_ROUTE');
  });

  it('rejects a Uniswap quote that does not match the request (amount mismatch)', async () => {
    const agg = loadAgg({
      TowerAdapter: { getQuote: async () => fail('tower') },
      LocalAdapter: { getQuote: async () => mk('local', 900_000) },
      LiFiAdapter: lifiNone,
      UniswapAdapter: { getQuote: async () => mk('uniswap', 950_000, { amountInRaw: 999n }) },
    });
    const d = await agg.getBestQuote(req());
    const uni = d.quotes.find((q) => q.source === 'uniswap');
    expect(uni.ok).toBe(false);
    expect(uni.error).toBe('QUOTE_MISMATCH');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('SwapUiModes route list with a reference-only Uniswap quote', () => {
  function loadUi() {
    const ctx = { console, Date, BigInt, Number, String, Promise, Error, Math, JSON, Array, Object, setTimeout, clearTimeout };
    ctx.window = ctx; ctx.document = { getElementById: () => null, body: { classList: { add() {}, remove() {} } }, querySelector: () => null, querySelectorAll: () => [] };
    vm.createContext(ctx);
    vm.runInContext(read('shared/swapUiModes.js'), ctx, { filename: 'swapUiModes.js' });
    return ctx.SwapUiModes;
  }
  const q = (source, out, extra) => Object.assign({ source, ok: true, expectedOutRaw: BigInt(out), minOutRaw: BigInt(out) - 10n, feeBps: 5, executable: false }, extra || {});

  it('shows Uniswap as a non-selectable Reference with its real pool, and no Best Rate badge on it', () => {
    const ui = loadUi();
    const html = ui.buildRouteListHtml({ quotes: [
      q('uniswap', 950_000, { routeLabel: 'v3 0.05%' }),
      q('lifi-1', 940_000, { executable: true, stepsData: [{}] }),
    ] }, null, { tokenOut: 'EURC', tokenOutDecimals: 6 });
    const uniCard = html.split('data-source="uniswap"')[1].split('data-source=')[0];
    expect(uniCard).toContain('Reference');
    expect(uniCard).toContain('v3 0.05% \u00b7 quote only');
    expect(uniCard).not.toContain('Best Rate');
    expect(uniCard).not.toContain('swpSelectRoute');
    expect(uniCard).toContain('brs-unavail');
    const lifiCard = html.split('data-source="lifi-1"')[1];
    expect(lifiCard).toContain('Best Rate');          // the best SELECTABLE route carries the badge
    expect(lifiCard).toContain('swpSelectRoute');
  });

  it('shows no Best Rate badge at all when nothing is selectable', () => {
    const ui = loadUi();
    const html = ui.buildRouteListHtml({ quotes: [q('uniswap', 950_000, { routeLabel: 'v4 0.05%' })] }, null, { tokenOut: 'EURC', tokenOutDecimals: 6 });
    expect(html).not.toContain('Best Rate');
    expect(html).toContain('Reference');
  });

  it('keeps the previous behaviour for executable routes: best output still gets Best Rate', () => {
    const ui = loadUi();
    const html = ui.buildRouteListHtml({ quotes: [
      q('local', 900_000, { executable: true }),
      q('tower', 910_000, { executable: true }),
    ] }, 'tower', { tokenOut: 'EURC', tokenOutDecimals: 6 });
    const towerCard = html.split('data-source="tower"')[1].split('data-source=')[0];
    expect(towerCard).toContain('Best Rate');
    expect(html.split('Best Rate').length - 1).toBe(1);
  });
});
