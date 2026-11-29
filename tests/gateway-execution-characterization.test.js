/**
 * Gateway execution — CHARACTERIZATION tests (Capital Hub Phase 1.0, audit only).
 *
 * These tests run the REAL production functions, extracted verbatim from index.html, inside a vm sandbox
 * with controlled mocks (wallet, fetch, ethers). Nothing here touches a network, a wallet or funds.
 *
 * Three kinds of tests, labelled in the titles:
 *   [CHAR]  characterization  — pins what the code does today so a future extraction can be proven equivalent.
 *   [SEC]   security          — properties that must keep holding.
 *   [LK-n]  known limitation  — pins CURRENT, flawed behaviour found by the audit (docs/capital-hub-phase1-audit.md).
 *                               When a fix lands, the matching test MUST be updated deliberately.
 *   [FIXED-n] a former [LK-n] that upstream (Phase 1.0.1A–D) resolved; the test now pins the NEW, safe behaviour.
 *
 * Re-baselined after origin/main 7f0de2f (Gateway Execution Coordinator + hardened executor).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { ethers } from 'ethers';

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// ── source extraction (verbatim function text, brace matched, string/comment aware) ─────────────
function extractFn(name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(html);
  if (!m) throw new Error('function not found: ' + name);
  let i = html.indexOf('{', m.index + m[0].length - 1 + html.slice(m.index + m[0].length - 1).indexOf(')'));
  let depth = 0, j = i, q = null;
  for (; j < html.length; j++) {
    const c = html[j], n = html[j + 1];
    if (q) { if (c === '\\') { j++; continue; } if (c === q) q = null; continue; }
    if (c === '/' && n === '/') { while (j < html.length && html[j] !== '\n') j++; continue; }
    if (c === '/' && n === '*') { j = html.indexOf('*/', j + 2) + 1; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { j++; break; } }
  }
  return html.slice(m.index, j);
}

const W = '0x01de00000000000000000000000000000000687d';
const R = '0x2222222222222222222222222222222222222222';
const pad32 = (a) => '0x' + a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const MAX_UINT = '115792089237316195423570985008687907853269984665640564039457584007913129639935';

