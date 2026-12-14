import { requireVerified } from '../lib/treasury-deployment.mjs';
import {journal,pending,replay,checkSource} from '../lib/treasury-relay.mjs';
import '../../shared/treasuryIntegrity.js';
/**
 * Turbo Bridge Operator Relayer
 * ═══════════════════════════════
 * Cloudflare Pages Function — POST /api/relayer
 *
 * Receives intent data and executes fulfillAndPayWithFee() on-chain
 * using TURBO_RELAYER_PRIVATE_KEY from Cloudflare environment variables.
 *
 * The relayer wallet is a dedicated EOA authorized as operator on TreasuryVault.
 * It operates fully server-side — NEVER exposed to browser, NEVER depends on
 * user wallet or MetaMask.
 *
 * Deployment:
 *   1. Set TURBO_RELAYER_PRIVATE_KEY in Cloudflare Dashboard > Pages > Settings > Environment Variables
 *   2. Set ARC_RPC_URL (optional, defaults to ARC Testnet)
 *   3. Deploy: npx wrangler pages deploy public --project-name elligente
 *
 * Environment Variables (CF Dashboard):
 *   TURBO_RELAYER_PRIVATE_KEY  — 0x-prefixed private key of the relayer operator wallet
 *   ARC_RPC_URL                — (optional) ARC RPC URL
 */
import { ethers } from 'ethers';
import { checkRelayLimit } from './rate-limit.mjs';
import { RELAYER_CONFIG } from './shared-config.mjs';
import { verifyRelayerAuth, relayerConfigError } from './relayer-auth.mjs';
import { resolveApplicationContext } from './application-context.mjs';
import { recordLedgerEntry, LEDGER_STAGES, LEDGER_STATUS } from './ledger.mjs';

// SECURITY: structured, safe telemetry only — never logs signature, token, key,
// OTP, session or intent payload. Fields are limited to operational metadata.
function relayerEvent(event, fields) {
  try {
    console.log(JSON.stringify({ event, timestamp: Date.now(), ...(fields || {}) }));
  } catch (_) {}
}
function relayerTelemetry(endpoint, reason) {
  relayerEvent('relayer_auth_failed', { endpoint, reason: reason || 'unknown' });
}

function getCORS(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || 'https://elligente.pages.dev').split(',').map(s => s.trim());
  const origin = request.headers.get('Origin') || '';
  const corsOrigin = allowed.includes(origin) ? origin : (allowed[0] || 'https://elligente.pages.dev');
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

const TREASURY_VAULT = RELAYER_CONFIG.TREASURY_VAULT;
const ASSETS = RELAYER_CONFIG.ASSETS;
const VAULT_ABI = RELAYER_CONFIG.VAULT_ABI;

