'use strict';
// Preserve upstream UMD bytes and script tags, including the separate checkout
// version. These libraries must never be folded into the deferred app bundle.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname,'..');
const lock = require('../package-lock.json').packages;
const vendor = path.join(root,'public/vendor');
const specs = [
  ['ethers-browser-fixture','ethers','6.13.5','dist/ethers.umd.min.js','LICENSE.md'],
  ['ethers-checkout','ethers','6.7.1','dist/ethers.umd.min.js','LICENSE.md'],
  ['qrcodejs','qrcodejs','1.0.0','qrcode.min.js','LICENSE'],
  ['dompurify','dompurify','3.2.4','dist/purify.min.js','LICENSE'],
  ['@tabler/icons-webfont','@tabler/icons-webfont','2.44.0','tabler-icons.min.css','LICENSE']
];
const [app,checkout,qr,purifier,icons] = specs.map(([,name,version,entry]) =>
  '/vendor/' + name + '@' + version + '/' + entry);
const scripts = new Set([app,checkout,qr,purifier]);
const fontDir = path.join(root,'vendor/fonts');
const fonts = require('../vendor/fonts/sources.json');
// Same subsets, ranges and discrete face weights as the original Google CSS.
// Do not expose additional weights that would change synthetic bold rendering.
const styles = {
  index: {'JetBrains Mono':[400,500,600,700]},
  pay: {'JetBrains Mono':[400,500,600,700,800]},
  landing: {Inter:[300,400,500,600,700,800,900],'JetBrains Mono':[400,500]}
};

function assets() {
  const result = new Map();
  for (const [alias,name,version,entry,license] of specs) {
    const dir = path.join(root,'node_modules',alias);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
    const pinned = lock['node_modules/'+alias];
    assert.equal(pkg.name,name);
    assert.equal(pkg.version,version);
    assert.equal(pinned.version,version);
    assert.match(pinned.integrity,/^sha512-/);
    const files = [entry,license];
    if (name === '@tabler/icons-webfont') {
      for (const ext of ['woff2','woff','ttf','eot']) files.push('fonts/tabler-icons.'+ext);
    }
    for (const file of files) result.set(name+'@'+version+'/'+file,fs.readFileSync(path.join(dir,file)));
  }
  for (const {file,sha256} of fonts) {
    const bytes = fs.readFileSync(path.join(fontDir,file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'),sha256,file);
    result.set('fonts/'+file,bytes);
  }
  for (const file of ['inter-OFL','jetbrains-mono-OFL'])
    result.set('fonts/'+file,fs.readFileSync(path.join(fontDir,file)));
  for (const [page,families] of Object.entries(styles)) {
    let css = '';
    for (const [family,weights] of Object.entries(families)) {
      const faces = fonts.filter(f => f.family === family);
      assert.equal(faces.length,family==='Inter'?7:6);
      for (const weight of weights) for (const face of faces) {
        css += '@font-face{font-family:"'+family+'";font-style:normal;font-weight:'+weight+
          ';font-display:swap;src:url("./'+face.file+'") format("woff2");unicode-range:'+face.range+'}\n';
      }
    }
    result.set('fonts/'+page+'.css',Buffer.from(css));
  }
  return result;
}

function copy() {
  for (const [file,bytes] of assets()) {
    const dest = path.join(vendor,file);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,bytes);
  }
}

function verifyPage(doc,page,read) {
  const local = [...doc.scripts].filter(el=>el.src.startsWith('/'));
  const expected = page==='index' ? [app,qr,purifier] : page==='pay' ? [checkout,qr] : [];
  assert.deepEqual(local.slice(0,expected.length).map(s=>s.src),expected,page+' runtime order');
  assert.deepEqual(local.filter(s=>scripts.has(s.src)).map(s=>s.src),expected,page+' duplicate runtime');
  for (const el of doc.querySelectorAll('script[src],link[rel="stylesheet"]')) {
    const url = el.getAttribute('src') || el.getAttribute('href');
    if (/^(?:https?:)?\/\//.test(url)) assert.equal(url,'https://accounts.google.com/gsi/client');
    if (!scripts.has(url) && url!==icons) continue;
    const digest = createHash('sha384').update(read(url)).digest('base64');
    assert.equal(el.integrity || el.getAttribute('integrity'),'sha384-'+digest,url+' integrity');
    assert.equal(el.getAttribute('crossorigin'),'anonymous');
    if (scripts.has(url)) {
      assert.equal(el.defer,url===purifier,url+' defer');
      assert(!el.hasAttribute('async') && !el.hasAttribute('type'));
    }
  }
  assert.equal(doc.querySelectorAll('link[href="'+icons+'"]').length,page==='landing'?0:1);
  assert(doc.querySelector('link[rel="stylesheet"][href="/vendor/fonts/'+page+'.css"]'));
}

if (require.main === module) copy();
module.exports = { scripts, assets, copy, verifyPage };