// ═════════════════════════════════════════════════════════════════════════════════════════════
// saExecGateway — Send Assets Gateway executor
// ═════════════════════════════════════════════════════════════════════════════════════════════
function runSend(o = {}) {
  const els = {
    'sa-send-btn': { disabled: false }, 'sa-send-btn-content': { innerHTML: '' },
    'sa-recipient': { value: o.recip === undefined ? R : o.recip }, 'sa-amount': { value: o.amt === undefined ? '12.345678' : o.amt },
  };
  if (o.destChain !== undefined) els['sa-dest-chain'] = { value: String(o.destChain) };
  const calls = { sign: [], fetch: [], aux: [], toasts: [], invalidate: 0 };
  const ethereum = {
    request: async (req) => {
      calls.sign.push(req);
      if (o.signImpl) return o.signImpl(req);
      return '0x' + 'ab'.repeat(65);
    },
  };
  const sandbox = {
    document: { getElementById: (id) => els[id] || null },
    toast: (m, t) => calls.toasts.push([m, t]),
    walletAddress: o.wallet === undefined ? W : o.wallet,
    activeChainId: o.chain || 5042,
    saCurrentAsset: o.asset || 'USDC',
    saUpdateRoute: () => {},
    ubInvalidateGatewayCache: () => { calls.invalidate++; },
    crypto: globalThis.crypto,
    window: { ethereum },
    fetch: async (url, init) => {
      // identity + health preflight calls are tracked separately from the transfer submission
      if (/\/api\/gateway\/intent$/.test(url)) { calls.aux.push(url); if (o.intentImpl) return o.intentImpl(url, init); return { ok: true, status: 200, json: async () => ({ idempotencyKey: 'gw-test-key' }) }; }
      if (/\/api\/gateway\/health$/.test(url)) { calls.aux.push(url); if (o.healthImpl) return o.healthImpl(url, init); return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
      calls.fetch.push({ url, init });
      if (o.fetchImpl) return o.fetchImpl(url, init);
      const body = { transferId: 'tr-1', attestation: '0xatt', signature: '0xsig' };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    },
  };
  if (o.noProvider) sandbox.window = {};
  vm.createContext(sandbox);
  ['_gwNewLocalIdemKey', '_gwNewIntentSessionId', '_gwResolveIdemKey', 'saExecGateway'].forEach((n) => vm.runInContext(extractFn(n), sandbox));
  return { sandbox, els, calls, run: () => sandbox.saExecGateway() };
}
const typed = (calls) => JSON.parse(calls.sign[0].params[1]);

describe('saExecGateway — burn intent construction [CHAR]', () => {
  it('[CHAR] valid Arc → Arc USDC transfer builds the documented BurnIntent and EIP-712 envelope', async () => {
    const t = runSend();
    const res = await t.run();
    expect(t.calls.sign).toHaveLength(1);
    expect(t.calls.sign[0].method).toBe('eth_signTypedData_v4');
    expect(t.calls.sign[0].params[0]).toBe(W);
    const td = typed(t.calls);
    expect(td.primaryType).toBe('BurnIntent');
    expect(td.domain).toEqual({ name: 'GatewayWallet', version: '1' });           // no chainId by Circle spec
    expect(Object.keys(td.types)).toEqual(['EIP712Domain', 'TransferSpec', 'BurnIntent']);
    expect(td.message.maxBlockHeight).toBe(MAX_UINT);                                // no expiry (see LK-3)
    expect(td.message.maxFee).toBe('2010000');                                       // fixed cap 2.01 USDC
    const s = td.message.spec;
    expect(s).toMatchObject({
      version: 1, sourceDomain: 26, destinationDomain: 26,
      sourceContract: pad32('0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'),
      destinationContract: pad32('0x2222222d7164433c4c09b0b0d809a9b52c04c205'),
      sourceToken: pad32('0x3600000000000000000000000000000000000000'),
      destinationToken: pad32('0x3600000000000000000000000000000000000000'),
      sourceDepositor: pad32(W), sourceSigner: pad32(W), destinationRecipient: pad32(R),
      destinationCaller: pad32('0x0000000000000000000000000000000000000000'),
      value: '12345678', hookData: '0x',
    });
    expect(s.salt).toMatch(/^0x[0-9a-f]{64}$/);
    expect(res.status).toBe('pending');
    expect(JSON.parse(t.calls.fetch[0].init.body)[0].idempotencyKey).toBe('gw-test-key');
  });

  it('[FIXED-4] mainnet submissions go through the secure proxy /api/gateway/transfer, after an identity + health preflight', async () => {
    const t = runSend();
    await t.run();
    expect(t.calls.aux).toEqual(['/api/gateway/intent', '/api/gateway/health']);        // before the wallet is asked to sign
    expect(t.calls.fetch).toHaveLength(1);
    expect(t.calls.fetch[0].url).toBe('/api/gateway/transfer');
    const body = JSON.parse(t.calls.fetch[0].init.body);
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(1);
    expect(Object.keys(body[0]).sort()).toEqual(['burnIntent', 'idempotencyKey', 'signature']);
  });

  it('[CHAR] a failed preflight (health or identity) stops BEFORE the wallet is asked to sign', async () => {
    const h = runSend({ healthImpl: async () => ({ ok: false, status: 503, json: async () => ({ detail: 'persistence_unavailable' }) }) });
    expect(await h.run()).toMatchObject({ status: 'error', error: 'gateway_preflight_failed', detail: 'persistence_unavailable' });
    expect(h.calls.sign).toHaveLength(0);
    const i = runSend({ intentImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
    expect(await i.run()).toEqual({ status: 'error', error: 'intent_identity_unavailable' });
    expect(i.calls.sign).toHaveLength(0);
    expect(i.calls.fetch).toHaveLength(0);
  });

  it('[CHAR] a successful submission returns status "pending" with attestation + operator signature (it never mints)', async () => {
    const t = runSend();
    const res = await t.run();
    expect(res).toMatchObject({ status: 'pending', transferId: 'tr-1', attestation: '0xatt', operatorSig: '0xsig' });
    expect(res.salt).toBe(JSON.parse(t.calls.fetch[0].init.body)[0].burnIntent.spec.salt);
    expect(t.calls.invalidate).toBe(1);
    expect(t.calls.toasts.some(([m]) => /Ready to mint on destination chain/.test(m))).toBe(true);
  });

  it('[CHAR] cross-domain transfer maps chain → Gateway domain and picks the destination token', async () => {
    const t = runSend({ destChain: 8453 });
    await t.run();
    const s = typed(t.calls).message.spec;
    expect(s.sourceDomain).toBe(26);
    expect(s.destinationDomain).toBe(6);
    expect(s.destinationToken).toBe(pad32('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'));
  });

  it('[CHAR] decimals: USDC 6 and cirBTC 8, exact BigInt, and the cirBTC fee cap differs', async () => {
    const a = runSend({ amt: '0.000001' }); await a.run();
    expect(typed(a.calls).message.spec.value).toBe('1');
    const b = runSend({ asset: 'cirBTC', amt: '0.00000001' }); await b.run();
    expect(typed(b.calls).message.spec.value).toBe('1');
    expect(typed(b.calls).message.maxFee).toBe('2100');
    const c = runSend({ amt: '1234567.123456' }); await c.run();
    expect(typed(c.calls).message.spec.value).toBe('1234567123456');
  });

  it('[CHAR] rejects missing wallet / recipient / amount / provider before any signature or request', async () => {
    const cases = [
      [{ wallet: null }, 'no_wallet'], [{ recip: '' }, 'no_recipient'],
      [{ recip: 'abc' }, 'invalid_recipient'], [{ recip: '0x12' }, 'invalid_recipient'], [{ recip: '0x' + 'a'.repeat(70) }, 'invalid_recipient'], [{ recip: 'vitalik.eth' }, 'invalid_recipient'],
      [{ recip: '0x' + '0'.repeat(40) }, 'zero_address'],
      [{ amt: 'abc' }, 'invalid_amount'], [{ amt: '' }, 'invalid_amount'], [{ amt: '-1' }, 'invalid_amount'], [{ amt: '1e3' }, 'invalid_amount'], [{ amt: ' ' }, 'invalid_amount'],
      [{ amt: '0' }, 'amount_too_small'], [{ noProvider: true }, 'no_provider'],
    ];
    for (const [o, err] of cases) {
      const t = runSend(o);
      const r = await t.run();
      expect(r.status, JSON.stringify(o)).toBe('error');
      expect(r.error, JSON.stringify(o)).toBe(err);
      expect(t.calls.sign).toHaveLength(0);
      expect(t.calls.fetch).toHaveLength(0);
    }
  });

  it('[CHAR] unsupported asset/chain combinations fail before signing', async () => {
    const cases = [[{ asset: 'cirBTC', chain: 42161 }, 'unsupported_src_chain'], [{ asset: 'EURC', destChain: 137 }, 'unsupported_dst_chain'], [{ asset: 'DAI' }, 'unsupported_token'], [{ chain: 56 }, 'unsupported_src_chain']];
    for (const [o, err] of cases) {
      const t = runSend(o);
      const r = await t.run();
      expect(r.error).toBe(err);
      expect(t.calls.sign).toHaveLength(0);
    }
  });
});

describe('saExecGateway — outcomes and failure classification [CHAR]', () => {
  const resp = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

  it('[CHAR] wallet signature rejection (4001 / "rejected") → user_rejected, nothing is submitted', async () => {
    for (const e of [Object.assign(new Error('x'), { code: 4001 }), new Error('User rejected the request')]) {
      const t = runSend({ signImpl: () => { throw e; } });
      expect(await t.run()).toEqual({ status: 'error', error: 'user_rejected' });
      expect(t.calls.fetch).toHaveLength(0);
    }
  });

  it('[CHAR] empty signature → no_signature (no submission)', async () => {
    const t = runSend({ signImpl: () => '' });
    expect(await t.run()).toEqual({ status: 'error', error: 'no_signature' });
    expect(t.calls.fetch).toHaveLength(0);
  });

  it('[CHAR] 5xx and 429 are "ambiguous" and carry the salt (caller must not blindly retry)', async () => {
    for (const st of [500, 503, 429]) {
      const t = runSend({ fetchImpl: resp(st, 'upstream') });
      const r = await t.run();
      expect(r.status).toBe('ambiguous');
      expect(r.error).toBe('server_' + st);
      expect(r.salt).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  it('[CHAR] definitive 4xx surfaces the API message as an error', async () => {
    const t = runSend({ fetchImpl: resp(400, { message: 'insufficient balance' }) });
    expect(await t.run()).toEqual({ status: 'error', error: 'insufficient balance' });
  });

  it('[CHAR] the send button is re-enabled and relabelled after every outcome', async () => {
    const t = runSend({ fetchImpl: resp(400, { message: 'x' }) });
    await t.run();
    expect(t.els['sa-send-btn'].disabled).toBe(false);
    expect(t.els['sa-send-btn-content'].innerHTML).toContain('Send Asset');
  });

  it('[SEC] the signed address is the one captured at call time, even if the wallet changes mid-flight', async () => {
    const t = runSend({ signImpl: async () => { t.sandbox.walletAddress = '0x' + '9'.repeat(40); return '0x' + 'cd'.repeat(65); } });
    await t.run();
    expect(t.calls.sign[0].params[0]).toBe(W);
    expect(typed(t.calls).message.spec.sourceDepositor).toBe(pad32(W));
  });

  it('[SEC] amounts never pass through Number for the value that is signed', async () => {
    const t = runSend({ amt: '9007199254.740993' });          // not representable as a double with 6 decimals
    await t.run();
    expect(typed(t.calls).message.spec.value).toBe('9007199254740993');
  });
});

describe('saExecGateway — KNOWN LIMITATIONS found by the audit [LK]', () => {
  const resp = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });

  it('[FIXED-1] the executor itself validates the recipient (format + zero address) before anything is signed', async () => {
    for (const recip of ['0x12', '0x' + 'a'.repeat(70), '0x' + '0'.repeat(40)]) {
      const t = runSend({ recip });
      const r = await t.run();
      expect(r.status).toBe('error');
      expect(t.calls.sign).toHaveLength(0);
    }
  });

  it('[FIXED-2] a 200 response whose body is an ARRAY (the GatewaySpendService / proxy shape) is accepted as pending', async () => {
    const t = runSend({ fetchImpl: resp(200, [{ transferId: 'tr-9', attestation: { payload: '0xp', signature: '0xs' } }]) });
    const r = await t.run();
    expect(r).toMatchObject({ status: 'pending', transferId: 'tr-9', attestation: '0xp', operatorSig: '0xs' });
  });

  it('[CHAR] a 409 from the proxy (salt already reserved) is "ambiguous / already_submitted" and never resubmitted', async () => {
    const t = runSend({ fetchImpl: resp(409, { error: 'already_submitted' }) });
    const r = await t.run();
    expect(r).toMatchObject({ status: 'ambiguous', error: 'already_submitted' });
    expect(t.calls.fetch).toHaveLength(1);
  });

  it('[CHAR] "blocked:true" (salt could not be reserved) is a definitive NOT-submitted error, a bare 503 stays ambiguous', async () => {
    const blocked = runSend({ fetchImpl: resp(503, { error: 'kv_unavailable', blocked: true }) });
    expect(await blocked.run()).toMatchObject({ status: 'error', error: 'kv_unavailable' });
    const passthrough = runSend({ fetchImpl: resp(503, { error: 'upstream' }) });
    expect(await passthrough.run()).toMatchObject({ status: 'ambiguous', error: 'server_503' });
  });

  it('[LK-4] a network failure AFTER signing is classified "error", not "ambiguous" (the request may have reached Circle)', async () => {
    const t = runSend({ fetchImpl: () => { throw new TypeError('Failed to fetch'); } });
    const r = await t.run();
    expect(r.status).toBe('error');
    expect(r.salt).toBeUndefined();
  });

  it('[LK-5] there is still no client-side lock: two concurrent calls sign and submit twice, each with its OWN fresh identity key and salt', async () => {
    let n = 0;
    const t = runSend({ intentImpl: async () => ({ ok: true, status: 200, json: async () => ({ idempotencyKey: 'gw-key-' + (++n) }) }) });
    const [a, b] = await Promise.all([t.run(), t.run()]);
    expect(t.calls.sign).toHaveLength(2);
    expect(t.calls.fetch).toHaveLength(2);
    expect(a.salt).not.toBe(b.salt);
    const keys = t.calls.fetch.map((c) => JSON.parse(c.init.body)[0].idempotencyKey);
    expect(new Set(keys).size).toBe(2);                    // the server can only dedup a RETRY of the same intent, not a double click
  });

  it('[FIXED-6] amounts with more decimals than the token supports are rejected, never truncated', async () => {
    const t = runSend({ amt: '1.1234567' });
    expect(await t.run()).toEqual({ status: 'error', error: 'amount_too_precise' });
    expect(t.calls.sign).toHaveLength(0);
  });

  it('[LK-7] testnet chain ids are still mapped; a pure-testnet transfer uses the testnet API directly, a MIXED one is blocked', async () => {
    const t = runSend({ chain: 11155111, destChain: 11155111 });
    await t.run();
    expect(t.calls.fetch[0].url).toBe('https://gateway-api-testnet.circle.com/v1/transfer');
    const mixed = runSend({ chain: 5042, destChain: 11155111 });
    expect(await mixed.run()).toEqual({ status: 'error', error: 'mainnet_testnet_mismatch' });
    expect(mixed.calls.sign).toHaveLength(0);
  });

  it('[LK-8] the source domain comes from the ACTIVE chain, and the executor does not check the Gateway balance on that domain first', async () => {
    const t = runSend({ chain: 1, destChain: 5042 });
    await t.run();
    expect(typed(t.calls).message.spec.sourceDomain).toBe(0);
    expect(t.calls.aux.concat(t.calls.fetch.map((c) => c.url)).some((u) => /balances/.test(u))).toBe(false);   // no balance pre-check
  });
});

describe('Mint and settlement wiring (static evidence) [SEC]', () => {
  it('[LK-9 / P0] the Send Assets dispatcher calls saExecGateway() and discards the result, so no mint can ever follow', () => {
    const i = html.indexOf('saDispatchSend = function() {');
    expect(i).toBeGreaterThan(-1);
    const body = html.slice(i, html.indexOf('};', i) + 2);
    expect(body).toContain('if (_saGwOrigin && !_saCPNMode) {\n    saExecGateway();');
    expect(body).not.toMatch(/await\s+saExecGateway|=\s*saExecGateway|\.then\(/);
  });

  it('[CHAR] the only caller that acts on the attestation is UBScreen.execSend → _execGatewayMint', () => {
    const callers = [...html.matchAll(/_execGatewayMint\(/g)].length;
    expect(callers).toBe(2);                                                         // definition + one call
    const mintCalls = [...html.matchAll(/saExecGateway\(\)/g)].length;
    expect(mintCalls).toBeGreaterThanOrEqual(2);
  });

  it('[CHAR] GatewaySpendService is NOT loaded by index.html and has no runtime consumer except a guarded Bridge probe', () => {
    expect(html).not.toMatch(/<script[^>]+GatewaySpendService/i);
    const uses = [...html.matchAll(/GatewaySpendService/g)].length;
    expect(uses).toBeGreaterThan(0);
    expect(html).toContain("typeof window.GatewaySpendService !== 'undefined'");
  });

  it('[FIXED-4] the production executor submits mainnet transfers to the server-side idempotency proxy (testnet keeps the direct API)', () => {
    const fn = extractFn('saExecGateway');
    expect(fn).toContain("'/api/gateway/transfer'");
    expect(fn).toContain("GW_API_BASE + '/v1/transfer'");     // testnet branch only
    expect(fn).toContain('/api/gateway/health');
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
// _execGatewayMint
// ═════════════════════════════════════════════════════════════════════════════════════════════
function runMint(o = {}) {
  const calls = { requests: [] };
  const ethereum = {
    chainId: o.walletChain || '0x13b2',
    request: async (req) => {
      calls.requests.push(req);
      if (req.method === 'wallet_switchEthereumChain') { if (o.switchFails) throw Object.assign(new Error('nope'), { code: 4902 }); return null; }
      if (req.method === 'eth_sendTransaction') return o.noHash ? null : '0x' + 'ee'.repeat(32);
      return null;
    },
  };
  class BrowserProvider {
    constructor() {}
    async getFeeData() { return o.fee || { maxFeePerGas: 5n * 10n ** 9n, maxPriorityFeePerGas: 10n ** 9n }; }
    async getTransactionReceipt() { return o.receipt === undefined ? { status: 1 } : o.receipt; }
  }
  const sandbox = { window: { ethereum }, ethers: { BrowserProvider }, walletAddress: W, activeChainId: 5042, setTimeout: (fn) => { fn(); return 0; }, String, BigInt, parseInt };
  vm.createContext(sandbox);
  vm.runInContext(extractFn('_execGatewayMint'), sandbox);
  return { calls, run: (opts) => sandbox._execGatewayMint(opts) };
}
const ATT = '0x' + 'aa'.repeat(100), SIG = '0x' + 'bb'.repeat(65);

describe('_execGatewayMint [CHAR]/[SEC]', () => {
  it('[CHAR] sends gatewayMint to the GatewayMinter with value 0 from the connected wallet', async () => {
    const t = runMint();
    const res = await t.run({ attestation: ATT, signature: SIG, destChainId: 5042 });
    expect(res).toMatchObject({ status: 'confirmed', txHash: '0x' + 'ee'.repeat(32) });
    const tx = t.calls.requests.find((r) => r.method === 'eth_sendTransaction').params[0];
    expect(tx.to.toLowerCase()).toBe('0x2222222d7164433c4c09b0b0d809a9b52c04c205');
    expect(tx.from).toBe(W);
    expect(tx.value).toBe('0x0');
    expect(t.calls.requests.some((r) => r.method === 'wallet_switchEthereumChain')).toBe(false);
  });

  it('[SEC] the hand-rolled calldata equals ethers ABI encoding of gatewayMint(bytes,bytes)', async () => {
    for (const [a, s] of [[ATT, SIG], ['0xaabb', '0xccdd'], ['0x' + 'ab'.repeat(33), '0x' + 'cd'.repeat(64)]]) {
      const t = runMint();
      await t.run({ attestation: a, signature: s, destChainId: 5042 });
      const data = t.calls.requests.find((r) => r.method === 'eth_sendTransaction').params[0].data;
      const iface = new ethers.Interface(['function gatewayMint(bytes attestationPayload, bytes signature)']);
      expect(data).toBe(iface.encodeFunctionData('gatewayMint', [a, s]));
    }
  });

  it('[CHAR] switches the wallet to the destination chain first, and aborts if the switch fails', async () => {
    const t = runMint({ walletChain: '0x1' });
    await t.run({ attestation: ATT, signature: SIG, destChainId: 5042 });
    const sw = t.calls.requests.find((r) => r.method === 'wallet_switchEthereumChain');
    expect(sw.params[0].chainId).toBe('0x13b2');
    const bad = runMint({ walletChain: '0x1', switchFails: true });
    await expect(bad.run({ attestation: ATT, signature: SIG, destChainId: 5042 })).rejects.toThrow(/Chain switch to chainId=5042 failed/);
    expect(bad.calls.requests.some((r) => r.method === 'eth_sendTransaction')).toBe(false);
  });

  it('[SEC] refuses to send without an attestation or an operator signature', async () => {
    const t = runMint();
    await expect(t.run({ attestation: '', signature: SIG, destChainId: 5042 })).rejects.toThrow(/Missing attestation/);
    await expect(t.run({ attestation: ATT, signature: 'x', destChainId: 5042 })).rejects.toThrow(/Missing operator signature/);
    expect(t.calls.requests.some((r) => r.method === 'eth_sendTransaction')).toBe(false);
  });

  it('[SEC] enforces a 20 gwei fee floor on every chain', async () => {
    const t = runMint({ fee: { maxFeePerGas: 1n, maxPriorityFeePerGas: 0n } });
    await t.run({ attestation: ATT, signature: SIG, destChainId: 5042 });
    const tx = t.calls.requests.find((r) => r.method === 'eth_sendTransaction').params[0];
    expect(BigInt(tx.maxFeePerGas)).toBe(20n * 10n ** 9n);
    expect(BigInt(tx.maxPriorityFeePerGas)).toBe(1500000000n);
  });

  it('[CHAR] a reverted receipt (status 0 / "0x0") is returned as status "failed" (never as success)', async () => {
    for (const st of [0, '0x0']) {
      const t = runMint({ receipt: { status: st } });
      expect(await t.run({ attestation: ATT, signature: SIG, destChainId: 5042 })).toMatchObject({ status: 'failed', txHash: '0x' + 'ee'.repeat(32) });
    }
    const ok = runMint({ receipt: { status: '0x1' } });
    expect(await ok.run({ attestation: ATT, signature: SIG, destChainId: 5042 })).toMatchObject({ status: 'confirmed' });
  });

  it('[FIXED-10] if no receipt ever appears the result is "pending" (inconclusive), never a success', async () => {
    const t = runMint({ receipt: null });
    expect(await t.run({ attestation: ATT, signature: SIG, destChainId: 5042 })).toEqual({ status: 'pending', txHash: '0x' + 'ee'.repeat(32) });
    const weird = runMint({ receipt: { status: 'unknown' } });
    expect((await weird.run({ attestation: ATT, signature: SIG, destChainId: 5042 })).status).toBe('pending');
  });

  it('[LK-11 / P1] the mint is never cross-checked against the intended recipient/amount, and the attestation is not persisted if the mint fails', async () => {
    const fn = extractFn('_execGatewayMint');
    expect(fn).not.toMatch(/localStorage|sessionStorage|Store\./);
    expect(fn).not.toMatch(/MintSucceeded|logs|decode|recipient/i);
  });

  it('[LK-12 / P2] a mint after a chain switch never switches the wallet back to the original chain', () => {
    const fn = extractFn('_execGatewayMint');
    expect(fn.match(/wallet_switchEthereumChain/g)).toHaveLength(1);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
// ubGwDepExecute — Gateway deposit
// ═════════════════════════════════════════════════════════════════════════════════════════════
function runDeposit(o = {}) {
  const calls = { status: [], approve: [], deposit: [], timers: [], noted: [], fetchBal: 0, validate: 0 };
  const els = { 'ub-gw-dep-amt': { value: o.amt === undefined ? '10.5' : o.amt }, 'ub-gw-dep-confirm': { textContent: '', disabled: false } };
  const params = o.params || { gatewayWallet: '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE', tokenAddress: '0x3600000000000000000000000000000000000000', decimals: 6, chainId: 5042, chainName: 'Arc Mainnet', token: 'USDC' };
  const ERC = ['function approve(address spender, uint256 amount) returns (bool)', 'function balanceOf(address account) view returns (uint256)'];
  const GW = ['function deposit(address token, uint256 value)'];
  class Contract {
    constructor(addr, abi) { this.addr = addr; this.abi = abi; }
    async approve(spender, raw) { calls.approve.push([this.addr, spender, raw]); if (o.approveImpl) return o.approveImpl(); return { wait: async () => ({}) }; }
    async deposit(token, raw) { calls.deposit.push([this.addr, token, raw]); if (o.depositImpl) return o.depositImpl(); return { wait: async () => (o.receiptImpl ? o.receiptImpl() : { hash: '0x' + 'dd'.repeat(32) }) }; }
  }
  class BrowserProvider {
    async getSigner() { return { getAddress: async () => o.signerAddr || W }; }
    async getNetwork() { return { chainId: BigInt(o.netChain || 5042) }; }
  }
  const sandbox = {
    _ubGwDep: { token: 'USDC', chainId: 5042, chainName: 'Arc Mainnet', params: o.noParams ? null : params, walletBal: o.bal === undefined ? '100' : o.bal, executing: false, step: '' },
    document: { getElementById: (id) => els[id] || null },
    _ubGwDepSetStatus: (cls, msg) => calls.status.push([cls, msg]),
    _ubGwDepValidate: () => { calls.validate++; },
    _GW_ERC20_ABI: ERC, _GW_WALLET_ABI: GW,
    ethers: { BrowserProvider, Contract },
    window: { ethereum: {}, CapitalHub: { noteDeposit: (x) => calls.noted.push(x) } },
    setTimeout: (fn, ms) => { calls.timers.push(ms); calls.lastTimer = fn; return 0; },
    ubGatewayFetch: () => { calls.fetchBal++; },
    String, BigInt, Number,
  };
  sandbox.window.ethereum = {};
  if (o.noProvider) sandbox.window = { CapitalHub: sandbox.window.CapitalHub };
  vm.createContext(sandbox);
  vm.runInContext(extractFn('_ubGwDepStrToAtomic') + '\n' + extractFn('ubGwDepExecute'), sandbox);
  return { sandbox, calls, els, run: () => sandbox.ubGwDepExecute() };
}

describe('ubGwDepExecute — Gateway deposit [CHAR]/[SEC]', () => {
  it('[CHAR] valid deposit: exact approval, then GatewayWallet.deposit, in that order, with the same BigInt amount', async () => {
    const t = runDeposit();
    await t.run();
    expect(t.calls.approve).toEqual([['0x3600000000000000000000000000000000000000', '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE', 10500000n]]);
    expect(t.calls.deposit).toEqual([['0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE', '0x3600000000000000000000000000000000000000', 10500000n]]);
    expect(t.calls.status.map((s) => s[0])).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'sent']);
  });

  it('[CHAR] "sent" distinguishes on-chain confirmation from the Gateway credit, and refreshes the shared balance after 3 s', async () => {
    const t = runDeposit();
    await t.run();
    const last = t.calls.status[t.calls.status.length - 1];
    expect(last[1]).toContain('Deposit confirmed on-chain');
    expect(last[1]).toContain('Gateway balance updates after finality');
    expect(t.calls.timers).toContain(3000);
    t.calls.lastTimer();
    expect(t.calls.fetchBal).toBe(1);
  });

  it('[CHAR] the Capital Hub observer is notified once, with the real tx hash and the typed amount', async () => {
    const t = runDeposit();
    await t.run();
    expect(t.calls.noted).toEqual([{ token: 'USDC', chainId: 5042, chainName: 'Arc Mainnet', amount: '10.5', txHash: '0x' + 'dd'.repeat(32) }]);
  });

  it('[SEC] invalid, zero, over-precise or over-balance amounts never reach the wallet', async () => {
    for (const [amt, msg] of [['abc', /valid amount/], ['0', /valid amount/], ['-1', /valid amount/], ['1e3', /valid amount/], ['1.1234567', /Invalid amount\. USDC supports up to 6 decimal/], ['100.000001', /Insufficient balance/], ['', /valid amount/]]) {
      const t = runDeposit({ amt });
      await t.run();
      expect(t.calls.approve, amt).toHaveLength(0);
      expect(t.calls.status[0][0]).toBe('error');
      expect(t.calls.status[0][1]).toMatch(msg);
    }
  });

  it('[SEC] uses the exact amount as allowance (never an unlimited approval)', async () => {
    const t = runDeposit({ amt: '1' });
    await t.run();
    expect(t.calls.approve[0][2]).toBe(1000000n);
  });

  it('[SEC] refuses when the wallet is on a different network than the deposit target (no automatic switch)', async () => {
    const t = runDeposit({ netChain: 1 });
    await t.run();
    expect(t.calls.approve).toHaveLength(0);
    expect(t.calls.status.pop()[1]).toMatch(/Wrong network\. Switch to Arc Mainnet/);
    expect(t.sandbox._ubGwDep.executing).toBe(false);
  });

  it('[SEC] wallet rejection becomes a clear message and unlocks the form', async () => {
    const t = runDeposit({ approveImpl: () => { throw Object.assign(new Error('user rejected action'), { code: 4001 }); } });
    await t.run();
    expect(t.calls.status.pop()).toEqual(['error', 'Transaction rejected in wallet.']);
    expect(t.sandbox._ubGwDep.executing).toBe(false);
    expect(t.calls.deposit).toHaveLength(0);
    expect(t.calls.noted).toHaveLength(0);
  });

  it('[SEC] a reverted deposit is an error and is never reported to the journal', async () => {
    const t = runDeposit({ receiptImpl: () => { throw new Error('transaction execution reverted'); } });
    await t.run();
    expect(t.calls.status.pop()[0]).toBe('error');
    expect(t.calls.noted).toHaveLength(0);
    expect(t.calls.timers).not.toContain(3000);
  });

  it('[SEC] a second click while a deposit is running is ignored (no second approval)', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const t = runDeposit({ approveImpl: async () => ({ wait: () => gate }) });
    const first = t.run();
    await new Promise((r) => setImmediate(r));
    const second = await t.run();
    expect(second).toBeUndefined();
    release({});
    await first;
    expect(t.calls.approve).toHaveLength(1);
    expect(t.calls.deposit).toHaveLength(1);
  });

  it('[SEC] needs loaded parameters and a Web3 provider', async () => {
    const a = runDeposit({ noParams: true }); await a.run();
    expect(a.calls.status[0][1]).toMatch(/Parameters not loaded/);
    const b = runDeposit({ noProvider: true }); await b.run();
    expect(b.calls.status[0][1]).toMatch(/No Web3 provider/);
    expect(b.calls.approve).toHaveLength(0);
  });

  it('[LK-13 / P2] the signer address is read but never compared with the wallet the balance was validated for', async () => {
    const t = runDeposit({ signerAddr: '0x' + '9'.repeat(40) });
    await t.run();
    expect(t.calls.deposit).toHaveLength(1);
    expect(extractFn('ubGwDepExecute')).not.toMatch(/signerAddr\s*(!==|===|\.toLowerCase)/);
  });

  it('[LK-14 / P3] the allowance is never read: approve is always sent, and a leftover exact allowance remains if the deposit step fails', async () => {
    const t = runDeposit({ depositImpl: () => { throw new Error('boom'); } });
    await t.run();
    expect(t.calls.approve).toHaveLength(1);
    expect(extractFn('ubGwDepExecute')).not.toContain('allowance');
  });

  it('[LK-15 / P3] no gas estimate is produced; the summary only says "Estimated after network switch"', () => {
    expect(extractFn('ubGwDepExecute')).not.toContain('estimateGas');
    expect(html).toContain('Estimated after network switch');
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
// Balances: shared Gateway cache, isolation, staleness
// ═════════════════════════════════════════════════════════════════════════════════════════════
function balSandbox(cache, wallet = W) {
  const sandbox = { _ubGwCache: cache, walletAddress: wallet, _UB_GW_ASSETS: [{ token: 'USDC', sym: '$', dec: 6 }, { token: 'EURC', sym: '€', dec: 6 }, { token: 'cirBTC', sym: '₿', dec: 8 }], Date, String, Array };
  vm.createContext(sandbox);
  vm.runInContext(extractFn('_ubGwAddStr') + '\n' + extractFn('ubGetGatewayBalance'), sandbox);
  return sandbox;
}
const fresh = (data, over = {}) => ({ data, ts: Date.now(), addr: W, status: 'ok', ...over });

describe('Gateway balance cache — isolation and staleness [SEC]', () => {
  it('[SEC] sums per-domain rows with exact decimal strings (cirBTC 8 decimals)', () => {
    const s = balSandbox(fresh({ cirBTC: [{ balance: '0.00000001' }, { balance: '0.00000002' }, { balance: '1.5' }], USDC: [{ balance: '1000000.000001' }, { balance: '0.000001' }] }));
    expect(s.ubGetGatewayBalance('cirBTC')).toBe('1.50000003');
    expect(s.ubGetGatewayBalance('USDC')).toBe('1000000.000002');
  });
  it('[SEC] a failed / idle / loading / stale cache is NULL, never "0"', () => {
    for (const st of ['error', 'idle', 'loading', 'empty']) expect(balSandbox(fresh({ USDC: [{ balance: '5' }] }, { status: st })).ubGetGatewayBalance('USDC')).toBeNull();
    expect(balSandbox(fresh({ USDC: [{ balance: '5' }] }, { ts: Date.now() - 91000 })).ubGetGatewayBalance('USDC')).toBeNull();
    expect(balSandbox(fresh({ USDC: [{ balance: '5' }] }, { ts: Date.now() - 60000 })).ubGetGatewayBalance('USDC')).toBe('5');
  });
  it('[SEC] a cache that belongs to another wallet is not readable (case-insensitive match for the same wallet)', () => {
    expect(balSandbox(fresh({ USDC: [{ balance: '5' }] }, { addr: '0x' + '3'.repeat(40) })).ubGetGatewayBalance('USDC')).toBeNull();
    expect(balSandbox(fresh({ USDC: [{ balance: '5' }] }, { addr: W.toUpperCase().replace('0X', '0x') })).ubGetGatewayBalance('USDC')).toBe('5');
  });
  it('[CHAR] an asset with an empty row list is a real zero; an asset missing from the payload is also "0" (errors are only visible in data.errors)', () => {
    expect(balSandbox(fresh({ USDC: [] })).ubGetGatewayBalance('USDC')).toBe('0');
    expect(balSandbox(fresh({ USDC: [{ balance: '1' }], errors: { EURC: 'x' }, EURC: null })).ubGetGatewayBalance('EURC')).toBe('0');   // LK-16 (P2): asset error reads as zero here
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
// Parameter endpoint and cross-source consistency
// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('Gateway parameters: endpoint and table consistency [SEC]', () => {
  it('[SEC] /api/gateway/deposit-params only serves Circle mainnet chains and the published GatewayWallet', async () => {
    const { onRequestGet } = await import('../functions/api/gateway/deposit-params.js');
    const call = async (q) => { const r = await onRequestGet({ request: new Request('https://x.test/api/gateway/deposit-params?' + q) }); return { status: r.status, body: await r.json() }; };
    const ok = await call('token=USDC&chainId=1');
    expect(ok.status).toBe(200);
    expect(ok.body.gatewayWallet).toBe('0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE');
    expect(ok.body).toMatchObject({ decimals: 6, domain: 0, chainName: 'Ethereum' });
    expect((await call('token=cirBTC&chainId=5042')).body.decimals).toBe(8);
    for (const q of ['token=USDC&chainId=11155111', 'token=USDC&chainId=5042002', 'token=USDC&chainId=2999', 'token=DAI&chainId=1', 'token=USDC&chainId=0']) expect((await call(q)).status, q).toBe(400);
    expect((await call('token=cirBTC&chainId=8453')).status).toBe(422);
    expect((await call('token=EURC&chainId=480')).status).toBe(422);
  });

  it('[CHAR] token addresses that appear in both the executor and the parameter endpoint are identical (case-insensitive)', async () => {
    const src = fs.readFileSync(path.join(root, 'functions/api/gateway/deposit-params.js'), 'utf8');
    const exec = extractFn('saExecGateway');
    const tokens = {};
    for (const asset of ['USDC', 'EURC', 'cirBTC']) {
      const blk = new RegExp(asset + ':\\s*\\{([\\s\\S]*?)\\n\\s*\\},', 'm').exec(exec.slice(exec.indexOf('var GW_TOKENS')));
      tokens[asset] = {};
      for (const m of blk[1].matchAll(/(\d+):\s*\{\s*address:\s*'(0x[0-9a-f]{40})'/g)) tokens[asset][m[1]] = m[2];
    }
    const mod = await import('../functions/api/gateway/deposit-params.js');
    const diffs = [];
    for (const asset of Object.keys(tokens)) for (const [chain, addr] of Object.entries(tokens[asset])) {
      const r = await mod.onRequestGet({ request: new Request(`https://x.test/p?token=${asset}&chainId=${chain}`) });
      if (r.status === 200) { const b = await r.json(); expect(b.tokenAddress.toLowerCase(), asset + ':' + chain).toBe(addr); }
      else diffs.push(asset + ':' + chain);
    }
    // executor-only entries (not offered by the deposit endpoint): testnets, Sei, and cirBTC on Base  → LK-17 (P2)
    expect(diffs).toContain('cirBTC:8453');
    expect(diffs).toContain('USDC:11155111');
    expect(src).not.toContain('11155111');
  });

  it('[CHAR] the executor and GatewaySpendService build the same BurnIntent for the same inputs (excluding the random salt)', async () => {
    const GSS = (await import('../shared/GatewaySpendService.js')).default;
    const t = runSend({ destChain: 8453, amt: '3.5' });
    await t.run();
    const exec = typed(t.calls).message;
    const svc = GSS.buildBurnIntent({ token: 'USDC', srcChainId: 5042, dstChainId: 8453, depositor: W, recipient: R }, 3500000n, 2010000n, exec.spec.salt);
    const norm = (x) => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
    expect(norm(svc.spec)).toEqual(exec.spec);
    expect(String(svc.maxFee)).toBe(exec.maxFee);
    expect(String(svc.maxBlockHeight)).toBe(exec.maxBlockHeight);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
// Isolation between capital sources and environments
// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('Gateway contract addresses are consistent across every copy [SEC]', () => {
  it('[SEC] GatewayWallet and GatewayMinter are identical (case-insensitive) in the executor, the mint helper, the deposit endpoint and GatewaySpendService', async () => {
    const WALLET = '0x77777777dcc4d5a8b6e418fd04d8997ef11000ee', MINTER = '0x2222222d7164433c4c09b0b0d809a9b52c04c205';
    const exec = extractFn('saExecGateway'), mint = extractFn('_execGatewayMint');
    expect(/GW_WALLET_ADDR\s*=\s*'(0x[0-9a-fA-F]{40})'/.exec(exec)[1].toLowerCase()).toBe(WALLET);
    expect(/GW_MINTER_ADDR\s*=\s*'(0x[0-9a-fA-F]{40})'/.exec(exec)[1].toLowerCase()).toBe(MINTER);
    expect(/MINTER_ADDR\s*=\s*'(0x[0-9a-fA-F]{40})'/.exec(mint)[1].toLowerCase()).toBe(MINTER);
    const GSS = (await import('../shared/GatewaySpendService.js')).default;
    expect(GSS.GW_WALLET.toLowerCase()).toBe(WALLET);
    expect(GSS.GW_MINTER.toLowerCase()).toBe(MINTER);
    const dp = fs.readFileSync(path.join(root, 'functions/api/gateway/deposit-params.js'), 'utf8');
    expect(/GATEWAY_WALLET\s*=\s*'(0x[0-9a-fA-F]{40})'/.exec(dp)[1].toLowerCase()).toBe(WALLET);
  });
  it('[LK-19 / P3] the addresses are duplicated by hand in four places and none comes from config/contracts.js', () => {
    expect(fs.readFileSync(path.join(root, 'config/contracts.js'), 'utf8')).not.toMatch(/GatewayWallet|GatewayMinter|0x7777777/i);
  });
});

describe('Capital isolation [SEC]', () => {
  it('[SEC] Gateway balances come from /api/gateway/balances per wallet; Vault balances come from VaultStore — the Capital Hub never sums them', () => {
    const hub = fs.readFileSync(path.join(root, 'shared/capitalHub.js'), 'utf8');
    expect(hub).toContain('_ubGwCache');
    expect(hub).toContain('VaultStore');
    const ui = fs.readFileSync(path.join(root, 'shared/capitalHubUI.js'), 'utf8');
    expect(ui).toMatch(/not (added|included)|never (added|summed)|separate/i);
  });
  it('[SEC] the Gateway balances proxy validates the address and never sends a secret', () => {
    const src = fs.readFileSync(path.join(root, 'functions/api/gateway/balances.js'), 'utf8');
    expect(src).toContain('/^0x[0-9a-fA-F]{40}$/');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/Authorization|api[_-]?key|secret/i);
  });
  it('[FIXED-18] Capital Hub reconciliation and the mainnet executor now share the same server record (/api/gateway/transfer)', () => {
    const hub = fs.readFileSync(path.join(root, 'shared/capitalHub.js'), 'utf8');
    expect(hub).toContain('/api/gateway/transfer');
    expect(extractFn('saExecGateway')).toContain("'/api/gateway/transfer'");
  });
});
