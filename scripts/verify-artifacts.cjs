'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { JSDOM } = require('jsdom');
const { files, verify } = require('./verify-shared-sync.cjs');

const runtime = require('./browser-assets.cjs');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'public');
const manifest = path.join(root, 'node_modules/.cache/elligentt-build.json');
const read = file => fs.readFileSync(path.join(dir, file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function checkRef(ref, base = '/') {
  if (!ref || /^(?:https?:|data:|blob:|#|\/\/)/i.test(ref)) return;
  const file = decodeURIComponent(new URL(ref, 'https://local' + base).pathname.slice(1));
  assert(path.resolve(dir,file).startsWith(dir + path.sep) && read(file).length, 'Invalid asset: ' + file);
}
function checkAll() {
  for (const group of ['shared','config','remediation']) verify(root, group);
  for (const file of ['_headers','_redirects','manifest.json','favicon.ico','icon-192.png']) checkRef(file);
  for (const icon of JSON.parse(read('manifest.json')).icons) checkRef(icon.src);
  const source = fs.readFileSync(path.join(root,'index.html'));
  assert(source.equals(read('index.original.html')), 'Stale source backup');
  const tags = source.toString();
  assert.equal(tags.match(/<script\b/gi).length, tags.match(/<\/script>/gi).length);
  const bundles = [];
  for (const entry of ['index.html','pay.html','landing.html']) {
    const doc = new JSDOM(read(entry).toString()).window.document;
    for (const el of doc.querySelectorAll('script[src],img[src],source[src],link[rel="icon"],link[rel="stylesheet"],link[rel="manifest"],link[rel="preload"]')) {
      checkRef(el.getAttribute('src') || el.getAttribute('href'));
    }
    runtime.verifyPage(doc,path.basename(entry,'.html'),read);
    if (entry !== 'index.html') continue;
    const scripts = Array.from(doc.scripts).filter(el => el.src.startsWith('/') && !runtime.scripts.has(el.src));
    const names = scripts.map(el => el.src);
    assert.equal(names[0], '/vendor/bridge-kit.js');
    assert.match(names[1], /^\/bundles\/core\./);
    assert.match(names[2], /^\/bundles\/app\./);
    for (const [i, el] of scripts.entries()) {
      assert.equal(el.defer, i !== 1, el.src);
      assert(!el.async);
      if (i === 0) continue;
      if (i > 2) assert(el.src.startsWith('/bundles/inline-' + (i-2) + '.'));
      const payload = read(el.src).toString();
      const digest = hash(i > 2 ? payload.replace(/\n$/, '') : payload).slice(0,8);
      assert(el.src.endsWith('.' + digest + '.js'), 'Fingerprint mismatch ' + el.src);
      bundles.push(path.basename(el.src));
    }
    // Web3Modal's ESM entry has unresolved bare imports in a classic script.
    // Verify the actual lazy WalletConnect provider and its pinned SRI instead.
    assert(!doc.querySelector('script[src*="@web3modal/"]'));
    const provider = '/vendor/walletconnect-2.17.0.js';
    assert.equal(createHash('sha384').update(read(provider)).digest('base64'), '7Qb+/jCrGYXWKvwvxwZVjsyWaHtTDbMaMpe+GXm9U++J0xkWh68Swh8bq7naDFXt');
    assert(!read(provider).includes('process.env.NODE_ENV'));
    const loaders = scripts.filter(el => read(el.src).toString().includes(provider));
    assert.equal(loaders.length, 1);
    const loader = read(loaders[0].src).toString();
    assert(loader.includes("s.integrity = 'sha384-7Qb+/jCrGYXWKvwvxwZVjsyWaHtTDbMaMpe+GXm9U++J0xkWh68Swh8bq7naDFXt'"));
    assert(loader.includes("s.crossOrigin = 'anonymous'"));
    assert(loader.includes("window['@walletconnect/ethereum-provider']?.EthereumProvider"));
    for (const dep of ['ethers@','qrcodejs@','dompurify@','@tabler/']) {
      assert(doc.querySelector('[src*="' + dep + '"][integrity],[href*="' + dep + '"][integrity]'), dep);
    }
    const css = read('app.css').toString();
    assert(doc.querySelector('link[href="/app.css?h=' + hash(css).slice(0,8) + '"]'));
    for (const [,ref] of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) checkRef(ref);
  }
  assert.deepEqual(files(path.join(dir,'bundles')),bundles.sort());
  const expected = runtime.assets();
  assert.deepEqual(files(path.join(dir,'vendor')),[...expected.keys(),'bridge-kit.js','walletconnect-2.17.0.js'].sort());
  for (const [file,bytes] of expected) {
    const output = 'vendor/'+file;
    assert(bytes.equals(read(output)), 'Runtime asset mismatch: '+file);
    if (file.endsWith('.css')) {
      for (const [,ref] of bytes.toString().matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi))
        checkRef(ref,'/'+output);
    }
  }
  const win = {};
  vm.runInNewContext(read('shared/moduleLoader.js').toString(), {window:win});
  const loader = win.ModuleLoader;
  for (const ref of [...loader.CRITICAL,...loader.ESSENTIAL,...loader.DEFERRED,...loader.DORMANT,...Object.values(loader.LAZY).flat()]) checkRef(ref);
  const output = {};
  for (const file of files(dir)) {
    const bytes = read(file);
    if (/^(bundles|vendor)\/.+\.js$/.test(file)) new vm.Script(bytes.toString(),{filename:file});
    if (file.endsWith('.js')) {
      for (const [,ref] of bytes.toString().matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) checkRef(ref,'/'+file);
    }
    output[file] = hash(bytes);
  }
  return JSON.stringify(output,null,2);
}

if (require.main === module) {
  const current = checkAll();
  if (process.argv[2] === '--record') {
    fs.mkdirSync(path.dirname(manifest), {recursive:true});
    fs.writeFileSync(manifest, current);
  } else if (fs.readFileSync(manifest,'utf8') !== current) {
    throw new Error('Artifact set changed since build');
  }
  console.log('Verified public tree',Object.keys(JSON.parse(current)).length, hash(current));
}
