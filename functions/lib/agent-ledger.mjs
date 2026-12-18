import {coordinate,digest,distributed} from './agent-state.mjs';
import {check} from '../../workers/agent-state-preview/index.mjs';
import {PROOF_TTL_MS} from '../api/agent-signer/_proof.mjs';

// The server maps the actual ABI payload. No client assertion of currency,
// decimals, wallet identity, balance or consumption is authoritative.
export function transferTerms(descriptor,tokens,body) {
  const {abiFunctionSignature,abiParameters,value}=descriptor;
  const contract=descriptor.contractAddress.toLowerCase();
  const asset=tokens[contract]==='CIRBTC'?'cirBTC':tokens[contract];
  check(asset&&abiFunctionSignature==='transfer(address,uint256)'&&abiParameters.length===2&&
    (!value||value==='0')&&body.operation==='payment'&&Number(body.chainId??5042)===5042,'invalid_transfer',403);
  const [target,raw]=abiParameters;
  const to=String(target).toLowerCase();
  check(/^0x[a-f0-9]{40}$/.test(to)&&BigInt(to)>0n&&to===body.destination?.toLowerCase()&&
    /^\d{1,78}$/.test(raw)&&BigInt(raw)>0n&&BigInt(raw)<2n**256n,'invalid_terms',403);
  const d=asset==='cirBTC'?8:6;
  const n=BigInt(raw).toString().padStart(d+1,'0');
  const amount=(n.slice(0,-d)+'.'+n.slice(-d)).replace(/\.?0+$/,'');
  const [a,b='']=String(body.amount).split('.');
  check(/^\d+(\.\d+)?$/.test(String(body.amount))&&b.length<=d&&
    BigInt(a+b.padEnd(d,'0'))===BigInt(raw),'amount_mismatch',403);
  const row=/_row\d+$/.test(body.executionId);
  return {contract,asset,to,amount,atomic:BigInt(raw).toString(),chain:5042,
    operation:row?'multisend':'payment',scheduled:row||body.scheduled===true||/\|\d+$/.test(body.executionId),
    recurring:body.recurring===true,automationId:body.executionId.split('|')[0]};
}

// V4 is atomic. Bind every line (including an existing fee line) to one
// reservation. An allowed first recipient never authorizes other recipients.
export function reviewedBatch(descriptor,tokens,body){
  const [token,addresses,amounts]=descriptor.abiParameters||[];
  const asset=tokens[String(token).toLowerCase()];
  check(asset && descriptor.abiFunctionSignature==='sendTokenBatch(address,address[],uint256[])' &&
    descriptor.contractAddress.toLowerCase()==='0x0a127252248ded4499c910e7e187e77c804cf19a' &&
    !descriptor.value && Array.isArray(addresses) && Array.isArray(amounts) &&
    addresses.length>0 && addresses.length===amounts.length,'invalid_batch',403);
  let total=0n;
  const lines=addresses.map((v,i)=>{
    const to=String(v).toLowerCase(),atomic=amounts[i];
    check(/^0x[a-f0-9]{40}$/.test(to)&&BigInt(to)>0n&&typeof atomic==='string'&&
      /^[1-9]\d{0,77}$/.test(atomic),'invalid_batch_row',403);
    total+=BigInt(atomic);check(total<2n**256n,'invalid_batch_amount',403);
    return {to,atomic};
  });
  const d=asset==='CIRBTC'?8:6;
  const n=String(total).padStart(d+1,'0');
  const amount=(n.slice(0,-d)+'.'+n.slice(-d)).replace(/\.?0+$/,'');
  check(amount===String(body.amount),'amount_mismatch',403);
  return {operation:'multisend',chain:5042,amount,atomic:String(total),contract:descriptor.contractAddress.toLowerCase(),
    asset:asset==='CIRBTC'?'cirBTC':asset,to:lines[0].to,token:token.toLowerCase(),lines,scheduled:false,recurring:false};
}

// Only this verifier may produce the doc1 namespace. The existing SQLite
// coordinator enforces that exact automationId, grant revision, holds and
// consumption. A caller-provided execution prefix is never proof of membership.
async function documentScope(terms,id,proof){
  check(!terms.automationId.startsWith('doc1.'),'invalid_document_execution',403);
  if(!proof)return;
  const match=/^(SCH_DOC_[a-f0-9]{64})\|o([1-9]\d*)\.p1$/.exec(id);
  const {path,plan}=proof;
  check(match&&terms.scheduled&&terms.operation==='payment'&&Array.isArray(plan)&&plan.length===8&&
    Array.isArray(path)&&path.length<=53,'invalid_document_execution',403);
  const [mode,freq,cycles]=plan;
  const occurrence=Number(match[2]);
  check(['schedule','payroll','recurring'].includes(mode)&&['once','daily','weekly','biweekly','monthly','custom'].includes(freq)&&
    Number.isSafeInteger(occurrence)&&Number.isSafeInteger(cycles)&&cycles>=0&&(!cycles||occurrence<=cycles)&&
    (freq==='once'?cycles===1&&!terms.recurring&&mode!=='recurring':terms.recurring&&mode!=='schedule'),
    'invalid_document_occurrence',403);
  let leaf=await digest(['document-payment-v1',plan,match[1],terms.to,terms.asset,terms.contract,terms.atomic]);
  for(const peer of path){
    check(typeof peer==='string'&&/^[a-f0-9]{64}$/.test(peer),'invalid_document_proof',403);
    leaf=await digest([leaf,peer].sort());
  }
  terms.automationId='doc1.'+leaf;
}

