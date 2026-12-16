// Offline checks only. No deployment or credentials required.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import ts from 'typescript';

// Pages prioritizes a Bun lockfile, even when the build and CI both use npm.
assert(existsSync("package-lock.json") && !existsSync("bun.lock") && !existsSync("bun.lockb"),
  "Pages must install from the validated npm lockfile");
const file = 'wrangler.jsonc';
const parsed = ts.parseConfigFileTextToJson(file, readFileSync(file, 'utf8'));
assert(!parsed.error, 'Invalid Pages configuration');
const config = parsed.config;
const { preview, production } = config.env;
assert.equal(preview.vars.GATEWAY_ENV, 'preview');
assert.equal(production.vars.GATEWAY_ENV, 'production');
assert.equal(preview.vars.AUTH_MODE, 'strict');
assert.equal(preview.vars.RATE_LIMIT_MODE, 'enforce');
assert.equal(preview.vars.TREASURY_COORDINATOR_REQUIRED, 'true');
assert.equal(preview.vars.AUDIT, 'on');
assert.equal(preview.vars.CIRCUIT_BREAKER, 'on');
assert.deepEqual(Object.keys(preview.vars).sort(), [
  'AUDIT','AUTH_MODE','CIRCUIT_BREAKER','CORE_ALLOWED_ORIGINS','GATEWAY_ENV',
  'GATEWAY_RPC_URLS','OBSERVABILITY','RATE_LIMIT_MODE','TREASURY_COORDINATOR_REQUIRED'
], 'Review Pages plain variables and protected remote secrets before deployment');
assert.deepEqual(Object.fromEntries(preview.kv_namespaces.map(k=>[k.binding,k.id])), {
  AUTH_KV:'ca3229c1268a4a88a4ca715417203af3',
  PAYMENT_LINKS:'6f0d0f9d6b4749dba3ee690b26869032',
  RATE_LIMIT_KV:'8b6f67579b104783808067fe7d4e9751'
}, 'Unexpected Preview storage replacement or binding swap');
const productionIds = new Set(production.kv_namespaces.map(k => k.id.toLowerCase()));
const ids = new Set();
for (const { id } of [...config.kv_namespaces, ...preview.kv_namespaces]) {
  assert.match(id, /^[a-f0-9]{32}$/);
  assert(!productionIds.has(id) && !ids.has(id), 'Shared KV namespace');
  ids.add(id);
}
assert.deepEqual(config.kv_namespaces, [], 'No default writable KV bindings');
assert(!preview.vars.PREVIEW_UNBOUND_KV, 'Remove obsolete Preview KV denylist');
assert.deepEqual(preview.kv_namespaces.map(k => k.binding).sort(),
  ['AUTH_KV', 'PAYMENT_LINKS', 'RATE_LIMIT_KV']);
for (const binding of preview.durable_objects.bindings) {
  assert(binding.script_name && !production.durable_objects.bindings.some(p => p.script_name === binding.script_name),
    'Missing or shared DO worker');
}
assert.deepEqual(preview.durable_objects.bindings.find(b => b.name === 'GATEWAY_OP_LOCK'),
  { name:'GATEWAY_OP_LOCK', class_name:'GatewayOpLock', script_name:'elligentt-gateway-op-lock' });

const services = preview.durable_objects.bindings.filter(b=>['PAYMENT_LOCK','AUTH_CHALLENGE'].includes(b.name));
assert.deepEqual(services.map(b=>[b.name,b.class_name,b.script_name]),[
  ['PAYMENT_LOCK','PaymentLock','elligentt-payment-lock-preview'],
  ['AUTH_CHALLENGE','AuthChallenge','elligentt-payment-lock-preview']
]);
for (const service of services) {
  for (const scope of [config,production])
    assert(!scope.durable_objects.bindings.some(b=>b.script_name===service.script_name),
      'Preview-only service in another environment');
}

const out = mkdtempSync(join(tmpdir(), 'elligentt-preview-'));
function wrangler(...args) {
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args],
    {stdio:'inherit', env:{...process.env, WRANGLER_SEND_METRICS:'false'}});
}
try {
  wrangler('deploy','--dry-run','--config','workers/agent-state-preview/wrangler.toml','--outdir',join(out,'agent-state'));
  const routesFile = join(out, 'routes.json');
  const routingFile = join(out, 'routing.json');
  wrangler('pages', 'functions', 'build', '--outdir', join(out,'functions'),
    '--output-config-path', routesFile, '--output-routes-path', routingFile,
    '--compatibility-date', config.compatibility_date, '--compatibility-flags', ...config.compatibility_flags);
  const { routes } = JSON.parse(readFileSync(routesFile, 'utf8'));
  const paths = new Set(routes.map(r => r.routePath));
  for (const path of ['gateway/health','gateway/rpc-ready','gateway/balances','gateway/transfer',
    'agent-state','treasury/deployment','treasury/quotes','preview/status','rpc/polygon','auth/session','payment-links','core/v1/health']) {
    assert(paths.has('/api/' + path), 'Missing ' + path);
  }
  assert(JSON.parse(readFileSync(routingFile,'utf8')).include.includes('/api/*'), 'API fallback not protected');
  console.log('Pages routes:', paths.size, 'Preview KV bindings:', preview.kv_namespaces.length);
  wrangler('deploy','--dry-run','--config','workers/payment-lock-preview/wrangler.toml','--outdir',join(out,'payments'));
  wrangler('deploy','--dry-run','--config','workers/gateway-op-lock/wrangler.toml','--outdir',join(out,'worker'));
  const entries = ['workers/treasury/coordinator.mjs','functions/api/gateway/gateway-execution-coordinator.do.js',
    'functions/api/payment-lock.do.js','functions/api/cpn-lock.do.js','functions/api/x402/x402-intent.do.js'];
  buildSync({entryPoints:entries, bundle:true, platform:'node', format:'esm', outdir:join(out,'locks')});
  console.log('Compiled isolated coordinator and lock entry points:', entries.length);
} finally {
  rmSync(out,{recursive:true,force:true});
}
