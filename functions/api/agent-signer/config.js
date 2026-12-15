/**
 * AUTONOMA-6B — GET /api/agent-signer/config
 * Returns PUBLIC Circle signer status (no secrets). Used by SecureSignerProvider
 * to fail-closed before enabling circle mode.
 */
import { checkSignerWallet } from './_wallet.mjs';
import { getUserCredentials, json } from './_circle.js';
import { isPaused } from './_execution.mjs';
import { proofAvailable } from './_proof.mjs';
import { verifySession } from './_session.mjs';

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.CIRCLE_API_KEY?.trim() || !/^(?:0x)?[0-9a-f]{64}$/i.test(env.CIRCLE_ENTITY_SECRET || '')) {
    return json({ ok: true, available: false, address: null, reason: 'circle_not_configured' }, 200, env, request);
  }

  const session = await verifySession(env,request,true);
  if (!session.ok) return json({ok:false,available:false,error:session.reason},session.status,env,request);
  const creds = getUserCredentials(env,session.user);
  if (!creds) return json({ok:true,available:false,needsProvision:true},200,env,request);

  const checked = await checkSignerWallet(env,session);
  if (checked.error) return json({ok:false,available:false,reason:checked.error},checked.status,env,request);
  const pause = await isPaused(env);
  return json({
    ok: true,
    available: !pause.paused && proofAvailable(env),
    address: creds.walletAddress,
    walletId: creds.walletId,
    isPerUser: !!(creds.isPerUser),
    chainId: 5042,
    requiresAuthorization: true,
    authorizationProofAvailable: proofAvailable(env),
    paused: pause.paused,
  }, 200, env, request);
}
