import {verifySession} from './_session.mjs';
/**
 * AUTONOMA-6C — POST /api/agent-signer/broadcast (HARDENED)
 * ═══════════════════════════════════════════════════════════════════════
 * The Circle signer no longer accepts a bare structured request. It requires a
 * server-issued, single-use, short-lived, request-bound authorization proof
 * (see /api/agent-signer/authorize + _proof.mjs). This endpoint CANNOT be used as
 * a public API that turns any HTTP request into a Circle wallet operation.
 *
 * Request body:
 *   {
 *     authorizationProof,   // required — HMAC proof issued by /authorize
 *     executionId,          // must match the proof
 *     chainId,              // must match the proof
 *     operation,            // must match the proof
 *     request               // structured request; must map to the exact
 *                           // contract+ABI+params bound in the proof
 *   }
 *
 * Enforcement order (all fail-closed):
 *   1. Circle configured            → else 503
 *   2. proof secret configured      → else 503
 *   3. proof present + signature    → else 401
 *   4. proof not expired            → else 401
 *   5. circuit breaker (circle)     → open → 503
 *   6. emergency pause              → paused → 503
 *   7. binding (executionId, chainId, operation, wallet, descriptor) → else 403
 *   8. proof single-use             → replay → 403
 *   9. rate limit                   → exceeded → 429
 *  10. idempotency (executionId)    → already submitted → idempotent response
 *  11. nonce lock                   → conflict → 409
 *  12. Circle sign+broadcast        → guarded by circuit breaker
 *
 * No secret ever leaves the server.
 */
import {
  deterministicUUID, isConfigured, getCredentials, getUserCredentials, json, err,
  mapStructuredRequest, createContractExecution, fetchNonce,
} from './_circle.js';
import {coordinate} from '../../lib/agent-state.mjs';
import { reviewedDescriptor } from './_route.mjs';
import { verifyProof, consumeProof, proofAvailable } from './_proof.mjs';
import { isPaused, getExecution, reserveNonce, releaseNonce, recordExecution, audit, hashRequest } from './_execution.mjs';
import { check as breakerCheck, guard as breakerGuard } from '../core/circuit-breaker.mjs';
import { applyRateLimit } from '../core/rate-limit.mjs';
import { getFlags } from '../core/flags.mjs';

