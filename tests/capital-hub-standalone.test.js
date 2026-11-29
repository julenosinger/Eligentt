/**
 * capital-hub-standalone.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.4.1 — Capital Hub Standalone Architecture (GATE B/C).
 *
 * Verifies (source-level — no browser):
 *   1. Capital Hub is a FIRST-LEVEL nav item (id="nav-capital-hub") and a
 *      first-level page (#page-capital-hub) — no longer embedded in Treasury.
 *   2. The six internal sections map to their URL routes (/capital-hub/<section>).
 *   3. Routing: showPage handles 'capital-hub', direct-URL sub-route parsing,
 *      and the tab↔URL sync helpers are exposed on CapitalHubUI.
 *   4. The old Treasury entrypoint (showTrsSection('capital-hub')) redirects to
 *      the standalone page (backward compatibility).
 *   5. The visibility contract is scoped to #page-capital-hub (not Treasury).
 *   6. No duplicate #ch-root / #trs-capital-hub; scripts unchanged.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'shared/capitalHubUI.js'), 'utf8');
const manage = fs.readFileSync(path.join(root, 'shared/capitalHubManage.js'), 'utf8');
const count = (s, needle) => s.split(needle).length - 1;

describe('Capital Hub — standalone first-level navigation (GATE B)', () => {
  it('is a first-level nav item that opens the capital-hub route', () => {
    expect(html).toContain('id="nav-capital-hub"');
    expect(html).toContain('onclick="showPage(\'capital-hub\')"');
  });

  it('has exactly one standalone page container and one render root', () => {
    expect(count(html, 'id="page-capital-hub"')).toBe(1);
    expect(count(html, 'id="ch-root"')).toBe(1);
  });

  it('is no longer a Treasury sub-section (no trs-nav-capital-hub)', () => {
    expect(html).not.toContain('id="trs-nav-capital-hub"');
    const ids = [...html.matchAll(/id="trs-nav-([a-z-]+)"/g)].map((m) => m[1]);
    expect(ids).not.toContain('capital-hub');
  });

  it('still ships the four capitalHub scripts in load order', () => {
    ['capitalHub.js', 'capitalHubUI.js', 'capitalHubTabs.js', 'capitalHubManage.js'].forEach((f) =>
      expect(html).toContain('<script src="/shared/' + f + '"></script>')
    );
  });
});

describe('Capital Hub — routing & state persistence (GATE C)', () => {
  it('showPage initialises Capital Hub (onShow + sub-route tab)', () => {
    expect(html).toContain("if (id === 'capital-hub') {");
    expect(html).toContain('window.CapitalHubUI.onShow()');
    expect(html).toContain('window.__chRouteTab');
  });

  it('parses the /capital-hub/<section> sub-route on load', () => {
    expect(html).toContain("const _routeSegs = _routePath.replace(/^\\/+/");
    expect(html).toContain("window.__chRouteTab = _routeSub");
  });

  it('the old Treasury entrypoint redirects to the standalone page', () => {
    expect(html).toContain("else if (name === 'capital-hub') { if (typeof showPage === 'function') showPage('capital-hub'); }");
  });

  it('CapitalHubUI exposes tab↔route helpers and syncs the URL', () => {
    expect(ui).toContain('tabFromSection');
    expect(ui).toContain('sectionFromTab');
    expect(ui).toContain('setTab');
    expect(ui).toContain("history.replaceState(null, '', target)");
    expect(ui).toContain("'/capital-hub/' + section");
  });

  it('maps all six sections to their internal tab keys', () => {
    for (const s of ['overview', 'manage-funds', 'networks', 'transactions', 'analytics', 'security']) {
      expect(ui).toContain("'" + s + "'");
    }
    expect(ui).toContain("'manage-funds': 'manage'");
  });

  it('the visibility guard is scoped to the standalone page (not Treasury)', () => {
    expect(ui).toContain("document.getElementById('page-capital-hub')");
    expect(ui).toContain("classList.contains('active')");
  });
});

describe('Capital Hub — premium financial UI (1.0.1D.4.1.1)', () => {
  it('renders five Quick Actions (Deposit, Send, Cross-chain, Withdraw, Charge)', () => {
    for (const k of ['deposit', 'send', 'crosschain', 'withdraw', 'charge']) {
      expect(ui).toContain('data-ch-open-manage="' + k + '"');
    }
  });

  it('the five shortcuts navigate INTERNALLY (no external redirect, no auto-transaction)', () => {
    // openManage switches to Manage Funds and selects the operation — never launch()/showPage.
    expect(ui).toContain('UI.openManage');
    expect(manage).toContain('UI.openManage = function');
    expect(manage).toContain("UI.setTab('manage')");
    // The Overview actions() block must not redirect to Send Assets / Billing.
    const actionsSrc = ui.slice(ui.indexOf('function actions()'), ui.indexOf('function assetTabs()'));
    expect(actionsSrc).not.toContain("showPage('send')");
    expect(actionsSrc).not.toContain("showPage('links')");
    expect(actionsSrc).not.toContain('data-ch-act=');
  });

  it('renders the donut chart for Liquidity Distribution (SVG arcs)', () => {
    expect(ui).toContain('chp-donut-ring');
    expect(ui).toContain('stroke-dasharray');
    expect(ui).toContain('chp-donut-center');
  });

  it('uses a 2-column bottom layout for Recent Operations + Network Balances', () => {
    expect(ui).toContain('chp-bottom');
  });

  it('uses premium scoped design tokens (teal/surface/inflow/outflow)', () => {
    expect(html).toContain('--teal:#00E5D0');
    expect(html).toContain('--ch-surf:#101827');
    expect(html).toContain('--inflow:#00D9B5');
    expect(html).toContain('--outflow:#A78BFA');
  });
});

describe('Capital Hub — activity panel & network balances (1.0.1D.4.1.3)', () => {
  it('Recent Operations is an activity panel with filters + internal scroll + footer', () => {
    expect(ui).toContain('data-ch-rec-filter');
    for (const f of ['all', 'pending', 'confirmed', 'failed']) expect(ui).toContain("'" + f + "'");
    expect(ui).toContain('chp-op-list');
    expect(ui).toContain('chp-op-foot');
    expect(html).toContain('.chp-op-list{');
    expect(html).toContain('overflow-y:auto');
  });

  it('has a premium empty state that navigates to Manage Funds internally', () => {
    expect(ui).toContain('No recent activity');
    expect(ui).toContain('Manage Funds');
    expect(ui).toContain('data-ch-open-manage="deposit"');
  });

  it('Network Balances uses compact expandable rows (no wide table, no horizontal cutoff)', () => {
    expect(ui).toContain('chp-nb-row');
    expect(ui).toContain('chp-nb-detail');
    expect(ui).toContain('chp-nb-detail-grid');
    expect(ui).toContain('UI.networksTable = networksTable');
  });

  it('the two bottom cards align to equal height (align-items:stretch)', () => {
    expect(html).toContain('.chp-bottom{align-items:stretch}');
    expect(html).toContain('.chp-bottom>.ch-panel{display:flex;flex-direction:column;min-height:0');
  });

  it('constrains the activity + network lists so height does NOT grow with history', () => {
    expect(html).toContain('.chp-op-list{flex:1;min-height:0;max-height:380px;overflow-y:auto');
    expect(html).toContain('.chp-nb-list{display:flex;flex-direction:column;gap:4px;min-height:0;max-height:380px;overflow-y:auto');
  });
});

describe('Capital Hub — unified page header (UI-1.0)', () => {
  it('moves the Capital Hub identity into the shared .page-header', () => {
    expect(html).toContain('id="ch-header-env"');
    expect(html).toContain('id="ch-header-refresh"');
    expect(html).toContain('chp-gwby');
  });

  it('removes the redundant internal .ch-head (only the 6 sub-tabs remain)', () => {
    expect(ui).not.toContain('class="ch-head"');
    expect(ui).not.toContain('ch-head-ic');
    expect(ui).toContain('syncHeader');
    expect(ui).toContain("'ch-header-env'");
  });
});
