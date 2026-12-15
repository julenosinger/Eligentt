import {extractToken,verifySession} from '../agent-signer/_session.mjs';
import {readCircle} from '../agent-signer/_wallet.mjs';
import {agentRead,capabilities,CORS,json} from './index.js';
import {onRequest as provision} from './provision.js';

// Personal endpoints never use allowPlatformFallback. This sentinel can
// only be reached after the server authenticated the owner of the account.
const noWallet = {needsProvision:true};

async function handleDiag(env,request) {
  const flags = capabilities(env);
  const token = extractToken(request);
  const auth = await verifySession(env,request);
  const steps = [
    {step:'env_apiKey',ok:flags.configured},
    {step:'env_entitySecret',ok:!!env.CIRCLE_ENTITY_SECRET},
    {step:'env_AUTH_KV',ok:!!env.AUTH_KV?.get},
    {step:'session_token',ok:token.length>=32},
    {step:'kv_session_lookup',ok:auth.ok},
    {step:'signer_config',ok:flags.signerConfigured}
  ];
  // Keep the connectivity probe, never forward provider messages, identities
  // or any part of a credential to the client.
  if (auth.ok && flags.configured) {
    const res = await readCircle(env,'/config/entity/publicKey');
    steps.push({step:'circle_entity_config',ok:!!res.data?.publicKey});
  }
  return json({ok:steps.every(s=>s.ok),steps});
}

export async function onRequest({request,env}) {
  if (request.method==='OPTIONS') return new Response(null,{status:204,headers:CORS});
  const action = new URL(request.url).pathname.replace(/\/$/,'').split('/')[3] || 'status';
  if (request.method==='GET') {
    if (action==='diag') return handleDiag(env,request);
    return agentRead(env,request,action,noWallet);
  }
  if (request.method==='POST' && action==='provision') return provision({request,env});
  return json({ok:false,error:'Use the authorized agent-signer execution path'},403);
}