function sameAbiParams(a, b) {
  const aa = Array.isArray(a) ? a : [];
  const bb = Array.isArray(b) ? b : [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) {
    if (String(aa[i]) !== String(bb[i])) return false;
  }
  return true;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env.CIRCLE_API_KEY || !env.CIRCLE_ENTITY_SECRET) return err('Circle signer not configured', 503, env, request);
  if (!proofAvailable(env)) return err('Authorization proof secret not configured', 503, env, request);

  let body;
  try {
    body = await request.json();
  } catch (_) {
    return err('Invalid JSON body', 400, env, request);
  }
  body = body || {};

  // ── 3/4. Proof signature + expiry ──
  const proofToken = body.authorizationProof;
  if (!proofToken || typeof proofToken !== 'string') {
    return err('Authorization proof required', 401, env, request);
  }
  const proof = await verifyProof(env, proofToken);
  if (!proof.ok) return err('Authorization proof invalid: ' + proof.reason, proof.status || 401, env, request);

  // ── 5. Circuit breaker (fail-closed BEFORE any work) ──
  if (getFlags(env).circuitBreaker !== false) {
    const cb = await breakerCheck(env, 'circle');
    if (!cb.allowed) return err('Circle execution blocked: circuit breaker open', 503, env, request);
  }

  // ── 6. Emergency pause ──
  const pause = await isPaused(env);
  if (pause.paused) return err('Circle execution paused', 503, env, request);

  // ── 7. Binding checks (proof ↔ request) ──
  const p = proof.payload;
  const chainId = body.chainId != null ? Number(body.chainId) : 5042;
  const operation = (typeof body.operation === 'string') ? body.operation : '';
  const executionId = (typeof body.executionId === 'string') ? body.executionId : '';

  if (!executionId || executionId !== p.executionId) {
    return err('Authorization proof does not match this executionId', 403, env, request);
  }
  if (chainId !== Number(p.chainId)) {
    return err('Authorization proof does not match this chainId', 403, env, request);
  }
  if (operation !== p.operation) {
    return err('Authorization proof does not match this operation', 403, env, request);
  }

  // Resolve per-user credentials — MUST find the user's personal Circle wallet.
  let creds, session;
  if (p.identity === 'personal') {
    session = await verifySession(env,request,true);
    if (!session.ok) return err(session.reason,session.status,env,request);
    if (p.subject !== session.userId || p.userId !== session.email || p.sessionHash !== await hashRequest(session.token))
      return err('Session changed',403,env,request);
    creds = getUserCredentials(env,session.user);
  } else {
    // During the short legacy proof lifetime, accept only the exact platform
    // identity already signed by the server. Never infer it from a failed read.
    const platform = getCredentials(env);
    if (!p.identity && p.walletId === platform.walletId && p.walletAddress === platform.walletAddress.toLowerCase())
      creds = platform;
  }
  if (!creds || p.walletId !== creds.walletId) return err('Authorization proof wallet mismatch',403,env,request);

  const serverWallet = String(creds.walletAddress || '').toLowerCase();
  if (!serverWallet || p.walletAddress !== serverWallet) {
    return err(
      'Authorization proof wallet ' + p.walletAddress +
      ' does not match the Circle wallet ' + serverWallet,
      403, env, request
    );
  }

  let descriptor;
  try {
    descriptor = ['reviewedQuote','reviewedCctp'].includes(body.request?.type)
      ? await reviewedDescriptor(env,{...body,amount:p.amount,destination:p.destination},serverWallet)
      : mapStructuredRequest(body.request);
  } catch (e) {
    return err('Invalid structured request: ' + (e.message || e), 400, env, request);
  }
  if (descriptor.contractAddress !== p.contractAddress) {
    return err('Authorization proof contractAddress mismatch', 403, env, request);
  }
  if (descriptor.abiFunctionSignature !== p.abiFunctionSignature) {
    return err('Authorization proof abiFunctionSignature mismatch', 403, env, request);
  }
  if ((p.value || null) !== (descriptor.value || null)) return err('Authorization proof value mismatch',403,env,request);
  // Only the authenticated one-use proof supplies a reviewed transfer fee.
  const fee=p.networkFee;
  if(body.request?.networkFee!==undefined||body.networkFee!==undefined)
    return err('Authorization proof network fee mismatch',403,env,request);
  if(fee)descriptor.networkFee=fee; // Match the reservation digest, including fee terms.
  if (!sameAbiParams(descriptor.abiParameters, p.abiParameters)) {
    return err('Authorization proof abiParameters mismatch', 403, env, request);
  }

  // ── 8. Single-use (replay protection) ──
  const consumed = await consumeProof(env, proof.proofId);
  if (!consumed.ok) return err('Authorization proof ' + consumed.reason, consumed.status || 403, env, request);

  // ── 9. Rate limit ──
  const flags = getFlags(env);
  const ip = (request.headers && request.headers.get && request.headers.get('CF-Connecting-IP')) || 'unknown';
  const rl = await applyRateLimit(env, {
    mode: flags.rateLimitMode,
    kind: 'execute',
    application: 'ELLIGENT',
    client: executionId,
    ip,
  });
  if (rl.blocked) return err('Rate limit exceeded', 429, env, request);

  // ── 10. Idempotency (executionId) ──
  const requestHash = await hashRequest(descriptor);
  const prior = await getExecution(env, executionId);
  if (!requestHash) return err('Cannot bind request',503,env,request);
  if (prior && ((prior.walletAddress && prior.walletAddress.toLowerCase() !== serverWallet) ||
      (prior.chainId && prior.chainId !== chainId) || (prior.operation && prior.operation !== operation) ||
      (prior.requestHash && prior.requestHash !== requestHash)))
    return err('Conflicting execution ID',409,env,request);
  if (prior && (prior.status === 'submitted' || prior.status === 'pending' || prior.status === 'succeeded')) {
    return json({
      ok: true,
      idempotent: true,
      txHash: prior.txHash || null,
      state: prior.circleState || null,
      id: prior.circleId || null,
      address: serverWallet,
    }, 200, env, request);
  }

  // ── 11. Nonce lock (server-side, best-effort for EOA) ──
  // Circle contractExecution manages nonce internally for developer-controlled wallets.
  // We attempt a nonce lock to prevent parallel double-sends, but do NOT fail if
  // nonce lookup is unavailable (rate limit, RPC down) — Circle's own idempotency
  // key + single-use proof already prevent replay.
  const binding = await bindOccurrence(env,{wallet:serverWallet,chainId,executionId,operation,requestHash});
  if (!binding.ok) return err(binding.reason,binding.status,env,request);
  const {idempotencyKey} = binding;
  let nonce = null;
  let nonceLocked = false;
  try {
    const nonceHex = await fetchNonce(env, chainId, serverWallet, creds.walletId);
    nonce = parseInt(nonceHex, 16);
    const lock = await reserveNonce(env, { walletAddress: serverWallet, chainId, nonce, executionId });
    if (lock.ok) nonceLocked = true;
    // reserveNonce returns ok for the same execution. Another execution's
    // lock is not evidence of a submission for this request.
    else if (lock.reason === 'nonce_conflict') {
      return err('nonce_conflict', 409, env, request);
    }
    // Other lock failures (KV unavailable etc) — proceed without lock
  } catch (_) {
    // Nonce lookup failed (rate limit, RPC down) — proceed without nonce lock.
    // Circle's idempotency key prevents duplicate submissions.
    nonce = null;
  }

  // ── 12. Circle sign + broadcast (guarded) ──
  // idempotencyKey MUST be a valid UUID v4 — Circle rejects any other format

  const ledger=(action,extra={})=>coordinate(env,session,request,{
    action,id:executionId,requestHash,grantId:p.grantId,...extra
  });
  if(p.grantId){
    try{await ledger('claim')}
    catch(e){return err(e.status?e.message:'Permission check unavailable',e.status||503,env,request)}
  }
  let circleRes;
  try {
    circleRes = await breakerGuard(env, 'circle', () => createContractExecution(env, {
      reviewed: body.request?.type==='reviewedQuote',
      walletIdOverride: creds.walletId,
      idempotencyKey,
      contractAddress: descriptor.contractAddress,
      abiFunctionSignature: descriptor.abiFunctionSignature,
      abiParameters: descriptor.abiParameters,
      value: descriptor.value || null,
      ...(fee?{networkFee:fee}:{}),
    }));
  } catch (e) {
    if(p.grantId){
      // The claim is durable even if this second write is interrupted. A
      // transport error is never proof of a failed financial operation.
      try{await ledger('uncertain')}catch{console.warn('Agent reconciliation required')}
      return err('Reconciliation required. Do not resubmit.',502,env,request);
    }
    // Release the nonce lock if we acquired one
    if (nonceLocked && nonce !== null) {
      await releaseNonce(env, { walletAddress: serverWallet, chainId, nonce }).catch(() => {});
    }
    await recordExecution(env, {
      executionId, operation, chainId, walletAddress: serverWallet,
      contractAddress: descriptor.contractAddress, abiFunctionSignature: descriptor.abiFunctionSignature,
      destination: p.destination || null, amount: p.amount || null,
      nonce, idempotencyKey, status: 'failed', requestHash,
      error: (e && e.message ? e.message : String(e)).slice(0, 200),
    });
    await audit(env, {
      executionId, operation, chainId, walletAddress: serverWallet,
      contractAddress: descriptor.contractAddress, abiFunctionSignature: descriptor.abiFunctionSignature,
      destination: p.destination || null, amount: p.amount || null,
      nonce, idempotencyKey, requestHash, authorizationResult: 'ok', policyResult: 'n/a',
      circleStatus: 'error', finalStatus: 'failed', error: (e && e.message ? e.message : String(e)).slice(0, 200),
    });
    const isOpen = e && (e.circuitOpen || (e.message && String(e.message).indexOf('CIRCUIT_OPEN') === 0));
    const errDetail = (e && e.message) ? e.message : (e && typeof e === 'object' ? JSON.stringify(e).slice(0, 400) : String(e));
    // nonce_conflict from Circle means a tx is already in-flight — treat as pending
    const isNonceConflict = errDetail && errDetail.toLowerCase().indexOf('nonce_conflict') !== -1;
    if (isNonceConflict) {
      return err('nonce_conflict',409,env,request);
    }
    return err(isOpen ? 'Circle execution blocked: circuit breaker open' : 'Broadcast failed: ' + errDetail, isOpen ? 503 : 502, env, request);
  }

  // Circle may return the transaction either flat (data.id / data.txHash) or
  // nested (data.transaction.id / data.transaction.txHash). Normalize both.
  const tx = (circleRes && circleRes.data && circleRes.data.transaction) || (circleRes && circleRes.data) || {};
  const txHash = tx.txHash || null;
  if(p.grantId){
    try{await ledger('submitted',{txHash,circleId:tx.id||null})}
    catch{console.warn('Agent submission awaiting reconciliation')}
  }

  await recordExecution(env, {
    executionId, operation, chainId, walletAddress: serverWallet,
    contractAddress: descriptor.contractAddress, abiFunctionSignature: descriptor.abiFunctionSignature,
    destination: p.destination || null, amount: p.amount || null,
    nonce, idempotencyKey, status: txHash ? 'submitted' : 'pending', requestHash,
    txHash, circleState: tx.state || null, circleId: tx.id || null,
  });
  await audit(env, {
    executionId, operation, chainId, walletAddress: serverWallet,
    contractAddress: descriptor.contractAddress, abiFunctionSignature: descriptor.abiFunctionSignature,
    destination: p.destination || null, amount: p.amount || null,
    nonce, idempotencyKey, requestHash, authorizationResult: 'ok', policyResult: 'n/a',
    circleStatus: tx.state || 'submitted', txHash: txHash || null, finalStatus: 'submitted',
  });

  return json({
    ok: true,
    txHash,
    state: tx.state || null,
    id: tx.id || null,
    address: serverWallet,
  }, 200, env, request);
}

