import '../shared/treasuryIntegrity.js';
export const T=globalThis.TreasuryIntegrity;
export const hex=(digit,n=32)=>'0x'+digit.repeat(n*2);
export const config={environment:'mainnet',chainId:5042,vault:hex('1',20),
  tokens:{usdc:hex('2',20),eurc:hex('3',20),cirbtc:hex('4',20)}};
export const balances={usdc:'100000000',eurc:'10000000',cirbtc:'100000'};
export const proof={txHash:hex('9'),status:1,index:3,block:10};
export const event={...proof,operation:'transfer-1',asset:'usdc',category:'turbo',atomic:'1000000',status:'confirmed',timestamp:1800000000000};
export function fixture(old={},options={}){
  const s=T.migrate(old,config);
  const f={s,time:1800000000000,wallet:'A',chain:5042,block:10,fail:new Set(),raw:{...balances},calls:[]};
  f.response=a=>({chainId:5042,token:config.tokens[a],vault:config.vault,block:f.block,blockHash:hex('d'),
    blockTime:f.time,atomic:f.raw[a],reported:f.raw[a]});
  f.list=()=>T.assets.map((asset,i)=>({asset,id:T.ids[asset],currency:'USD',price:['1','1.10','100000'][i],
    timestamp:f.time,source:'fixture',token:config.tokens[asset],chainId:5042,proxy:asset==='cirbtc'}));
  f.read=async(a,provider)=>{
    f.calls.push([a,provider]);
    if(f.fail.has(a))throw Error('RPC unavailable');
    return f.response(a);
  };
  f.prices=async()=>f.list();
  f.engine=T.create({config,state:()=>s,read:(...args)=>f.read(...args),prices:()=>f.prices(),session:()=>f.wallet+f.chain,
    save:()=>JSON.stringify(s),now:()=>f.time,delay:async()=>{},...options});
  f.all=()=>Promise.all(T.assets.map(a=>f.engine.refresh(a)));
  return f;
}
