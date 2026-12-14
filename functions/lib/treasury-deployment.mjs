import { id, keccak256, zeroPadValue } from 'ethers';
import { RELAYER_CONFIG as R } from '../api/shared-config.mjs';
import '../../shared/treasuryIntegrity.js';

const T=globalThis.TreasuryIntegrity;
const word=/^0x[\da-f]{64}$/i;
const quantity=/^0x(?:0|[1-9a-f][\da-f]*)$/i;
const backup='https://rpc.blockdaemon.mainnet.arc.io';

export function mandatory(env){
  const setting=String(env.TREASURY_COORDINATOR_REQUIRED??'false').trim().toLowerCase();
  // Unrecognised mandatory settings must never enable an uncoordinated path.
  return !['false','0'].includes(setting);
}
export function coordinator(env){
  const ns=env.TREASURY_COORDINATOR;
  if(!ns){
    T.check(!mandatory(env),'Missing Treasury coordinator');
    return null;
  }
  const name=[R.ARC_CHAIN_ID,R.TREASURY_VAULT.toLowerCase()].join(':');
  const stub=ns.get(ns.idFromName(name));
  T.check(typeof stub?.fetch==='function','Invalid Treasury coordinator');
  return stub;
}
async function available(env,signal){
  try{
    const stub=coordinator(env);
    if(!stub)return true;
    const r=await stub.fetch('https://treasury.internal/ready',{signal});
    return r.ok&&(await r.json()).ready===true;
  }catch{return false;}
}
async function batch(url,calls,signal){
  const body=calls.map(([method,...params],i)=>({jsonrpc:'2.0',id:i+1,method:'eth_'+method,params}));
  const response=await fetch(url,{method:'POST',body:JSON.stringify(body),signal,
    // Pages 2024-01-01 rejects RequestInit.cache before sending the POST.
    headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  T.check(response.ok,'RPC unavailable');
  const rows=await response.json();
  T.check(Array.isArray(rows)&&rows.length===body.length,'Incomplete RPC batch');
  return body.map(({id})=>{
    const row=rows.find(x=>x?.id===id);
    T.check(row?.jsonrpc==='2.0'&&!row.error&&row.result!=null,'Missing RPC result');
    return row.result;
  });
}
function identityCalls(p,height){
  const call=(fn,arg='')=>['call',{to:p.vault,data:id(fn).slice(0,10)+arg},height];
  const usdc=zeroPadValue(p.tokens.usdc,32).slice(2);
  return ['owner','USDC','EURC','CIRBTC','turboFeeBps','paused'].map(name=>call(name+'()'))
    .concat([call('getAssetData(address)',usdc),call('getAvailableLiquidity(address)',usdc),
      ['getBlockByNumber',height,false],['chainId']]);
}

// Both providers must agree on the exact block and runtime. This check does
// not replace the asset-specific amount, operator and intent checks.
export async function inspect(env,{profile=T.profile,request=batch,clock=Date.now,timeout=5000}={}){
  const started=clock(),controller=new AbortController();
  const base={chainId:profile.chainId,version:profile.version,vault:profile.vault,checkedAt:started};
  const result=(status,info)=>({...base,status,...info});
  const unavailable=()=>result('RPC_UNAVAILABLE');
  let timer;
  async function run(){
    T.validateRegistry({...T.profile,chainId:R.ARC_CHAIN_ID,vault:R.TREASURY_VAULT,tokens:R.ASSETS});
    if(!/^0x[\da-f]{40}$/i.test(profile.vault)||/^0x0{40}$/i.test(profile.vault))return result('NOT_CONFIGURED');
    if(profile.chainId!==5042||profile.environment!=='mainnet')return result('WRONG_NETWORK');
    const first=env.ARC_RPC_URL||R.ARC_RPC_URL;
    const urls=[first,new URL(first).hostname===new URL(backup).hostname?R.ARC_RPC_URL:backup];
    const query=(url,calls)=>request(url,calls,controller.signal);
    const [chain,head]=await query(first,[['chainId'],['getBlockByNumber','latest',false]]);
    T.check(quantity.test(chain),'Invalid chain');
    if(Number(chain)!==profile.chainId)return result('WRONG_NETWORK');
    T.check(quantity.test(head.number)&&Number.isSafeInteger(Number(head.number))&&Number(head.number)>0&&
      word.test(head.hash)&&quantity.test(head.timestamp),'Invalid block');
    const age=clock()-Number(head.timestamp)*1000;
    if(age>=30000||age< -5000)return result('VERIFICATION_STALE');
    const rows=await Promise.all(urls.map(url=>query(url,[['chainId'],['getBlockByNumber',head.number,false],
      ['getCode',profile.vault,head.number]])));
    for(const [network,header,code] of rows){
      T.check(quantity.test(network),'Invalid network');
      if(Number(network)!==profile.chainId)return result('WRONG_NETWORK');
      T.check(header?.hash===head.hash&&header.number===head.number&&header.timestamp===head.timestamp&&
        typeof code==='string'&&/^0x(?:[\da-f]{2})*$/i.test(code),'Unreliable response');
    }
    if(rows[0][2].toLowerCase()!==rows[1][2].toLowerCase())return result('RPC_UNAVAILABLE',{disagreement:true});
    const code=rows[0][2],evidence={block:Number(head.number),blockHash:head.hash,codeHash:keccak256(code)};
    if(code==='0x')return result('NO_CONTRACT_CODE',evidence);
    if(/^0x0+$/i.test(code)||profile.runtimeHash&&profile.runtimeHash!==evidence.codeHash)
      return result('INCOMPATIBLE',evidence);
    const [owner,usdc,eurc,btc,rate,paused,details,free,confirm,network]=await query(first,identityCalls(profile,head.number));
    T.check(confirm?.hash===head.hash&&confirm.number===head.number&&network===chain,'Block changed');
    const values=[owner,usdc,eurc,btc,rate,paused,free];
    if(values.includes('0x')||details==='0x')return result('INCOMPATIBLE',evidence);
    T.check(values.every(x=>word.test(x))&&/^0x[\da-f]{320}$/i.test(details),'Malformed ABI result');
    const expected=[profile.owner,...T.assets.map(a=>profile.tokens[a])];
    if(!expected.every((addr,i)=>zeroPadValue(addr,32).toLowerCase()===values[i].toLowerCase())||
       BigInt(rate)!==BigInt(R.TURBO_FEE_BPS)||BigInt(paused)>1n||
       BigInt('0x'+details.slice(66,130))!==BigInt(free))return result('INCOMPATIBLE',evidence);
    if(!profile.runtimeHash)return result('CONTRACT_DETECTED',evidence);
    const coordinationAvailable=await available(env,controller.signal);
    if(clock()-started>=5000||clock()-Number(head.timestamp)*1000>=30000)return result('VERIFICATION_STALE');
    return result('VERIFIED',{...evidence,paused:BigInt(paused)===1n,coordinationRequired:mandatory(env),coordinationAvailable});
  }
  try{
    return await Promise.race([run(),new Promise(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(unavailable());},timeout);
    })]);
  }catch{return unavailable();}
  finally{clearTimeout(timer);controller.abort();}
}

let pending;
export function verification(env){
  if(pending?.env===env)return pending.task;
  const task=inspect(env).finally(()=>{if(pending?.task===task)pending=null;});
  pending={env,task};
  return task;
}
export async function requireVerified(env){
  const state=await verification(env);
  T.check(state.status==='VERIFIED'&&!state.paused&&state.coordinationAvailable&&
    Date.now()-state.checkedAt<5000,'Vault verification required');
}