export async function onRequest(context) {
  const { request, env } = context;

  const corsHeaders = getCORS(request, env);

  // Rate limit check
  const clientIP = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  const rateCheck = await checkRelayLimit(env.RATE_LIMIT_KV, clientIP);
  if (!rateCheck.allowed) {
    return new Response(JSON.stringify({ error: 'Rate limit exceeded', retryAfter: rateCheck.reset }), {
      status: 429,
      headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': String(rateCheck.reset) },
    });
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  // OPERATIONAL: emergency kill switch. Blocks relayer execution only.
  // Does NOT affect auth/login (separate endpoints). Default off.
  if (env.RELAYER_KILL_SWITCH === 'true') {
    relayerEvent('relayer_blocked', { endpoint: 'relayer', reason: 'kill_switch' });
    return json({ error: 'Relayer temporarily disabled' }, 503);
  }

  // SECURITY: in production the relayer allowlist must be configured.
  const cfgErr = relayerConfigError(env);
  if (cfgErr) {
    relayerTelemetry('relayer', 'config_missing');
    return json({ error: cfgErr }, 500);
  }

  const key = env.TURBO_RELAYER_PRIVATE_KEY;
  if (!key) {
    return json({ error: 'TURBO_RELAYER_PRIVATE_KEY not set in Cloudflare environment' }, 500);
  }

  let body;
  try { body = await request.json(); } catch (_) {
    return json({ error: 'Invalid JSON' }, 400);
  }

  // MULTI-APPLICATION (Phase 1): attribute this operation to an Application +
  // Client + Version. All fields are OPTIONAL — when omitted they default to
  // ELLIGENT / default / 1 so every existing caller is unaffected.
  const appCtx = resolveApplicationContext(body, env, request);

  // Fulfillment authorization: when an `auth` object is present it is verified and
  // bound to userAddress (legacy/EIP-712). When absent, the backend operator relayer
  // fulfills the intent directly — automatic / popup-free for any wallet — with the
  // operator EOA as the trust anchor. (Testnet posture: with no auth the relayer is
  // "open"; for mainnet, gate this with on-chain burn verification.)
  let authResult = null;
  if (body && body.auth) {
    authResult = await verifyRelayerAuth(body, env.RATE_LIMIT_KV, env);
    if (!authResult.valid) {
      relayerTelemetry('relayer', authResult.reason);
      return json({ error: 'Auth failed: ' + authResult.error }, 401);
    }
  }

  const { intentBytes32, asset, grossAmount, feeAmount, userAddress } = body;
  if (!intentBytes32 || !asset || grossAmount == null || feeAmount == null || !userAddress) {
    return json({ error: 'Missing fields: intentBytes32, asset, grossAmount, feeAmount, userAddress' }, 400);
  }

  const T=globalThis.TreasuryIntegrity;
  let rawGross,rawFee;
  try {
    rawGross=T.parse(grossAmount,T.decimals[asset]);
    rawFee=T.parse(feeAmount,T.decimals[asset]);
    T.check(rawGross>rawFee,'Invalid net payment');
    if(authResult?.scheme==='eip712'){
      T.check(T.uint(String(body.auth.grossAmount))===rawGross && T.uint(String(body.auth.feeAmount))===rawFee,'Authorization mismatch');
    }
  }catch(e){return json({error:e.message},400);}
  if (!ethers.isAddress(userAddress)||userAddress===ethers.ZeroAddress) {
    return json({ error: 'Invalid userAddress: not a valid Ethereum address' }, 400);
  }
  if (typeof intentBytes32 !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(intentBytes32)) {
    return json({ error: 'Invalid intentBytes32: must be 0x-prefixed bytes32 hex' }, 400);
  }
  if (!['usdc', 'eurc', 'cirbtc'].includes(asset)) {
    return json({ error: 'Unknown asset: must be usdc, eurc, or cirbtc' }, 400);
  }

  // SECURITY: when an auth is present, bind it to the intent recipient — the signer
  // of the auth must be the same address that gets paid (userAddress). This stops a
  // valid signature from one user being used to authorize a payout to another.
  // Disable only via RELAYER_REQUIRE_SELF="false" for legitimate delegated flows.
  if (authResult && env.RELAYER_REQUIRE_SELF !== 'false' && authResult.address &&
      authResult.address.toLowerCase() !== String(userAddress).toLowerCase()) {
    relayerTelemetry('relayer', 'address_mismatch');
    return json({ error: 'Invalid authorization' }, 403);
  }

  // OBSERVABILITY: authorization accepted (no sensitive data).
  relayerEvent('relayer_auth_success', { endpoint: 'relayer', mode: (authResult && authResult.scheme) || 'open', application: appCtx.application, client: appCtx.client });

  const rpc = env.ARC_RPC_URL || 'https://rpc.mainnet.arc.io';

  let provider, signer;
  try {
    provider = new ethers.JsonRpcProvider(rpc);
    signer   = new ethers.Wallet(key, provider);
  } catch (e) {
    return json({ error: 'Failed to initialize relayer' }, 500);
  }

  // Verify operator role on-chain
  const addr=ASSETS[asset];
  const log=journal(env,'payout',intentBytes32,asset,rawGross,[String(rawFee),userAddress.toLowerCase()]);
  const verify=(receipt,tx)=>T.payout(ethers,receipt,tx,{token:addr,vault:TREASURY_VAULT,
    recipient:userAddress,gross:rawGross,charge:rawFee,intent:intentBytes32});
  let submitted;

  try {
    const vault=new ethers.Contract(TREASURY_VAULT,[...VAULT_ABI,
      'function getAvailableLiquidity(address) view returns(uint256)',
      'function getAssetData(address) view returns(uint256,uint256,uint256,uint256,uint256)',
      'function turboFeeBps() view returns(uint256)'],provider);
    T.check(Number((await provider.getNetwork()).chainId)===RELAYER_CONFIG.ARC_CHAIN_ID,'Wrong destination');
    if(!await vault.isOperator(await signer.getAddress()))return json({error:'Not an operator'},403);
    const state=await vault.intentState(intentBytes32);
    T.check(body.operationVersion==null||body.operationVersion===1,'Unknown payout version');
    if(body.burnTxHash){
      await checkSource(body,asset,rawGross,intentBytes32,userAddress);
    }else{
      // Non-CCTP disbursements require an existing operator's signed mandate.
      // Bind the asset and recipient too, since the legacy typed data omits them.
      const mandate=ethers.solidityPackedKeccak256(['uint256','address','address','address','bytes32'],
        [RELAYER_CONFIG.ARC_CHAIN_ID,TREASURY_VAULT,addr,userAddress,body.operationId||ethers.ZeroHash]);
      if(authResult?.scheme!=='eip712'||!body.operationId||mandate!==intentBytes32||!await vault.isOperator(authResult.address))
        return json({error:'Missing verifiable payout evidence'},403);
    }

    const prior=await log('lookup');
    if(prior.record?.txHash)return json(await replay(provider,log,prior.record,verify));
    if(state>=2n){
      if(state===2n||state===3n){
        const head=await provider.getBlockNumber();
        const rows=await provider.getLogs({address:TREASURY_VAULT,fromBlock:Math.max(0,head-5000),toBlock:head,
          topics:[ethers.id('IntentFulfilled(bytes32,address,address,uint256)'),intentBytes32]});
        const txHash=rows.find(r=>!r.removed)?.transactionHash;
        if(txHash)return json(await replay(provider,prior.record?log:async()=>prior,{txHash},verify));
      }
      return json({skipped:true,reason:'Awaiting receipt reconciliation',intentState:Number(state)});
    }
    if(prior.record||body.reconcileOnly)return json(pending(),202);
    await requireVerified(env);
    const token=new ethers.Contract(addr,['function balanceOf(address) view returns(uint256)'],provider);
    const header=await provider.getBlock('latest');
    const at={blockTag:header.number},observed=Date.now();
    const [raw,free,data,bps,current]=await Promise.all([token.balanceOf(TREASURY_VAULT,at),
      vault.getAvailableLiquidity(addr,at),vault.getAssetData(addr,at),vault.turboFeeBps(at),vault.intentState(intentBytes32,at)]);
    const confirm=await provider.getBlock(header.number);
    const age=Date.now()-header.timestamp*1000;
    T.check(header.hash && confirm.hash===header.hash && age>=-5000 && age<30000 &&
      Number((await provider.getNetwork()).chainId)===5042,'Unreliable Treasury block');
    T.check(current===state && free<=raw && data[1]===free && free>=rawGross,'Liquidity or intent requires reconciliation');
    T.check(T.fee(rawGross,bps)===rawFee,'Fee mismatch');
    const claim=await log('claim',{snapshot:{block:header.number,blockHash:header.hash,at:observed,available:String(free)}});
    if(!claim.unbound&&!claim.acquired)return json(pending(claim.record?.txHash),202);
  } catch (e) {
    return json({error:'Payout evidence unavailable or inconsistent',reason:e.code||'RECONCILE'},409);
  }

  try {
    const vault = new ethers.Contract(TREASURY_VAULT, VAULT_ABI, signer);
    const tx = await vault.fulfillAndPayWithFee(addr, rawGross, rawFee, intentBytes32, userAddress);
    submitted=tx.hash;
    await log('submitted',{txHash:submitted});
    const rc=await tx.wait(1,25000);
    const proof=await T.canonical(provider,rc);
    verify(rc,tx);
    await log('resolve',{txHash:submitted,proof});

    console.log('[RELAYER] Fulfilled:', intentBytes32.slice(0, 16) + '…');
    console.log('[RELAYER] TX:', tx.hash);
    console.log('[RELAYER] Block:', rc.blockNumber);

    // LEDGER (accounting-only, best-effort, KV-optional): record the Vault debit
    // and Treasury payment attributed to this Application + Client. Never blocks
    // or alters the on-chain flow.
    try {
      const ledgerBase = {
        context: appCtx,
        intentId: intentBytes32,
        amount: grossAmount,
        asset,
        txHash: tx.hash,
        status: LEDGER_STATUS.SUCCESS,
      };
      const ledgerKv = env.LEDGER_KV || env.PAYMENT_LINKS || null;
      await recordLedgerEntry(ledgerKv, { ...ledgerBase, stage: LEDGER_STAGES.VAULT_DEBIT });
      await recordLedgerEntry(ledgerKv, { ...ledgerBase, stage: LEDGER_STAGES.TREASURY_PAYMENT });
    } catch (_) { console.warn('Payout ledger reconciliation pending'); }

    return json({ verified:true,success: true, txHash: tx.hash, blockNumber: rc.blockNumber, application: appCtx.application, client: appCtx.client });
  } catch (e) {
    relayerEvent('payout_reconciliation',{reason:e.code||'unknown'});
    return json(pending(submitted),202);
  }

  function json(data, status = 200) {
    if(status>=400&&!data.txHash&&!data.status)data.beforeSubmission=true;
    return new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}
