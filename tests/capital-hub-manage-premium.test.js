/**
 * UI-1.0.2 - Capital Hub Manage Funds premium refinement.
 *
 * Behavioral tests run the REAL shared/capitalHubManage.js inside a vm sandbox with stubbed executors
 * (no network, no wallet, no money) and read the Execution steps from the HTML the module renders.
 * The steps must move ONLY on real executor / journal events: never on a timer, never on typing.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const MANAGE = read('shared/capitalHubManage.js');
const HTML = read('index.html');

function loadManage() {
  const listeners = [];
  const ops = [];
  const calls = { rpc: [], exec: [], mint: [], records: [], launch: [] };
  const def = {};
  const defer = (k) => new Promise((r) => { def[k] = r; });
  const btn = { disabled: false, innerHTML: 'x', setAttribute() {}, removeAttribute() {} };
  const CH = {
    ASSETS: ['USDC', 'EURC', 'cirBTC'], DEC: { USDC: 6, EURC: 6, cirBTC: 8 },
    wallet: () => '0x01de5a1b2c3d4e5f60718293a4b5c6d7e8f9687d',
    gateway: () => ({ state: 'ok', assets: { USDC: { rows: [] }, EURC: { rows: [] }, cirBTC: { rows: [] } } }),
    total: () => 50000000n,
    toAtomic: (s, d) => {
      const m = /^(\d+)(?:\.(\d+))?$/.exec(String(s)); if (!m) return null;
      const f = m[2] || ''; if (f.length > d) return null;
      return BigInt(m[1] + f.padEnd(d, '0'));
    },
    fmt: (a, d) => { const s = a.toString().padStart(d + 1, '0'); return (s.slice(0, -d) + '.' + s.slice(-d)).replace(/\.?0+$/, ''); },
    walletBalanceOnChain: async () => ({ atomic: 50000000n }),
    rpcReady: (c) => { calls.rpc.push(c); return defer('rpc'); },
    finishMint: (id) => { calls.mint.push(id); return defer('mint'); },
    record: (o) => { calls.records.push(o.id); const i = ops.findIndex((x) => x.id === o.id); if (i >= 0) ops[i] = Object.assign(ops[i], o); else ops.push(o); },
    ops: () => ops.slice(),
    on: (fn) => listeners.push(fn)
  };
  const UI = {
    esc: (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
    usable: () => true, stateBanner: () => '', skel: () => '', pill: (t) => t, tabs: {},
    render: () => {}, launch: (...a) => calls.launch.push(a)
  };
  const win = { CapitalHub: CH, CapitalHubUI: UI, _UB_GW_DEP_CHAINS: { USDC: [{ id: 5042, name: 'Arc Mainnet' }, { id: 1, name: 'Ethereum' }], EURC: [{ id: 5042, name: 'Arc Mainnet' }], cirBTC: [{ id: 5042, name: 'Arc Mainnet' }] } };
  const sandbox = {
    window: win, console, queueMicrotask, Promise, BigInt, Number, String, Date, JSON, Math,
    document: { getElementById: () => null, querySelector: () => btn, addEventListener() {} },
    setTimeout: () => { throw new Error('timers are not allowed in Manage Funds'); },
    setInterval: () => { throw new Error('timers are not allowed in Manage Funds'); },
    requestAnimationFrame: () => { throw new Error('rAF is not allowed in Manage Funds'); },
    saExecGateway: () => { calls.exec.push(1); return defer('exec'); },
    toast() {}
  };
  vm.createContext(sandbox);
  vm.runInContext(MANAGE, sandbox);
  const html = () => UI.tabs.manage(CH.gateway());
  const states = () => [...html().matchAll(/<li class="ch-step" data-st="(\w+)"/g)].map((m) => m[1]).join(',');
  const resolve = async (k, v) => { def[k](v); for (let i = 0; i < 8; i++) await Promise.resolve(); };
  return { UI, CH, calls, html, states, resolve, listeners, ops, win, btn };
}

const ADDR = '0x1111111111111111111111111111111111111111';
async function prepSend(env, amount = '5') {
  env.UI.qaSelect('send'); env.UI.qaInput('ch-qf-send-amount', amount); env.UI.qaInput('ch-qf-send-to', ADDR);
}
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

describe('[BEHAVIOR] Execution steps are driven only by real events', () => {
  it('is neutral with no operation, and typing never advances a step', () => {
    const e = loadManage();
    e.UI.qaSelect('send');
    expect(e.states()).toBe('idle,idle,idle,idle');
    e.UI.qaInput('ch-qf-send-amount', '5'); e.UI.qaInput('ch-qf-send-to', ADDR);
    expect(e.states()).toBe('idle,idle,idle,idle');
  });

  it('send: Review -> Sign -> Processing -> Confirmed only as the executors report', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    expect(e.states()).toBe('active,idle,idle,idle');                       // preflight running
    await e.resolve('rpc', { ok: true });
    expect(e.states()).toBe('done,active,idle,idle');                       // awaiting signature
    await e.resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x01' });
    expect(e.states()).toBe('done,done,active,idle');                       // attestation received
    await e.resolve('mint', { status: 'confirmed', txHash: '0xabc' });
    await p;
    expect(e.states()).toBe('done,done,done,done');                         // verified settlement only
    expect(e.html()).toContain('data-st="done"');
  });

  it('a finished run returns to neutral as soon as the user edits the form', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    await e.resolve('rpc', { ok: true }); await e.resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x01' });
    await e.resolve('mint', { status: 'confirmed', txHash: '0xabc' }); await p;
    e.UI.qaInput('ch-qf-send-amount', '6');
    expect(e.states()).toBe('idle,idle,idle,idle');
  });

  it('signature rejection marks Sign as failed and does not touch later steps', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    await e.resolve('rpc', { ok: true }); await e.resolve('exec', { status: 'error', error: 'user_rejected' }); await p;
    expect(e.states()).toBe('done,error,idle,idle');
    expect(e.calls.mint.length).toBe(0);
  });

  it('an ambiguous submission is shown as "needs attention", never as success', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    await e.resolve('rpc', { ok: true }); await e.resolve('exec', { status: 'ambiguous', error: 'server_503' }); await p;
    expect(e.states()).toBe('done,warn,idle,idle');
  });

  it('a failed mint marks Processing as failed (no Confirm)', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    await e.resolve('rpc', { ok: true }); await e.resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x02' });
    await e.resolve('mint', { status: 'error', error: 'reverted' }); await p;
    expect(e.states()).toBe('done,done,error,idle');
  });

  it('a submitted-but-unconfirmed mint keeps Confirm neutral', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    await e.resolve('rpc', { ok: true }); await e.resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x03' });
    await e.resolve('mint', { status: 'pending', txHash: '0xfeed' }); await p;
    expect(e.states()).toBe('done,done,active,idle');
  });

  it('a failed destination preflight stops at Review without signing', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    await e.resolve('rpc', { ok: false, error: 'rpc_down' }); await p;
    expect(e.states()).toBe('error,idle,idle,idle');
    expect(e.calls.exec.length).toBe(0);
  });

  it('runs are per action: a send run leaves Withdraw neutral', async () => {
    const e = loadManage(); await prepSend(e);
    const p = e.UI.qaExec('send'); await tick();
    e.UI.qaSelect('withdraw');
    expect(e.states()).toBe('idle,idle,idle,idle');
    await e.resolve('rpc', { ok: false }); await p;
  });

  it('deposit: only the journal (tx on source, then credit evidence) advances the steps', async () => {
    const e = loadManage();
    e.UI.qaSelect('deposit'); e.html(); await tick();                      // render triggers the wallet-balance read (stubbed)
    e.UI.qaInput('ch-qf-deposit-amount', '10'); await tick();
    await e.UI.qaExec('deposit');
    expect(e.calls.launch.length).toBe(1);                                  // the existing deposit window
    expect(e.states()).toBe('active,idle,idle,idle');                       // only Review: nothing else is proven
    e.CH.record({ id: 'dep:0xabc', kind: 'deposit', type: 'Deposit', status: 'Processing', ts: Date.now() + 5 });
    e.listeners.forEach((f) => f());
    expect(e.states()).toBe('done,done,active,idle');                       // source tx confirmed, credit pending
    e.CH.record({ id: 'dep:0xabc', kind: 'deposit', type: 'Deposit', status: 'Confirmed', ts: Date.now() + 5 });
    e.listeners.forEach((f) => f());
    expect(e.states()).toBe('done,done,done,done');                         // credit evidence
  });

  it('an old journal entry from before the run cannot complete a new deposit run', async () => {
    const e = loadManage();
    e.CH.record({ id: 'dep:old', kind: 'deposit', type: 'Deposit', status: 'Confirmed', ts: Date.now() - 100000 });
    e.UI.qaSelect('deposit'); e.html(); await tick();                      // render triggers the wallet-balance read (stubbed)
    e.UI.qaInput('ch-qf-deposit-amount', '10'); await tick();
    await e.UI.qaExec('deposit');
    e.listeners.forEach((f) => f());
    expect(e.states()).toBe('active,idle,idle,idle');
  });

  it('a journal failure / review flag is shown as error / attention', async () => {
    const e = loadManage();
    e.UI.qaSelect('deposit'); e.html(); await tick();                      // render triggers the wallet-balance read (stubbed)
    e.UI.qaInput('ch-qf-deposit-amount', '10'); await tick();
    await e.UI.qaExec('deposit');
    e.CH.record({ id: 'dep:r', kind: 'deposit', type: 'Deposit', status: 'Requires Review', ts: Date.now() + 5 });
    e.listeners.forEach((f) => f());
    expect(e.states()).toBe('done,done,warn,idle');
  });

  it('typing in a text field does not re-render the form (blur must not swallow the button click)', () => {
    const e = loadManage(); let renders = 0; e.UI.render = () => { renders++; };
    e.UI.qaChange('ch-qf-send-amount', '5'); e.UI.qaChange('ch-qf-send-to', ADDR);
    expect(renders).toBe(0);
    e.UI.qaChange('ch-qf-send-asset', 'EURC');
    expect(renders).toBe(1);
  });
});

describe('[PRESERVATION] structure, validation and execution paths are untouched', () => {
  const html = () => loadManage().html();
  it('keeps the five Quick Actions in order, with Deposit selected first', () => {
    const h = html();
    const keys = [...h.matchAll(/data-ch-qa="(\w+)"/g)].map((m) => m[1]);
    expect(keys).toEqual(['deposit', 'send', 'crosschain', 'charge', 'withdraw']);
    expect(h).toMatch(/class="ch-qa on"[^>]*data-ch-qa="deposit"/);
  });
  it('keeps the three-area workspace and the footer line', () => {
    const h = html();
    ['ch-op-form', 'ch-op-det', 'ch-op-steps', 'Transaction details', 'Execution steps', 'Signed by your wallet',
      'Secure execution'].forEach((s) => expect(h).toContain(s));
  });
  it('keeps the validation-driven disabled state of the primary button', () => {
    const h = html();
    expect(h).toMatch(/data-ch-exec="deposit"[^>]*disabled aria-disabled="true"/);
  });
  it('the executors still call the same engines (no new financial call sites)', () => {
    ['saExecGateway({ recipient: recipient', 'CH.finishMint(opId, res.attestation, res.operatorSig, destChainId)', 'CH.rpcReady(destChainId)',
      'CHC.create({'].forEach((s) => expect(MANAGE).toContain(s));
    expect((MANAGE.match(/saExecGateway\(/g) || []).length).toBe(1);       // the single existing call site
    expect(MANAGE).not.toMatch(/\bfetch\(/);
    expect(MANAGE).not.toMatch(/signTypedData|eth_sendTransaction|sendTransaction/);
  });
  it('the step tracker never uses timers or animation frames', () => {
    const a = MANAGE.indexOf('Execution steps: live, evidence-driven'), b = MANAGE.indexOf('UI.tabs.manage = function');
    const region = MANAGE.slice(a, b);
    expect(region.length).toBeGreaterThan(500);
    expect(region).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });
  it('step states are only written from executor events, the journal and form reset', () => {
    const a = MANAGE.indexOf('UI.tabs.manage = function');
    const renderPath = MANAGE.slice(a, MANAGE.indexOf('// -- Interaction', a) > 0 ? MANAGE.indexOf('// -- Interaction', a) : a + 2500);
    expect(renderPath).not.toMatch(/\btrk(Done|Err|End|Reset)?\(/);
  });
});

describe('[CSS] premium block is scoped, accessible and motion-safe', () => {
  const m = /<style id="ch-manage-premium">([\s\S]*?)<\/style>/.exec(HTML);
  const css = m ? m[1].replace(/\/\*[\s\S]*?\*\//g, '') : '';
  it('exists once', () => { expect(m).toBeTruthy(); expect((HTML.match(/id="ch-manage-premium"/g) || []).length).toBe(1); });
  it('every selector is scoped to #trs-capital-hub (no global leakage)', () => {
    const bad = [];
    css.split('\n').forEach((line) => {
      const l = line.trim(); if (!l) return;
      const body = l.startsWith('@media') ? l.slice(l.indexOf('{') + 1) : l;
      if (l.startsWith('@keyframes')) return;
      body.split('}').forEach((part) => {
        const sel = part.slice(0, part.indexOf('{')).trim(); if (!sel) return;
        sel.split(',').forEach((s) => { if (!/#trs-capital-hub/.test(s) && !/^(from|to|\d+%)$/.test(s.trim())) bad.push(s.trim()); });
      });
    });
    expect(bad.filter((s) => !/^(0%|50%|100%)/.test(s))).toEqual([]);
  });
  it('has no !important, no 100vw, no negative margins', () => {
    expect(css).not.toContain('!important'); expect(css).not.toContain('100vw');
    expect(css.replace(/#trs-capital-hub \.ch-sr\{[^}]*\}/, '')).not.toMatch(/margin[^:]*:\s*-/);   // only the standard sr-only rule may use -1px
  });
  it('respects prefers-reduced-motion for the step pulse and transitions', () => {
    expect(css).toMatch(/prefers-reduced-motion:reduce\)\{[^@]*chStepPulse|prefers-reduced-motion:reduce\)\{#trs-capital-hub \.ch-steps\.is-busy/);
  });
  it('defines every step state used by the module', () => {
    ['active', 'done', 'error', 'warn'].forEach((s) => expect(css).toContain('.ch-step[data-st="' + s + '"]'));
  });
  it('uses the official token icons already shipped with the app', () => {
    ['/assets/tokens/usdc-coin.svg', '/assets/tokens/eurc-coin.svg', '/assets/tokens/cirbtc/Logos/PNG/cirBTC_Icon.png'].forEach((s) => expect(MANAGE).toContain(s));
  });
});
