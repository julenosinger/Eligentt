/**
 * Elligentt Build Pipeline v5
 * Phase 1-4: bundles + CSS + source sync + inline extraction
 * Phase 5: Terser minification
 * 
 * Usage: node scripts/build.js
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { minify } = require('terser');
const browserAssets = require('./browser-assets.cjs');

// ═══════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
// SOURCE_HTML = monolithic authoring source (inline <style>/<script>).
// SRC_HTML    = build output (bundles + extracted app.css references).
const SOURCE_HTML = path.join(ROOT, 'index.html');
const SRC_HTML = path.join(PUBLIC, 'index.html');
const BACKUP_HTML = path.join(PUBLIC, 'index.original.html');
const BUNDLE_DIR = path.join(PUBLIC, 'bundles');
const VENDOR_DIR = path.join(PUBLIC, 'vendor');
const VENDOR_ENTRY = path.join(ROOT, 'vendor', 'bridge-kit-entry.js');
const VENDOR_OUT = path.join(VENDOR_DIR, 'bridge-kit.js');

const SYNC_MAP = [
  { from: 'shared', to: 'public/shared' },
  { from: 'config', to: 'public/config' },
  { from: 'remediation', to: 'public/remediation' },
];

// ═══════════════════════════════════════
// PHASE 1.5: VENDOR BUNDLE (Circle Bridge Kit)
// ═══════════════════════════════════════
// Bundles the ESM-only Circle Bridge Kit + viem adapter into a single IIFE
// (classic script) exposing window.__BridgeKitVendor. Required for CCTP.
// Keep WalletConnect lazy. The upstream UMD references process.env.NODE_ENV
// outside any Node guard. Resolve just that expression, never shim window.process.
// Source: npm @walletconnect/ethereum-provider@2.17.0, dist/index.umd.js, gzip -n -9.
function bundleWalletConnect() {
  const vendor = path.join(ROOT, 'vendor');
  const raw = require('node:zlib').gunzipSync(fs.readFileSync(path.join(vendor, 'walletconnect-2.17.0.umd.js.gz')));
  if (crypto.createHash('sha256').update(raw).digest('hex') !== '2d0736b747ab9c8277659204a426d2690eb9feec989c244d638102a43cbe16c6') {
    throw new Error('Unexpected WalletConnect UMD input');
  }
  const license = fs.readFileSync(path.join(vendor, 'walletconnect-LICENSE'), 'utf8');
  const code = raw.toString('utf8').replace('process.env.NODE_ENV', '"production"')
    .replace('//# sourceMappingURL=index.umd.js.map', '');
  const notice = '/*! @walletconnect/ethereum-provider 2.17.0. Modified to resolve NODE_ENV at build time.\n' + license + '*/\n';
  fs.writeFileSync(path.join(VENDOR_DIR, 'walletconnect-2.17.0.js'), notice + code);
}

function bundleVendor() {
  const esbuild = require('esbuild');
  ensureDir(VENDOR_DIR);
  try {
    const res = esbuild.buildSync({
      entryPoints: [VENDOR_ENTRY],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['es2020'],
      minify: true,
      outfile: VENDOR_OUT,
      legalComments: 'none',
      logLevel: 'silent',
    });
    if (res.errors && res.errors.length) {
      log('Bridge Kit bundle failed: ' + res.errors.map(e => e.text).join('; '), 'error');
      return false;
    }
    const kb = Math.round(fs.statSync(VENDOR_OUT).size / 1024);
    log(`Vendor: bridge-kit.js (${kb} KB)`, 'h2');
    return true;
  } catch (e) {
    log('Bridge Kit bundle failed: ' + (e && e.message ? e.message : String(e)), 'error');
    return false;
  }
}

// ═══════════════════════════════════════
// UTILS
// ═══════════════════════════════════════

function log(msg, level) {
  const p = { info: '  OK', warn: '  WARN', error: '  FAIL', h1: '\n>>', h2: '   >' }[level || 'info'] || '    ';
  const c = { error: '\x1b[31m', warn: '\x1b[33m', info: '\x1b[32m', h1: '\x1b[36m', h2: '\x1b[35m' }[level] || '';
  console.log(c + p + ' ' + msg + '\x1b[0m');
}

