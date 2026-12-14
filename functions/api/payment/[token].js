import { paymentDecision } from '../../lib/payment-coordination.mjs';
import { requireSession } from '../payment-links.js';
import { units, digest } from '../../lib/billing-amounts.mjs';
import { ethers } from 'ethers';
import { RELAYER_CONFIG } from '../shared-config.mjs';
import { checkPaymentLimit } from '../rate-limit.mjs';

function getCorsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || 'https://elligente.pages.dev,https://elligentttest.pages.dev').split(',').map(s => s.trim());
  const origin = request.headers.get('Origin') || '';
  const corsOrigin = allowed.includes(origin) ? origin : allowed[0];
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Content-Type': 'application/json',
  };
}

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// Resolve RPC and token address/decimals from the server-side registry.
// Returns null when chain or token is unsupported (payment must be rejected).
function resolveChainToken(chainId, tokenSymbol) {
  const registry = RELAYER_CONFIG.CHAIN_REGISTRY;
  if (!registry) return null;
  const chain = registry[Number(chainId)];
  if (!chain) return null;
  const sym = (tokenSymbol || 'USDC').toUpperCase();
  const tokenEntry = chain.tokens[sym];
  if (!tokenEntry) return null;
  return { rpc: chain.rpc, tokenAddress: tokenEntry.address.toLowerCase(), decimals: tokenEntry.decimals };
}

function toRaw(amount, decimals) {
  return units(amount, decimals || 6);
}

function addrMatch(a, b) {
  if (!a || !b) return false;
  return a.toLowerCase().replace(/^0x0+/, '0x') === b.toLowerCase().replace(/^0x0+/, '0x');
}

function findTransfer(receipt, tokenAddr, toAddr, expectedRaw, toleranceUnits) {
  toleranceUnits = toleranceUnits ?? 1n;
  const token = tokenAddr.toLowerCase();
  const to = toAddr.toLowerCase();
  for (const log of (receipt.logs || [])) {
    if (log.address.toLowerCase() !== token) continue;
    if (!log.topics || log.topics.length < 3) continue;
    if (log.topics[0] !== TRANSFER_TOPIC) continue;
    const logTo = '0x' + log.topics[2].slice(26).toLowerCase();
    if (!addrMatch(logTo, to)) continue;
    const value = BigInt(log.data);
    const diff = value > expectedRaw ? value - expectedRaw : expectedRaw - value;
    if (diff <= toleranceUnits) return { from: '0x' + log.topics[1].slice(26), to: logTo, value };
  }
  return null;
}

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: getCorsHeaders(context.request, context.env) });
}

// Strip server-side ownership fields before returning to any client.
function publicView(link) {
  const { ownerEmail, ownerWallet, createdBy, userId: _uid, requestDigest, ...pub } = link;
  return pub;
}

function obligation(token, link) {
  return {token,identity:digest([token,link.id,link.userId,link.ownerWallet,link.requestDigest,
    link.created,link.chainId,link.token,link.amount,link.feeAmount,link.feeReceiver,link.recipient,link.expiresAt])};
}

function project(link, record) {
  if (record.cancelled) return {...link,status:'Disabled',cancelledAt:new Date(record.at).toISOString()};
  const paidAt = new Date(record.at).toISOString();
  const asset = resolveChainToken(record.chainId,link.token);
  return {...link,status:'Paid',paidAt,paidBy:record.payer,paidTx:record.tx,feeTxHash:record.fee,payments:1,
    verification:{recipientTransfer:{to:link.recipient,value:units(link.amount,asset.decimals).toString()},
      feeVerified:true,verifiedAt:paidAt,chainId:record.chainId}};
}

const unavailable = headers => Response.json({error:'Payment coordination unavailable. Retry verification only.'},{status:503,headers});
const conflict = headers => Response.json({error:'Conflicting payment or receipt'},{status:409,headers});

// Recover a durable decision even after the KV projection failed or is still propagating.
async function publish(KV, token, link, record, headers) {
  const updated = project(link,record);
  try { await KV.put(token,JSON.stringify(updated)); }
  catch { return unavailable(headers); }
  return Response.json({ok:true,link:publicView(updated)},{headers});
}

