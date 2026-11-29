// Headless check: Manage Funds "Execution steps" follow only REAL executor events (stubbed here, no network).
// Usage: PW_DIR=/tmp/pw bun scripts/ui-verify/manage-steps.mjs [baseUrl]
import path from 'node:path';
const PW = process.env.PW_DIR || '/tmp/pw';
const { chromium } = await import(path.join(PW, 'node_modules/playwright-core/index.mjs'));
const base = process.argv[2] || 'http://localhost:5173/';
const exe = process.env.CHROME || '/tmp/pw/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = []; p.on('pageerror', e => errs.push(String(e).slice(0, 140)));
await p.goto(base, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2800);
const fails = []; const ok = (c, m) => { if (!c) fails.push(m); };
await p.evaluate(() => {
  walletAddress = '0x01dE5a1b2c3d4e5f60718293a4b5c6d7e8f9687d';
  _ubGwCache = { status: 'ok', ts: Date.now(), addr: walletAddress.toLowerCase(), data: { USDC: [{ domain: 26, domainName: 'Arc', balance: '50' }], EURC: [], cirBTC: [] } };
  window.__calls = []; window.__def = {};
  const defer = k => new Promise(r => { window.__def[k] = r; });
  CapitalHub.rpcReady = () => defer('rpc');
  window.saExecGateway = () => defer('exec');
  CapitalHub.finishMint = () => defer('mint');
  CapitalHub.walletBalanceOnChain = async () => ({ atomic: 50000000n });
  showPage('capital-hub');
});
await p.waitForTimeout(400);
const st = () => p.evaluate(() => [...document.querySelectorAll('#ch-steps .ch-step')].map(l => l.dataset.st).join(','));
const busy = () => p.evaluate(() => document.getElementById('ch-steps').classList.contains('is-busy'));
const go = async k => { await p.evaluate(k => { document.querySelector('[data-ch-tab="manage"]').click(); }, k); await p.evaluate(k => document.querySelector('[data-ch-qa="' + k + '"]').click(), k); await p.waitForTimeout(250); };
const fill = async (id, v) => { await p.fill('#' + id, v); await p.waitForTimeout(120); };
const resolve = (k, v) => p.evaluate(([k, v]) => window.__def[k](v), [k, v]);

// neutral at rest
await go('send');
ok(await st() === 'idle,idle,idle,idle', 'send: steps neutral before any operation: ' + await st());
await fill('ch-qf-send-amount', '5'); await fill('ch-qf-send-to', '0x1111111111111111111111111111111111111111');
ok(await st() === 'idle,idle,idle,idle', 'typing does not advance steps');
// run: review -> sign -> processing -> confirmed
await p.click('[data-ch-exec="send"]'); await p.waitForTimeout(150);
ok(await st() === 'active,idle,idle,idle' && await busy(), 'preflight: Review active + busy: ' + await st());
await resolve('rpc', { ok: true }); await p.waitForTimeout(150);
ok(await st() === 'done,active,idle,idle', 'awaiting signature: Review done, Sign active: ' + await st());
await resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x01', transferId: 't1' }); await p.waitForTimeout(150);
ok(await st() === 'done,done,active,idle', 'attestation received: Sign done, Processing active: ' + await st());
await p.screenshot({ path: '/tmp/pw/steps-active.png', clip: { x: 210, y: 240, width: 1230, height: 480 } });
await resolve('mint', { status: 'confirmed', txHash: '0xabcdef0123456789' }); await p.waitForTimeout(200);
ok(await st() === 'done,done,done,done' && !(await busy()), 'mint confirmed: all done: ' + await st());
await p.screenshot({ path: '/tmp/pw/steps-done.png', clip: { x: 210, y: 240, width: 1230, height: 480 } });
// editing after completion resets to neutral
await fill('ch-qf-send-amount', '6');
ok(await st() === 'idle,idle,idle,idle', 'editing after a finished run returns to neutral: ' + await st());

