/**
 * FASE 3 — Billing/Liquidity "Under Construction" + compact Footer +
 * Unified Balance Arc Mainnet-only guard.
 * ═══════════════════════════════════════════════════════════════════════
 * Pure source inspection — no DOM required.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function between(start, end) {
  const i = html.indexOf(start);
  if (i < 0) return '';
  const j = html.indexOf(end, i);
  return html.slice(i, j < 0 ? html.length : j);
}

function footerRegion() {
  const i = html.indexOf('<footer class="site-footer"');
  if (i < 0) return '';
  const j = html.indexOf('</footer>', i);
  return html.slice(i, j < 0 ? html.length : j + 9);
}

describe('Billing — live views (FASE 3)', () => {
  it('Billing page exists and exposes its active controls', () => {
    const page = between('<div class="page" id="page-invoices">', '<div class="page" id="page-recipients">');
    expect(page).toContain('Billing');
    expect(page).toContain('billing-view-invoices');
  });

  it('invoices and payment links are available', () => {
    const page = between('<div class="page" id="page-invoices">', '<div class="page" id="page-recipients">');
    expect(page).toContain('billing-view-links');
    expect(page).toContain('pl-cards-body');
    expect(page).toContain('inv-tbody');
  });
});

describe('Liquidity — active tabs (FASE 3)', () => {
  it('Liquidity page exists and exposes its active controls', () => {
    const page = between('<div class="page" id="page-pool">', '<div class="page" id="page-send">');
    expect(page).toContain('Liquidity');
    expect(page).toContain('liq-tab-explore');
    expect(page).toContain('liq-tab-positions');
  });

  it('old Liquidity content (pool grid / positions) is no longer rendered', () => {
    const page = between('<div class="page" id="page-pool">', '<div class="page" id="page-send">');
    expect(page).not.toContain('pool-grid');
    expect(page).not.toContain('pool-list-view');
    expect(page).not.toContain('pool-detail-view');
  });
});

describe('Footer — compact + Arc Mainnet only (FASE 3)', () => {
  const footer = footerRegion();

  it('contains the essential status/brand/legal content', () => {
    expect(footer).toContain('All systems operational');
    expect(footer).toContain('© 2026 Elligentt');
    expect(footer).toContain('Built on');
    expect(footer).toContain('/networks/arc.svg');
    expect(footer).toContain('Powered by');
    expect(footer).toContain('USDC &amp; App Kit');
    expect(footer).toContain('Privacy Policy');
    expect(footer).toContain('Terms of Service');
    expect(footer).toContain('Cookie Policy');
  });

  it('has no Arc Testnet references', () => {
    expect(footer).not.toContain('5042002');
    expect(footer).not.toContain('Arc Testnet');
    expect(footer).not.toContain('testnet.arcscan.app');
  });
});

describe('Unified Balance — Arc Mainnet-only guard (FASE 3)', () => {
  it('has a Mainnet guard + guard placeholder', () => {
    expect(html).toContain('function ubIsMainnet');
    expect(html).toContain('id="ub-guard"');
    expect(html).toContain('Arc Mainnet Required');
    expect(html).toContain('Access restricted — check your permissions');
    expect(html).toContain('Number(activeChainId) === 5042');
  });

  it('initializes the connected wallet with wallet-scoped cache and no testnet fallback', () => {
    const init = between('function ubInit', 'function ubRefresh');
    expect(init).toContain("UnifiedBalanceEngine.isCacheValid(walletAddress");
    expect(init).toContain("ubShowState('empty')");
    // No fallback to Testnet
    expect(init).not.toContain('5042002');
  });

  it('removed UB sections are absent', () => {
    expect(html).not.toContain('id="ub-financial-center"');
    expect(html).not.toContain('id="ub-intelligence"');
    expect(html).not.toContain('id="ub-agents-card"');
    expect(html).not.toContain('id="ub-aos-card"');
    expect(html).not.toContain('id="ub-automation-card"');
    expect(html).not.toContain('id="ub-system-card"');
  });
});

describe('Swap — unchanged (FASE 3 regression guard)', () => {
  it('Swap providers/aggregator are intact', () => {
    expect(html).toContain('SwapAggregator.getBestQuote');
    expect(html).toContain('/shared/TowerAdapter.js');
    expect(html).toContain('/shared/LiFiAdapter.js');
    expect(html).toContain('/shared/SwapAggregator.js');
    expect(html).toContain("source = 'Tower Exchange'");
    expect(html).toContain("source = _selLifiLabel");
  });
});

describe('Swap — Base network + LI.FI tokens (FASE 4)', () => {
  it('Base (8453) registers USDC + EURC for LI.FI swaps', () => {
    const reg = between('8453: {', '42161: {');
    expect(reg).toContain("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"); // Base USDC
    expect(reg).toContain("0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42"); // Base EURC
  });

  it('swap token list is chain-aware (swapAvailableTokens)', () => {
    expect(html).toContain('function swapAvailableTokens');
    expect(html).toContain("getTokenAddressForChain(cid, t.sym)");
    expect(html).toContain("t.sym === 'ETH'");
  });

  it('no left asset-market column (reverted — production keeps prior layout)', () => {
    expect(html).not.toContain('id="swap-assets-panel"');
    expect(html).not.toContain('function renderAssetMarket');
  });
});
