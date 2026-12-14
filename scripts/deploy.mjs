/**
 * Environment-isolated Pages deploy (Phase 1.0.1D.4.0.4).
 *
 * Usage:  node scripts/deploy.mjs <preview|production>
 *
 * This is the ONLY sanctioned deployment path. It validates BEFORE and AFTER the
 * deployment, and never declares success just because Wrangler exited 0.
 *
 * PRE-DEPLOY (refuse to deploy otherwise):
 *   1. wrangler.jsonc env.<target> DO worker matches the expected worker.
 *   2. not-inheritable fields present (kv_namespaces + vars) — prevents unbinding.
 *   3. required secrets are present in the target environment (names only, never values).
 *   4. Wrangler version reported.
 *   5. branch matches the target environment.
 *
 * POST-DEPLOY (fail the script unless all pass):
 *   6. /api/gateway/health → HTTP 200, ok:true, persistence:do, environment matches.
 *   7. /api/gateway/rpc-ready?chainId=5042 (Arc) → HTTP 200.
 *   8. production additionally verifies the REAL domain https://elligentt.com.
 *
 * Target mapping (must never change):
 *   production → project "elligentttest", branch "main",  worker "elligentt-gateway-op-lock-prod"
 *   preview    → project "elligentttest", current branch, worker "elligentt-gateway-op-lock"
 */

import { execSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const TARGETS = {
  production: {
    project: 'elligentttest',
    worker: 'elligentt-gateway-op-lock-prod',
    branch: 'main',
    requireBranch: 'main',
    envName: 'production',
    verifyDomain: 'https://elligentt.com',
  },
  preview: {
    project: 'elligentttest',
    worker: 'elligentt-gateway-op-lock',
    branch: null, // current git branch
    requireBranch: null, // must NOT be 'main'
    envName: 'preview',
    verifyDomain: null, // use the deployment alias URL
  },
};

// Secrets that must exist for financial operations (checked by NAME only).
const REQUIRED_SECRETS = [
  'DO_INTERNAL_SECRET',
  'AUTH_SECRET',
  'CIRCLE_API_KEY',
  'CIRCLE_ENTITY_SECRET',
  'CIRCLE_WALLET_ADDRESS',
  'CIRCLE_WALLET_ID',
  'OPERATOR_PRIVATE_KEY',
  'RESEND_API_KEY',
];

// ── Minimal JSONC comment stripper (respects strings) ─────────────────────────
function stripJsonComments(text) {
  let out = '';
  let inStr = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    const nc = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += nc; i += 2; continue; }
      if (c === '"') inStr = false;
      i += 1;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i += 1; continue; }
    if (c === '/' && nc === '/') { while (i < n && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && nc === '*') { i += 2; while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    out += c;
    i += 1;
  }
  return out;
}

function run(cmd) {
  // Never pass deployment credentials into installation, tests or the browser.
  const env = { ...process.env };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  execSync(cmd, { cwd: root, env, encoding: 'utf8', stdio: 'inherit' });
}

function runCapture(args) {
  const r = spawnSync('npx', ['--no-install', 'wrangler', ...args], { cwd: root, encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error('Wrangler failed to deploy (status ' + r.status + ')');
  return (r.stdout || '').replace(/\x1b\[[0-9;]*m/g, '');
}

function gitCurrentBranch() {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', { cwd: root, encoding: 'utf8' }).trim();
  } catch (_) {
    return '';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Pre-deploy: required secrets present (names only, via Cloudflare API) ─────
async function checkSecrets(project, envName) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) {
    console.error('[BLOCKED] Missing Cloudflare API token or account ID for secret checks.');
    return false;
  }
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/${project}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      console.error(`[BLOCKED] Project config check failed (HTTP ${res.status}).`);
      return false;
    }
    const data = await res.json();
    if (envName === 'preview') {
      const live = data.result;
      const prod = live.deployment_configs.production;
      const reserved = new Set(Object.values(prod.kv_namespaces || {}).map(k => k.namespace_id));
      if (live.name !== project || live.production_branch !== 'main' ||
          live.production_branch === currentBranch || envKv.some(k => reserved.has(k.id))) {
        console.error('[BLOCKED] Project, production branch or KV isolation mismatch.');
        return false;
      }
    }
    const envVars = (data.result.deployment_configs[envName] || {}).env_vars || {};
    const missing = REQUIRED_SECRETS.filter((s) => !envVars[s]);
    if (missing.length) {
      console.error(`[BLOCKED] ${project} ${envName} is missing required secrets: ${missing.join(', ')}. Refusing to deploy.`);
      return false;
    }
    console.log(`[OK] ${project} ${envName} has all ${REQUIRED_SECRETS.length} required secrets (names only).`);
    return true;
  } catch (err) {
    console.error('[BLOCKED] Secret check failed');
    return false;
  }
}

// ── Post-deploy: poll an endpoint until healthy ───────────────────────────────
async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  let body = null;
  try { body = await res.json(); } catch (_) {}
  return { status: res.status, body };
}

async function pollHealth(url, expectedEnv, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const { status, body } = await getJson(url);
      if (status === 200 && body && body.ok === true && body.persistence === 'do' && (!expectedEnv || body.environment === expectedEnv)) {
        return { ok: true, body };
      }
      last = { status, body };
    } catch (_) {
      last = { status: 0, body: null };
    }
    await sleep(3000);
  }
  return { ok: false, last };
}

async function pollRpc(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const { status, body } = await getJson(url);
      if (status === 200 && body && body.ok === true && body.chainId === 5042) return { ok: true };
    } catch (_) {}
    await sleep(2500);
  }
  return { ok: false };
}

