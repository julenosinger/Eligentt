/**
 * AUTONOMA-6B — POST /api/agent-signer/nonce
 * Returns the pending nonce for the Circle wallet on a given chain.
 * FAIL-CLOSED: returns 503 if Circle is not configured.
 */
import { verifySession } from './_session.mjs';
import { getUserCredentials, isConfigured, json, err, fetchNonce } from './_circle.js';

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.CIRCLE_API_KEY || !env.CIRCLE_ENTITY_SECRET) {
    return err('Circle signer not configured', 503, env, request);
  }
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return err('Invalid JSON body', 400, env, request);
  }
  const chainId = Number(body.chainId) || 5042;
  try {
    const session = await verifySession(env,request,true);
    if (!session.ok) return err(session.reason,session.status,env,request);
    const creds = getUserCredentials(env,session.user);
    if (!creds || (body.address && body.address.toLowerCase() !== creds.walletAddress.toLowerCase()))
      return err('Wallet mismatch',403,env,request);
    const nonce = await fetchNonce(env, chainId, creds.walletAddress, creds.walletId);
    return json({ ok: true, nonce }, 200, env, request);
  } catch (e) {
    return err('Nonce unavailable: ' + (e.message || e), 502, env, request);
  }
}