export async function reserveTransfer(env,request,session,body,descriptor,tokens){
  if(!distributed(env)){
    check(!String(body.grantId||'').startsWith('srv-'),'coordinator_unavailable',503);
    return null;
  }
  if(Number(body.chainId??5042)!==5042)return null;
  if(body.operation==='multisend' && /^route-[a-f0-9]{64}$/.test(body.executionId) &&
    descriptor.abiFunctionSignature!=='approve(address,uint256)'){
    const id=body.executionId,grantId=body.grantId;
    check(/^srv-[a-f0-9-]{36}$/.test(grantId),'review_permission',403);
    const terms=reviewedBatch(descriptor,tokens,body);
    const permission=async()=>{
      const {grants}=await coordinate(env,session,request,{action:'permissions'});
      const g=grants.find(x=>x.id===grantId);
      check(g&&g.status==='active'&&terms.lines.every(l=>g.allowedRecipients.includes('*')||
        g.allowedRecipients.includes(l.to)),'address_denied',403);
      return g.revision;
    };
    const revision=await permission();
    await coordinate(env,session,request,{action:'reserve',id,intentId:id,grantId,
      requestHash:await digest(descriptor),terms,proofUntil:Date.now()+PROOF_TTL_MS});
    // The coordinator binds claim to the reserved revision atomically.
    check(revision===await permission(),'permission_changed',409);
    return grantId;
  }
  if(body.operation!=='payment'&&descriptor.abiFunctionSignature!=='transfer(address,uint256)')return null;
  const terms=transferTerms(descriptor,tokens,body);
  const id=body.executionId;
  await documentScope(terms,id,body.documentProof);
  const requestHash=await digest(descriptor);
  let grantId=body.grantId;
  const until=Date.now()+PROOF_TTL_MS;
  // A separately confirmed manual withdrawal/send, or an already verified
  // bound OTP, gets one exact-use grant. Neither can reuse a delegated grant.
  if(!grantId&&(body.manualReview===true&&/^aiw_(send|withdraw|transfer|vault)_\d+_[a-z0-9]+$/.test(id)||
       typeof body.execToken==='string'&&body.execToken&&['send','transfer'].includes(body.request.type))){
    check(!terms.scheduled&&!terms.recurring&&request.headers.get('Origin')===new URL(request.url).origin,
      'review_required',403);
    grantId='manual-'+await digest([id,requestHash,await digest(session.token)]);
    await coordinate(env,session,request,{action:'configure',id:grantId,revision:0,boundIntent:id,rules:{
      mode:'once',expiresAt:until,maxSpending:terms.amount,maxPerTx:terms.amount,
      allowedOperations:['payment'],allowedTokens:[terms.asset],allowedNetworks:['5042'],
      allowedContracts:[terms.contract],allowedRecipients:[terms.to]
    }});
  }else check(/^srv-[a-f0-9-]{36}$/.test(grantId),'review_permission',403);
  await coordinate(env,session,request,{action:'reserve',id,intentId:id,grantId,requestHash,terms,proofUntil:until});
  return grantId;
}

export function matchesReceipt(x,receipt,wallet){
  if(!receipt?.blockNumber||BigInt(receipt.blockNumber)<=0n||receipt.from?.toLowerCase()!==wallet||
    receipt.to?.toLowerCase()!==x.contract)return false;
  if([0,'0x0'].includes(receipt.status))return true;
  const topic=a=>'0x'+a.slice(2).padStart(64,'0');
  if(x.lines){
    const outgoing=(receipt.logs||[]).filter(l=>!l.removed&&l.address?.toLowerCase()===x.token&&
      l.topics?.[0]?.toLowerCase()==='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'&&
      l.topics[1]?.toLowerCase()===topic(wallet));
    return outgoing.length===x.lines.length&&x.lines.every((line,i)=>
      outgoing[i].topics[2]?.toLowerCase()===topic(line.to)&&/^0x[0-9a-f]{64}$/i.test(outgoing[i].data)&&
      BigInt(outgoing[i].data)===BigInt(line.atomic));
  }
  return (receipt.logs||[]).some(l=>!l.removed&&l.address?.toLowerCase()===x.contract&&
    l.topics?.[0]?.toLowerCase()==='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'&&
    l.topics[1]?.toLowerCase()===topic(wallet)&&l.topics[2]?.toLowerCase()===topic(x.to)&&
    /^0x[\da-f]{64}$/i.test(l.data)&&BigInt(l.data)===BigInt(x.atomic));
}
