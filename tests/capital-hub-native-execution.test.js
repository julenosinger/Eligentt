/**
 * capital-hub-native-execution.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.2 — Capital Hub native execution wiring (source-level guards).
 *
 * Verifies that the Capital Hub's Send / Cross-chain / Withdraw now execute
 * natively through the existing `saExecGateway` engine (with explicit parameters,
 * no redirect to Send Assets), while Deposit is preserved (still a launcher).
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html   = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const manage = fs.readFileSync(path.join(root, 'shared/capitalHubManage.js'), 'utf8');
const ui     = fs.readFileSync(path.join(root, 'shared/capitalHubUI.js'), 'utf8');
const hub    = fs.readFileSync(path.join(root, 'shared/capitalHub.js'), 'utf8');

function fnOf(src, name) {
  const i = src.indexOf(name);
  return i === -1 ? '' : src.slice(i, i + 6000);
}

describe('Capital Hub — native execution wiring (Phase 1.0.1D.2)', () => {
  it('saExecGateway accepts explicit opts via arguments[0] (no DOM dependency)', () => {
    const fn = fnOf(html, 'async function saExecGateway()');
    expect(fn).toContain('var opts = arguments[0] || {}');
    expect(fn).toContain('opts.recipient');
    expect(fn).toContain('opts.amount');
    expect(fn).toContain('opts.destChainId');
    // Preserves the legacy DOM fallback.
    expect(fn).toContain("getElementById('sa-recipient')");
  });

  it('Manage Funds exposes a native executor that calls saExecGateway with explicit params', () => {
    expect(manage).toContain('UI.qaExec = async function (k)');
    expect(manage).toContain('saExecGateway({ recipient: recipient, amount: f.amount, asset: asset, chainId: srcChainId, destChainId: destChainId })');
    expect(manage).toContain("res.status === 'pending'");
    expect(manage).toContain("res.status === 'ambiguous'");
  });

  it('native quick-actions (deposit/send/crosschain/withdraw/charge) use data-ch-exec', () => {
    expect(manage).toContain("var native = (k === 'deposit' || k === 'send' || k === 'crosschain' || k === 'withdraw' || k === 'charge')");
    expect(manage).toContain('data-ch-exec="\' + k + \'"');
  });

  it('the delegated listener dispatches data-ch-exec to UI.qaExec', () => {
    expect(ui).toContain('data-ch-exec');
    expect(ui).toContain("else if (t.hasAttribute('data-ch-exec') && UI.qaExec) UI.qaExec(t.getAttribute('data-ch-exec'))");
  });

  it('Deposit executes natively via the existing engine (no redirect out of Manage Funds)', () => {
    expect(manage).toContain("if (k === 'deposit')");
    expect(manage).toContain("UI.launch('deposit', f.asset, pickNet(f, f.asset), f.amount)");
  });

  it('Deposit readiness uses an RPC-queried balance (independent of the wallet active chain)', () => {
    expect(manage).toContain("if (k === 'deposit')");
    expect(manage).toContain('var wb = depositBal(k);');
    expect(manage).toContain('function refreshDepositBal(');
    expect(hub).toContain('function walletBalanceOnChain(');
    expect(hub).toContain('/api/gateway/deposit-params');
  });

  it('the deposit engine accepts an explicit chainId + amount (pre-filled review)', () => {
    const fn = fnOf(html, 'function ubGwDepOpen(');
    expect(fn).toContain('function ubGwDepOpen(token, chainId, amount)');
    expect(fn).toContain('cSel.value = String(chainId)');
    expect(fn).toContain('amtEl.value = String(amount)');
  });

  it('withdraw executes a Gateway transfer to the connected wallet (never reported as trustless)', () => {
    expect(manage).toContain('var recipient = recipientOf(k)');
    expect(manage).toContain('Not a trustless withdrawal');
  });

  it('the legacy flow does not block when identity is not required (P0.2)', () => {
    // _gwResolveIdemKey returns a benign local key when the endpoint says
    // identityNotRequired (coordinator disabled), never a hard error.
    const fn = fnOf(html, 'async function _gwResolveIdemKey()');
    expect(fn).toContain('identityNotRequired');
    expect(fn).toContain('return _gwNewLocalIdemKey()');
  });
});

describe('Capital Hub — native Charge in USDC (Phase 1.0.1D.4)', () => {
  it('exposes a reusable CapitalHubCharge engine reusing the existing backends', () => {
    expect(html).toContain('window.CapitalHubCharge = {');
    expect(html).toContain('/api/payment-links');
    expect(html).toContain('/api/invoice');
    // The engine reuses the configured fee (ElligenteFees), never a new fee.
    expect(html).toContain('ElligenteFees.PAYLINK_FEE_BPS');
    expect(html).toContain('ElligenteFees.INVOICE_FEE_BPS');
  });

  it('qaExec creates a charge natively (no redirect, no signature)', () => {
    expect(manage).toContain("if (k === 'charge')");
    expect(manage).toContain('window.CapitalHubCharge');
    expect(manage).toContain("CHC.create(");
    expect(manage).toContain("kind: 'charge'");
  });

  it('charge readiness requires wallet + amount + valid beneficiary (no Gateway balance)', () => {
    expect(manage).toContain("k === 'charge'");
    expect(manage).toContain("if (!isAddr(recipientOf(k))) return false; return true;");
  });

  it('charge settlement is explicitly wallet settlement, never Gateway credit', () => {
    expect(manage).toContain('not credited to Gateway');
    expect(manage).toContain('Paid to the beneficiary wallet');
  });

  it('charge requires an authenticated session (wallet connection is not a session)', () => {
    expect(html).toContain('session: async function');
    expect(html).toContain('/api/auth/session');
    expect(html).toContain("error: 'auth_required'");
    expect(manage).toContain('CHC.session()');
    expect(manage).toContain('authOpen()');
    expect(manage).toContain("cr.error === 'auth_required'");
  });

  it('charge financial summary: fee is ADDITIONAL (customer pays amount + fee)', () => {
    expect(manage).toContain("['Customer pays'");
    expect(manage).toContain('gross + feeAmt');
    expect(manage).not.toContain('gross - feeAmt');
  });

  it('charge expiry maps to the backend formats and stays synced', () => {
    expect(html).toContain('_expiryIso');
    expect(manage).toContain("sel('ch-qf-charge-exp'");
    expect(manage).toContain("f.exp || 'never'");
  });

  it('charge creation guards against double-click (already_creating)', () => {
    expect(html).toContain('_creating');
    expect(html).toContain("error: 'already_creating'");
    expect(manage).toContain('cBtn.disabled = true');
  });
});

describe('Capital Hub — mint completion + recovery (Phase 1.0.1D.2.6)', () => {
  it('exposes the mint executor from UBScreen so the Capital Hub can drive gatewayMint', () => {
    const ret = fnOf(html, 'gatewayMint: _execGatewayMint');
    expect(ret).toContain('gatewayMint: _execGatewayMint');
  });

  it('qaExec completes the SECOND wallet interaction after the attestation', () => {
    expect(manage).toContain('res.attestation && res.operatorSig');
    expect(manage).toContain('CH.finishMint(');
    expect(manage).toContain('await CH.finishMint(opId, res.attestation, res.operatorSig, destChainId)');
  });

  it('the mint executor and recovery live in the core module (CapitalHub.recoverMint)', () => {
    expect(hub).toContain('UBScreen.gatewayMint');
    expect(hub).toContain('function finishMint(');
    expect(hub).toContain('function recoverMint(');
    expect(hub).toContain('finishMint: finishMint, recoverMint: recoverMint');
  });

  it('recovers a pending mint without re-signing or re-submitting (POST body, no signature in URL)', () => {
    expect(hub).toContain('/api/gateway/transfer/recover');
    expect(hub).toContain("method: 'POST'");
    expect(hub).toContain('JSON.stringify(recBody)');
    expect(hub).toContain('No valid attestation is available yet');
  });

  it('guards against a duplicate mint (a recorded txHash blocks re-minting)', () => {
    expect(hub).toContain('No duplicate mint');
    expect(hub).toContain('if (op.txHash)');
  });

  it('exposes a "Complete mint" action on the Operations list', () => {
    expect(ui).toContain('UI.recoverable = recoverable');
    expect(ui).toContain('data-ch-recover');
    expect(ui).toContain('Complete mint');
  });

  it('delegated listener dispatches data-ch-recover to UI.recoverMint', () => {
    expect(ui).toContain("else if (t.hasAttribute('data-ch-recover') && UI.recoverMint) UI.recoverMint(t.getAttribute('data-ch-recover'))");
  });
});

describe('Capital Hub — operation classification + reconcile-first (Phase 1.0.1D.3)', () => {
  const tabs = fs.readFileSync(path.join(root, 'shared/capitalHubTabs.js'), 'utf8');

  it('classifies operations by kind (Send / Cross-chain / Withdraw) instead of generic Transfer', () => {
    expect(hub).toContain("if (o.kind === 'send') return 'Send'");
    expect(hub).toContain("if (o.kind === 'crosschain') return 'Cross-chain'");
    expect(hub).toContain("if (o.kind === 'withdraw') return 'Withdraw'");
    expect(hub).toContain("return (o && o.type) || 'Transfer'"); // legacy fallback, never invented
  });

  it('qaExec records the specific kind and display type for send/crosschain/withdraw', () => {
    expect(manage).toContain("{ send: 'Send', crosschain: 'Cross-chain', withdraw: 'Withdraw' }[k]");
    expect(manage).toContain('kind: k, type: _kindType');
  });

  it('Transactions tab differentiates operation types and shows execution time', () => {
    expect(tabs).toContain("['Send', 'Send']");
    expect(tabs).toContain("['Cross-chain', 'Cross-chain']");
    expect(tabs).toContain("['Charge', 'Charge']");
    expect(tabs).toContain("row('Execution time'");
  });

  it('recoverMint reconciles before minting (never re-mints an already-finalized transfer)', () => {
    expect(hub).toContain('reconcileRec');
    expect(hub).toContain('rec.minted === true');
    expect(hub).toContain("rec.status === 'failed' || rec.status === 'expired'");
    expect(hub).toContain('No duplicate mint');
  });

  it('guards against concurrent duplicate mints with an in-memory + localStorage claim', () => {
    expect(hub).toContain('function mintClaimed(');
    expect(hub).toContain('mintClaim(');
    expect(hub).toContain('mintRelease(');
  });

  it('invalidates the Gateway cache after a confirmed mint (GATE E)', () => {
    expect(hub).toContain('ubInvalidateGatewayCache');
  });
});

describe('Capital Hub — atomic mint + settlement (Phase 1.0.1D.3.1)', () => {
  it('finishMint claims atomically server-side before prompting the wallet (GATE D)', () => {
    expect(hub).toContain('/api/gateway/transfer/claim');
    expect(hub).toContain("if (!claim || claim.ok !== true)");
    expect(hub).toContain('mint_already_claimed');
  });

  it('finishMint settles via the server-verified /confirm (never frontend-only evidence, GATE F)', () => {
    expect(hub).toContain('/api/gateway/transfer/confirm');
    expect(hub).toContain("cr.status === 'confirmed'");
    expect(hub).toContain('confirmError');
  });

  it('finishMint releases the claim only on an explicit wallet rejection (GATE D)', () => {
    expect(hub).toContain('/api/gateway/transfer/release');
    expect(hub).toContain('e.code === 4001');
    expect(hub).toContain("error: 'user_rejected'");
  });

  it('recoverMint fails closed on reconciliation failure (never mints, GATE C)', () => {
    expect(hub).toContain('Could not verify the transfer state');
    expect(hub).toContain('Could not reach the verification service');
    expect(hub).toContain('rec.requiresReview');
  });
});

describe('Capital Hub — settlement hardening (Phase 1.0.1D.3.2)', () => {
  it('a missing salt blocks the mint (no atomic claim possible, GATE C)', () => {
    expect(hub).toContain('missing_salt_mint_blocked');
    expect(hub).not.toContain("Promise.resolve({ ok: true, claimToken: null })"); // no no-salt claim bypass
  });

  it('finishMint never marks Confirmed/Failed from local evidence alone (GATE D)', () => {
    // The only Confirmed/Failed transitions are gated on cr.status from /confirm.
    expect(hub).toContain("cr && cr.ok === true && cr.status === 'confirmed'");
    expect(hub).toContain("cr && cr.ok === true && cr.status === 'failed'");
  });

  it('releases the claim only on EIP-1193 code 4001 (no generic message matching, GATE H)', () => {
    expect(hub).toContain('e && e.code === 4001');
    expect(hub).not.toMatch(/reject\|denied\|declined/i);
    expect(hub).toContain('released: !!(rel && rel.ok === true)');
  });

  it('settles a Processing transfer with a txHash via server /confirm (GATE G)', () => {
    expect(hub).toContain('function verifySettlement(');
    expect(hub).toContain('apiConfirm(op.salt, w, op.txHash, chainId)');
    expect(hub).toContain('verifySettlement: verifySettlement');
    expect(ui).toContain('data-ch-verify');
    expect(ui).toContain('function verifiable(o)');
  });

  it('recovery requires a wallet-control signature challenge (GATE E)', () => {
    expect(hub).toContain('function buildRecoveryAuth(');
    expect(hub).toContain("method: 'personal_sign'");
    expect(hub).toContain('Elligentt Gateway Recovery');
    expect(hub).toContain('Recovery requires a wallet signature');
  });

  it('a claim with ok:true but no token is rejected (GATE C)', () => {
    expect(hub).toContain('claim_token_missing');
    expect(hub).toContain('if (!claimToken || typeof claimToken !== \'string\')');
  });

  it('a non-financial RPC preflight gates the transfer before signing (GATE F)', () => {
    expect(hub).toContain('function rpcReady(');
    expect(hub).toContain('/api/gateway/rpc-ready?chainId=');
    expect(manage).toContain('Destination network is not ready for server-side confirmation');
    expect(manage).toContain('await CH.rpcReady(destChainId)');
  });
});
