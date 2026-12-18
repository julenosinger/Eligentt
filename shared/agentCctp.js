/* Native USDC adapter for AgentRouteReview. This module prepares data and
 * reconciles evidence. The route journal, signer and permissions stay shared. */
(function(w){
  'use strict';
  const F=w.AgentFinance;
  const E=()=>w.ethers;
  const eq=(a,b)=>!!a&&!!b&&String(a).toLowerCase()===String(b).toLowerCase();
  const pad=a=>E().zeroPadValue(a,32);
  const requireThat=(ok,key='evidence')=>{if(!ok)throw Error(key);};
  const hash=s=>/^0x[a-f0-9]{64}$/i.test(s)&&BigInt(s)!==0n;
  const read=(path,signal)=>w.BridgeRecoveryEngine.readIris(path,signal);
  // Circle's published source finality estimates. This excludes mint time.
  // https://developers.circle.com/cctp/concepts/finality-and-block-confirmations
  const finality={5042:['~0.5 s'],137:['~8 s'],1:['~15–19 min','~20 s'],
    10:['~15–19 min','~8 s'],8453:['~15–19 min','~8 s'],42161:['~15–19 min','~8 s']};
  const forwardHook='0x636374702d666f72776172640000000000000000000000000000000100000000';
  const method='depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)';
  const withHook='depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)';
  const mtAbi=['function usedNonces(bytes32) view returns(uint256)','function localDomain() view returns(uint32)',
    'function receiveMessage(bytes,bytes) returns(bool)','event MessageSent(bytes message)',
    'event MessageReceived(address indexed caller,uint32 sourceDomain,bytes32 indexed nonce,bytes32 sender,uint32 indexed finalityThresholdExecuted,bytes messageBody)'];
  const tmAbi=['function localMessageTransmitter() view returns(address)','function remoteTokenMessengers(uint32) view returns(bytes32)'];
  function endpoint(chain){
    const kit=w.BridgeKitRouter,net=w.AgentRouteReview.net(chain),arc=w.AgentRouteReview.net(5042)?.cctp;
    const entry=kit.CHAINS[chain],cfg=w.ElligenteCCTP.CCTP_CONFIG[chain],token=net?.tokens?.USDC;
    // On the six supported EVM networks the V2 pair is identical. The legacy
    // external CCTP_CONFIG entries also contain V1 addresses. Never use those
    // as V2, and verify both on-chain registrations in both directions.
    requireThat(net?.chainId===chain&&net.testnet===false&&net.isEvm&&entry&&cfg&&arc&&finality[chain]&&
      Number.isInteger(entry.domain)&&kit.getDomain(chain)===cfg.domain&&entry.domain===cfg.domain&&
      eq(token?.address,entry.usdc)&&eq(token.address,cfg.usdc)&&token.decimals===6&&
      eq(arc.tokenMessenger,w.ElligenteCCTP.CCTP_CONFIG[5042].tokenMessenger)&&
      eq(arc.messageTransmitter,w.ElligenteCCTP.CCTP_CONFIG[5042].messageTransmitter),'cctp');
    return {chain,domain:entry.domain,usdc:token.address,tm:arc.tokenMessenger,mt:arc.messageTransmitter};
  }
  async function validate(p,n,remote){
    const Evm=E(),tm=new Evm.Contract(n.tm,tmAbi,p),mt=new Evm.Contract(n.mt,mtAbi,p);
    const [id,token,messenger,transmitter,domain,peer,local]=await Promise.all([
      p.send('eth_chainId',[]),p.getCode(n.usdc),p.getCode(n.tm),p.getCode(n.mt),
      mt.localDomain(),tm.remoteTokenMessengers(remote.domain),tm.localMessageTransmitter()]);
    requireThat(Number(id)===n.chain&&[token,messenger,transmitter].every(c=>/^0x(?:[a-f0-9]{2})+$/i.test(c))&&
      Number(domain)===n.domain&&eq(local,n.mt)&&eq(peer,pad(remote.tm)),'contract');
  }
  async function verifyPair(p,n,remote){
    try{await validate(p,n,remote);}
    catch(err){
      if(err.message==='contract'||!w.getCachedProvider)throw err;
      const registered=w.getCachedProvider(w.ElligenteCCTP.CCTP_CONFIG[n.chain].rpc);
      if(!registered||registered===p)throw err;
      await validate(registered,n,remote);
    }
  }
  function route(o,raw,src,dst,threshold,bps,capacity,forward){
    const fast=threshold===1000,delivery=forward?'forward':'manual';
    // A fractional minor unit of fee is rounded up for the maximum debit.
    const protocol=(raw*bps+9999999999n)/10000000000n,maxFee=protocol+forward;
    if(maxFee>=raw)return null;
    const args=[String(raw),String(dst.domain),pad(o.to),src.usdc,E().ZeroHash,String(maxFee),String(threshold)];
    if(forward)args.push(forwardHook);
    const sig=forward?withHook:method;
    const data=new (E().Interface)(['function '+sig]).encodeFunctionData(sig,args);
    const native={src,dst,threshold,maxFee:String(maxFee),protocol:String(protocol),forward:String(forward),
      capacity,delivery,finality:finality[src.chain][fast?1:0]};
    const key='cctp:'+threshold+':'+delivery;
    const label='Circle CCTP V2 · '+(fast?'Fast':'Standard')+(forward?' · Forwarding':' · Manual claim');
    const expected=F.format(raw-maxFee,6);
    return {type:'cctp',key,label,tool:'cctp',qid:E().id(key+':'+data),required:raw,data,native,
      fees:[F.format(protocol,6)+' USDC protocol',...(forward?[F.format(forward,6)+' USDC forwarding']:[])],
      expected,minimum:expected,target:src.tm,spender:src.tm,expires:Date.now()+45000,
      request:{type:'reviewedCctp',amount:String(raw),destinationDomain:dst.domain,mintRecipient:o.to,
        burnToken:src.usdc,destinationCaller:E().ZeroHash,maxFee:String(maxFee),finality:threshold,delivery}};
  }
  async function quote(o,raw,p,dest,signal){
    requireThat(o.token==='USDC'&&(!o.output||o.output==='USDC')&&w.BridgeKitRouter?.isEligible(o.source,o.destination,o.token),'cctp');
    const a=endpoint(o.source),b=endpoint(o.destination);
    const [fees,allowance]=await Promise.all([
      read('burn/USDC/fees/'+a.domain+'/'+b.domain+'?forward=true',signal),
      finality[o.source][1]?read('fastBurn/USDC/allowance',signal).catch(()=>null):null,
      verifyPair(p,a,b),verifyPair(dest,b,a)]);
    requireThat(Array.isArray(fees),'iris');
    const result=[];
    for(const threshold of [2000,1000]){
      const rows=fees.filter(x=>x?.finalityThreshold===threshold);
      if(rows.length!==1)continue;
      const row=rows[0],fee=String(row.minimumFee);
      if(!/^\d{1,5}(?:\.\d{1,6})?$/.test(fee))continue;
      const bps=F.atomic(fee,6);
      let capacity=null;
      if(threshold===1000){
        const age=Date.now()-Date.parse(allowance?.lastUpdated);
        if(!finality[o.source][1]||!(age>=-30000&&age<=120000)||!/^\d{1,70}(?:\.\d{1,6})?$/.test(String(allowance?.allowance)))continue;
        capacity=String(allowance.allowance);
        if(F.atomic(capacity,6)<raw)continue;
      }
      result.push(route(o,raw,a,b,threshold,bps,capacity,0n));
      const forward=String(row.forwardFee?.med??row.forwardFee?.medium);
      if(/^[1-9]\d{0,24}$/.test(forward))result.push(route(o,raw,a,b,threshold,bps,capacity,BigInt(forward)));
    }
    requireThat(result.some(Boolean),'cctp');
    return result.filter(Boolean);
  }

  // Check immutable fields against the sealed order in both MessageSent
  // and Iris. Nonce, executed finality, fee and expiration are filled by Iris.
  function decode(o,bytes,signed){
    const {src,dst,threshold,maxFee,delivery}=o.review.cctp;
    const e=E(),hook=delivery==='forward'?forwardHook:'0x';
    requireThat(e.isHexString(bytes,376+e.dataLength(hook)));
    const part=(start,n=32)=>e.dataSlice(bytes,start,start+n);
    const word=(start,n=32)=>BigInt(part(start,n));
    const raw=F.atomic(o.amount,6),nonce=part(12),executed=word(144,4),fee=word(312);
    requireThat(word(0,4)===1n&&word(148,4)===1n&&word(4,4)===BigInt(src.domain)&&word(8,4)===BigInt(dst.domain)&&
      eq(part(44),pad(src.tm))&&eq(part(76),pad(dst.tm))&&word(108)===0n&&word(140,4)===BigInt(threshold)&&
      eq(part(152),pad(src.usdc))&&eq(part(184),pad(o.to))&&word(216)===raw&&eq(part(248),pad(o.owner))&&
      word(280)===BigInt(maxFee)&&fee<=BigInt(maxFee)&&fee<raw&&eq(e.dataSlice(bytes,376),hook));
    if(signed)requireThat(hash(nonce)&&(executed===1000n||executed===2000n)&&executed>=BigInt(threshold));
    else requireThat(BigInt(nonce)===0n&&executed===0n&&fee===0n&&word(344)===0n);
    return {nonce,executed,fee,net:raw-fee,body:e.dataSlice(bytes,148)};
  }
  function events(receipt,contract,event){
    const abi=new (E().Interface)(mtAbi);
    return receipt.logs.filter(l=>!l.removed&&eq(l.address,contract)&&eq(l.topics[0],abi.getEvent(event).topicHash))
      .map(l=>abi.parseLog(l).args);
  }
  function source(o,receipt){
    const sent=events(receipt,o.review.cctp.src.mt,'MessageSent');
    requireThat(sent.length===1);
    decode(o,sent[0].message,false);
  }
  async function verifyDestination(o,p,txHash,message,info){
    const {src,dst}=o.review.cctp;
    const [rc,tx]=await Promise.all([p.getTransactionReceipt(txHash),p.getTransaction(txHash)]);
    if(!rc||!tx)return null;
    requireThat(rc.status===1&&rc.blockNumber>0&&eq(rc.hash||rc.transactionHash,txHash)&&
      eq(tx.hash,txHash)&&Number(tx.chainId)===dst.chain);
    const received=events(rc,dst.mt,'MessageReceived').filter(x=>eq(x.nonce,info.nonce));
    requireThat(received.length===1);
    const [event]=received;
    requireThat(event.sourceDomain===BigInt(src.domain)&&eq(event.sender,pad(src.tm))&&
      event.finalityThresholdExecuted===info.executed&&eq(event.messageBody,info.body));
    const e=E();
    const transfers=rc.logs.filter(l=>!l.removed&&eq(l.address,dst.usdc)&&
      eq(l.topics[0],e.id('Transfer(address,address,uint256)'))&&eq(l.topics[2],pad(o.to))&&
      e.isHexString(l.data,32)&&BigInt(l.data)===info.net);
    requireThat(transfers.length===1&&info.net>=F.atomic(o.review.minimum,6));
    const block=await p.getBlock(rc.blockNumber);
    requireThat(hash(rc.blockHash)&&eq(block?.hash,rc.blockHash));
    return {hash:txHash,amount:F.format(info.net,6)};
  }

  async function evidence(o,row){
    const {src,dst}=o.review.cctp;
    requireThat(eq(src.tm,endpoint(o.source).tm)&&eq(dst.mt,endpoint(o.destination).mt)&&hash(row.hash));
    const result=await read('messages/'+src.domain+'?transactionHash='+row.hash);
    requireThat(Array.isArray(result?.messages));
    const messages=result.messages.filter(x=>x.status==='complete');
    if(!messages.length)return null;
    requireThat(messages.length===1);
    const item=messages[0],info=decode(o,item.message,true);
    requireThat(/^0x(?:[0-9a-f]{130})+$/i.test(item.attestation)&&
      (!item.eventNonce||eq(item.eventNonce,info.nonce)));
    const p=await w.AgentRouteReview.provider(dst.chain,true);
    const transmitter=new (E().Contract)(dst.mt,mtAbi,p);
    const [used,local]=await Promise.all([transmitter.usedNonces(info.nonce),transmitter.localDomain()]);
    requireThat(local===BigInt(dst.domain)&&typeof used==='bigint');
    return {item,info,used,p};
  }
  async function receive(o,row,claim,live){
    const proof=await evidence(o,row);
    if(!live())return;
    o.claimable=false;
    if(!proof){o.bridgeStatus='Waiting for Circle attestation';return;}
    const {item,info,used,p}=proof,{dst,delivery}=o.review.cctp;
    o.nonce=info.nonce;o.feeExecuted=F.format(info.fee,6);o.finalityExecuted=Number(info.executed);
    if(used===0n){
      const manual=delivery==='manual'||item.forwardState==='FAILED';
      o.claimable=manual&&!claim;
      o.bridgeStatus=claim?'Claim submitted or uncertain · Check destination':
        manual?'Attested · Destination claim and gas required':'Attested · Waiting for Circle forwarding';
      if(claim?.hash)o.claimHash=claim.hash;
      return;
    }
    o.bridgeStatus='Nonce consumed · Verifying destination receipt';
    const candidates=[item.forwardTxHash,claim?.hash,o.claimHash].filter(hash);
    if(!candidates.length){
      const height=await p.getBlockNumber();
      const logs=await p.getLogs({address:dst.mt,fromBlock:Math.max(0,height-4999),toBlock:height,
        topics:[E().id('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)'),null,info.nonce]});
      for(const l of logs)if(!l.removed&&hash(l.transactionHash))candidates.push(l.transactionHash);
    }
    if(!live()||!candidates.length)return;
    const result=await verifyDestination(o,p,candidates[0],item.message,info);
    if(result&&live())o.bridgeStatus='Destination confirmed';
    return result;
  }

  // Manual delivery always uses a separately confirmed destination signer.
  // The source account (and in particular its Circle identity) is never switched
  // to an unprovisioned clone. Only the public receiveMessage is payable here.
  async function claimTerms(o,row){
    const proof=await evidence(o,row);
    requireThat(proof?.used===0n&&eq(proof.info.nonce,o.nonce)&&
      (o.review.cctp.delivery==='manual'||proof.item.forwardState==='FAILED'),'pending');
    const {item,p}=proof,from=w.__App.walletAddress,chainId=o.destination;
    requireThat(from&&eq(await w.__App.signer?.getAddress(),from),'identity');
    const to=o.review.cctp.dst.mt;
    const data=new (E().Interface)(mtAbi).encodeFunctionData('receiveMessage',[item.message,item.attestation]);
    const tx={from,to,data,value:0n,chainId};
    // The read-only proxies for several external networks don't expose gas
    // estimation. Use only the registered RPC for that network in that case.
    const rpc=[5042,137].includes(chainId)?p:w.getCachedProvider(w.ElligenteCCTP.CCTP_CONFIG[chainId].rpc);
    requireThat(Number(await rpc.send('eth_chainId',[]))===chainId,'network');
    const [units,price,available]=await Promise.all([rpc.estimateGas(tx),p.send('eth_gasPrice',[]),p.getBalance(from)]);
    const gasLimit=(units*130n+99n)/100n,gasPrice=BigInt(price);
    requireThat(gasLimit>0n&&gasPrice>0n&&available>=gasLimit*gasPrice,'gas');
    return {tx:{...tx,gasLimit,gasPrice},expires:Date.now()+45000,
      cost:F.format(gasLimit*gasPrice,18)+' '+w.AgentRouteReview.net(chainId).nativeCurrency.symbol};
  }
  w.AgentCctp=Object.freeze({quote,source,receive,claimTerms,decode});
})(window);
