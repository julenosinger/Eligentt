/**
 * Unified Balance Consolidation (UI-1.1.2) — Capital Hub as primary interface.
 * ═══════════════════════════════════════════════════════════════════════
 * The "Balance" (Unified Balance) sidebar + mobile bottom-nav entry is hidden,
 * while the Unified Balance engine, page DOM, routing and internal access
 * (Autonoma quick actions, deep links) are preserved intact. These are
 * structural guards — no engine/execution/financial logic is touched.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

describe('Unified Balance consolidation — menu hiding (GATE B)', () => {
  it('sidebar Balance entry is hidden, not removed (id + onclick preserved)', () => {
    const entry = html.match(/<div class="nav-item" id="nav-unified-balance"[^>]*>/);
    expect(entry).toBeTruthy();
    expect(entry[0]).toContain('style="display:none"');
    expect(entry[0]).toContain("showPage('unified-balance')");
    expect(entry[0]).toContain('title="Unified Balance"');
  });

  it('mobile bottom-nav Balance entry is hidden, not removed', () => {
    const entry = html.match(/<button class="mob-nav-btn" id="mob-nav-unified-balance"[^>]*>/);
    expect(entry).toBeTruthy();
    expect(entry[0]).toContain('style="display:none"');
    expect(entry[0]).toContain("showPage('unified-balance')");
  });

  it('Capital Hub remains the primary entry with its Unified badge', () => {
    const line = html.split('\n').find((l) => l.includes('id="nav-capital-hub"'));
    expect(line).toBeTruthy();
    expect(line).not.toContain('display:none');
    expect(line).toContain('title="Capital Hub"');
    expect(line).toContain('>Unified<');
  });

  it('PAYMENTS section order is Send Assets → Batch Payments → Billing → Capital Hub', () => {
    const send = html.indexOf('id="nav-send"');
    const batch = html.indexOf('id="nav-batch"');
    const billing = html.indexOf('id="nav-invoices"');
    const hub = html.indexOf('id="nav-capital-hub"');
    expect(send).toBeGreaterThan(-1);
    expect(send).toBeLessThan(batch);
    expect(batch).toBeLessThan(billing);
    expect(billing).toBeLessThan(hub);
  });
});

describe('Unified Balance consolidation — engine preservation (GATE C/D)', () => {
  it('the Unified Balance page DOM is still present (engine not removed)', () => {
    expect(html).toContain('<div class="page" id="page-unified-balance">');
  });

  it('ubInit + showPage wiring for unified-balance is preserved', () => {
    expect(html).toContain("id === 'unified-balance'");
    expect(html).toContain('ubInit');
  });

  it('internal access (Autonoma quick actions) still routes to unified-balance', () => {
    // Autonoma profile/balance cards keep their showPage('unified-balance') action.
    expect(html.split("showPage('unified-balance')").length - 1).toBeGreaterThanOrEqual(4);
  });

  it('the /unified-balance deep-link route is NOT redirected (route preserved)', () => {
    // No showPage rewrite of 'unified-balance' → 'capital-hub' anywhere.
    expect(html).not.toContain("id === 'unified-balance' && (id = 'capital-hub'");
    expect(html).not.toContain("showPage('unified-balance'); showPage('capital-hub')");
  });

  it('Unified Balance financial engine markers are untouched', () => {
    expect(html).toContain('UBScreen');
    expect(html).toContain('ubGatewayRender');
  });
});
