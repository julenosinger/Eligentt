// Attest only a provider-originated, single-step estimate. This proves
// provenance, not user consent. The signer still needs a separate session proof.
import { getProofSecret, proofAvailable } from '../api/agent-signer/_proof.mjs';
import { hmacSha256Hex, timingSafeEqualHex } from '../api/core/application-secret.mjs';
import { reviewQuote } from '../api/agent-signer/_route.mjs';

const equal=(v,w)=>typeof v==='string' && typeof w==='string' && v.toLowerCase()===w.toLowerCase();
const positive=s=>typeof s==='string' && /^[1-9]\d{0,77}$/.test(s) && BigInt(s)<2n**256n;
const seal=(env,step,expires)=>hmacSha256Hex(getProofSecret(env),
  'elligentt:lifi:provider-step:v1\n'+JSON.stringify([expires,step]));

function matches(a,body){
  return a && Number(a.fromChainId)===body.fromChain && Number(a.toChainId)===body.toChain &&
    equal(a.fromToken?.address,body.fromToken) && equal(a.toToken?.address,body.toToken) &&
    equal(a.fromAddress,body.fromAddress) && equal(a.toAddress,body.toAddress) &&
    a.fromAmount===body.fromAmount && positive(a.fromAmount);
}
const context=a=>({fromChain:Number(a.fromChainId),toChain:Number(a.toChainId),
  fromToken:a.fromToken?.address,toToken:a.toToken?.address,fromAddress:a.fromAddress,toAddress:a.toAddress,
  fromAmount:a.fromAmount,simulate:true,integrator:'elligentt'});

export async function ticketRoutes(env,query,routes,now=Date.now()){
  if(!proofAvailable(env)||query.options.integrator!=='elligentt'||query.options.simulate!==true)return routes;
  const body={...context(query),fromToken:query.fromTokenAddress,toToken:query.toTokenAddress};
  return Promise.all(routes.map(async route=>{
    const {reviewTicket:ignored,...copy}=route;
    const step=copy.steps?.[0];
    if(!copy.id||!Array.isArray(copy.steps)||copy.steps.length!==1||!step?.id||!step.tool||
      step.transactionRequest||!matches(copy,body)||!matches(step.action,body)||
      !positive(copy.toAmountMin)||!positive(step.estimate?.toAmountMin)||
      step.estimate.toAmountMin!==copy.toAmountMin||!positive(copy.toAmount)||
      step.estimate.toAmount!==copy.toAmount||BigInt(copy.toAmountMin)>BigInt(copy.toAmount))return copy;
    const expires=now+60000;
    return {...copy,reviewTicket:{expires,seal:await seal(env,step,expires)}};
  }));
}

export async function verifyTicket(env,step,ticket,now=Date.now()){
  return proofAvailable(env) && Number.isSafeInteger(ticket?.expires) && ticket.expires>now &&
    ticket.expires<=now+60000 && /^[0-9a-f]{64}$/.test(ticket.seal) &&
    timingSafeEqualHex(await seal(env,step,ticket.expires),ticket.seal);
}

export async function reviewStep(env,step,ticket,result,now=Date.now()){
  if(!await verifyTicket(env,step,ticket,now))return null;
  const body=context(step.action), a=result?.action, e=result?.estimate, tx=result?.transactionRequest;
  if(result?.id!==step.id||result.tool!==step.tool||!matches(a,body)||
     !equal(tx?.from,body.fromAddress)||Number(tx?.chainId)!==body.fromChain||
     a.fromToken.decimals!==step.action.fromToken.decimals||a.toToken.decimals!==step.action.toToken.decimals||
     !positive(e?.toAmountMin)||!positive(e.toAmount)||BigInt(e.toAmountMin)<BigInt(step.estimate.toAmountMin)||
     BigInt(e.toAmount)<BigInt(e.toAmountMin)||!equal(e.approvalAddress,step.estimate.approvalAddress)||
     !/^0x(?:[0-9a-f]{2}){4,}$/i.test(tx.data)||!/^(?:0x)?0+$/i.test(String(tx.value??0)))return null;
  return {review:await reviewQuote(env,body,result,now,ticket.expires),expires:ticket.expires};
}
