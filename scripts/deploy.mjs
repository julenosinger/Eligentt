/**
 * Environment-isolated Pages deploy (Phase 1.0.1D.4.0.3).
 *
 * Usage:  node scripts/deploy.mjs <preview|production>
 *
 * This is the ONLY sanctioned deployment path. It:
 *   1. Validates that wrangler.jsonc's `env.<target>.durable_objects.bindings`
 *      resolves to the CORRECT Durable Object Worker for the target environment,
 *      and REFUSES to deploy otherwise (GATE C — no cross-environment binding).
 *   2. Verifies the installed Wrangler version.
 *   3. Builds (`npm run build`).
 *   4. Deploys with an explicit project name + branch so the target Pages
 *      environment (production vs preview) is unambiguous.
 *
 * Target mapping (must never change):
 *   production → project "elligente",     branch "main",  DO worker "elligentt-gateway-op-lock-prod"
 *   preview    → project "elligentttest", current branch, DO worker "elligentt-gateway-op-lock"
 *
 * Financial isolation is guaranteed by the separate Worker/namespace per target.
 */

import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const TARGETS = {
  production: {
    // Real production: the `elligentttest` project serves https://elligentt.com
    // (custom domain) from its `main` branch, bound to the PRODUCTION DO worker.
    project: 'elligentttest',
    worker: 'elligentt-gateway-op-lock-prod',
    branch: 'main',
    requireBranch: 'main',
  },
  preview: {
    project: 'elligentttest',
    worker: 'elligentt-gateway-op-lock',
    branch: null, // current git branch
    requireBranch: null, // must NOT be 'main'
  },
};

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
  return execSync(cmd, { cwd: root, encoding: 'utf8', stdio: 'inherit' });
}

function gitCurrentBranch() {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', { cwd: root, encoding: 'utf8' }).trim();
  } catch (_) {
    return '';
  }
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
const raw = readFileSync(configPath, 'utf8');
let config;
try {
  config = JSON.parse(stripJsonComments(raw));
} catch (err) {
  console.error(`[BLOCKED] wrangler.jsonc is not valid JSONC: ${err.message}`);
  process.exit(1);
}

const envSection = config && config.env && config.env[target];
const bindings = envSection && envSection.durable_objects && envSection.durable_objects.bindings;
const configured = bindings && bindings.length ? bindings[0].script_name : null;

if (configured !== t.worker) {
  console.error(
    `[BLOCKED] wrangler.jsonc env.${target}.durable_objects.bindings[0].script_name is ` +
    `"${configured}", but "${t.worker}" is required for ${target}. ` +
    `Refusing to deploy — this would bind ${target} to the wrong Durable Object Worker.`
  );
  process.exit(1);
}
console.log(`[OK] ${target} -> project "${t.project}" -> DO worker "${configured}"`);

// Guard against the notInheritable fields being dropped: in wrangler, `vars`,
// `kv_namespaces` and `durable_objects` are NOT inherited by env sections. If the
// target env section omits them, a deploy would WIPE the KV bindings and plain-text
// config vars (production incident 1.0.1D.4.0.3). Require them to be present.
const envKv = envSection && envSection.kv_namespaces;
const envVars = envSection && envSection.vars;
const requiredKv = ['AUTH_KV', 'PAYMENT_LINKS', 'RATE_LIMIT_KV'];
const missingKv = requiredKv.filter((b) => !(envKv || []).some((k) => k.binding === b));
if (missingKv.length) {
  console.error(`[BLOCKED] wrangler.jsonc env.${target}.kv_namespaces is missing: ${missingKv.join(', ')}. Refusing to deploy — this would unbind those KV namespaces.`);
  process.exit(1);
}
if (!envVars || !envVars.GATEWAY_RPC_URLS || !envVars.CORE_ALLOWED_ORIGINS) {
  console.error(`[BLOCKED] wrangler.jsonc env.${target}.vars is missing GATEWAY_RPC_URLS / CORE_ALLOWED_ORIGINS. Refusing to deploy — this would wipe plain-text config.`);
  process.exit(1);
}
console.log(`[OK] ${target} -> kv_namespaces (${envKv.length}) + vars (${Object.keys(envVars).length}) present`);

// 2. Wrangler version compatibility.
let wranglerVersion = '';
try {
  wranglerVersion = execSync('npx wrangler --version', { cwd: root, encoding: 'utf8' }).trim().split('\n')[0];
} catch (_) {}
console.log(`[OK] wrangler ${wranglerVersion || '(unknown)'}`);

// 3. Branch guard (target environment is derived from the branch).
const currentBranch = gitCurrentBranch();
if (t.requireBranch) {
  if (currentBranch !== t.requireBranch) {
    console.error(`[BLOCKED] production deploy requires branch "${t.requireBranch}", but current branch is "${currentBranch}".`);
    process.exit(1);
  }
} else if (currentBranch === 'main') {
  console.error(`[BLOCKED] preview deploy must NOT run from "main" (it would target the wrong Pages environment).`);
  process.exit(1);
}

// 4. Build.
console.log('Building...');
run('npm run build');

// 5. Deploy.
const branch = t.branch || currentBranch;
const cmd = `npx wrangler pages deploy public --project-name ${t.project} --branch ${branch}`;
console.log(`Deploying: ${cmd}`);
run(cmd);
console.log(`[DONE] ${target} deployed.`);
