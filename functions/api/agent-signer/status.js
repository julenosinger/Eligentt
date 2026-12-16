/**
 * ARC-STUDIO — POST /api/agent-signer/status
 * ═══════════════════════════════════════════════════════════════════════
 * Reconciles a Circle operation to its EVM transaction hash + on-chain receipt.
 *
 * The Circle contractExecution response may carry an operation UUID (`id`)
 * BEFORE the EVM txHash is available. This endpoint is the ONLY place the
 * client may poll for the eventual txHash — it never returns the Circle UUID
 * as a transaction hash.
 *
 * Status values:
 *   pending   — Circle operation accepted, EVM hash not yet available
 *   submitted — EVM hash available, receipt not yet mined
 *   confirmed — receipt present with status 1 (on-chain success)
 *   failed    — receipt status 0 (on-chain revert) OR Circle state FAILED
 *   unknown   — no execution record for the given executionId
 *
 * FAIL-CLOSED: no valid session → 401; wallet mismatch → 404.
 */
import { json, err, getTransaction, getReceipt, getCredentials, getUserCredentials } from './_circle.js';
import { verifySession } from './_session.mjs';
import { getExecution, recordExecution } from './_execution.mjs';

function isEVMHash(s) {
  return typeof s === 'string' && /^0x[0-9a-fA-F]{64}$/.test(s);
}

import {coordinate,distributed} from '../../lib/agent-state.mjs';
import {matchesReceipt} from '../../lib/agent-ledger.mjs';

export async function onRequestPost(context) {
  const { request, env } = context;

  const session = await verifySession(env,request,true);
  if (!session.ok) return err('Unauthorized', session.status || 401, env, request);

  let body;
  try {
    body = await request.json();
  } catch (_) {
    return err('Invalid JSON body', 400, env, request);
  }
  const executionId = body && typeof body.executionId === 'string' ? body.executionId : '';
  if (!executionId) return err('executionId is required', 400, env, request);

  let prior = await getExecution(env, executionId);
  let entry;
  const ledger=(action,extra={})=>coordinate(env,session,request,{
    action,id:executionId,requestHash:entry?.requestHash,...extra
  });
  if(distributed(env)&&session.user.circleWalletId&&executionId.length>=8){
    try{entry=(await ledger('lookup')).record}
    catch{return err('Reconciliation unavailable',503,env,request)}
    if(entry){
      const walletAddress=session.user.circleWalletAddress.toLowerCase();
      const same=prior?.requestHash===entry.requestHash&&prior.walletAddress?.toLowerCase()===walletAddress;
      prior={walletAddress,chainId:entry.chain,operation:'payment',requestHash:entry.requestHash,
        executionId,contractAddress:entry.contract,destination:entry.to,amount:entry.amount,
        txHash:entry.txHash||(same?prior.txHash:null),circleId:entry.circleId||(same?prior.circleId:null)};
      if(!prior.txHash&&!prior.circleId)return json({ok:true,status:entry.status==='failed'?'failed':'pending',
        txHash:null,circleOperationId:null,state:entry.status},200,env,request);
    }
  }
  let verifiedFailure=false;
  if (!prior) {
    return json({ ok: true, status: 'unknown', txHash: null, circleOperationId: null, state: null }, 200, env, request);
  }

  // Read-only surface still enforces per-user ownership: the execution record
  // must belong to the authenticated wallet.
  const userWallet = getUserCredentials(env,session.user)?.walletAddress?.toLowerCase();
  if (!userWallet || !prior.walletAddress || (prior.chainId && body.chainId && prior.chainId !== body.chainId))
    return err('Execution not found',404,env,request);
  if (userWallet && prior.walletAddress && String(prior.walletAddress).toLowerCase() !== userWallet) {
    return err('Not found', 404, env, request);
  }

  let txHash = isEVMHash(prior.txHash) ? prior.txHash : null;
  const circleId = prior.circleId || null;
  let circleState = prior.circleState || null;
  const chainId = Number(prior.chainId) || 5042;

  // Reconcile with Circle when we only have an operation id (no EVM hash yet).
  if (!txHash && circleId) {
    try {
      // getTransaction returns the normalized transaction object (state + txHash),
      // already unwrapped from the Circle `data.transaction` envelope.
      const t = await getTransaction(env, circleId);
      // Never associate a different Circle operation or wallet with this
      // occurrence, even if the provider supplied a well-formed hash.
      const owner=getUserCredentials(env,session.user);
      if ((t.id && t.id!==circleId) || (t.walletId && t.walletId!==owner.walletId) ||
          (t.blockchain && chainId===5042 && t.blockchain!=='ARC'))
        return err('Circle transaction identity mismatch',502,env,request);
      circleState = t.state || circleState;
      verifiedFailure=t.id===circleId&&t.walletId===owner.walletId&&t.blockchain==='ARC'&&
        t.state==='FAILED'&&!t.txHash;
      if (isEVMHash(t.txHash)) {
        txHash = t.txHash;
        await recordExecution(env, Object.assign({}, prior, { txHash, circleState, circleId, status: 'submitted' }));
      }
    } catch (_) { /* transient Circle error — keep current state */ }
  }

  if (!txHash) {
    if(entry&&verifiedFailure){
      try{await ledger('resolve',{circleId,providerFailed:true,result:'failed'})}
      catch{return err('Reconciliation pending',503,env,request)}
    }
    const failed = entry?verifiedFailure:circleState && String(circleState).toUpperCase().indexOf('FAIL') !== -1;
    return json({
      ok: true,
      status: failed ? 'failed' : 'pending',
      txHash: null,
      circleOperationId: circleId,
      state: circleState,
    }, 200, env, request);
  }

  let receipt = null;
  try { receipt = await getReceipt(chainId, txHash); } catch (_) { /* RPC transient — treat as not-yet-mined */ }

  if (receipt) {
    const ok = receipt.status === '0x1' || receipt.status === 1;
    if (!isEVMHash(receipt.transactionHash) || receipt.transactionHash.toLowerCase()!==txHash.toLowerCase() ||
        (!ok && !['0x0',0].includes(receipt.status)) || (ok && !(Number(receipt.blockNumber)>0)) ||
        (prior.operation==='payment' && ((receipt.from && receipt.from.toLowerCase()!==userWallet) ||
          (prior.contractAddress && String(receipt.to).toLowerCase()!==prior.contractAddress.toLowerCase()))))
      return err('Unverified transaction receipt',502,env,request);
    if(entry){
      try{
        if(!matchesReceipt(entry,receipt,userWallet))return err('Unverified transfer',502,env,request);
        await ledger('resolve',{circleId,txHash,result:ok?'confirmed':'failed'});
      }catch{return err('Reconciliation pending',503,env,request)}
    }
    return json({
      ok: true,
      status: ok ? 'confirmed' : 'failed',
      txHash,
      circleOperationId: circleId,
      state: circleState,
      blockNumber: receipt.blockNumber || null,
    }, 200, env, request);
  }

  return json({
    ok: true,
    status: 'submitted',
    txHash,
    circleOperationId: circleId,
    state: circleState,
  }, 200, env, request);
}