export async function onRequestDelete({request,params:{token},env}) {
  const headers = getCorsHeaders(request,env);
  if (env.GATEWAY_ENV !== 'preview') return Response.json({error:'Not found'},{status:404,headers});
  if (!/^[\w-]+$/.test(token) || request.headers.get('Origin') !== new URL(request.url).origin)
    return Response.json({error:'Forbidden'},{status:403,headers});
  try {
    const auth = await requireSession(request,env);
    if (!auth.ok || !auth.user) return Response.json({error:'Unauthorized'},{status:401,headers});
    const link = JSON.parse(await env.PAYMENT_LINKS.get(token));
    if (!link || link.userId !== auth.user.userId || (link.ownerWallet &&
        !addrMatch(link.ownerWallet,auth.user.walletAddress))) return Response.json({error:'Forbidden'},{status:403,headers});
    if (link.status === 'Disabled') return Response.json({ok:true,link:publicView(link)},{headers});
    if (link.status !== 'Active') return conflict(headers);
    const r = await paymentDecision(env,{action:'cancel',...obligation(token,link)});
    if (r.conflict) return conflict(headers);
    if (!r.record?.cancelled) return unavailable(headers);
    return await publish(env.PAYMENT_LINKS,token,link,r.record,headers);
  } catch { return unavailable(headers); }
}

export async function onRequestGet(context) {
  const headers = getCorsHeaders(context.request, context.env);
  try {
    const token = context.params.token;
    if (token && !/^[a-zA-Z0-9_-]+$/.test(token))
      return Response.json({error:'Unknown public token'},{status:404,headers});
    if (!token) return new Response(JSON.stringify({ error: 'Token required' }), { status: 400, headers });

    const KV = context.env.PAYMENT_LINKS;
    if (!KV) return new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers });

    const raw = await KV.get(token);
    if (!raw) return new Response(JSON.stringify({ error: 'Payment link not found' }), { status: 404, headers });

    let link = JSON.parse(raw);
    if (context.env.GATEWAY_ENV === 'preview' && link.status === 'Active') {
      link.confirmationReady = false;
      if (context.env.PAYMENT_LOCK) {
        try {
          const result = await paymentDecision(context.env,{action:'read',...obligation(token,link)});
          if (result.record) link = project(link,result.record);
          link.confirmationReady = result.record === null && !result.conflict;
        } catch { link.confirmationReady = false; }
      }
    }

    if (link.expiresAt && new Date(link.expiresAt) < new Date() && link.status === 'Active') {
      link.status = 'Expired';
      return new Response(JSON.stringify({ ok: true, link: publicView(link), expired: true }), { status: 200, headers });
    }

    if (link.status === 'Expired') {
      return new Response(JSON.stringify({ ok: true, link: publicView(link), expired: true }), { status: 200, headers });
    }

    // A concurrent checkout GET must never replace a Paid record with Active.
    const asset = resolveChainToken(link.chainId || RELAYER_CONFIG.ARC_CHAIN_ID, link.token);
    if (!asset) return Response.json({error:'Unsupported payment asset'},{status:422, headers});
    link.tokenAddress = asset.tokenAddress;
    link.tokenDecimals = asset.decimals;
    const counter = 'views:' + token;
    const previous = Number(await KV.get(counter)) || 0;
    link.scans = Number(link.scans || 0) + previous + 1;
    const ttl = link.expiresAt ? Math.max(86400,Math.ceil((Date.parse(link.expiresAt)-Date.now())/1000)+86400) : undefined;
    try {
      await KV.put(counter,String(previous+1),ttl ? {expirationTtl:ttl} : undefined);
    } catch {
      console.warn('Payment view counter unavailable');
      link.scans -= 1;
    }

    link.feeReceiver = RELAYER_CONFIG.TREASURY_VAULT;
    link.feeBps = RELAYER_CONFIG.PAYLINK_FEE_BPS || 200;

    return new Response(JSON.stringify({ ok: true, link: publicView(link) }), { status: 200, headers });
  } catch (e) {
    return Response.json({error:'Payment verification unavailable'},{status:context.env.GATEWAY_ENV === 'preview' ? 503 : 500,headers});
  }
}