// signature rejected -> error on Sign
await p.click('[data-ch-exec="send"]'); await p.waitForTimeout(100); await resolve('rpc', { ok: true }); await p.waitForTimeout(100);
await resolve('exec', { status: 'error', error: 'user_rejected' }); await p.waitForTimeout(200);
ok(await st() === 'done,error,idle,idle', 'rejection: Sign shows error: ' + await st());
await p.screenshot({ path: '/tmp/pw/steps-error.png', clip: { x: 210, y: 240, width: 1230, height: 480 } });
await fill('ch-qf-send-amount', '7');
// ambiguous -> warn
await p.click('[data-ch-exec="send"]'); await p.waitForTimeout(100); await resolve('rpc', { ok: true }); await p.waitForTimeout(100);
await resolve('exec', { status: 'ambiguous', error: 'server_503' }); await p.waitForTimeout(200);
ok(await st() === 'done,warn,idle,idle', 'ambiguous: Sign shows attention state: ' + await st());
await fill('ch-qf-send-amount', '8');
// mint failure -> error on Processing
await p.click('[data-ch-exec="send"]'); await p.waitForTimeout(100); await resolve('rpc', { ok: true }); await p.waitForTimeout(100);
await resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x02' }); await p.waitForTimeout(100);
await resolve('mint', { status: 'error', error: 'reverted' }); await p.waitForTimeout(200);
ok(await st() === 'done,done,error,idle', 'mint failed: Processing shows error: ' + await st());
await fill('ch-qf-send-amount', '9');
// mint pending (submitted, not confirmed): Confirm must NOT be marked
await p.click('[data-ch-exec="send"]'); await p.waitForTimeout(100); await resolve('rpc', { ok: true }); await p.waitForTimeout(100);
await resolve('exec', { status: 'pending', attestation: '0xaa', operatorSig: '0xbb', salt: '0x03' }); await p.waitForTimeout(100);
await resolve('mint', { status: 'pending', txHash: '0xfeed' }); await p.waitForTimeout(200);
ok(await st() === 'done,done,active,idle' && !(await busy()), 'mint pending: Confirm stays neutral: ' + await st());
// run state is per action: other actions stay neutral
await go('withdraw');
ok(await st() === 'idle,idle,idle,idle', 'withdraw not affected by a send run: ' + await st());
// deposit: journal evidence only
await go('deposit'); await fill('ch-qf-deposit-amount', '10'); await p.waitForTimeout(300);
await p.waitForTimeout(500);
const dep = await p.evaluate(() => { const b = document.querySelector('[data-ch-exec="deposit"]'); return b ? !b.disabled : null; });
if (dep) {
  await p.click('[data-ch-exec="deposit"]'); await p.waitForTimeout(250);
  ok(await st() === 'active,idle,idle,idle', 'deposit: window opened, only Review active: ' + await st());
  await p.evaluate(() => { CapitalHub.record({ id: 'dep:0xabc', kind: 'deposit', type: 'Deposit', status: 'Processing', asset: 'USDC', amount: '10', ts: Date.now() + 5 }); CapitalHub.emit(); });
  await p.waitForTimeout(150);
  ok(await st() === 'done,done,active,idle', 'deposit tx confirmed on source: Processing active (credit pending): ' + await st());
  await p.evaluate(() => { CapitalHub.record({ id: 'dep:0xabc', kind: 'deposit', type: 'Deposit', status: 'Confirmed', asset: 'USDC', amount: '10', ts: Date.now() + 6 }); CapitalHub.emit(); });
  await p.waitForTimeout(150);
  ok(await st() === 'done,done,done,done', 'credit evidence: all done: ' + await st());
} else fails.push('deposit button not enabled in mock (balance stub): ' + await p.evaluate(() => (document.getElementById('ch-dep-bal') || {}).textContent + ' | ' + (document.getElementById('ch-qf-hint') || {}).textContent));
console.log(JSON.stringify({ fails, errs: errs.filter(e => !/quickSend|import statement|already been declared/.test(e)) }, null, 1));
await b.close();
process.exit(fails.length ? 1 : 0);
