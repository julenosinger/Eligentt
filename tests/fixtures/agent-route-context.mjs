import {vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {ethers} from 'ethers';
import {addr} from './financial-turns.mjs';
const list=['agentFinance','swapMath','agentIntelligence','autonomaConversation','agentRouteReview','agentOrchestration','autonomaDocumentIntelligence'];
const modules=list.map(name=>new Function('window',readFileSync('shared/'+name+'.js','utf8')));
const contacts=[{name:'João',addr:addr(12)},{name:'Maria',addr:addr(21)},{name:'Pedro',addr:addr(30)}];
const diamond='0xa4072583658fae592a3506a42431cb6316a8d40b';
const batchExecutor='0x0a127252248ded4499c910e7e187e77c804cf19a';
const txHash=ethers.id('synthetic transaction');
function step(from=addr(8),dst=5042,to=from,raw='10000000'){
  const action={fromChainId:5042,toChainId:dst,fromAddress:from,toAddress:to,fromAmount:raw,
    fromToken:{address:addr(1),decimals:6},toToken:{address:addr(2),decimals:6}};
  const estimate={toAmount:'9100000',toAmountMin:'9090000',approvalAddress:diamond,executionDuration:50};
  const transactionRequest={from,to:diamond,data:'0x11223344abcd',value:'0x0',chainId:5042};
  return {id:'quote-one',tool:'synthetic',action,estimate,transactionRequest};
}
function setup(){
  const ctx={session:'a',account:'ada',chain:5042,available:100000000n,native:10n**20n,
    allowance:1000000000n,valid:true,gas:100n};
  const kv=new Map(), agent=addr(8),evm=addr(9);
  const network=(chainId)=>({chainId,id:'Arc_Mainnet',testnet:false,shortName:'Arc',tokens:{
    USDC:{address:addr(chainId===5042?1:2),decimals:6},EURC:{address:addr(2),decimals:6},
    cirBTC:{address:addr(3),decimals:8}},nativeCurrency:{symbol:'USDC'}});
  const p={send:async()=>ctx.chain,getBalance:async()=>ctx.native,estimateGas:async()=>ctx.gas,
    getFeeData:async()=>({maxFeePerGas:2n,maxPriorityFeePerGas:1n}),getCode:async()=>'0x0102',
    getTransactionReceipt:vi.fn(),getTransaction:vi.fn()};
  const grant=()=>({valid:ctx.valid,auth:{id:'test-scope',expiresAt:Date.now()+60000}});
  const external=vi.fn(async tx=>{ctx.tx=tx;return {hash:txHash};});
  const submit=vi.fn(async(_,__,tx)=>{ctx.tx=tx;return txHash;});
  const quote=vi.fn(async opts=>{
    const route=step(opts.fromAddress||opts.userAddress,opts.toChainId,opts.toAddress||opts.userAddress,String(opts.amountInRaw));
    const review={from:route.action.fromAddress,to:opts.toChainId,router:diamond,raw:String(opts.amountInRaw),
      recipient:route.action.toAddress,chain:5042,asset:addr(1),output:addr(2),digits:6,minimum:'9090000',expires:Date.now()+30000,seal:'a'.repeat(64)};
    return {...opts,ok:true,source:'lifi',route,expectedOutRaw:9100000n,minOutRaw:9090000n,
      calldata:route.transactionRequest.data,spender:diamond,to:diamond,expiresAt:Date.now()+30000,review};
  });
  const w={location:{origin:'https://fixture.invalid'},ethers:{...ethers,Contract:class{
    decimals(){return 6n}balanceOf(){return ctx.available}allowance(){return ctx.allowance}
  }},localStorage:{setItem:(k,v)=>kv.set(k,v),getItem:k=>kv.get(k)??null},addEventListener:vi.fn(),
  AuthManager:{getSessionToken:()=>ctx.session,getProfile:()=>({id:ctx.account})},
  CircleAgent:{getStatus:vi.fn(async()=>({ready:true,isPerUser:true,chainId:5042,walletAddress:agent})),peekAddress:()=>agent},
  __App:{walletAddress:evm,provider:p,signer:{getAddress:async()=>evm,sendTransaction:external}},
  getChainProvider:async()=>p,CHAIN_REGISTRY:{5042:network(5042),8453:network(8453)},
  ElligenteFees:{MULTISEND_FEE_BPS:20},TREASURY_VAULT_ADDRESS:addr(7),EXECUTOR_V4_ADDRESS:batchExecutor,
  TreasurySync:{deployment:{}},TreasuryIntegrity:{validateDestination:vi.fn(),requireDeployment:vi.fn(async()=>true)},
  AIWallet:{isEmergencyStopped:()=>false,readOperational:async()=>({available:ctx.available}),
    validateIntent:vi.fn(async()=>({valid:ctx.valid,permission:grant()})),recordReviewedOperation:vi.fn()},
  AgentAuthorization:{preview:grant,reserve:vi.fn(()=>true),checkHold:()=>ctx.valid,settle:vi.fn()},
  AgentScheduleExecutor:{broadcast:submit,nextNonce:vi.fn(async()=>11)},
  AutonomaExecutionGate:{authorizeAutonomaExecution:vi.fn(async()=>({ok:true,auth:grant().auth,claimKey:'synthetic',agentWallet:agent}))},
  SecureSignerProvider:{isCircleMode:()=>true,getSigner:async()=>({address:agent,isRemote:true}),getOperationStatus:vi.fn()},
  SwapAggregator:{getBestQuote:vi.fn(async opts=>({quotes:[await quote(opts)]}))},
  LiFiAdapter:{getStatus:vi.fn(),getQuote:quote,getRoutes:vi.fn(async()=>({routes:[]})),validateRoute:()=>({ok:true})},
  RecipientRegistry:{list:()=>contacts,refresh:vi.fn()}};
  for(const m of modules)m(w);
  const F=w.AgentFinance,A=w.AgentOrchestration,R=w.AgentRouteReview,chat={lang:'en',messages:[]};
  function parse(text,prev){return A.draft(text,A.classify(text,prev),prev,F.scope(),'en',contacts);}
  const say=text=>w.AutonomaConversation.respond(text,{current:()=>true,chat});
  const valid=()=>true,save=async()=>{};
  async function make(text='Swap 10 USDC to EURC using Circle'){
    const o=parse(text);await R.prepare(o);return o;
  }
  async function check(o){return R.track(o,valid,save);}
  async function commit(o){return R.commit(o,valid,save);}
  function receipt(o,logs=[],status=1){
    p.getTransactionReceipt.mockResolvedValue({hash:txHash,blockNumber:12,status,logs});
    p.getTransaction.mockResolvedValue({...ctx.tx,hash:txHash,from:o.owner});
  }
  return {w,F,A,R,ctx,p,kv,submit,external,quote,parse,say,chat,make,check,commit,receipt};
}
function log(from,to,raw,token=addr(1)){
  return {address:token,topics:[ethers.id('Transfer(address,address,uint256)'),ethers.zeroPadValue(from,32),ethers.zeroPadValue(to,32)],
    data:ethers.zeroPadValue(ethers.toBeHex(raw),32)};
}
export {setup,step,log,contacts,txHash,diamond,batchExecutor};