export async function onRequestPost(context) {
  const headers = getCorsHeaders(context.request, context.env);

  const clientIP = context.request.headers.get('CF-Connecting-IP') || context.request.headers.get('X-Forwarded-For') || 'unknown';
  const rateCheck = await checkPaymentLimit(context.env.RATE_LIMIT_KV, clientIP);
  if (!rateCheck.allowed) {
    return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), { status: 429, headers });
  }

  try {
    const token = context.params.token;
    if (token && !/^[a-zA-Z0-9_-]+$/.test(token))
      return Response.json({error:'Unknown public token'},{status:404,headers});
    if (!token) return new Response(JSON.stringify({ error: 'Token required' }), { status: 400, headers });

    const KV = context.env.PAYMENT_LINKS;
    if (!KV) return new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers });

    const raw = await KV.get(token);
    if (!raw) return new Response(JSON.stringify({ error: 'Payment link not found' }), { status: 404, headers });

    const link = JSON.parse(raw);

    const preview = context.env.GATEWAY_ENV === 'preview';
    if (!preview && link.status === 'Paid') return conflict(headers);
    const body = await context.request.json();
    const { txHash, feeTxHash, paidBy } = body;
    const tx = typeof txHash === 'string' ? txHash.toLowerCase() : '';
    const fee = typeof feeTxHash === 'string' ? feeTxHash.toLowerCase() : null;
    if (preview && ((paidBy != null && (typeof paidBy !== 'string' || !/^0x[0-9a-f]{40}$/i.test(paidBy))) ||
        (feeTxHash != null && !/^0x[a-f0-9]{64}$/.test(fee)))) return conflict(headers);
    const matches = (hash,feeHash,payer) => tx && tx === hash?.toLowerCase() &&
      fee === (feeHash?.toLowerCase() ?? null) && (!paidBy || addrMatch(paidBy,payer));
    if (link.status === 'Paid') {
      if (preview && matches(link.paidTx,link.feeTxHash,link.paidBy))
        return Response.json({ok:true,link:publicView(link)},{headers});
      return new Response(JSON.stringify({ error: 'Payment already completed' }), { status: 409, headers });
    }
    const id = obligation(token,link);
    if (preview && link.status === 'Active') {
      if (!/^0x[a-f0-9]{64}$/.test(tx)) return Response.json({error:'Invalid transaction hash'},{status:400,headers});
      let prior;
      try { prior = await paymentDecision(context.env,{action:'read',...id}); }
      catch { return unavailable(headers); }
      if (prior.conflict) return conflict(headers);
      if (prior.record) {
        const r = prior.record;
        if (r.cancelled || !matches(r.tx,r.fee,r.payer)) return conflict(headers);
        return publish(KV,token,link,r,headers);
      }
      if (prior.record !== null) return unavailable(headers);
    }
    if (link.status === 'Expired' || (link.expiresAt && new Date(link.expiresAt) < new Date())) {
      return new Response(JSON.stringify({ error: 'Payment link expired' }), { status: 410, headers });
    }
    if (link.status === 'Disabled') {
      return new Response(JSON.stringify({ error: 'Payment link disabled' }), { status: 403, headers });
    }

    if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
      return new Response(JSON.stringify({ error: 'Invalid transaction hash' }), { status: 400, headers });
    }

    // IDEMPOTENCY — true atomic serialization via Durable Object (preferred)
    // with graceful KV-sentinel fallback for local dev (PAYMENT_LOCK not bound).
    //
    // Durable Objects (production): Cloudflare guarantees a single active DO
    // instance per key, serializing all concurrent requests.  Two simultaneous
    // POST requests for the same chainId+txHash both enter the DO and the second
    // one sees the first's "processing" claim — returning 409 immediately without
    // reaching the RPC call.  On success the claim is "committed" (permanent);
    // on failure or timeout it auto-releases via a 60-second DO alarm so the
    // payment can be retried.
    //
    // KV fallback (dev/local): same sentinel strategy as before — strong
    // protection for sequential/retried requests, best-effort for truly
    // concurrent requests within KV propagation window (~1–5 s).
    const destChainIdEarly = link.chainId || RELAYER_CONFIG.ARC_CHAIN_ID;
    const idempotencyKey   = `txused:${destChainIdEarly}:${txHash.toLowerCase()}`;

    // ── Durable Object path (production) ────────────────────────────────────
    const useDO = !!context.env.PAYMENT_LOCK;
    let doId, doStub;

    if (preview) {
      if (link.status !== 'Active' || link.id !== token || link.paidTx || link.payments ||
          (link.expiresAt && !Number.isFinite(Date.parse(link.expiresAt)))) return conflict(headers);
      if (fee === tx) return conflict(headers);
      // Never override a legacy KV sentinel while transitioning namespaces.
      if (await KV.get(idempotencyKey) || (fee && await KV.get('txused:'+destChainIdEarly+':'+fee)))
        return conflict(headers);
    } else if (useDO) {
      doId   = context.env.PAYMENT_LOCK.idFromName(idempotencyKey);
      doStub = context.env.PAYMENT_LOCK.get(doId);

      const claimRes  = await doStub.fetch('https://do/lock', {
        method: 'POST',
        body: JSON.stringify({ action: 'claim', token }),
        headers: { 'Content-Type': 'application/json' },
      });
      const claimBody = await claimRes.json();

      if (!claimRes.ok || ![true,false,'same'].includes(claimBody.claimed))
        return Response.json({error:'Receipt claim unavailable'},{status:503,headers});
      if (claimBody.claimed === false) {
        // Different token already holds this txHash — hard reject.
        return new Response(JSON.stringify({ error: 'Transaction already used for a different payment' }), { status: 409, headers });
      }
      if (claimBody.claimed === 'same') {
        // Same token retry — idempotent: return current state.
        const freshRaw = await KV.get(token);
        const fresh = freshRaw ? JSON.parse(freshRaw) : link;
        return new Response(JSON.stringify({ ok: true, link: publicView(fresh) }), { status: 200, headers });
      }
      // claimed === true → this request won the lock; proceed to RPC verification.

    } else {
      // ── KV-sentinel fallback (dev / PAYMENT_LOCK not bound) ───────────────
      const existingClaim = await KV.get(idempotencyKey);
      if (existingClaim && existingClaim !== token && existingClaim !== `processing:${token}`) {
        return new Response(JSON.stringify({ error: 'Transaction already used for a different payment' }), { status: 409, headers });
      }
      if (existingClaim === token) {
        const freshRaw = await KV.get(token);
        const fresh = freshRaw ? JSON.parse(freshRaw) : link;
        return new Response(JSON.stringify({ ok: true, link: publicView(fresh) }), { status: 200, headers });
      }
      const processingValue = `processing:${token}`;
      await KV.put(idempotencyKey, processingValue, { expirationTtl: 60 });
      const raceCheck = await KV.get(idempotencyKey);
      if (raceCheck && raceCheck !== processingValue && raceCheck !== token) {
        return new Response(JSON.stringify({ error: 'Transaction already used for a different payment' }), { status: 409, headers });
      }
    }

    // Resolve destination chain + token from the stored link (never trust frontend).
    // If chain or token is unsupported, reject without marking Paid.
    const destChainId = link.chainId || RELAYER_CONFIG.ARC_CHAIN_ID;
    const destToken   = link.token || 'USDC';
    const chainToken  = resolveChainToken(destChainId, destToken);
    if (!chainToken) {
      return new Response(JSON.stringify({
        error: 'Unsupported destination chain or token: chainId=' + destChainId + ' token=' + destToken
      }), { status: 422, headers });
    }

    // Arc allows env override; all other chains use the registry RPC.
    const rpcUrl = (destChainId === RELAYER_CONFIG.ARC_CHAIN_ID && context.env.ARC_RPC_URL)
      ? context.env.ARC_RPC_URL
      : chainToken.rpc;
    const provider = new ethers.JsonRpcProvider(rpcUrl, Number(destChainId));

    if (preview && (Number((await provider.getNetwork()).chainId) !== Number(destChainId) ||
        (link.feeReceiver && !addrMatch(link.feeReceiver,RELAYER_CONFIG.TREASURY_VAULT)))) return conflict(headers);
    const receipt = await provider.getTransactionReceipt(txHash);
    if (preview && receipt && receipt.hash?.toLowerCase() !== tx) return conflict(headers);
    if (!receipt) {
      return new Response(JSON.stringify({ error: 'Transaction not found on-chain. It may still be pending.' }), { status: 422, headers });
    }
    if (receipt.status !== 1) {
      return new Response(JSON.stringify({ error: 'Transaction failed on-chain (reverted)' }), { status: 422, headers });
    }

    const expectedAmount = toRaw(link.amount, chainToken.decimals);
    if (expectedAmount <= 0n) return Response.json({error:'Unresolved amount'},{status:422,headers});
    const transfer = findTransfer(receipt, chainToken.tokenAddress, link.recipient, expectedAmount, preview || link.requestDigest ? 0n : 2n);
    if (!transfer) {
      // Release DO lock on validation failure so payment can be retried with correct data.
      if (useDO && doStub) {
        await doStub.fetch('https://do/lock', {
          method: 'POST', body: JSON.stringify({ action: 'release', token }),
          headers: { 'Content-Type': 'application/json' },
        }).catch(() => {});
      }
      return new Response(JSON.stringify({
        error: 'On-chain validation failed: no matching ' + destToken + ' transfer to recipient for the expected amount',
        expected: { recipient: link.recipient, amount: link.amount, rawAmount: expectedAmount.toString(), chain: destChainId }
      }), { status: 422, headers });
    }

    const feeAmount = toRaw(link.feeAmount ?? '0', chainToken.decimals);
    if (preview && ((paidBy && !addrMatch(paidBy,transfer.from)) || (feeAmount === 0n && fee)))
      return conflict(headers);
    let feeVerified = feeAmount <= 0;

    if (feeAmount > 0) {
      if (!feeTxHash || !/^0x[0-9a-fA-F]{64}$/.test(feeTxHash)) {
        if (useDO && doStub) {
          await doStub.fetch('https://do/lock', {
            method: 'POST', body: JSON.stringify({ action: 'release', token }),
            headers: { 'Content-Type': 'application/json' },
          }).catch(() => {});
        }
        return new Response(JSON.stringify({ error: 'Fee transaction hash required for paid links with protocol fee' }), { status: 400, headers });
      }

      const feeReceipt = await provider.getTransactionReceipt(feeTxHash);
      if (preview && feeReceipt && feeReceipt.hash?.toLowerCase() !== fee) return conflict(headers);
      if (!feeReceipt) {
        if (useDO && doStub) {
          await doStub.fetch('https://do/lock', {
            method: 'POST', body: JSON.stringify({ action: 'release', token }),
            headers: { 'Content-Type': 'application/json' },
          }).catch(() => {});
        }
        return new Response(JSON.stringify({ error: 'Fee transaction not found on-chain' }), { status: 422, headers });
      }
      if (feeReceipt.status !== 1) {
        if (useDO && doStub) {
          await doStub.fetch('https://do/lock', {
            method: 'POST', body: JSON.stringify({ action: 'release', token }),
            headers: { 'Content-Type': 'application/json' },
          }).catch(() => {});
        }
        return new Response(JSON.stringify({ error: 'Fee transaction failed on-chain (reverted)' }), { status: 422, headers });
      }

      const expectedFee = feeAmount;
      const feeTransfer = findTransfer(feeReceipt, chainToken.tokenAddress, RELAYER_CONFIG.TREASURY_VAULT, expectedFee, preview || link.requestDigest ? 0n : 2n);
      if (!feeTransfer || !addrMatch(transfer.from,feeTransfer.from)) {
        if (useDO && doStub) {
          await doStub.fetch('https://do/lock', {
            method: 'POST', body: JSON.stringify({ action: 'release', token }),
            headers: { 'Content-Type': 'application/json' },
          }).catch(() => {});
        }
        return new Response(JSON.stringify({
          error: 'On-chain validation failed: no matching ' + destToken + ' fee transfer to TreasuryVault',
          expected: { treasury: RELAYER_CONFIG.TREASURY_VAULT, feeAmount:link.feeAmount, rawFee: expectedFee.toString(), chain: destChainId }
        }), { status: 422, headers });
      }
      feeVerified = true;
    }

    if (preview) {
      const payer = transfer.from.toLowerCase();
      const chainId = Number(destChainId);
      try {
        const decision = await paymentDecision(context.env,{action:'settle',...id,chainId,tx,fee,payer,
          expiresAt:link.expiresAt ? Date.parse(link.expiresAt) : null});
        if (decision.conflict) return conflict(headers);
        const r = decision.record;
        if (!r || r.identity !== id.identity || r.tx !== tx || r.fee !== fee || r.payer !== payer ||
            r.chainId !== chainId || r.cancelled || !Number.isFinite(r.at)) return unavailable(headers);
        return await publish(KV,token,link,r,headers);
      } catch { return unavailable(headers); }
    }

    // All verifications passed. Commit the idempotency claim permanently.
    if (useDO && doStub) {
      // DO: upgrade "processing" to "committed" — cancels the 60-second alarm.
      const commit = await doStub.fetch('https://do/lock', {
        method: 'POST', body: JSON.stringify({ action: 'commit', token }),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!commit.ok || (await commit.json()).ok !== true)
        return Response.json({error:'Receipt lock not committed'},{status:409,headers});
    } else {
      // KV fallback: overwrite sentinel with permanent 7-day claim.
      await KV.put(idempotencyKey, token, { expirationTtl: 604800 });
    }

    link.status = 'Paid';
    link.paidTx = txHash;
    link.feeTxHash = feeTxHash || null;
    link.paidBy = transfer.from; // derived from the verified log
    link.paidAt = new Date().toISOString();
    link.payments = (link.payments || 0) + 1;
    link.verification = {
      recipientTransfer: { to: transfer.to, value: transfer.value.toString() },
      feeVerified,
      verifiedAt: new Date().toISOString(),
      chainId: destChainId,
    };

    await KV.put(token, JSON.stringify(link));

    return new Response(JSON.stringify({ ok: true, link: publicView(link) }), { status: 200, headers });
  } catch (e) {
    return Response.json({error:'Payment verification unavailable'},{status:context.env.GATEWAY_ENV === 'preview' ? 503 : 500,headers});
  }
}
