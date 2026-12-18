// A provider receipt is public quote provenance only. It is NOT a signer
// proof. A separate session-bound, single-use proof is always required.
import { getProofSecret, proofAvailable, PROOF_TTL_MS } from './_proof.mjs';
import { hmacSha256Hex, timingSafeEqualHex } from '../core/application-secret.mjs';
import { isReviewedRouter, mapStructuredRequest } from './_circle.js';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const address=a=>/^0x[0-9a-f]{40}$/i.test(a)&&!/^0x0+$/i.test(a);
const positive=a=>typeof a==='string'&&/^[1-9]\d{0,77}$/.test(a)&&BigInt(a)<2n**256n;
const sign=(env,tuple)=>hmacSha256Hex(getProofSecret(env),'elligentt:quote:li.fi:v1\n'+JSON.stringify(tuple));
function tuple(q){
  return [q.from,q.to,q.asset,q.output,q.digits,q.raw,q.chain,q.recipient,q.router,q.minimum,q.expires,q.data];
}

// Only called on the response of the fixed quote endpoint or a verified provider step.
// Never sign a user-supplied transaction or an arbitrary proxy URL.
export async function reviewQuote(env,body,step,now=Date.now(),deadline=Infinity){
  const a=step?.action, tr=step?.transactionRequest, e=step?.estimate;
  if(!proofAvailable(env)||body.integrator!=='elligentt'||body.simulate!==true||!a||!e||!tr||
     Number(body.fromChain)!==5042||Number(a.fromChainId)!==5042||Number(tr.chainId)!==5042||
     !Number.isSafeInteger(a.toChainId)||a.toChainId!==Number(body.toChain)||
     !isReviewedRouter(tr.to)||!same(tr.to,e.approvalAddress)||
     !same(a.fromToken?.address,body.fromToken)||!same(a.toToken?.address,body.toToken)||
     !address(a.fromAddress)||!same(a.fromAddress,body.fromAddress)||!same(tr.from,body.fromAddress)||
     !address(a.toAddress)||!same(a.toAddress,body.toAddress||body.fromAddress)||
     !positive(a.fromAmount)||a.fromAmount!==body.fromAmount||!positive(e.toAmountMin)||
     !positive(e.toAmount)||BigInt(e.toAmountMin)>BigInt(e.toAmount)||
     !/^(?:0x)?0+$/i.test(String(tr.value??0))||!/^0x(?:[0-9a-f]{2}){4,}$/i.test(tr.data)||
     ![6,8].includes(a.fromToken.decimals))return null;
  const q={from:a.fromAddress,to:a.toChainId,asset:a.fromToken.address,output:a.toToken.address,
    digits:a.fromToken.decimals,raw:a.fromAmount,chain:5042,recipient:a.toAddress,router:tr.to,
    minimum:e.toAmountMin,expires:Math.min(deadline,now+PROOF_TTL_MS),data:tr.data};
  const seal=await sign(env,tuple(q));
  delete q.data;
  return {...q,seal};
}

export async function reviewedDescriptor(env,body,wallet,now=Date.now()){
  if(body?.request?.type==='reviewedCctp'){
    // The individual Circle signer is provisioned on Arc only. Reconstruct
    // every parameter at both proof issuance and consumption. No raw hook,
    // destination caller, calldata or user-supplied target is accepted.
    const r=body.request,zero='0x'+'0'.repeat(64);
    const value=String(body.amount).match(/^(\d{1,78})(?:\.(\d{1,6}))?$/);
    if(!address(wallet)||!address(r.mintRecipient)||!same(body.destination,r.mintRecipient)||
       !['bridge','crosschain'].includes(body.operation)||body.chainId!==5042||
       ![0,2,3,6,7].includes(r.destinationDomain)||r.finality!==2000||
       !same(r.burnToken,'0x3600000000000000000000000000000000000000')||
       r.destinationCaller!==zero||!positive(r.amount)||!value||
       BigInt(value[1]+(value[2]||'').padEnd(6,'0'))!==BigInt(r.amount)||
       typeof r.maxFee!=='string'||!/^(0|[1-9]\d{0,77})$/.test(r.maxFee)||BigInt(r.maxFee)>=BigInt(r.amount)||
       !['manual','forward'].includes(r.delivery)||r.delivery==='forward'&&r.maxFee==='0')
      throw Error('Review the CCTP transfer');
    const descriptor=mapStructuredRequest({...r,type:'bridge'});
    if(r.delivery==='forward'){
      descriptor.abiFunctionSignature='depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)';
      descriptor.abiParameters.push('0x636374702d666f72776172640000000000000000000000000000000100000000');
    }
    return descriptor;
  }
  const q=body?.request?.quote;
  const amount=String(body?.amount??'');
  if(!proofAvailable(env)||!q||!isReviewedRouter(q.router)||!same(wallet,q.from)||
     !same(body.destination,q.recipient)||Number(body.chainId)!==5042||q.chain!==5042||
     (q.to===5042?body.operation!=='swap':!['bridge','crosschain'].includes(body.operation))||q.expires<=now||q.expires>now+PROOF_TTL_MS||
     !Number.isSafeInteger(q.expires)||![6,8].includes(q.digits)||!positive(q.raw)||
     !/^\d{1,78}(?:\.\d{1,8})?$/.test(amount)||!/^0x(?:[0-9a-f]{2}){4,}$/i.test(q.data)||
     !/^[0-9a-f]{64}$/i.test(q.seal)||!timingSafeEqualHex(await sign(env,tuple(q)),q.seal))
    throw Error('Refresh and review the provider quote');
  const [integer,fraction='']=amount.split('.');
  if(fraction.length>q.digits||BigInt(integer+fraction.padEnd(q.digits,'0'))!==BigInt(q.raw))
    throw Error('Review the exact input');
  // Keep the raw data bound by the descriptor hash and single-use HMAC.
  // This marker is outside the accepted grammar for generic ABI calls.
  const d=mapStructuredRequest({type:'lifi',contractAddress:q.router,calldata:q.data});
  return {...d,abiFunctionSignature:'@reviewed-li.fi',abiParameters:[q.data,q.seal]};
}
