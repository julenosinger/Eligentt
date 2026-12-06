/**
 * Treasury surfaces (Light theme support) - static guarantees.
 *
 * Root cause being protected: the Treasury cards were authored with white-alpha fills/hairlines (invisible on a
 * light page) and 15 panels used a .vault-card class that had no CSS rule at all.
 * The fix is one scoped style block; these tests keep it scoped, token-based and complete.
 * Real rendering (computed styles, 72 section checks) is covered by scripts/ui-verify/treasury-surfaces.mjs.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
const a = html.indexOf('<style id="trs-surfaces">');
const css = a < 0 ? '' : html.slice(a, html.indexOf('</style>', a));
const page = html.slice(html.indexOf('<div class="page" id="page-treasury">'), html.indexOf('<!-- end page-treasury -->'));
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter((r) => r.includes('{')).map((r) => ({ sel: r.slice(0, r.indexOf('{')).replace('<style id="trs-surfaces">', '').trim(), body: r.slice(r.indexOf('{') + 1) }));

describe('Treasury surfaces block', () => {
  it('exists once, after the main styles, inside <head> (not inside a JS string)', () => {
    expect((html.match(/<style id="trs-surfaces">/g) || []).length).toBe(1);
    expect(a).toBeGreaterThan(-1);
    expect(a).toBeLessThan(html.indexOf('</head>'));
  });
  it('every rule is scoped to #page-treasury (Dark base rule) or html[data-theme="light"] #page-treasury', () => {
    expect(rules.length).toBeGreaterThan(15);
    for (const r of rules) {
      const ok = r.sel.startsWith('#page-treasury ') || r.sel.startsWith('html[data-theme="light"] #page-treasury');
      expect(ok, r.sel).toBe(true);
    }
  });
  it('uses theme tokens: no !important, no hard-coded dark values inside Light rules', () => {
    expect(css).not.toContain('!important');
    for (const r of rules.filter((x) => x.sel.startsWith('html[data-theme="light"]'))) {
      expect(r.body, r.sel).not.toMatch(/rgba\(255,\s*255,\s*255/);
    }
  });
  it('defines the previously missing .vault-card surface (Dark + Light) and does not touch other pages', () => {
    expect(rules.some((r) => r.sel === '#page-treasury .vault-card' && /background:/.test(r.body) && /border:/.test(r.body))).toBe(true);
    expect(css).toContain('.vault-card');
    // every .vault-card in the app lives inside the Treasury page, so the scoped rule covers all of them
    expect((html.match(/vault-card/g) || []).length - (css.match(/vault-card/g) || []).length).toBe((page.match(/vault-card/g) || []).length);
  });
  it('covers every Treasury component that used a white-alpha fill or hairline', () => {
    const need = ['vault-metric-card', 'vault-asset-card', 'liq-pool-card', 'turbo-route-card', 'rebal-card', 'vsec-item', 'rebal-chain-row',
      'turbo-step', 'vac-bar', 'liq-stacked-bar', 'liq-util-badge', 'rebal-toggle-slider', 'fc-stat', 'liq-metric', 'rcr-metric', 'rebal-config',
      'vault-ticker', 'trs-sidebar', 'trs-nav-item:hover', 'intent-table-wrap', 'intent-table thead tr', 'intent-table td', 'intent-table tbody tr:hover'];
    for (const n of need) expect(css, n).toContain(n);
  });
  it('Light overrides never repaint the coloured states (turbo-step done/active keep their own colours)', () => {
    expect(css).toContain('.turbo-step:not(.done):not(.active)');
    expect(css).toContain('.turbo-step:not(.done):not(.active) .turbo-step-dot');
  });
  it('the inline --card-inner fallback is now a real Light token', () => {
    expect(css).toContain('--card-inner:var(--card2');
    expect(css).toContain('--trs-hr:');
  });
});

describe('Treasury markup', () => {
  it('Vault tab and panels no longer use the icon that has no glyph in the installed icon font', () => {
    expect(page).not.toContain('ti-vault');
    expect(page).toContain('<i class="ti ti-lock-square"></i><span>Vault</span>');
  });
  it('inline hairlines keep the original Dark value as the fallback of a Light-aware token', () => {
    expect(page).toContain('var(--trs-hr,rgba(255,255,255,.05))');
    expect(page).toContain('var(--trs-hr,rgba(255,255,255,.06))');
    expect(page).not.toMatch(/border-top:1px solid rgba\(255,255,255,\.0[56]\)/);
  });
  it('the original Dark rules are untouched', () => {
    for (const s of ['.vault-metric-card {', '.vault-asset-card {', '.liq-pool-card {', '.turbo-route-card {', '.rebal-card {', '.vsec-item {'])
      expect(html).toContain(s);
    expect(html).toContain('background:rgba(255,255,255,.025); border:1px solid rgba(255,255,255,.07);');
  });
  it('no financial / vault logic was touched: the section ids and handlers are intact', () => {
    for (const id of ['trs-overview', 'trs-vault', 'trs-liquidity', 'trs-fast-bridge', 'trs-rebalancing', 'trs-analytics', 'trs-settlements', 'trs-mint', 'trs-fee-revenue'])
      expect(page).toContain('id="' + id + '"');
    for (const h of ["showTrsSection('vault')", 'vaultRefreshAll()']) expect(page).toContain(h);
  });
});
