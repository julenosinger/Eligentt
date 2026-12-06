/**
 * Unified header - structural guarantees on index.html (UI-1.0.1).
 * The behavioural counterpart is tests/page-header-registry.test.js (real registry, fake DOM) and
 * scripts/ui-verify/header-single-bar.mjs (real browser).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function pages() {
  const re = /<div class="page(?: active)?" id="page-([a-z0-9-]+)"/g;
  const hits = [...html.matchAll(re)];
  return hits.map((m, i) => ({ id: m[1], start: m.index, end: i + 1 < hits.length ? hits[i + 1].index : html.length }));
}
function blockAt(start) {
  let depth = 0;
  for (const m of html.slice(start).matchAll(/<div\b|<\/div>/g)) {
    depth += m[0] === '<div' ? 1 : -1;
    if (depth === 0) return html.slice(start, start + m.index + m[0].length);
  }
  throw new Error('unbalanced');
}
const count = (s, needle) => s.split(needle).length - 1;

const EXPECTED = ['aiwallet', 'autonoma', 'autonoma2', 'batch', 'bridge', 'capital-hub', 'invoices', 'pool', 'queue', 'recipients', 'reports', 'rwa', 'schedule', 'send', 'settings', 'swap', 'tax', 'templates', 'treasury', 'unified-balance', 'xchain', 'xcdashboard'];

describe('every routed page owns exactly one header root', () => {
  const P = pages();
  it('all pages of the router are accounted for', () => {
    expect(P.map((p) => p.id).sort()).toEqual(EXPECTED.slice().sort());
  });
  for (const id of EXPECTED.filter((x) => x !== 'swap')) {
    it('page-' + id + ' has exactly one [data-ph] header root', () => {
      const p = P.find((x) => x.id === id);
      expect((html.slice(p.start, p.end).match(/\sdata-ph(?=[\s>])/g) || []).length).toBe(1);
    });
  }
  it('Swap header: unchanged markup, adopted ONLY on mobile Standard (mode function, transient, one root)', () => {
    const p = P.find((x) => x.id === 'swap');
    const seg = html.slice(p.start, p.end);
    expect(seg).toContain('class="page-header swp-std-header" id="swp-std-header" data-ph>');
    expect((seg.match(/\sdata-ph(?=[\s>])/g) || []).length).toBe(1);
    const js = fs.readFileSync(path.join(root, 'shared/pageHeader.js'), 'utf8');
    expect(js).toContain("register('swap', {");
    expect(js).toContain('transient: true');
    expect(js).toContain("swp-standard");
    expect(js).toContain("(max-width:768px)");
    expect(js).not.toContain("register('swap', { mode: 'park' })");
  });
  it('Swap on mobile Standard: terminal bar hidden ONLY while the header owns the controls (no JS = no lost controls)', () => {
    expect(html).toContain('#page-swap.swp-standard:has(#swp-std-header.ph-bar) .st-header{display:none !important}');
    expect(html).toContain('.swp-std-header:not(.ph-bar) .ph-actions{margin-left:auto;display:flex;gap:8px;align-items:center}');
    expect(html).toContain('.swp-std-header .swp-slip-btn{display:none}');
    expect(html).toContain('onclick="swpToggleSettings()" title="Slippage settings"');     // same existing handler, no new logic
    expect(html).toContain('onclick="swpOpenHistory()"');
  });
  it('.ph-actions / .ph-primary groups are DIRECT children of their header root (the registry relies on :scope >)', () => {
    for (const p of P) {
      const seg = html.slice(p.start, p.end);
      const at = seg.search(/<div class="[^"]*"[^>]* data-ph/);
      if (at < 0) continue;
      const blk = blockAt(p.start + at);
      let depth = 0; const direct = [];
      for (const m of blk.matchAll(/<div\b[^>]*>|<\/div>|<span class="ph-actions">/g)) {
        if (m[0] === '</div>') { depth--; continue; }
        if (m[0].startsWith('<span')) { if (depth === 1) direct.push('span'); continue; }
        depth++;
        if (depth === 2 && /class="ph-(actions|primary)"/.test(m[0])) direct.push(m[0]);
      }
      const total = (blk.match(/class="ph-(actions|primary)"/g) || []).length;
      expect(direct.length, p.id).toBe(total);
    }
  });
});

describe('global controls', () => {
  it('each control exists exactly once in the markup, initially inside the .topbar (works without JS)', () => {
    for (const id of ['theme-toggle-btn', 'active-network-pill', 'wchip', 'mobile-hamburger', 'wf-stepper'])
      expect(count(html, 'id="' + id + '"'), id).toBe(1);
    const tb = html.indexOf('<div class="topbar">');
    const end = html.indexOf('<!-- PAGE: BATCH', tb) > 0 ? html.indexOf('<!-- PAGE: BATCH', tb) : tb + 6000;
    const seg = html.slice(tb, end);
    for (const id of ['theme-toggle-btn', 'active-network-pill', 'wchip', 'mobile-hamburger', 'wf-stepper']) expect(seg).toContain('id="' + id + '"');
  });
  it('the original handlers are untouched', () => {
    expect(html).toContain('onclick="toggleTheme()"');
    expect(html).toContain('id="active-network-pill" onclick="openNetworkSelector()"');
    expect(html).toContain('id="wchip" onclick="walletChipClick()"');
    expect(html).toContain('id="mobile-hamburger" onclick="toggleMobileSidebar()"');
  });
});

describe('wiring', () => {
  it('pageHeader.js loads before the Capital Hub scripts and is hooked once into showPage()', () => {
    const a = html.indexOf('<script src="/shared/pageHeader.js"></script>');
    const b = html.indexOf('<script src="/shared/capitalHub.js"></script>');
    expect(a).toBeGreaterThan(-1);
    expect(a).toBeLessThan(b);
    expect(count(html, 'PageHeaderRegistry.activate(id)')).toBe(1);
    const i = html.indexOf('PageHeaderRegistry.activate(id)');
    const line = html.slice(html.lastIndexOf('\n', i), html.indexOf('\n', i));
    expect(line).toContain('try {');
    expect(line).toContain('catch');
    expect(html.slice(html.lastIndexOf('\n', i - 200), i)).toContain("navEl.classList.add('active')");
  });
  it('the Batch page registers the stepper slot', () => {
    expect(fs.readFileSync(path.join(root, 'shared/pageHeader.js'), 'utf8')).toContain("register('batch', { stepper: true })");
  });
});

describe('CSS contract', () => {
  const a = html.indexOf('<style id="ph-unified-header">');
  const css = html.slice(a, html.indexOf('</style>', a));
  it('one reference height, an empty topbar takes no space, and no hacks', () => {
    expect(css).toContain(':root{--ph-h:56px}');
    expect(css).toContain('.topbar.ph-empty{display:none}');
    expect(css).not.toMatch(/100vw|margin-left:-|margin-right:-|margin-top:-|transform:\s*scale|zoom:/);
  });
  it('Swap rules are preserved: the Standard top bar stays hidden and the legacy mobile header rules only skip adopted bars', () => {
    expect(html).toContain('body:has(#page-swap.swp-standard.active) .topbar{display:none}');
    expect(html).toContain('.page-header:not([data-ph]){flex-wrap:wrap;padding:10px 14px;gap:8px}');
    expect(html).toContain('.page-header:not([data-ph])>div:last-child{width:100%;');
  });
  it('the stepper keeps its mobile compaction inside the new bar', () => {
    expect(html).toContain('.topbar .step,.ph-bar .step{display:none}');
    expect(html).toContain('.topbar #wf-live,.ph-bar #wf-live{display:none!important}');
  });
});

describe('financial freeze', () => {
  it('the registry and its CSS contain nothing financial', () => {
    const js = fs.readFileSync(path.join(root, 'shared/pageHeader.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const w of ['gateway', 'Gateway', 'saExecGateway', 'gatewayMint', 'ubGwDep', 'approve', 'allowance', 'transfer(', 'signer', 'wallet_', 'eth_']) expect(js, w).not.toContain(w);
  });
  it('Capital Hub keeps its refresh handler and Mainnet badge ids (only a label span was added)', () => {
    expect(html).toContain('id="ch-header-refresh" onclick="if(window.CapitalHubUI) CapitalHubUI.refresh()"');
    expect(html).toContain('id="ch-header-env"');
    expect(html).toContain('<span class="ph-lbl">Refresh</span>');
  });
});
