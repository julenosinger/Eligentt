// Treasury v3. All amounts crossing storage boundaries are unsigned integer
// strings. A quote is USD per whole token with 18 fractional places.
(function (root) {
  'use strict';
  const MAX = (1n << 256n) - 1n;
  const decimals = Object.freeze({usdc:6, eurc:6, cirbtc:8, native:18});
  const assets = ['usdc','eurc','cirbtc'];
  const ids = {usdc:'usd-coin',eurc:'euro-coin',cirbtc:'bitcoin'};
  const ttl = 30000, quoteTTL = 120000;
  const hash = /^0x[0-9a-f]{64}$/i;
  const address = /^0x[0-9a-f]{40}$/i;
  function check(ok, error) { if (!ok) throw new Error(error); }
  function uint(raw) {
    check(['string','bigint'].includes(typeof raw) && /^(0|[1-9]\d{0,77})$/.test(String(raw)), 'Invalid atomic amount');
    const n = BigInt(raw);
    check(n <= MAX,'uint256 overflow');
    return n;
  }
  function parse(value, d) {
    check(Number.isInteger(d) && d>=0 && d<=18,'Invalid decimals');
    if (typeof value === 'number') {
      check(Number.isFinite(value) && Math.abs(value)<=Number.MAX_SAFE_INTEGER,'Unsafe numeric input');
      value = String(value);
      // Older JSON encoders emit scientific notation for one satoshi.
      const tiny = /^(\d)(?:\.(\d+))?e-(\d+)$/.exec(value);
      if (tiny) value='0.'+'0'.repeat(+tiny[3]-1)+tiny[1]+(tiny[2]||'');
    }
    check(typeof value==='string' && /^\d{1,78}(?:\.\d+)?$/.test(value),'Invalid decimal amount');
    const [whole,fraction=''] = value.split('.');
    check(fraction.length<=d,'Excess decimal places');
    return uint((whole+fraction.padEnd(d,'0')).replace(/^0+(?=\d)/,''));
  }
  function format(raw,d) {
    const n=BigInt(raw);
    check(n>=0n && Number.isInteger(d) && d>=0 && d<=36,'Invalid format');
    if(!d) return String(n);
    const s=String(n).padStart(d+1,'0');
    return (s.slice(0,-d)+'.'+s.slice(-d)).replace(/\.?0+$/,'');
  }
  function fee(gross,bps) {
    const rate=uint(String(bps));
    check(rate<=10000n,'Invalid fee rate');
    return uint(gross)*rate/10000n;
  }
  function split(amount,asset,bps,settleBps) {
    const d=decimals[asset], gross=parse(amount,d);
    check(gross>0n,'Invalid gross');
    const charge=fee(gross,bps), net=gross-charge;
    return {grossAtomic:String(gross),feeAtomic:String(charge),netAtomic:String(net),
      grossAmount:format(gross,d),feeAmount:format(charge,d),netAmount:format(net,d),
      liquidityFee:format(charge,d),settleFee:format(fee(net,settleBps),d)};
  }

  // A contract's available field is already net. Only a distinct local hold
  // absent from that snapshot is deductible. Paid-out principal is not a hold.
  function available({total,reported,locked='0',settlement='0',repayment='0',local='0'}) {
    const raw=uint(total);
    const base=reported==null?raw-uint(locked)-uint(settlement)-uint(repayment):uint(reported);
    const free=base-uint(local);
    if(base>raw || free<0n) return {reconcile:true,available:null};
    return {reconcile:false,available:String(free)};
  }

  function scope({environment,chainId,vault,tokens}) {
    check(/^[a-z0-9_-]+$/i.test(environment) && Number.isSafeInteger(chainId) && chainId>0 && address.test(vault),'Invalid scope');
    return [environment,chainId,vault,...assets.map(a=>{check(address.test(tokens[a]),'Token address');return tokens[a];})].join(':').toLowerCase();
  }
  function migrate(old,config) {
    const key=scope(config);
    check(old && typeof old==='object'&&!Array.isArray(old),'Invalid vault history');
    if(old.cacheVersion===3) {
      check(old.scope===key && old.snapshots && old.feeEvents && old.holds && old.receipts && old.legacy,'Incompatible vault');
      for(const field of ['snapshots','feeEvents','holds','receipts','legacy']){
        check(typeof old[field]==='object' && !Array.isArray(old[field]),'Invalid '+field);
      }
      for(const e of Object.values(old.feeEvents)){
        check(e?.scope===key && assets.includes(e.asset) && e.token===config.tokens[e.asset] && ['pending','confirmed','reversed'].includes(e.status),'Invalid fee event');
        uint(e.atomic);
      }
      for(const h of Object.values(old.holds)){
        check(h && assets.includes(h.asset) && ['reserved','paid','settled','released'].includes(h.state),'Invalid reservation');
        uint(h.atomic);
      }
      for(const a of assets)if(old.snapshots[a]){
        const row=old.snapshots[a];
        check(row.token===config.tokens[a] && row.decimals===decimals[a] && row.scope===key,'Invalid snapshot');
        if(row.atomic!=null)uint(row.atomic);
      }
      check(Array.isArray(old.intents)&&old.chainBalances&&typeof old.chainBalances==='object','Invalid history');
      if(old.burnJournal!=null)check(typeof old.burnJournal==='object'&&!Array.isArray(old.burnJournal),'Invalid burn journal');
      return old;
    }
    check(old.cacheVersion==null||[1,2].includes(old.cacheVersion),'Unrecognized vault version');
    check(!old.scope || old.scope===key,'Wrong vault');
    check(!old.environment || old.environment===config.environment,'Wrong environment');
    check(!old.chainId || Number(old.chainId)===config.chainId,'Wrong chain');
    check(!old.vaultAddress || old.vaultAddress.toLowerCase()===config.vault.toLowerCase(),'Wrong vault');
    check(old.intents==null||Array.isArray(old.intents),'Invalid intents');
    const s=JSON.parse(JSON.stringify(old));
    s.intents=s.intents||[];
    for (const field of ['fees','chainBalances','lockedAmounts','pendingSettlementAmounts','pendingRepaymentAmounts','turboFeeCollected']){
      if(s[field]!=null)check(typeof s[field]==='object' && !Array.isArray(s[field]),'Invalid legacy '+field);
    }
    const legacy={fees:s.fees||{},byAsset:s.turboFeeCollected||{},classification:'unreconciled',balances:s.chainBalances||{}};
    return {...s,cacheVersion:3,scope:key,legacy,snapshots:{},holds:{},feeEvents:{},receipts:{},lastChainFetch:0,chainBalances:{}};
  }
  function storage(storage,config,oldKey) {
    const key='elligentt_v3:'+scope(config);
    function load(){
      const saved=storage.getItem(key);
      const original=saved===null && oldKey ? storage.getItem(oldKey):null;
      const prior=JSON.parse(saved??original??'{}');
      if(saved!==null)check(prior?.cacheVersion===3,'Incomplete migration');
      const next=migrate(prior,config);
      if(saved===null)storage.setItem(key,JSON.stringify(next));
      return next;
    }
    return {key,load};
  }
  function addEvent(s,config,e) {
    check(s.scope===scope(config)&&assets.includes(e.asset)&&e.operation && e.category,'Fee identity');
    const atomic=String(uint(e.atomic));
    const tx=e.txHash?.toLowerCase()||null;
    check(!tx||hash.test(tx),'Invalid fee transaction');
    check(e.index==null || (Number.isSafeInteger(e.index)&&e.index>=0),'Invalid event index');
    check(['pending','confirmed','reversed'].includes(e.status) && (e.status!=='confirmed'||tx),'Fee proof required');
    let key=JSON.stringify([e.asset,e.category,e.operation]);
    const id=tx && e.index!=null ? tx+':'+e.index : null;
    const alias=id && Object.keys(s.feeEvents).find(k=>s.feeEvents[k].id===id);
    check(!alias||alias===key||!s.feeEvents[key],'Conflicting fee aliases');
    key=alias||key;
    const previous=s.feeEvents[key];
    if(previous){
      check(previous.asset===e.asset && previous.category===e.category && previous.atomic===atomic &&
        (!previous.txHash||!tx||previous.txHash===tx),'Fee reconciliation required');
      if(previous.status==='reversed'||previous.status===e.status||e.status==='pending')return false;
    }
    s.feeEvents[key]={...e,operation:previous?.operation??e.operation,id:id??previous?.id??null,txHash:tx??previous?.txHash??null,atomic,token:config.tokens[e.asset],scope:s.scope,chainId:config.chainId,
      vault:config.vault,index:e.index??previous?.index??null,timestamp:e.timestamp??previous?.timestamp??null,historicalUSD:previous?.historicalUSD??e.historicalUSD??null};
    return true;
  }
  function totals(s,category,status='confirmed'){
    const result={usdc:0n,eurc:0n,cirbtc:0n};
    for(const e of Object.values(s.feeEvents)){
      if(e.scope===s.scope && e.status===status && (!category||category===e.category))result[e.asset]+=uint(e.atomic);
    }
    return Object.fromEntries(assets.map(a=>[a,String(result[a])]));
  }
  function quote(q,config,now){
    check(q && ids[q.asset]===q.id && assets.includes(q.asset) && q.token.toLowerCase()===config.tokens[q.asset].toLowerCase() &&
      q.chainId===config.chainId && q.currency==='USD' && q.proxy===(q.asset==='cirbtc') && q.source,'Price identity');
    check(Number.isSafeInteger(q.timestamp)&&now-q.timestamp>=0&&now-q.timestamp<quoteTTL,'Stale price');
    const raw=parse(q.price,18);
    check(raw>0n,'Invalid price');
    return {...q,raw:String(raw),validity:q.proxy?'proxy':'market'};
  }
  function usd(amounts,prices,now){
    let sum=0n, known=0;
    const missing=[], proxies=[];
    for(const asset of assets){
      if(amounts[asset]==null){missing.push(asset);continue;}
      const n=uint(amounts[asset]);
      if(!n)continue;
      const p=prices[asset];
      if(!p||now<p.timestamp||now-p.timestamp>=quoteTTL){missing.push(asset);continue;}
      if(p.proxy)proxies.push(asset);
      sum+=n*uint(p.raw)*10n**BigInt(8-decimals[asset]);
      known++;
    }
    // Sum full products, then round USD once to cents (nearest, ties up).
    const cents=(sum+5n*10n**23n)/10n**24n;
    const text=(cents/100n)+'.'+String(cents%100n).padStart(2,'0');
    return {value:missing.length&&!known?null:text,missing,proxies,complete:!missing.length};
  }

  function create({config,state,read,prices,session,save,now=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms)),timeout=4500}){
    const key=scope(config);
    const pending={},health={},quotes={},generation={},controllers={},epochs={},tasks=new Map();
    let identity=session(),epoch=0,priceTask,priceAt=-Infinity,priceError=null;
    function invalidate(){
      identity=session();epoch++;
      for(const asset of assets){
        controllers[asset]?.abort();delete pending[asset];
        const r=state().snapshots[asset];
        if(r)r.status=r.atomic!=null?'STALE':'UNKNOWN';
      }
      priceTask=null;priceAt=-Infinity;
    }
    function current(){
      if(identity!==session())invalidate();
      check(state().scope===key,'Wrong Treasury scope');
      return epoch;
    }
    function info(asset){
      current();
      const r=state().snapshots[asset]||{status:'UNKNOWN'};
      const age=now()-r.success;
      if(r.status==='FRESH' && (epochs[asset]!==epoch || !(age>=0 && age<ttl) || now()-r.blockTime>=ttl))
        return {...r,status:'STALE'};
      return {...r};
    }
    function guard(asset,gen,token){
      check(current()===token && generation[asset]===gen,'Obsolete Treasury request');
    }
    async function bounded(action,controller){
      let timer;
      try{
        return await Promise.race([action(controller.signal),new Promise((_,reject)=>{
          timer=setTimeout(()=>{controller.abort();reject(new Error('Treasury timeout'));},timeout);
        })]);
      }finally{clearTimeout(timer);}
    }
    function refresh(asset,force=false){
      const token=current();
      check(assets.includes(asset),'Unknown asset');
      if(pending[asset]&&!force)return pending[asset];
      controllers[asset]?.abort();
      const prev=info(asset),gen=generation[asset]=(generation[asset]||0)+1;
      const base={...prev,scope:key,asset,chainId:config.chainId,environment:config.environment,vault:config.vault,
        token:config.tokens[asset],decimals:decimals[asset],attempt:now(),generation:gen};
      state().snapshots[asset]={...base,status:prev.error?'RECOVERING':'LOADING'};
      const job=(async()=>{
        let error;
        for(let attempt=0;attempt<2;attempt++){
          if(attempt)await delay(180*2**(attempt-1)+Math.floor(Math.random()*100));
          guard(asset,gen,token);
          const controller=controllers[asset]=new AbortController();
          const provider=attempt===0?'proxy':'direct';
          try{
            const r=await bounded(signal=>read(asset,provider,signal),controller);
            guard(asset,gen,token);
            check(r.chainId===config.chainId && r.token===base.token && r.vault===base.vault,'Wrong chain or contract');
            check(Number.isSafeInteger(r.block)&&r.block>0&&Number.isSafeInteger(r.blockTime)&&
              now()-r.blockTime>=-5000 && now()-r.blockTime<ttl && hash.test(r.blockHash),'Unreliable block');
            check(prev.block==null||r.block>prev.block||(r.block===prev.block&&r.blockHash===prev.blockHash),'Block regression');
            const atomic=String(uint(r.atomic)),reported=String(uint(r.reported));
            check(uint(reported)<=uint(atomic),'Conflicting available liquidity');
            if(prev.block===r.block)check(prev.atomic===atomic&&prev.reported===reported,'Inconsistent read at same block');
            const next={...base,status:'FRESH',atomic,reported,block:r.block,blockHash:r.blockHash,blockTime:r.blockTime,
              success:now(),attempt:now(),source:provider,error:null,breakdown:r.breakdown||null};
            epochs[asset]=token;
            health[asset+':'+provider]={ok:true,at:now()};
            state().snapshots[asset]=next;
            state().chainBalances[asset]=format(atomic,decimals[asset]);
            save();
            return next;
          }catch(err){
            guard(asset,gen,token);
            error=err.message;
            health[asset+':'+provider]={ok:false,at:now(),error};
          }
        }
        const failed={...base,attempt:now(),status:prev.atomic!=null?'STALE':'ERROR',error};
        state().snapshots[asset]=failed;
        save();
        return failed;
      })().finally(()=>{if(generation[asset]===gen && epoch===token)delete pending[asset];});
      return pending[asset]=job;
    }
    function updatePrices(force=false){
      const t=current();
      if(priceTask)return priceTask;
      if(!force && now()-priceAt<30000)return Promise.resolve(quotes);
      priceAt=now();
      const controller=new AbortController();
      priceTask=bounded(prices,controller).then(list=>{
        check(t===current(),'Obsolete quote');
        const rejected=[];
        for(const a of assets){
          try{
            const row=list.find(x=>x.asset===a);
            if(row?.conflict){delete quotes[a];throw Error('Conflicting USD prices');}
            const q=quote(row,config,now());
            check(!quotes[a]||q.timestamp>=quotes[a].timestamp,'Older price');
            quotes[a]=q;
          }catch(err){rejected.push(a+' '+err.message);}
        }
        priceError=rejected.join(', ')||null;
        return quotes;
      }).catch(e=>{if(t===epoch)priceError=e.message;return quotes;}).finally(()=>{if(t===epoch)priceTask=null;});
      return priceTask;
    }
    function metrics(a,own){
      const r=info(a),s=state(),d=decimals[a];
      let reconciliation=s.storageError||null,local=0n,waiting=0n;
      const legacy=name=>parse(s[name]?.[a]??'0',d);
      let locked=0n,settlement=0n,repayment=0n;
      try{
        locked=legacy('lockedAmounts');settlement=legacy('pendingSettlementAmounts');repayment=legacy('pendingRepaymentAmounts');
        if(locked+settlement+repayment>0n)reconciliation='Unmatched legacy commitments';
        for (const burn of Object.values(s.burnJournal||{})){
          if(burn.asset===a&&!burn.error&&!s.intents.some(i=>i.txHash===burn.txHash))local+=parse(burn.amount,d);
        }
        for (const [id,h] of Object.entries(s.holds)){
          if(h.asset!==a)continue;
          if(h.state==='reserved'&&id!==own)local+=uint(h.atomic);
          if(h.state==='paid')waiting+=uint(h.atomic);
          if(h.block && (!r.block||r.block<h.block))reconciliation='Awaiting fulfillment block';
        }
        if(r.breakdown){
          locked=uint(r.breakdown.locked);
          settlement=uint(r.breakdown.pending);
          if(r.breakdown.available!==r.reported)reconciliation='Conflicting contract views';
        }
      }catch(e){reconciliation=e.message;}
      const fresh=r.status==='FRESH';
      const result=fresh?available({total:r.atomic,reported:r.reported,local:String(local)}):{};
      if(result.reconcile)reconciliation='Reservation exceeds available';
      const valid=fresh&&!reconciliation;
      const atomic=valid?result.available:null;
      const display=n=>Number(format(n,d));
      return {...r,asset:a,reconciliation,hasChainData:fresh,spendable:valid,availableAtomic:atomic,
        total:r.atomic==null?null:display(r.atomic),available:valid?display(atomic):null,
        pendingAtomic:String((settlement>waiting?settlement:waiting)+repayment),lockedAtomic:String(locked+local),locked:display(locked+local),pendingSettlement:display(settlement>waiting?settlement:waiting),
        pendingRepayment:display(repayment),feesEarned:r.breakdown?display(r.breakdown.fees):null};
    }
    async function requireFresh(a,amount,own){
      const token=current(),needed=uint(amount);
      check(needed>0n,'Invalid amount');
      const r=await refresh(a,true);
      guard(a,r.generation,token);
      const m=metrics(a,own);
      check(m.spendable && now()-m.success<5000,m.reconciliation||m.error||'Fresh liquidity required');
      check(uint(m.availableAtomic)>=needed,'INSUFFICIENT_LIQUIDITY');
      return m;
    }
    function reserve(id,a,raw){
      const s=state(),m=metrics(a);
      check(id && !s.holds[id],'Duplicate reservation');
      check(m.spendable && now()-m.success<5000 && uint(raw)>0n && uint(m.availableAtomic)>=uint(raw),'Insufficient fresh liquidity');
      s.holds[id]={asset:a,atomic:String(raw),state:'reserved'};
      save();
    }
    function transition(id,to,proof){
      const s=state(),h=s.holds[id];
      check(h,'Unknown reservation');
      if(h.state===to||h.state==='settled'||h.state==='released')return false;
      check((h.state==='reserved'&&['released','paid'].includes(to))||(h.state==='paid'&&to==='settled'),'Invalid transition');
      if(to!=='released'){
        check(proof?.status===1 && hash.test(proof.txHash) && Number.isSafeInteger(proof.block)&&proof.block>0,'Missing confirmed receipt');
        const identity=proof.txHash.toLowerCase()+':'+(proof.index??0);
        check(!s.receipts[identity],'Receipt already attributed');
        s.receipts[identity]=id;
        h.block=proof.block;
        h[to]=proof;
        invalidateAsset(h.asset);
      }
      h.state=to;
      save();return true;
    }
    function invalidateAsset(a){
      generation[a]=(generation[a]||0)+1;controllers[a]?.abort();delete pending[a];
      const r=state().snapshots[a];
      if(r)r.status=r.atomic==null?'UNKNOWN':'STALE';
    }
    function once(key,fn){
      if(!tasks.has(key))tasks.set(key,Promise.resolve().then(fn).finally(()=>tasks.delete(key)));
      return tasks.get(key);
    }
    return {refresh,info,metrics,requireFresh,reserve,transition,invalidate,invalidateAsset,once,updatePrices,health,
      quoteStatus:()=>({error:priceError,quotes}),value:amounts=>usd(amounts,quotes,now())};
  }
  // CCTP V2 amounts are uint256. Domain and token identity are read from
  // the configured source chain, never from a requested RPC URL.
  const burnABI=[
    'function depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)',
    'function depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)'
  ];
  const same=(x,y)=>typeof x==='string' && typeof y==='string' && x.toLowerCase()===y.toLowerCase();
  function burnId(eth,chain,tx){
    check(hash.test(tx),'Invalid source transaction');
    return eth.solidityPackedKeccak256(['uint256','bytes32'],[chain,tx]);
  }
  function recipientHook(eth,recipient){
    return eth.solidityPacked(['bytes4','address'],[eth.id('Elligentt.Turbo.recipient.v1').slice(0,10),recipient]);
  }
  function verifyBurn(eth,{tx,receipt,source,domain,token,messenger,transmitter,vault,amount,recipient,intent,txHash,sender}){
    check(receipt?.status===1&&tx&&receipt.blockHash&&same(receipt.blockHash,tx.blockHash)&&same(receipt.hash,txHash)&&same(tx.hash,txHash)&&Number(tx.chainId)===source &&
      same(tx.to,messenger)&&same(receipt.to,messenger)&&same(tx.from,receipt.from),'Unconfirmed burn');
    check(same(intent,burnId(eth,source,txHash)),'Wrong burn identity');
    const args=new eth.Interface(burnABI).parseTransaction({data:tx.data})?.args;
    check(args && args[0]===uint(amount)&&args[1]===26n&&same(args[2],eth.zeroPadValue(vault,32))&&
      same(args[3],token)&&args[4]===eth.ZeroHash && args[5]===500000n && args[6]===2000n,'Wrong burn parameters');
    check(args.length===8&&same(args[7],recipientHook(eth,recipient)),'Wrong payout recipient');
    const events=receipt.logs.filter(l=>same(l.address,transmitter)&&l.topics[0]===eth.id('MessageSent(bytes)')&&!l.removed);
    check(events.length===1,'Missing CCTP message');
    const [payload]=eth.AbiCoder.defaultAbiCoder().decode(['bytes'],events[0].data);
    message(eth,payload,{domain,token,vault,amount});
    check(!sender||same(sender,tx.from),'Wrong burn sender');
    envelope(eth,payload,{messenger,recipient,sender:tx.from},false);
    return payload;
  }
  function message(eth,payload,{domain,token,vault,amount}){
    check(eth.isHexString(payload) && eth.dataLength(payload)>=376,'Invalid CCTP message');
    const part=(start,end)=>eth.dataSlice(payload,start,end);
    const n=(start,end)=>BigInt(part(start,end));
    check(n(0,4)===1n && n(4,8)===BigInt(domain) && n(8,12)===26n && n(148,152)===1n &&
      same(part(152,184),eth.zeroPadValue(token,32)) && same(part(184,216),eth.zeroPadValue(vault,32)) &&
      n(216,248)===uint(amount),'CCTP identity mismatch');
    const fee=n(312,344);
    check(fee<=n(280,312)&&fee<uint(amount),'Invalid CCTP fee');
    return {nonce:part(12,44),net:uint(amount)-fee};
  }
  function transfer(eth,receipt,{token,to,from,amount}){
    check(receipt?.status===1 && hash.test(receipt.hash) && Number.isSafeInteger(receipt.blockNumber),'Unconfirmed receipt');
    const matches=receipt.logs.filter(l=>!l.removed&&same(l.address,token)&&l.topics[0]===eth.id('Transfer(address,address,uint256)')&&
      same(l.topics[1],eth.zeroPadValue(from,32)) && same(l.topics[2],eth.zeroPadValue(to,32)) &&
      /^0x[0-9a-f]{64}$/i.test(l.data)&&BigInt(l.data)===uint(amount));
    check(matches.length===1 && Number.isSafeInteger(matches[0].index),'Unmatched transfer');
    return {status:1,txHash:receipt.hash,block:receipt.blockNumber,index:matches[0].index,atomic:String(amount)};
  }
  function payout(eth,receipt,tx,{token,vault,recipient,gross,charge,intent}){
    check(tx&&Number(tx.chainId)===5042&&same(tx.to,vault)&&same(tx.hash,receipt?.hash),'Wrong fulfillment transaction');
    const abi=new eth.Interface(['function fulfillAndPayWithFee(address,uint256,uint256,bytes32,address)']);
    const args=abi.decodeFunctionData('fulfillAndPayWithFee',tx.data);
    check(same(args[0],token)&&args[1]===uint(gross)&&args[2]===uint(charge)&&same(args[3],intent)&&same(args[4],recipient),'Wrong fulfillment');
    return transfer(eth,receipt,{token,from:vault,to:recipient,amount:uint(gross)-uint(charge)});
  }
  function mint(eth,receipt,tx,expected){
    const {payload,transmitter,vault,arcToken}=expected;
    const {net,nonce}=message(eth,payload,expected);
    check(nonce!==eth.ZeroHash && Number(tx?.chainId)===5042 && same(tx.hash,receipt?.hash),'Wrong mint transaction');
    let data=tx.data;
    if(same(tx.to,expected.memoContract)){
      const [target,inner]=new eth.Interface(['function memo(address,bytes,bytes32,bytes)']).decodeFunctionData('memo',data);
      check(same(target,transmitter),'Wrong memo target');
      data=inner;
    }else check(same(tx.to,transmitter),'Wrong mint target');
    const [actual]=new eth.Interface(['function receiveMessage(bytes,bytes)']).decodeFunctionData('receiveMessage',data);
    check(same(actual,payload),'Unrelated mint message');
    return transfer(eth,receipt,{token:arcToken,to:vault,from:eth.ZeroAddress,amount:net});
  }
  // A read at one height cannot prove a transaction on a different fork.
  async function canonical(provider,receipt,chain=5042){
    check(receipt && hash.test(receipt.blockHash) && Number.isSafeInteger(receipt.blockNumber) &&
      [0,1].includes(receipt.status),'Awaiting canonical receipt');
    const [network,block]=await Promise.all([provider.getNetwork(),provider.getBlock(receipt.blockNumber)]);
    check(Number(network.chainId)===chain && block?.number===receipt.blockNumber &&
      same(block.hash,receipt.blockHash),'Receipt chain or block changed');
    return {txHash:receipt.hash,status:receipt.status,block:receipt.blockNumber,blockHash:block.hash};
  }
  async function requireVault(provider,vault){
    const [net,code]=await Promise.all([provider.getNetwork(),provider.getCode(vault)]);
    check(Number(net.chainId)===5042 && /^0x([0-9a-f]{2})+$/i.test(code) && !/^0x0+$/i.test(code),
      'Vault runtime unavailable on Arc');
    return code;
  }
  function envelope(eth,payload,{messenger,sender,recipient},attested){
    const part=(i,j)=>eth.dataSlice(payload,i,j);
    const pad=a=>eth.zeroPadValue(a,32);
    check(same(part(44,76),pad(messenger))&&same(part(76,108),pad(messenger))&&
      part(108,140)===eth.ZeroHash && BigInt(part(140,144))===2000n &&
      (!sender||same(part(248,280),pad(sender))) &&
      (!recipient||same(eth.dataSlice(payload,376),recipientHook(eth,recipient))),'Wrong CCTP envelope');
    if(attested)check(BigInt(part(144,148))>=2000n && part(12,44)!==eth.ZeroHash,'Unfinalized attestation');
    else check(BigInt(part(280,312))===500000n,'CCTP maximum fee mismatch');
  }
  function bindMessage(eth,original,attested,expected){
    const decoded=message(eth,attested,expected);
    envelope(eth,attested,expected,true);
    // Iris assigns nonce, executed finality, fee and expiration. All other
    // bytes including the variable-length hook must match MessageSent.
    for(const [start,end] of [[0,12],[44,144],[148,312],[376,undefined]])
      check(same(eth.dataSlice(original,start,end),eth.dataSlice(attested,start,end)),'Unrelated attestation');
    return decoded;
  }
  function operationVersion(eth,intent,source){
    if(intent.operationVersion!=null && intent.operationVersion!==1)return 'reconcile';
    if(!hash.test(intent.txHash)||!hash.test(intent.intentBytes32))return 'reconcile';
    if(same(intent.intentBytes32,burnId(eth,source,intent.txHash)))return 'bound';
    return intent.operationVersion==null?'legacy':'reconcile';
  }
  function rebalance(state,config,asset,reason,chain,id,now){
    check(state.scope===scope(config)&&assets.includes(asset)&&['arc','base'].includes(chain),'Invalid rebalancing scope');
    const targetAtomic=String(parse(state.rebalConfig.target,decimals[asset]));
    const old=state.rebalHistory.find(r=>r.asset===asset && !['Completed','Failed'].includes(r.status) &&
      (r.destination===chain||(!r.destination&&r.reason===reason)));
    if(old)return old;
    check(!state.rebalHistory.some(r=>r.id===id),'Duplicate rebalancing id');
    const entry={id,asset,reason,destination:chain,scope:state.scope,token:config.tokens[asset],targetAtomic,
      targetAmount:state.rebalConfig.target,status:'Awaiting confirmation',createdAt:now,completedAt:null};
    state.rebalHistory.unshift(entry);
    return entry;
  }
  function attachDeposit(state,config,id,from,raw){
    const r=state.rebalHistory.find(x=>x.id===id);
    check(r && r.scope===scope(config)&&r.token===config.tokens[r.asset]&&r.destination==='arc'&&
      r.status==='Awaiting confirmation'&&address.test(from)&&uint(raw)>0n,'Invalid deposit request');
    Object.assign(r,{from,atomic:String(raw),status:'Awaiting receipt'});
    return r;
  }
  async function reconcileDeposit(eth,provider,state,config,r,now){
    check(r.scope===scope(config)&&state.scope===r.scope&&r.destination==='arc'&&r.token===config.tokens[r.asset]&&
      hash.test(r.txHash)&&uint(r.atomic)>0n,'Missing deposit evidence');
    if(r.status==='Completed'||r.status==='Failed')return false;
    const [tx,rc]=await Promise.all([provider.getTransaction(r.txHash),provider.getTransactionReceipt(r.txHash)]);
    if(!rc||!tx)return false;
    await canonical(provider,rc,config.chainId);
    check(same(rc.hash,r.txHash)&&same(tx.hash,r.txHash)&&same(tx.blockHash,rc.blockHash)&&
      Number(tx.chainId)===5042&&same(tx.from,r.from)&&same(tx.to,config.vault),'Wrong deposit transaction');
    const fn={usdc:'depositUSDC',eurc:'depositEURC',cirbtc:'depositCirBTC'}[r.asset];
    const data=new eth.Interface(['function '+fn+'(uint256)']).encodeFunctionData(fn,[r.atomic]);
    check(same(tx.data,data),'Deposit quantity or asset mismatch');
    if(!rc.status){r.status='Failed';r.error='Transaction reverted';return false;}
    const proof=transfer(eth,rc,{token:r.token,from:r.from,to:config.vault,amount:r.atomic});
    const deposited=rc.logs.filter(l=>!l.removed&&same(l.address,config.vault)&&
      l.topics[0]===eth.id('Deposited(address,address,uint256)')&&same(l.topics[1],eth.zeroPadValue(r.token,32))&&
      same(l.topics[2],eth.zeroPadValue(r.from,32))&&same(l.data,eth.toBeHex(r.atomic,32)));
    check(deposited.length===1,'Missing Vault deposit event');
    const key=rc.hash.toLowerCase()+':'+proof.index;
    if(r.status==='Completed')return false;
    check(!state.receipts[key],'Deposit already attributed');
    state.receipts[key]=r.id;
    Object.assign(r,{proof:{...proof,blockHash:rc.blockHash},status:'Completed',completedAt:now(),error:null});
    return true;
  }
  // This is the existing destination, not evidence of a deployment. An audited
  // runtime must be pinned separately before a matching ABI can be trusted.
  const profile=Object.freeze({
    version:1,environment:'mainnet',chainId:5042,
    vault:'0xbfC9E8F79bd30b912081ae88F9ad0A515F08c2F1',
    owner:'0xA43ABD9Dc38840376d3C469bFBf5951912936c9f',
    tokens:Object.freeze({usdc:'0x3600000000000000000000000000000000000000',
      eurc:'0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',cirbtc:'0x171A4217b86A807A64eB94757Db6849fb4bDbAA0'}),
    decimals,runtimeHash:null
  });
  function validateDestination(vault){
    check(address.test(vault)&&same(vault,profile.vault),'Treasury fee destination mismatch');
  }
  function validateRegistry(config){
    validateDestination(config.vault);
    check(config.environment===profile.environment&&config.chainId===profile.chainId&&
      assets.every(a=>same(config.tokens[a],profile.tokens[a])&&config.decimals[a]===decimals[a])&&
      config.decimals.native===18,'Treasury registry mismatch');
  }
  const deploymentLabels=Object.freeze({
    NOT_CONFIGURED:'Not configured',CHECKING:'Checking…',WRONG_NETWORK:'Wrong network',
    NO_CONTRACT_CODE:'No contract',CONTRACT_DETECTED:'Code unverified',VERIFIED:'Verified ✓',
    INCOMPATIBLE:'Incompatible',RPC_UNAVAILABLE:'Check unavailable',VERIFICATION_STALE:'Check expired'
  });
  function watchDeployment({read,session,now=Date.now,notify=()=>{},timeout=7000,reference=profile}){
    let active,entry,generation=0,key;
    function invalidate(){
      ++generation;
      active?.controller.abort();
      active=null;entry=null;key=undefined;
    }
    function state(){
      if(key!==undefined&&key!==session())invalidate();
      if(!entry)return {status:'VERIFICATION_STALE'};
      const age=now()-entry.at;
      if(age<0||age>=30000)return {status:'VERIFICATION_STALE'};
      return entry;
    }
    function refresh(force=false){
      const current=state();
      if(active)return active.task;
      if(!force&&current.status!=='VERIFICATION_STALE'&&
          (current.status!=='RPC_UNAVAILABLE'||now()-current.at<5000))return Promise.resolve(current);
      key=session();
      const id=++generation,controller=new AbortController(),start=now();
      entry={status:'CHECKING',at:start};
      const task=(async()=>{
        let timer,result;
        try{
          const row=await Promise.race([Promise.resolve().then(()=>read(controller.signal)),
            new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Timeout'));},timeout);})]);
          check(row && Object.hasOwn(deploymentLabels,row.status)&&row.status!=='CHECKING'&&
            row.version===profile.version&&row.chainId===profile.chainId&&same(row.vault,profile.vault),'Invalid verification');
          check(Number.isSafeInteger(row.checkedAt)&&row.checkedAt<=now()+5000,'Invalid clock');
          if(row.status==='VERIFIED'){
            check(hash.test(row.codeHash)&&row.codeHash===reference.runtimeHash&&hash.test(row.blockHash)&&
              Number.isSafeInteger(row.block)&&row.block>0&&typeof row.coordinationRequired==='boolean'&&
              typeof row.paused==='boolean'&&typeof row.coordinationAvailable==='boolean','Untrusted deployment');
          }
          const at=Math.min(start,row.checkedAt);
          result=now()-at>=30000?{status:'VERIFICATION_STALE',at:now()}:{...row,at};
        }catch{result={status:'RPC_UNAVAILABLE',at:now()};}
        finally{clearTimeout(timer);}
        if(id!==generation||session()!==key)return {status:'VERIFICATION_STALE'};
        active=null;entry=result;notify(result);
        return result;
      })();
      active={task,controller};
      notify(entry);
      return task;
    }
    return {state,refresh,invalidate};
  }
  async function requireDeployment(watch,path){
    const row=await watch.refresh(true);
    check(row.status==='VERIFIED'&&watch.state()===row&&Date.now()-row.at<5000,
      'Treasury Vault: '+(row.status==='VERIFIED'?'Check expired':deploymentLabels[row.status])+'. Verify the Vault before retrying.');
    check(row.paused===false,'Treasury is paused');
    if(path==='direct')check(!row.coordinationRequired,'Treasury coordination required. Use the relayer.');
    if(path!=='deposit'&&path!=='withdraw')check(row.coordinationAvailable,'Treasury coordinator unavailable. Retry later.');
  }


  root.TreasuryIntegrity={profile,validateDestination,validateRegistry,watchDeployment,deploymentLabels,requireDeployment,canonical,requireVault,envelope,bindMessage,operationVersion,rebalance,attachDeposit,reconcileDeposit,burnABI,burnId,recipientHook,verifyBurn,message,transfer,payout,mint,assets,decimals,ids,uint,parse,format,fee,split,available,scope,migrate,storage,addEvent,totals,quote,usd,create,check};
})(globalThis);
