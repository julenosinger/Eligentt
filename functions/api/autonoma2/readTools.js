/**
 * Autonoma 3.0 — Read-only tool executor (server-side).
 * ═══════════════════════════════════════════════════════════════════════════════
 * Executes READ-ONLY tools against the authenticated user's own data. Read-only
 * tools NEVER write, NEVER sign, NEVER trigger approvals or transactions.
 *
 * - Server-side tools (balance / history / wallet_info) read the user's Circle
 *   Agent Wallet via the Circle W3S API (env.CIRCLE_API_KEY), resolving the
 *   per-user wallet from AUTH_KV (`user:{email}`) — never the platform wallet,
 *   never another user. No wallet → an explicit needsProvision marker (never a
 *   fabricated empty balance that looks real).
 * - Client-side tools (contacts / queue / invoices / paymentLinks) resolve in the
 *   browser (localStorage) and return a `clientSide` marker so the caller hands
 *   them to the frontend.
 */

import { SERVER_READ_TOOLS, CLIENT_READ_TOOLS } from '../_ai/capabilities.js';

import { agentRead } from '../agent/index.js';
import { verifySession } from '../agent-signer/_session.mjs';

export function isServerReadTool(name) { return SERVER_READ_TOOLS.indexOf(name) !== -1; }
export function isClientReadTool(name) { return CLIENT_READ_TOOLS.indexOf(name) !== -1; }

/**
 * Execute a read-only tool. Returns:
 *   { clientSide:true, tool, args } for client-resolved tools;
 *   { ok:true, data }             for server-resolved tools;
 *   { ok:false, error }           for unknown tools.
 */
export async function executeReadTool(name, args, user, env, request, reads = new Map()) {
  if (isClientReadTool(name)) {
    return { clientSide: true, tool: name, args: args || {} };
  }

  if (!isServerReadTool(name)) return {ok:false,error:'unknown_read_tool: ' + name};
  if (!request || !user?.userId) return {ok:false,error:'invalid_session'};

  // Only the original authenticated request selects an account. The cache is
  // local to this tool batch, never shared across turns, users or requests.
  const action = name === 'history' ? 'transactions' : 'status';
  if (!reads.has(action)) {
    reads.set(action, agentRead(env, request, action, {needsProvision:true}).then(r=>r.json()));
  }
  const result = await reads.get(action);
  if (!result.ok) return {ok:false,error:result.error};
  const current = await verifySession(env,request,true);
  if (!current.ok) return {ok:false,error:current.reason};
  if (result.userId !== user.userId || current.userId !== user.userId || current.email !== user.email ||
      (result.walletId || null) !== (current.user.circleWalletId || null) ||
      result.walletAddress?.toLowerCase() !== current.user.circleWalletAddress?.toLowerCase()) {
    return {ok:false,error:'wallet_identity_conflict'};
  }
  const needsProvision = result.needsProvision;
  if (name === 'wallet_info') {
    return {ok:true,data:{walletId:result.walletId || null,address:result.address,needsProvision}};
  }
  if (name === 'history') return {ok:true,data:{needsProvision,transactions:result.transactions}};
  if (!needsProvision && !result.balancesAvailable) {
    return {ok:false,error:result.balanceError || 'wallet_balances_unverified'};
  }
  return {ok:true,data:{needsProvision,balances:result.balances}};
}
