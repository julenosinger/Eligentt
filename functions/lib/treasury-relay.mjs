import { coordinator } from './treasury-deployment.mjs';
import { ethers } from 'ethers';
import { RELAYER_CONFIG as R } from '../api/shared-config.mjs';
import '../../shared/treasuryIntegrity.js';
const T=globalThis.TreasuryIntegrity;

// The binding is optional during isolated rollout. Never route Treasury
// through Gateway's wallet-scoped locks. A configured but failed DO must
// abort the submission rather than silently falling back.
export function journal(env,kind,id,asset,amount,fields){
  const name=[R.ARC_CHAIN_ID,R.TREASURY_VAULT.toLowerCase()].join(':');
  const token=R.ASSETS[asset].toLowerCase();
  const operation=ethers.id([name,kind,id.toLowerCase()].join(':'));
  const fingerprint=ethers.id(JSON.stringify([operation,token,String(amount),...fields]));
  return async(action,params={})=>{
    const stub=coordinator(env);
    if(!stub)return {unbound:true};
    const r=await stub.fetch('https://treasury.internal/',{method:'POST',
      body:JSON.stringify({action,operation,fingerprint,kind,token,amount:String(amount),...params})});
    T.check(r.ok,'Reservation conflict');
    const result=await r.json();
    T.check((action==='lookup'&&result.record===null)||
      (result.record?.fingerprint===fingerprint&&result.record.operation===operation&&
       result.record.kind===kind&&result.record.token===token&&result.record.amount===String(amount)),'Journal response mismatch');
    if(result.acquired)T.check(result.acquired===true&&result.record.status===(action==='reserve'?'reserved':'submitting'),'Invalid reservation');
    return result;
  };
}
export function pending(txHash){
  return {success:false,status:'pending_reconciliation',txHash:txHash||null,error:'Awaiting canonical transaction evidence'};
}
export async function replay(provider,log,record,verify){
  if(!record.txHash)return pending();
  const txHash=record.txHash;
  const [receipt,tx]=await Promise.all([provider.getTransactionReceipt(txHash),provider.getTransaction(txHash)]);
  if(!receipt||!tx)return pending(txHash);
  const proof=await T.canonical(provider,receipt);
  T.check(tx.hash===txHash&&receipt.hash===txHash&&tx.blockHash===proof.blockHash&&
    (!record.proof||record.proof.blockHash===proof.blockHash),'Receipt changed');
  if(proof.status)verify(receipt,tx);
  await log('resolve',{txHash,proof});
  return proof.status?{success:true,verified:true,status:'already_processed',txHash,blockNumber:proof.block}:
    {success:false,status:'reverted',txHash,error:'Transaction reverted'};
}
export async function checkSource(body,asset,amount,intent,recipient,payload){
  const source=Number(body.sourceChainId),txHash=body.burnTxHash;
  const cfg=R.CHAIN_REGISTRY[source],domain=R.CCTP_DOMAINS[source]?.domain;
  T.check(asset==='usdc' && source!==5042 && cfg && domain!=null && ethers.isHexString(txHash,32),'Invalid burn route');
  const reader=new ethers.JsonRpcProvider(cfg.rpc);
  try{
    const [tx,receipt]=await Promise.all([reader.getTransaction(txHash),reader.getTransactionReceipt(txHash)]);
    await T.canonical(reader,receipt,source);
    const expected={source,domain,token:cfg.tokens.USDC.address,messenger:R.TOKEN_MESSENGER,
      transmitter:R.MESSAGE_TRANSMITTER,vault:R.TREASURY_VAULT,amount,recipient,intent,txHash,sender:body.sourceSender};
    const original=T.verifyBurn(ethers,{tx,receipt,...expected});
    if(payload)T.bindMessage(ethers,original,payload,expected);
  }finally{reader.destroy();}
}