// Stable per authorized occurrence, including the step/row, never per retry.
// The lock binding uses a disjoint object name (Gateway uses bare salts).
// The provider's UUID remains identical even if the first response is lost.
export async function bindOccurrence(env,{wallet,chainId,executionId,operation,requestHash}) {
  const scope = ['aiwallet:v1',wallet.toLowerCase(),chainId,executionId];
  const idempotencyKey = await deterministicUUID(JSON.stringify(scope));
  const locks = env.GATEWAY_OP_LOCK;
  if (locks) {
    const unavailable = {ok:false,status:503,reason:'Execution ownership unavailable'};
    if (!env.DO_INTERNAL_SECRET) return unavailable;
    try {
      const slot = await hashRequest(scope), digest = await hashRequest([operation,requestHash]);
      if (!slot || !digest) return unavailable;
      const salt = '0x'+digest;
      const stub = locks.get(locks.idFromName('aiwallet:v1:'+slot));
      const response = await stub.fetch('https://lock/reserve',{
        method:'POST',headers:{'Content-Type':'application/json','X-DO-Internal-Secret':env.DO_INTERNAL_SECRET},
        body:JSON.stringify({salt,depositor:wallet})
      });
      const body = await response.json();
      if (!(response.ok && body.reserved === true) && !(response.status === 409 && body.error === 'already_reserved')) return unavailable;
      if (body.record?.salt !== salt || body.record?.depositor !== wallet)
        return {ok:false,status:409,reason:'Conflicting execution ID'};
    } catch (_) { return unavailable; }
  }
  return {ok:true,idempotencyKey};
}
