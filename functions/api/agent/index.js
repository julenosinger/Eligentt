// The index and catch-all routes must enforce the same identity, evidence and
// cache policy. No user-provided address is used as a wallet selector.
import { resolveUserWallet } from '../agent-signer/_session.mjs';
import { readCircle, verifyWallet } from '../agent-signer/_wallet.mjs';
import { proofAvailable } from '../agent-signer/_proof.mjs';
import { RELAYER_CONFIG } from '../shared-config.mjs';
import { isPaused } from '../agent-signer/_execution.mjs';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Cache-Control':'private, no-store',
  'Vary':'Authorization, Cookie'
};

export function json(data,status=200) {
  return Response.json(data,{status,headers:CORS});
}

export function capabilities(env) {
  const configured = !!env.CIRCLE_API_KEY?.trim();
  const entityConfigured = /^(?:0x)?[0-9a-f]{64}$/i.test(env.CIRCLE_ENTITY_SECRET || '');
  const provisioningConfigured = configured && entityConfigured;
  const proofConfigured = proofAvailable(env);
  return {configured,entityConfigured,provisioningConfigured,proofConfigured,
    signerConfigured:provisioningConfigured && proofConfigured};
}

// Provider decimals are decimal places, amounts are already decimal strings.
// Native and ERC-20 USDC on Arc are views of the same funds, never additive.
function validBalances(rows) {
  if (!Array.isArray(rows)) return false;
  const seen = new Map();
  return rows.every(row=>{
    const t = row?.token;
    if (!t || typeof t.symbol!=='string' || !t.symbol.trim() ||
        (t.blockchain!=null && t.blockchain!=='ARC') || typeof row.amount!=='string' ||
        !/^\d+(?:\.\d+)?$/.test(row.amount)) return false;
    const sym = t.symbol.toLowerCase();
    const known = Object.hasOwn(RELAYER_CONFIG.ASSETS,sym);
    if (t.isNative!=null && typeof t.isNative!=='boolean') return false;
    const native = t.isNative===true;
    const decimals = native ? 18 : sym==='cirbtc' ? 8 : known ? 6 : t.decimals;
    if (native && sym!=='usdc') return false;
    if (t.decimals!=null && (!Number.isInteger(t.decimals) || t.decimals!==decimals || t.decimals<0 || t.decimals>255)) return false;
    const fraction = row.amount.split('.')[1] || '';
    if (decimals!=null && fraction.length>decimals) return false;
    if (!known) return true;
    if (t.tokenAddress && (typeof t.tokenAddress!=='string' ||
        t.tokenAddress.toLowerCase()!==RELAYER_CONFIG.ASSETS[sym].toLowerCase())) return false;
    const key = sym+(native ? ':gas' : '');
    if (seen.has(key)) return false;
    seen.set(key,row.amount);
    return true;
  });
}

export async function agentRead(env,request,action,noWallet) {
  const flags = capabilities(env);
  // Unknown means the operation was not observed, never a synthetic success.
  const evidence = {apiReachable:null,credentialsAccepted:null,ownershipVerified:false,
    balancesAvailable:null,historyAvailable:null};
  const error = (code,status,sessionState)=>json({ok:false,error:code,...flags,...evidence,
    ...(code==='circle_credentials_rejected' ? {apiReachable:true,credentialsAccepted:false} : {}),
    sessionState,ready:false},status);
  if (!['status','balance','transactions'].includes(action)) return error('not_found',404);
  const creds = await resolveUserWallet(env,request);
  if (creds.error) return error(creds.error,creds.status,creds.sessionState);
  const account = {userId:creds.userId,expiresAt:creds.expiresAt};
  if (!creds.isPerUser) return json({
    ...noWallet,...flags,...account,...evidence,ok:true,isPerUser:false,wallet:null,walletAddress:null,
    address:null,balances:[],transactions:[],ready:false
  });

  const checked = creds.verifiedWallet ? {wallet:creds.verifiedWallet} : await verifyWallet(env,creds);
  if (checked.error) return error(checked.error,checked.status);
  const wallet = checked.wallet;
  Object.assign(evidence,{apiReachable:true,credentialsAccepted:true,ownershipVerified:true});
  const identity = { ...account, walletAddress:wallet.address,address:wallet.address,
    walletId:wallet.id,chainId:5042,isPerUser:true,needsProvision:false };
  if (action === 'transactions') {
    evidence.historyAvailable = false;
    const tx = await readCircle(env,'/transactions?walletIds='+encodeURIComponent(wallet.id)+'&pageSize=20');
    if (tx.error) return error(tx.error,tx.status);
    const rows = tx.data.transactions;
    if (!Array.isArray(rows) || rows.some(t=>!t || t.walletId!==wallet.id ||
        (t.blockchain && t.blockchain!==wallet.blockchain))) return error('wallet_history_unverified',502);
    return json({ok:true,...identity,...evidence,historyAvailable:true,transactions:rows});
  }
  const result = await readCircle(env,'/wallets/'+encodeURIComponent(wallet.id)+'/balances');
  const balances = result.data?.tokenBalances;
  const valid = validBalances(balances);
  evidence.balancesAvailable = valid;
  if (!valid && action === 'balance') return error(result.error || 'wallet_balances_unverified',502);
  const {paused} = await isPaused(env);
  const ready = wallet.state==='LIVE' && flags.signerConfigured && !paused && valid;
  return json({ok:true,...flags,...identity,...evidence,wallet,paused,ready,associationRecovered:creds.recovered,
    balances:valid ? balances : null,balanceError:valid ? null : result.error || 'wallet_balances_unverified'});
}

export async function onRequest({request,env}) {
  if (request.method==='OPTIONS') return new Response(null,{status:204,headers:CORS});
  if (request.method!=='GET') return json({ok:false,error:'Use the authorized agent-signer execution path'},403);
  const action = new URL(request.url).pathname.replace(/\/$/,'').split('/')[3] || 'status';
  return agentRead(env,request,action,{needsProvision:true});
}