function ensureDir(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); }
function readText(fp) {
  if (!fs.existsSync(fp)) return null;
  const buf = fs.readFileSync(fp);
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.toString('utf16le'); // UTF-16LE BOM
  return buf.toString('utf8');
}
function writeText(fp, content) { ensureDir(path.dirname(fp)); fs.writeFileSync(fp, content, 'utf8'); }
function contentHash(content) { return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8); }

function walkDir(dir, base) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) results.push(...walkDir(fp, base));
    else results.push(fp.substring(base.length + 1));
  }
  return results;
}

// ═══════════════════════════════════════
// PHASE 2: SOURCE SYNC
// ═══════════════════════════════════════

function syncSourceToPublic() {
  const stats = { synced: 0, skipped: 0, errors: 0 };
  for (const mapping of SYNC_MAP) {
    const srcDir = path.join(ROOT, mapping.from);
    const dstDir = path.join(ROOT, mapping.to);
    if (!fs.existsSync(srcDir)) throw new Error('Source missing: ' + mapping.from);
    const files = walkDir(srcDir, srcDir);
    for (const rel of files) {
      const sf = path.join(srcDir, rel);
      const df = path.join(dstDir, rel);
      try {
        if (fs.existsSync(df) && fs.readFileSync(sf).equals(fs.readFileSync(df))) { stats.skipped++; continue; }
        ensureDir(path.dirname(df));
        fs.copyFileSync(sf, df);
        stats.synced++;
      } catch (e) { log(`Sync error: ${rel}`, 'warn'); stats.errors++; }
    }
  }
  return stats;
}

// ═══════════════════════════════════════
// PHASE 3: MODULE TIER CLASSIFICATION (from ModuleLoader)
// ═══════════════════════════════════════

function parseModuleLoaderTiers() {
  const loaderPath = path.join(PUBLIC, 'shared', 'moduleLoader.js');
  const code = readText(loaderPath);
  if (!code) return { core: [], dormant: [] };

  const extract = (varName) => {
    const regex = new RegExp(`var\\s+${varName}\\s*=\\s*(\\[[\\s\\S]*?\\]);`, 'm');
    const match = code.match(regex);
    if (!match) return [];
    try {
      // Extract string literals from the array
      const items = [];
      const strRegex = /'([^']+)'/g;
      let m;
      while ((m = strRegex.exec(match[1])) !== null) {
        items.push(m[1]);
      }
      return items;
    } catch (e) { return []; }
  };

  const critical = extract('CRITICAL');
  const essential = extract('ESSENTIAL');
  const dormant = extract('DORMANT');

  // Core = critical + essential, normalized to /paths
  const core = [...new Set([...critical, ...essential])]
    .map(p => p.startsWith('/') ? p : '/' + p);

  return {
    core: core,
    dormant: dormant.map(p => p.startsWith('/') ? p : '/' + p)
  };
}

function classifyScripts(localScripts, tiers) {
  const core = [];
  const app = [];
  const skipped = [];

  for (const script of localScripts) {
    const isCore = tiers.core.some(p => script.src === p || script.src.endsWith(p));
    const isDormant = tiers.dormant.some(p => script.src === p || script.src.endsWith(p));

    // Config and remediation scripts are always core (they load before ModuleLoader)
    const isConfig = script.src.startsWith('/config/');
    const isRemediation = script.src.startsWith('/remediation/');
    // ModuleLoader itself is always core
    const isModuleLoader = script.src === '/shared/moduleLoader.js';

    if (isDormant && !isConfig && !isRemediation) {
      skipped.push(script);
    } else if (isCore || isConfig || isRemediation || isModuleLoader) {
      core.push(script);
    } else {
      app.push(script);
    }
  }

  return { core, app, skipped };
}

// ═══════════════════════════════════════
// HTML PARSE
// ═══════════════════════════════════════

function parseScriptTags(html) {
  const scripts = [];
  const regex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const attrs = match[1];
    const srcMatch = attrs.match(/src\s*=\s*["']([^"']+)["']/i);
    scripts.push({
      src: srcMatch ? srcMatch[1] : null,
      isDefer: /defer/i.test(attrs),
      isAsync: /async/i.test(attrs),
      isInline: !srcMatch,
      isExternal: !!(srcMatch && /^https?:\/\//i.test(srcMatch[1])),
      isLocal: !!(srcMatch && !/^https?:\/\//i.test(srcMatch[1])),
      fullTag: match[0],
      body: match[2],
      index: match.index,
      endIndex: match.index + match[0].length,
    });
  }
  return scripts;
}

function parseStyleBlocks(html) {
  // Strip all <script>...</script> blocks first to avoid extracting
  // <style> tags that appear inside JS template strings (e.g. invoice HTML).
  const cleaned = html.replace(/<script\b[\s\S]*?<\/script>/gi, '');
  
  const styles = [];
  const regex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    // Skip blocks containing JS template expressions (these are inside JS strings, not real CSS)
    if (match[1].includes('${')) continue;
    if (match[1].includes("'+ (")) continue;
    if (match[1].includes("' + (")) continue;
    styles.push({ content: match[1], fullTag: match[0], index: match.index });
  }
  return styles;
}

