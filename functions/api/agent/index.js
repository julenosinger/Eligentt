// The index and catch-all routes must enforce the same identity, evidence and
// cache policy. No user-provided address is used as a wallet selector.
import { resolveUserWallet } from '../agent-signer/_session.mjs';
import { readCircle, verifyWallet } from '../agent-signer/_wallet.mjs';
import { proofAvailable } from '../agent-signer/_proof.mjs';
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
  const configured = !!env.CIRCLE_API_KEY;
  const provisioningConfigured = configured && !!env.CIRCLE_ENTITY_SECRET;
  return {configured,provisioningConfigured,
    signerConfigured:provisioningConfigured && proofAvailable(env)};
}

export async function agentRead(env,request,action,noWallet) {
  const flags = capabilities(env);
  const error = (code,status)=>json({ok:false,error:code,...flags},status);
  if (!['status','balance','transactions'].includes(action)) return error('not_found',404);
  const creds = await resolveUserWallet(env,request);
  if (creds.error) return error(creds.error,creds.status);
  const account = {userId:creds.userId,expiresAt:creds.expiresAt};
  if (!creds.isPerUser) return json({
    ...noWallet,...flags,...account,ok:true,isPerUser:false,wallet:null,walletAddress:null,
    address:null,balances:[],transactions:[],ready:false
  });

  const checked = creds.verifiedWallet ? {wallet:creds.verifiedWallet} : await verifyWallet(env,creds);
  if (checked.error) return error(checked.error,checked.status);
  const wallet = checked.wallet;
  const identity = { ...account, walletAddress:wallet.address,address:wallet.address,
    walletId:wallet.id,chainId:5042,isPerUser:true,needsProvision:false };
  if (action === 'transactions') {
    const tx = await readCircle(env,'/transactions?walletIds='+encodeURIComponent(wallet.id)+'&pageSize=20');
    if (tx.error) return error(tx.error,tx.status);
    const rows = tx.data.transactions;
    if (!Array.isArray(rows) || rows.some(t=>!t || t.walletId!==wallet.id ||
        (t.blockchain && t.blockchain!==wallet.blockchain))) return error('wallet_history_unverified',502);
    return json({ok:true,...identity,transactions:rows});
  }
  const result = await readCircle(env,'/wallets/'+encodeURIComponent(wallet.id)+'/balances');
  const balances = result.data?.tokenBalances;
  const valid = Array.isArray(balances) && balances.every(b=>b?.token?.symbol &&
    (!b.token.blockchain || b.token.blockchain===wallet.blockchain) &&
    typeof b.amount === 'string' && /^\d+(?:\.\d+)?$/.test(b.amount));
  if (!valid && action === 'balance') return error(result.error || 'wallet_balances_unverified',502);
  const {paused} = await isPaused(env);
  const ready = wallet.state==='LIVE' && flags.signerConfigured && !paused && valid;
  return json({ok:true,...flags,...identity,wallet,paused,ready,associationRecovered:creds.recovered,
    balances:valid ? balances : null,balanceError:valid ? null : result.error || 'wallet_balances_unverified'});
}

export async function onRequest({request,env}) {
  if (request.method==='OPTIONS') return new Response(null,{status:204,headers:CORS});
  if (request.method!=='GET') return json({ok:false,error:'Use the authorized agent-signer execution path'},403);
  const action = new URL(request.url).pathname.replace(/\/$/,'').split('/')[3] || 'status';
  return agentRead(env,request,action,{needsProvision:true});
}