// ── Main ──────────────────────────────────────────────────────────────────────
const target = process.argv[2];
const t = TARGETS[target];
if (!t) {
  console.error(`Unknown deploy target "${target}". Use "preview" or "production".`);
  process.exit(2);
}

// 1. Resolve + validate the DO worker for this environment from wrangler.jsonc.
const configPath = resolve(root, 'wrangler.jsonc');
let config;
try {
  config = JSON.parse(stripJsonComments(readFileSync(configPath, 'utf8')));
} catch (err) {
  console.error(`[BLOCKED] wrangler.jsonc is not valid JSONC: ${err.message}`);
  process.exit(1);
}

const envSection = config && config.env && config.env[target];
const bindings = envSection && envSection.durable_objects && envSection.durable_objects.bindings;
const configured = bindings && bindings.length ? bindings[0].script_name : null;

if (configured !== t.worker) {
  console.error(`[BLOCKED] wrangler.jsonc env.${target}.durable_objects.bindings[0].script_name is "${configured}", but "${t.worker}" is required. Refusing to deploy.`);
  process.exit(1);
}
console.log(`[OK] ${target} -> project "${t.project}" -> DO worker "${configured}"`);

// 2. not-inheritable fields present (vars + kv_namespaces).
const envKv = envSection && envSection.kv_namespaces;
const envVars = envSection && envSection.vars;
const requiredKv = ['AUTH_KV', 'PAYMENT_LINKS', 'RATE_LIMIT_KV'];
const missingKv = requiredKv.filter((b) => !(envKv || []).some((k) => k.binding === b));
if (missingKv.length) {
  console.error(`[BLOCKED] wrangler.jsonc env.${target}.kv_namespaces is missing: ${missingKv.join(', ')}. Refusing to deploy.`);
  process.exit(1);
}
if (!envVars || !envVars.GATEWAY_RPC_URLS || !envVars.CORE_ALLOWED_ORIGINS) {
  console.error(`[BLOCKED] wrangler.jsonc env.${target}.vars is missing GATEWAY_RPC_URLS / CORE_ALLOWED_ORIGINS. Refusing to deploy.`);
  process.exit(1);
}
console.log(`[OK] ${target} -> kv_namespaces (${envKv.length}) + vars (${Object.keys(envVars).length}) present`);

// 4. Branch guard.
const currentBranch = gitCurrentBranch();
if (t.requireBranch) {
  if (currentBranch !== t.requireBranch) {
    console.error(`[BLOCKED] production deploy requires branch "${t.requireBranch}", but current branch is "${currentBranch}".`);
    process.exit(1);
  }
} else if (currentBranch === 'main') {
  console.error(`[BLOCKED] preview deploy must NOT run from "main".`);
  process.exit(1);
}

if (!currentBranch || currentBranch === 'HEAD') throw new Error('A named branch is required');
const git = args => execSync('git ' + args, {cwd:root, encoding:'utf8'}).trim();
const commit = git('rev-parse HEAD');
function verifyCheckout() {
  if (git('status --porcelain') || git('rev-parse HEAD') !== commit || gitCurrentBranch() !== currentBranch ||
      (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit)) {
    throw new Error('Deployment requires a clean, unchanged checkout of the intended commit');
  }
}
verifyCheckout();
run('npm ci');
run('npm ci --prefix functions');
run('npx --no-install wrangler --version');
run('npx --no-install playwright install chromium');
process.env.RWA_LAYOUT_E2E = '1';
run('npm run verify');
verifyCheckout();
if (!await checkSecrets(t.project, t.envName)) process.exit(1);
run('npm run check:artifacts');
if (process.env.VALIDATED_MANIFEST && !readFileSync(process.env.VALIDATED_MANIFEST).equals(readFileSync(resolve(root,'node_modules/.cache/elligentt-build.json')))) throw new Error('Build differs from validated CI artifact');
const branch = t.branch || currentBranch;
const out = runCapture(['pages','deploy','public','--project-name',t.project,'--branch',branch,'--commit-hash',commit]);
const urlMatch = out.match(/https:\/\/[a-z0-9]+\.(?:elligentttest|elligente)\.pages\.dev/);
const deployUrl = urlMatch ? urlMatch[0] : null;
console.log(`[INFO] deployment URL: ${deployUrl || '(not parsed)'}`);

// 8. POST-DEPLOY verification (never declare success on wrangler exit 0 alone).
const verifyUrl = t.verifyDomain || deployUrl;
if (!verifyUrl) {
  console.error('[FAIL] post-deploy verification skipped — no deployment URL to verify. Deployment is UNVERIFIED.');
  process.exit(1);
}

console.log(`[VERIFY] polling health: ${verifyUrl}/api/gateway/health`);
const health = await pollHealth(`${verifyUrl}/api/gateway/health`, t.envName);
if (!health.ok) {
  console.error('[FAIL] Post-deploy health verification failed');
  console.error(`[FAIL] ${target} deployed but NOT verified — DO NOT declare success.`);
  process.exit(1);
}
console.log(`[OK] health: 200 ok=${health.body.ok} persistence=${health.body.persistence} environment=${health.body.environment}`);

console.log(`[VERIFY] polling rpc-ready Arc (5042): ${verifyUrl}/api/gateway/rpc-ready?chainId=5042`);
const rpc = await pollRpc(`${verifyUrl}/api/gateway/rpc-ready?chainId=5042`);
if (!rpc.ok) {
  console.error(`[FAIL] post-deploy rpc-ready (Arc 5042) verification failed.`);
  process.exit(1);
}
console.log('[OK] rpc-ready Arc (5042): 200 ok=true');

console.log(`[DONE] ${target} deployed AND verified (${verifyUrl}).`);