// ═══════════════════════════════════════
// BUNDLE BUILDERS
// ═══════════════════════════════════════

async function buildBundle(scripts, name) {
  const bundledPaths = [];
  const missing = [];

  let content = [
    '/**',
    ` * Elligentt ${name} Bundle — Auto-generated`,
    ` * ${scripts.length} modules`,
    ' */',
    '',
    '(function() {',
    '  "use strict";',
    `  if (window.__ELLIGENTT_BUNDLE?.files?.includes(${JSON.stringify(scripts[0].src)})) return;`,
    ''
  ].join('\n');

  for (const script of scripts) {
    const filePath = path.join(PUBLIC, script.src.replace(/^\//, ''));
    if (fs.existsSync(filePath)) {
      content += `\n// ══ ${script.src} ══\n`;
      content += readText(filePath).trimEnd() + '\n';
      bundledPaths.push(script.src);
    } else {
      missing.push(script.src);
    }
  }

  if (missing.length) throw new Error('Missing scripts: ' + missing.join(', '));
  // Merge registration in execution order. Never overwrite the core registry.
  content += `
    const previousFiles = (window.__ELLIGENTT_BUNDLE || {}).files || [];
    const registeredFiles = Array.from(new Set(previousFiles.concat(${JSON.stringify(bundledPaths)})));
    window.__ELLIGENTT_BUNDLE = {
      version: "${contentHash(content)}",
      total: registeredFiles.length,
      files: registeredFiles
    };
  })();`;

  // Minify with terser (comment/whitespace only — safe mode)
  const rawSize = content.length;
  let minified = content;
  try {
    const result = await minify(content, {
      ecma: 2020,
      compress: false,
      mangle: false,
      format: { comments: false },
    });
    if (result.code) minified = result.code;
  } catch (e) {
    throw new Error('Cannot minify ' + name, { cause: e });
  }
  const minSize = minified.length;

  const hash = contentHash(minified);
  const filename = `${name}.${hash}.js`;

  return { content: minified, rawContent: content, filename, hash, bundledPaths, count: bundledPaths.length, missing, rawSize, minSize };
}

function buildCSS(styleBlocks) {
  if (styleBlocks.length === 0) return null;
  let css = '/* Elligentt Styles — Auto-generated */\n';
  css += `/* ${styleBlocks.length} blocks */\n\n`;
  for (let i = 0; i < styleBlocks.length; i++) {
    css += `/* Block ${i + 1} */\n`;
    css += styleBlocks[i].content.trimEnd() + '\n\n';
  }
  return css;
}

// ═══════════════════════════════════════
// PHASE 4: INLINE SCRIPT EXTRACTION
// ═══════════════════════════════════════

function extractInlineScripts(html, inlineScripts) {
  const extracted = [];
  const toKeep = [];

  for (let i = 0; i < inlineScripts.length; i++) {
    const script = inlineScripts[i];
    const body = script.body.trim();

    // Keep Cloudflare Pages runtime config inline (injected at deploy)
    if (body.startsWith('//') && body.includes('Cloudflare Pages runtime')) {
      toKeep.push(script);
      continue;
    }

    // Keep Cloudflare analytics beacon (type=module, external concerns)
    if (script.isModule) {
      toKeep.push(script);
      continue;
    }

    // Extract: write to file, replace with defer tag
    const hash = contentHash(body);
    const name = `inline-${extracted.length + 1}.${hash}.js`;
    const lines = body.split('\n').length;

    writeText(path.join(BUNDLE_DIR, name), body + '\n');

    extracted.push({
      script,
      filename: name,
      hash,
      lines,
      content: body,
      size: body.length,
      tag: `<script defer src="/bundles/${name}"></script>`,
    });
  }

  return { extracted, toKeep };
}

function applyInlineExtraction(html, extractionResult) {
  let out = html;

  // Replace extracted inline scripts with defer references (reverse order)
  for (let i = extractionResult.extracted.length - 1; i >= 0; i--) {
    const item = extractionResult.extracted[i];
    out = out.substring(0, item.script.index) + item.tag + out.substring(item.script.endIndex);
  }

  return out;
}

function rebuildHTML(html, coreBundle, appBundle, classResult, cssResult, extractionResult) {
  let out = html;

  // ── Build unified operation list (all index-based, from ORIGINAL html) ──
  const ops = [];

  // Local external script removals
  const scriptRegex = /<script\b([^>]*?)src\s*=\s*["'](\/[^"']+)["']([^>]*?)>[\s\S]*?<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    if (!browserAssets.scripts.has(match[2])) {
      ops.push({
        type: 'remove',
        index: match.index,
        endIndex: match.index + match[0].length,
      });
    }
  }

  // Inline script replacements (extract → defer)
  if (extractionResult && extractionResult.extracted.length > 0) {
    for (const item of extractionResult.extracted) {
      ops.push({
        type: 'replace',
        index: item.script.index,
        endIndex: item.script.endIndex,
        replacement: item.tag,
      });
    }
  }

  // Process operations in REVERSE index order (preserves original indices)
  ops.sort((a, b) => b.index - a.index);
  for (const op of ops) {
    if (op.type === 'remove') {
      out = out.substring(0, op.index) + out.substring(op.endIndex);
    } else if (op.type === 'replace') {
      out = out.substring(0, op.index) + op.replacement + out.substring(op.endIndex);
    }
  }
  out = out.replace(/\n{3,}/g, '\n\n');

  // Remove inline <style> blocks
  const styleBlocks = cssResult.blocks;
  for (let i = styleBlocks.length - 1; i >= 0; i--) {
    const idx = out.indexOf(styleBlocks[i].fullTag);
    if (idx !== -1) out = out.substring(0, idx) + out.substring(idx + styleBlocks[i].fullTag.length);
  }
  out = out.replace(/\n{3,}/g, '\n\n');

  // Find </head> in cleaned HTML
  const bodyIdx2 = out.indexOf('<body');
  const headEnd2 = bodyIdx2 !== -1 ? out.lastIndexOf('</head>', bodyIdx2) : out.indexOf('</head>');
  if (headEnd2 === -1) throw new Error('Lost </head> during cleanup');

  // Insert bundles + CSS before </head>
  let insert = '';

  if (cssResult.content) {
    insert += `\n<link rel="stylesheet" href="/app.css?h=${cssResult.hash}">`;
  }

  if (fs.existsSync(VENDOR_OUT)) {
    insert += `\n<!-- Bridge Kit vendor bundle (Circle CCTP) -->`;
    insert += `\n<script defer src="/vendor/bridge-kit.js"></script>`;
  }

  insert += `\n<!-- Core Bundle: ${coreBundle.count} modules (synchronous) -->`;
  insert += `\n<script src="/bundles/${coreBundle.filename}"></script>`;

  if (appBundle && appBundle.count > 0) {
    insert += `\n<!-- App Bundle: ${appBundle.count} modules (deferred) -->`;
    insert += `\n<script defer src="/bundles/${appBundle.filename}"></script>`;
  }

  if (classResult.skipped.length > 0) {
    insert += `\n<!-- Dormant modules skipped: ${classResult.skipped.length} (oracle + unused) -->`;
  }

  if (extractionResult && extractionResult.extracted.length > 0) {
    insert += `\n<!-- Inline scripts extracted: ${extractionResult.extracted.length} files -->`;
  }

  out = out.substring(0, headEnd2) + insert + '\n' + out.substring(headEnd2);
  out = out.replace(/\n{3,}/g, '\n\n');

  return out;
}

// ═══════════════════════════════════════
// BROTLI SIZE ESTIMATE (Cloudflare auto-compresses)
// ═══════════════════════════════════════

function estimateBrotli(content) {
  // Rough estimate: brotli typically achieves 70-80% of gzip
  // For JS/CSS, brotli is ~20-25% of original size
  const kb = (content.length / 1024).toFixed(0);
  return {
    raw: parseInt(kb),
    estimated: Math.round(content.length * 0.22 / 1024)
  };
}

// ═══════════════════════════════════════
// MAIN
// ═══════════════════════════════════════

async function main() {
  console.log('\n  Elligentt Build v5 — Phase 1-5');
  console.log('  ' + '='.repeat(45) + '\n');

  const start = Date.now();

  // ── Phase 2: Sync ──
  log('Syncing source → public/', 'h1');
  // Remove only generated outputs, never the tracked Pages assets or Functions.
  for (const dir of [...SYNC_MAP.map(m => path.join(ROOT,m.to)), BUNDLE_DIR, VENDOR_DIR]) {
    fs.rmSync(dir, { recursive:true, force:true });
  }
  for (const file of [SRC_HTML, BACKUP_HTML, path.join(PUBLIC, 'app.css')]) fs.rmSync(file, {force:true});
  const syncStats = syncSourceToPublic();
  if (syncStats.errors) throw new Error('Incomplete source sync');
  const loader = path.join(PUBLIC, 'shared/moduleLoader.js');
  writeText(loader, require('./loader-transform.cjs')(readText(loader)));
  log(`Synced: ${syncStats.synced} | Skipped: ${syncStats.skipped} | Errors: ${syncStats.errors}`, 'h2');

  // ── Phase 1.5: Vendor bundle (Circle Bridge Kit) ──
  browserAssets.copy();
  log('Bundling vendor SDK (Circle Bridge Kit)...', 'h1');
  if (!bundleVendor()) throw new Error('Missing required Bridge Kit bundle');
  bundleWalletConnect();

  // ── Verify ──
  if (!fs.existsSync(SOURCE_HTML)) { log('source index.html not found', 'error'); process.exit(1); }
  const originalHTML = readText(SOURCE_HTML);
  log(`Source HTML: ${(originalHTML.length / 1024).toFixed(0)} KB`, 'h2');

  if (!fs.existsSync(BACKUP_HTML)) {
    writeText(BACKUP_HTML, originalHTML);
    log('Backup saved', 'info');
  }

  // ── Phase 3: Module classification ──
  log('Classifying modules (from ModuleLoader tiers)...', 'h1');
  const tiers = parseModuleLoaderTiers();
  log(`Core tier: ${tiers.core.length} paths from CRITICAL+ESSENTIAL`, 'h2');
  log(`Dormant tier: ${tiers.dormant.length} paths to skip`, 'h2');

  // ── Parse ──
  const allScripts = parseScriptTags(originalHTML);
  // Cloudflare injects email-decode at the edge. The source snapshot has
  // no obfuscated email payload. Do not treat the edge script as a local SDK.
  const edge = '/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js';
  if (originalHTML.includes('data-cfemail=')) throw new Error('Unexpected obfuscated email');
  const localScripts = allScripts.filter(s => s.isLocal && s.src !== edge && !browserAssets.scripts.has(s.src));
  if (new Set(localScripts.map(s => s.src)).size !== localScripts.length) throw new Error('Duplicate script');
  if (!tiers.core.length || !tiers.dormant.length) throw new Error('Unrecognized ModuleLoader tiers');
  const extCount = allScripts.filter(s => s.isExternal).length;
  const inlineCount = allScripts.filter(s => s.isInline).length;
  log(`Parsed ${allScripts.length} scripts (${localScripts.length} local, ${extCount} CDN, ${inlineCount} inline)`, 'h2');

  // ── Classify local scripts ──
  const classResult = classifyScripts(localScripts, tiers);
  log(`Classification: ${classResult.core.length} core + ${classResult.app.length} app + ${classResult.skipped.length} skipped`, 'h2');

  // ── Build bundles ──
  log('Building + minifying bundles...', 'h1');
  ensureDir(BUNDLE_DIR);

  // Clean old bundles
  const oldBundles = fs.existsSync(BUNDLE_DIR) ? fs.readdirSync(BUNDLE_DIR).filter(f => f.endsWith('.js')) : [];
  for (const f of oldBundles) fs.unlinkSync(path.join(BUNDLE_DIR, f));

  // Core bundle
  const coreBundle = await buildBundle(classResult.core, 'core');
  writeText(path.join(BUNDLE_DIR, coreBundle.filename), coreBundle.content);
  const coreBrotli = Math.round(coreBundle.content.length * 0.22 / 1024);
  log(`Core: ${coreBundle.filename} (${Math.round(coreBundle.minSize/1024)} KB min, ~${coreBrotli} KB brotli)`, 'h2');

  // App bundle
  let appBundle = null;
  if (classResult.app.length > 0) {
    appBundle = await buildBundle(classResult.app, 'app');
    writeText(path.join(BUNDLE_DIR, appBundle.filename), appBundle.content);
    const appBrotli = Math.round(appBundle.content.length * 0.22 / 1024);
    log(`App: ${appBundle.filename} (${Math.round(appBundle.minSize/1024)} KB min, ~${appBrotli} KB brotli)`, 'h2');
  }

  // Skipped modules
  if (classResult.skipped.length > 0) {
    const skippedKB = classResult.skipped.reduce((sum, s) => {
      const fp = path.join(PUBLIC, s.src.replace(/^\//, ''));
      return sum + (fs.existsSync(fp) ? fs.statSync(fp).size : 0);
    }, 0);
    log(`Skipped: ${classResult.skipped.length} dormant modules (~${Math.round(skippedKB / 1024)} KB saved)`, 'h2');
    classResult.skipped.forEach(s => log(`  skipped: ${s.src}`, 'info'));
  }

  // ── CSS ──
  log('Extracting CSS...', 'h1');
  const styleBlocks = parseStyleBlocks(originalHTML);
  const cssContent = buildCSS(styleBlocks);
  const cssHash = cssContent ? contentHash(cssContent) : '';
  if (cssContent) {
    writeText(path.join(PUBLIC, 'app.css'), cssContent);
    const cssBrotli = Math.round(cssContent.length * 0.22 / 1024);
    log(`CSS: app.css (${Math.round(cssContent.length/1024)} KB, ~${cssBrotli} KB brotli)`, 'h2');
  }

  // ── Phase 4: Extract inline scripts ──
  log('Extracting inline scripts...', 'h1');
  const inlineScripts = allScripts.filter(s => s.isInline);
  const extractionResult = extractInlineScripts(originalHTML, inlineScripts);

  if (extractionResult.extracted.length > 0) {
    const totalLines = extractionResult.extracted.reduce((s, e) => s + e.lines, 0);
    const totalSize = extractionResult.extracted.reduce((s, e) => s + e.size, 0);
    log(`Extracted: ${extractionResult.extracted.length} inline blocks → ${Math.round(totalSize / 1024)} KB (${totalLines} lines)`, 'h2');
    extractionResult.extracted.forEach(e => {
      log(`  ${e.filename}: ${Math.round(e.size / 1024)} KB (${e.lines} lines)`, 'info');
    });
  }
  if (extractionResult.toKeep.length > 0) {
    log(`Kept inline: ${extractionResult.toKeep.length} (Cloudflare config + analytics)`, 'h2');
  }

  // ── Rebuild HTML ──
  log('Rebuilding HTML...', 'h1');
  const cssResult = { content: cssContent, hash: cssHash, blocks: styleBlocks };
  const newHTML = rebuildHTML(originalHTML, coreBundle, appBundle, classResult, cssResult, extractionResult);
  writeText(SRC_HTML, newHTML);

  const pct = ((1 - newHTML.length / originalHTML.length) * 100).toFixed(1);
  log(`HTML: ${(newHTML.length / 1024).toFixed(0)} KB (was ${(originalHTML.length / 1024).toFixed(0)} KB, ${pct}% reduction)`, 'h2');

  // ── Summary ──
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  const totalMin = coreBundle.content.length + (appBundle ? appBundle.content.length : 0) +
    (cssContent ? cssContent.length : 0) +
    extractionResult.extracted.reduce((s, e) => s + e.content.length, 0);
  const totalBrotli = Math.round(totalMin * 0.22 / 1024);

  console.log('\n  ' + '='.repeat(45));
  console.log(`  Build v5 complete in ${elapsed}s`);
  console.log('  ─────────────────────────────────────');
  console.log(`  Core:  ${coreBundle.count} mod, ${Math.round(coreBundle.minSize/1024)} KB (minified)`);
  if (appBundle) console.log(`  App:   ${appBundle.count} mod, ${Math.round(appBundle.minSize/1024)} KB (minified)`);
  if (classResult.skipped.length) console.log(`  Skip:  ${classResult.skipped.length} dormant excluded`);
  if (extractionResult.extracted.length) console.log(`  Inline:${extractionResult.extracted.length} scripts extracted`);
  console.log(`  CSS:   ${styleBlocks.length} blocks, ${Math.round((cssContent||'').length/1024)} KB`);
  console.log(`  Total: ${Math.round(totalMin/1024)} KB min, ~${totalBrotli} KB brotli`);
  console.log('  ' + '='.repeat(45) + '\n');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
