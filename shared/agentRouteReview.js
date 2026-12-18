/* Reviewed, single-use chat operations. Quotes and signing material are deliberately
 * memory-only. Only a scoped journal, reviewed public terms and evidence survive reload. */
(function (w) {
  'use strict';
  const verified=new WeakSet(),claims=new WeakMap();
  const across=o=>o.op==='bridge'||o.op==='crosschain';
  const F=w.AgentFinance, tickets=new WeakMap(), busy=new Set();
  const lower=v=>String(v??'').toLowerCase(), same=(x,y)=>!!x&&!!y&&lower(x)===lower(y);
  const addr=x=>/^0x[0-9a-f]{40}$/i.test(x)&&!/^0x0+$/i.test(x)&&w.ethers.isAddress(x);
  const hash=x=>/^0x[0-9a-f]{64}$/i.test(x)&&!/^0x0+$/i.test(x);
  const net=id=>w.getChainById?.(id) || w.CHAIN_REGISTRY?.[id];
  const id=value=>w.ethers.id(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
  const chain=async p=>Number(await p.send('eth_chainId',[]));
  const must=(ok,key)=>{if(!ok)throw Error(key);};
  const abi=['function allowance(address,address) view returns (uint256)','function balanceOf(address) view returns (uint256)',
    'function decimals() view returns (uint8)','function approve(address,uint256) returns (bool)'];
  const bsign='sendTokenBatch(address,address[],uint256[])';
  const approval='approve(address,uint256)';
  const LIMIT=120000; // Local review never outlives the signer proof window or a shorter upstream TTL.
  const terminal=s=>['Completed','Cancelled','Failed'].includes(s);
  const owner=o=>o.wallet==='circle'?w.CircleAgent?.peekAddress():o.wallet==='personal'?w.__App?.walletAddress:null;
  const online=o=>o.scope===F.scope()&&o.source===F.chain()&&addr(o.owner)&&same(o.owner,owner(o));
  const now=()=>Date.now();
  function change(o,state,reason=''){
    if(terminal(o.state)&&o.state!==state)throw Error('closed');
    o.state=state;o.reason=reason;
    const last=(o.events||=[]).at(-1);
    if(last?.state!==state||last.rev!==o.rev)o.events.push({state,rev:o.rev,at:now()});
  }
  function terms(o){
    return id([o.id,o.rev,o.scope,o.wallet,o.owner,o.source,o.destination,o.op,o.token,o.output,
      o.amount,o.to,o.rows,o.slippage,o.simulation,o.choice,o.percent,o.split,o.balance,o.plan,o.feeAddress,o.review,...(o.exact||o.requestedOutput?[o.exact,o.requestedOutput]:[])]);
  }
  const dataKey=(o,phase)=>'aut-route:'+id([o.scope,o.id,phase]);
  function write(o,phase,row){
    const k=dataKey(o,phase),s=JSON.stringify(row);
    w.localStorage.setItem(k,s);
    must(w.localStorage.getItem(k)===s,'storage');
  }
  function read(o,phase){
    const data=w.localStorage.getItem(dataKey(o,phase));
    if(data===null)return null;
    const r=JSON.parse(data);
    must(r?.phase===phase&&r.key===opKey(o,phase)&&r.operation===o.id,'storage');
    return phase==='claim'&&r.state==='Rejected'?null:r;
  }
  const opKey=(o,phase)=>'route-'+id([o.id,o.scope,phase]).slice(2);
  function revoke(o){tickets.delete(o);}
  function valid(o){
    const ticket=tickets.get(o);
    return !!ticket && !o.simulation && !o.submitted && online(o) &&
      ticket.session===w.AuthManager?.getSessionToken?.() && ticket.seal===terms(o) &&
      o.state==='Ready for review'&&o.review.expires>now();
  }
  function metadata(o){
    const src=net(o.source),dst=net(o.destination||o.source);
    must(src?.chainId===o.source&&dst?.chainId===(o.destination||o.source)&&src.testnet===dst.testnet,'network');
    must(!across(o)||o.source!==o.destination,'network');
    const a=src.tokens[o.token],b=dst.tokens[o.output||o.token];
    must(addr(a?.address)&&addr(b?.address)&&a.decimals===F.units[o.token]&&b.decimals===F.units[o.output||o.token],'asset');
    if(o.op==='swap')must(o.token!==o.output,'asset');
    if(o.wallet==='circle')must(o.source===5042,'circleNetwork');
    else must(o.wallet==='personal','wallet');
    return {a,b,src,dst};
  }
  async function provider(n,cctp=false){
    const probe=async get=>{
      const p=await get();
      return {p,observed:p&&await chain(p)};
    };
    const rpc=cctp&&net(n)?.testnet===false&&w.ElligenteCCTP?.CCTP_CONFIG?.[n]?.rpc;
    const normal=()=>w.getChainProvider(n);
    const registered=rpc&&w.getCachedProvider?()=>w.getCachedProvider(rpc):null;
    // Pages can answer eth_chainId locally even when its upstream rejects
    // eth_getCode. Use the configured Base CCTP reader for the entire review,
    // including EOA ownership and receipt verification. Never retry a mismatch.
    const direct=registered&&n===8453&&net(n).rpc==='/api/rpc/base';
    const fallback=direct?normal:registered;
    let p,observed,timer;
    try{
      const request=probe(direct?registered:normal);
      ({p,observed}=await (cctp?Promise.race([request,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('timeout')),1800);
      })]):request));
    }catch(err){
      // Some public proxies return transport errors even on eth_chainId.
      // Never retry a chain mismatch or fall back to an unrelated network.
      if(!fallback)throw err;
      clearTimeout(timer);
      ({p,observed}=await Promise.race([probe(fallback),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('timeout')),2200);
      })]));
    }finally{clearTimeout(timer);}
    must(p&&observed===n,'rpc');
    return p;
  }
  async function ownDestination(to,destination){
    if(!addr(to)||!net(destination)?.isEvm)return false;
    if(same(to,w.CircleAgent?.peekAddress())){
      if(destination!==5042)return false;
      const s=await w.CircleAgent.getStatus(true);
      return !!(s?.ready&&s.isPerUser&&s.chainId===destination&&same(s.walletAddress,to));
    }
    const wallet=w.__App;
    if(!same(wallet?.walletAddress,to)||!same(await wallet.signer?.getAddress(),to))return false;
    const [src,dst]=await Promise.all([provider(F.chain(),true),provider(destination,true)]);
    const codes=await Promise.all([src.getCode(to),dst.getCode(to)]);
    return codes.every(code=>code==='0x')&&same(wallet.walletAddress,to);
  }
  async function recipient(o){
    if(!across(o))return;
    const to=o.to||o.owner;
    must(addr(to),'target');
    if(o.contact){
      w.RecipientRegistry?.refresh?.();
      const saved=w.AutonomaConversation.recipient(o.contact,w.RecipientRegistry.list());
      must(same(saved.address,to)&&(!saved.chain||Number(saved.chain)===o.destination),'contact');
    }
    if(o.op==='crosschain'){
      must(!same(to,w.CircleAgent?.peekAddress())&&!same(to,w.__App?.walletAddress),'ownership');
    }else if(net(o.destination)?.isEvm){
      must(await ownDestination(to,o.destination),'ownership');
    }else must(o.wallet==='personal'&&same(o.owner,to),'ownership');
  }
  async function identity(o){
    must(online(o),'identity');
    if(o.wallet==='circle'){
      const s=await w.CircleAgent.getStatus(true);
      must(s?.ready&&s.isPerUser&&s.chainId===5042&&same(o.owner,s.walletAddress)&&online(o),'session');
      must(!w.AIWallet.isEmergencyStopped(),'stopped');
    } else {
      const wallet=w.__App;
      must(wallet.signer&&same(await wallet.signer.getAddress(),o.owner)&&
        await chain(wallet.provider)===o.source&&online(o),'identity');
    }
  }
  async function funding(o,p,a){
    const token=new w.ethers.Contract(a.address,abi,p);
    const [decimals,raw,native,safe]=await Promise.all([token.decimals(),token.balanceOf(o.owner),p.getBalance(o.owner),
      o.wallet==='circle'?w.AIWallet.readOperational(o.token,true):null]);
    must(Number(decimals)===a.decimals&&typeof raw==='bigint'&&typeof native==='bigint','rpc');
    const funds=o.wallet==='circle'?safe?.available:raw;
    must(typeof funds==='bigint'&&funds>=0n,'rpc');
    const available=funds<raw?funds:raw;
    return {token,raw,native,available,reserve:safe?.reserve||0n,allocated:safe?.allocated||0n};
  }
  async function compareWallets(o,current,simulate=false){
    const results=[];
    for(const wallet of ['circle','personal']){
      const candidate={...o,wallet,owner:owner({wallet})};
      if(!addr(candidate.owner)){results.push({wallet,status:'Not connected'});continue;}
      try{
        const {a}=metadata(candidate);
        await identity(candidate);
        if(simulate&&!o.submitted&&!o.missing?.match(/^(asset|token|amount|target|destination|participants)$/)&&
           !(wallet==='circle'&&across(o)&&!o.to)){
          const simulation={...JSON.parse(JSON.stringify(candidate)),simulation:true,events:[]};
          await prepare(simulation,current);
          const review=simulation.review;
          results.push({wallet,available:simulation.balance,status:'Check quote and gas',
            estimate:(review.estimate?review.estimate+' '+(o.output||o.token):review.required+' '+o.token)+
              ' · '+review.phase+' · '+review.gas+' '+review.native});
          continue;
        }
        const p=await provider(o.source),f=await funding(candidate,p,a);
        must(current()&&online(candidate),'identity');
        const available=F.format(f.available,a.decimals);
        const need=o.amount&&!o.percent&&!o.exact&&!o.split?.percent?debit(o,F.atomic(o.amount,a.decimals)).required:null;
        results.push({wallet,available,gas:F.format(f.native,18),status:f.native===0n?'No gas':
          need==null?'Check quote and gas':f.available<need?'Insufficient funds':'Covers input · check gas and permission'});
      }catch(e){results.push({wallet,status:e.message==='circleNetwork'?'Select Arc for Circle':'Unavailable'});}
    }
    return results;
  }
  function debit(o,total){
    if(o.op!=='batch')return {fee:0n,required:total};
    const bps=w.ElligenteFees?.MULTISEND_FEE_BPS;
    must(Number.isSafeInteger(bps)&&bps>=0&&bps<=10000,'fee');
    const fee=total*BigInt(bps)/10000n;
    return {fee,required:total+fee};
  }
  async function batch(o,a,raw){
    must(o.source===5042&&o.rows.length>0,'network');
    if(o.rows.some(r=>r.name)){
      w.RecipientRegistry?.refresh?.();
      const contacts=w.RecipientRegistry?.list?.()||[];
      for(const row of o.rows.filter(r=>r.name)){
        const known=w.AutonomaConversation.recipient(row.name,contacts);
        must(!known.ambiguous&&same(known.address,row.addr)&&(!known.chain||
          [String(o.source),net(o.source).id,w.AutonomaConversation.chainName(o.source)].includes(String(known.chain))),'rows');
      }
    }
    const rows=o.rows.map(r=>F.normalize(r));
    const {required,fee}=debit(o,raw);
    must(rows.every(r=>r.token===o.token)&&F.atomic(F.totals(rows)[o.token],a.decimals)===raw,'rows');
    const amounts=rows.map(r=>String(F.atomic(r.amount,a.decimals))),recipients=rows.map(r=>r.addr);
    const target=typeof EXECUTOR_V4_ADDRESS==='undefined'?w.EXECUTOR_V4_ADDRESS:EXECUTOR_V4_ADDRESS;
    must(addr(target),'contract');
    if(fee){
      const dest=typeof TREASURY_VAULT_ADDRESS==='undefined'?w.TREASURY_VAULT_ADDRESS:TREASURY_VAULT_ADDRESS;
      try{
        w.TreasuryIntegrity.validateDestination(dest);
        // V4 calls transferFrom on the token. The configured fee address
        // receives an ERC-20 transfer, never a Vault method invocation.
        // Keep the pinned destination, exact fee and full permission line.
        must(addr(dest)&&o.source===5042&&!same(dest,target),'receiver');
      }catch{throw Error('receiver');}
      must(addr(dest),'receiver');
      recipients.push(dest);amounts.push(String(fee));
    }
    if(fee)o.feeAddress=recipients.at(-1);else delete o.feeAddress;
    must(recipients.length<=256,'rows'); // MultiSendExecutorV4.MAX_BATCH, including the fee line
    const args=[a.address,recipients,amounts];
    return {label:'MultiSendExecutor V4',type:'batch',target,spender:target,required,fee,
      expires:now()+LIMIT,data:new w.ethers.Interface(['function '+bsign]).encodeFunctionData(bsign,args),
      request:{type:'contractExecution',contractAddress:target,abiFunctionSignature:bsign,abiParameters:args}};
  }
  function compatible(q,o,raw){
    const dst=o.destination||o.source;
    return q?.ok===true&&q.amountInRaw===raw&&q.tokenIn===o.token&&q.tokenOut===(o.output||o.token)&&
      (q.fromChainId??q.chainId)===o.source&&(q.toChainId??o.source)===dst&&
      typeof q.expectedOutRaw==='bigint'&&q.expectedOutRaw>0n&&typeof q.minOutRaw==='bigint'&&
      q.minOutRaw>0n&&q.minOutRaw<=q.expectedOutRaw&&q.minOutRaw>=w.SwapMath.calcMinOut(q.expectedOutRaw,o.slippage)&&
      (q.expiresAt==null||Number.isFinite(q.expiresAt)&&q.expiresAt>now());
  }
  function lifi(o,q,raw,a,b){
    const step=q.route,action=step?.action,tx=step?.transactionRequest,e=step?.estimate;
    const to=o.to||o.owner, dst=o.destination||o.source;
    must(addr(to)&&compatible(q,o,raw)&&q.source==='lifi'&&step?.id&&(o.op!=='swap'||q.executable!==false)&&
      w.LiFiAdapter.validateRoute(step,{fromChainId:o.source,toChainId:dst,fromToken:a.address,toToken:b.address,
        amountRaw:String(raw),sender:o.owner,recipient:to}).ok,'route');
    must(same(action.fromToken?.address,a.address)&&same(action.toToken?.address,b.address)&&
      Number(action.fromToken.decimals)===a.decimals&&Number(action.toToken.decimals)===b.decimals&&
      same(action.fromAddress,o.owner)&&same(action.toAddress,to)&&same(tx.from,o.owner)&&
      String(action.fromAmount)===String(raw)&&Number(tx.chainId)===o.source&&
      String(e.toAmountMin)===String(q.minOutRaw)&&String(e.toAmount)===String(q.expectedOutRaw)&&
      addr(q.to)&&addr(q.spender)&&same(q.spender,e.approvalAddress)&&same(q.to,tx.to)&&
      q.calldata===tx.data&&/^0x(?:[a-f0-9]{2}){4,}$/i.test(tx.data)&&BigInt(tx.value||0)===0n&&
      BigInt(q.value||0)===0n,'route');
    if(o.wallet==='circle'){
      const v=q.review;
      must(v&&v.expires>now()&&same(v.router,tx.to)&&same(q.spender,v.router)&&v.chain===o.source&&v.to===dst&&
        same(v.from,o.owner)&&same(v.recipient,to)&&same(v.asset,a.address)&&same(v.output,b.address)&&
        v.raw===String(raw)&&v.minimum===String(q.minOutRaw)&&v.digits===a.decimals&&/^[a-f0-9]{64}$/i.test(v.seal),'route');
    }
    const charges=(e.feeCosts||[]).map(f=>{
      if(!/^\d+$/.test(f.amount)||!Number.isInteger(f.token?.decimals)||f.token.decimals<0||f.token.decimals>255)return 'Unavailable';
      return F.format(BigInt(f.amount),f.token.decimals)+' '+f.token.symbol+(f.included?' (included)':'');
    });
    return {type:'lifi',label:'LI.FI · '+(q.tool||step.tool||step.id),qid:step.id,required:raw,
      expires:Math.min(now()+LIMIT,q.expiresAt||Infinity,q.review?.expires||Infinity),
      target:q.to,spender:q.spender,data:q.calldata,tool:step.tool,fees:charges,
      expected:F.format(q.expectedOutRaw,b.decimals),minimum:F.format(q.minOutRaw,b.decimals),
      seconds:e.executionDuration,impact:q.priceImpactBps,request:q.review?{type:'reviewedQuote',quote:{...q.review,data:q.calldata}}:null};
  }
  function estimatedCost(step){
    // Include reported costs once. Missing metadata is not a zero fee.
    const e=step?.estimate;
    if(!Array.isArray(e?.gasCosts)||!e.gasCosts.length||!Array.isArray(e.feeCosts))return null;
    const lines=e.gasCosts.concat(e.feeCosts);
    if(lines.some(l=>typeof l?.amountUSD!=='string'||!/^\d{1,40}(?:\.\d{1,18})?$/.test(l.amountUSD)))return null;
    return F.format(lines.reduce((n,l)=>n+F.atomic(l.amountUSD,18),0n),18);
  }
  function ranked(rows,mode,digits){
    const key=r=>mode==='fastest'?Number.isFinite(r.seconds)&&r.seconds>0?r.seconds:null:
      mode==='cost'?r.cost==null?null:F.atomic(r.cost,18):
      -F.atomic(mode==='return'?r.estimate:r.minimum,digits);
    return rows.filter(r=>key(r)!=null).sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
  }
  function compare(quotes,o,raw,b){
    const rows=quotes.filter(q=>compatible(q,o,raw)).map(q=>{
      const step=q.route||q._rawLifiRoute?.steps?.[0];
      return {provider:q.label||q.tool||step?.tool||q.source,estimate:F.format(q.expectedOutRaw,b.decimals),
        minimum:F.format(q.minOutRaw,b.decimals),seconds:step?.estimate?.executionDuration??q.executionDuration??null,
        gasUSD:q.gasCostUSD??null,feeUSD:q.feeCostUSD??null,cost:estimatedCost(step),
        expires:q.expiresAt,key:q.pick};
    });
    return ranked(rows,'recommended',b.decimals);
  }
  function failure(code){
    return ({RATE_LIMIT:'rate',AUTH:'providerAuth',TIMEOUT:'timeout',NO_ROUTE:'liquidity',
      INVALID_AMOUNT:'amount',INVALID_CHAIN:'network',UPSTREAM_ERROR:'provider',UPSTREAM_UNAVAILABLE:'provider',
      QUOTE_FAILED:'provider',OUTPUT_NOT_GUARANTEED:'minimum',ROUTE_CHANGED:'changed',INVALID_ROUTE:'expired'})[code]||'quote';
  }
  function advanced(q,o,raw,a,b){
    const r=q._rawLifiRoute, step=r?.steps?.[0],act=step?.action;
    const match=s=>s&&same(s.fromAddress,o.owner)&&same(s.toAddress,o.to||o.owner)&&s.fromAmount===String(raw)&&
      s.fromChainId===o.source&&s.toChainId===(o.destination||o.source)&&same(s.fromToken?.address,a.address)&&
      same(s.toToken?.address,b.address)&&s.fromToken.decimals===a.decimals&&s.toToken.decimals===b.decimals;
    return match(r)&&match(act)&&r.steps.length===1&&step.id&&step.tool&&!step.transactionRequest&&
      r.toAmount===String(q.expectedOutRaw)&&r.toAmountMin===String(q.minOutRaw)&&
      step.estimate?.toAmountMin===r.toAmountMin&&step.estimate.toAmount===r.toAmount&&
      addr(step.estimate.approvalAddress)&&
      (o.wallet!=='circle'||r.reviewTicket?.expires>now());
  }
  async function populate(o,q,opts,raw,a,b){
    const r=q._rawLifiRoute,step=r.steps[0];
    const answer=await w.LiFiAdapter.getStepTransaction(step,{...opts,ticket:r.reviewTicket});
    if(!answer?.ok)return {reason:failure(answer?.code)};
    const s=answer.step,tx=s?.transactionRequest,e=s?.estimate;
    must(s?.id===step.id&&s.tool===step.tool&&same(e?.approvalAddress,step.estimate.approvalAddress)&&
      same(tx?.to,e.approvalAddress)&&/^[1-9]\d{0,77}$/.test(e.toAmount)&&/^[1-9]\d{0,77}$/.test(e.toAmountMin)&&
      BigInt(e.toAmountMin)>=q.minOutRaw,'changed');
    const quote={...q,route:s,source:'lifi',tool:s.tool,review:answer.review,executable:true,
      expectedOutRaw:BigInt(e.toAmount),minOutRaw:BigInt(e.toAmountMin),calldata:tx.data,to:tx.to,
      spender:e.approvalAddress,value:tx.value,expiresAt:Math.min(q.expiresAt,answer.expires??Infinity)};
    return {route:lifi(o,quote,raw,a,b)};
  }
  async function aggregator(o,raw,a,b,signal,exactQuote){
    if(o.op==='batch')return {route:await batch(o,a,raw),list:[]};
    const opts={tokenIn:o.token,tokenOut:o.output||o.token,chainId:o.source,fromChainId:o.source,
      toChainId:o.destination||o.source,amountInRaw:raw,fromAddress:o.owner,userAddress:o.owner,
      toAddress:o.to||o.owner,slippageBps:o.slippage,review:true,context:[o.scope,o.wallet,o.simulation===true],signal};
    let quotes=[],otherError;
    if(exactQuote)quotes=[exactQuote];
    else if(o.op==='swap'){
      const result=await w.SwapAggregator.getBestQuote(opts);
      quotes=result?.quotes||[];
      otherError=result?.routeError;
    }else{
      const [q,many]=await Promise.allSettled([w.LiFiAdapter.getQuote(opts),w.LiFiAdapter.getRoutes(opts)]);
      if(q.value)quotes.push(q.value);
      otherError=many.value?.code;
      for(const r of many.value?.routes||[]){
        quotes.push({...r,tokenIn:o.token,tokenOut:opts.tokenOut,source:'route',fromChainId:o.source,toChainId:o.destination,
          amountInRaw:raw,expectedOutRaw:r.toAmountRaw,minOutRaw:r.toAmountMinRaw,_rawLifiRoute:r._rawRoute});
      }
    }
    const single=quotes.find(q=>q.source==='lifi'),choices=new Map(),usable=[];
    const reason=failure(single?.code||otherError);
    if(single?.code==='RATE_LIMIT')o.quoteLimited=true;
    for(const q of quotes){
      if(!compatible(q,o,raw))continue;
      const r=q._rawLifiRoute;
      if(r&&!advanced(q,o,raw,a,b))continue;
      let key;
      if(r){
        // A fresh provider ID may change on refresh. Bind the user's choice to
        // the tool and underlying path; ambiguous matches are never auto-picked.
        const s=r.steps[0];
        key=id(['advanced',s.tool,s.estimate.approvalAddress,(s.includedSteps||[]).map(x=>x.tool)]);
      } else if(q.source==='lifi'){
        try{lifi(o,q,raw,a,b);key=id(['quote',q.route.tool,q.to]);}catch{continue;}
      }
      if(key)choices.set(key,choices.has(key)?null:q);
      usable.push({...q,pick:key});
    }
    const list=compare(usable,o,raw,b);
    for(const item of list)if(!choices.get(item.key))delete item.key;
    const eligible=list.filter(x=>x.key);
    let pick;
    if(o.choice?.key)pick=choices.get(o.choice.key);
    else if(o.choice?.mode){
      const candidate=ranked(eligible,o.choice.mode,b.decimals)[0];
      pick=choices.get(candidate?.key);
    }else pick=choices.get(eligible[0]?.key);
    if(!pick)return {list,reason:o.choice?'selection':single?.ok?'route':reason};
    if(signal?.aborted)throw Error('timeout');
    if(pick.source==='lifi')return {list,route:lifi(o,pick,raw,a,b)};
    const answer=await populate(o,pick,opts,raw,a,b);
    return {list,...answer};
  }

  // Bound each independent quote source. No signing ticket is issued until the
  // selected route has passed the same balance, identity and simulation gates.
  async function boundedQuote(fn,signal){
    const ctrl=new AbortController(),stop=()=>ctrl.abort();
    let timer;
    signal?.addEventListener('abort',stop,{once:true});
    try{
      return await Promise.race([fn(ctrl.signal),new Promise((_,reject)=>{
        timer=setTimeout(()=>{stop();reject(Error('timeout'));},5500);
      })]);
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
  }
  async function routes(o,raw,a,b,signal,exactQuote,p){
    if(!across(o))return aggregator(o,raw,a,b,signal,exactQuote);
    const requested=o.protocol,choice=o.choice;
    const useNative=o.token==='USDC'&&(!o.output||o.output==='USDC')&&w.AgentCctp;
    const li={...o,choice:choice?.key?.startsWith('cctp:')?null:choice};
    const [circle,other]=await Promise.allSettled([
      useNative?boundedQuote(async s=>w.AgentCctp.quote(o,raw,p,await provider(o.destination,true),s),signal):[],
      boundedQuote(s=>aggregator(li,raw,a,b,s),signal)
    ]);
    const available=circle.value||[],alternative=other.value||{list:[],reason:other.reason?.message||'provider'};
    if(li.quoteLimited&&!available.length)o.quoteLimited=true;
    const native=available.map(r=>({key:r.key,provider:r.label,estimate:r.expected,minimum:r.minimum,
      expires:r.expires,fees:r.fees,finality:r.native.finality,delivery:r.native.delivery}));
    const list=[...native,...alternative.list.map(x=>({...x,provider:'LI.FI · '+x.provider}))];
    const why=circle.reason?.message||'cctp';
    o.providers={circle:!useNative?'not eligible':available.length?'quoted':
      ['rate','iris','timeout','contract','cctp'].includes(why)?why:'rpc',lifi:alternative.route?'quoted':alternative.reason||'unavailable'};
    let route;
    if(choice?.key)route=available.find(r=>r.key===choice.key)||alternative.route;
    else if(choice?.mode){
      const best=ranked(list.filter(x=>x.key),choice.mode,b.decimals)[0];
      if(best)route=available.find(r=>r.key===best.key)||alternative.route;
    }else if(requested==='lifi')route=alternative.route;
    else {
      route=available.find(r=>(!o.speed||o.speed===r.native.threshold)&&
        r.native.delivery===(o.delivery||'manual'));
      if(!route&&!requested)route=alternative.route;
    }
    // Never silently select another tool after a requested key disappears.
    if(choice?.key?.startsWith('cctp:')&&route?.key!==choice.key)route=null;
    const reason=choice?'selection':requested==='cctp'?(['iris','rate','timeout'].includes(why)?why:'cctp'):alternative.reason;
    return {list,route,reason:reason||'quote'};
  }
  function permission(o,route){
    const op=o.op==='batch'?'multisend':o.op;
    const recipients=o.rows?.map(r=>({addr:r.addr,amount:r.amount,token:r.token}))||[];
    const amount=F.format(route.required,F.units[o.token]);
    if(route.fee)recipients.push({addr:route.request.abiParameters[1].at(-1),amount:F.format(route.fee,F.units[o.token]),token:o.token});
    return {operation:op,amount,asset:o.token,network:'Arc Mainnet',contract:route.target,
      ...(across(o)?{destinationChainId:o.destination}:{}),
      destination:o.op==='batch'?'':o.to||o.owner,recipients};
  }
  async function policy(o,route,authId){
    const terms=permission(o,route);
    const a=w.AgentAuthorization.preview({...terms,authId});
    must(a?.valid&&a.auth&&(!a.auth.remote||o.op==='batch'),'permission');
    const check=await w.AIWallet.validateIntent({op:terms.operation,amount:terms.amount,token:o.token,
      network:'Arc_Mainnet',to:terms.destination,recipients:terms.recipients,authId:a.auth.id,
      source:'autonoma',freq:'once',manualConfirmation:true,nonce:o.id,deadline:route.expires,
      destinationChainId:terms.destinationChainId,reviewedTarget:route.target},true,true);
    must(check?.valid&&check.permission?.auth?.id===a.auth.id,'policy');
    return {authId:a.auth.id,expiresAt:a.auth.expiresAt,remaining:a.allowance?.remaining,
      used:String(a.auth.usedSpending??'0'),maximum:a.auth.maxSpending||null};
  }
  async function gas(p,o,step){
    if(across(o)&&o.wallet==='personal'&&![5042,137].includes(o.source)){
      p=w.__App.provider;
      must(await chain(p)===o.source,'network');
    }
    const [units,fees]=await Promise.all([p.estimateGas({from:o.owner,to:step.to,data:step.data,value:0n}),p.getFeeData()]);
    const price=fees.maxFeePerGas??fees.gasPrice;
    must(typeof units==='bigint'&&units>0n&&typeof price==='bigint'&&price>0n,'gas');
    const limit=(units*130n+99n)/100n;
    return {limit,price,tip:fees.maxPriorityFeePerGas??0n,cost:limit*price};
  }
  async function inspect(o,route,p,a,f){
    const [allowance,code,spenderCode]=await Promise.all([f.token.allowance(o.owner,route.spender),
      p.getCode(route.target),same(route.target,route.spender)?null:p.getCode(route.spender)]);
    must(typeof allowance==='bigint'&&code&&code!=='0x'&&(spenderCode===null||spenderCode&&spenderCode!=='0x'),'contract');
    const needs=allowance<route.required;
    const args=[route.spender,String(route.required)];
    const step=needs?{phase:'approval',to:a.address,data:new w.ethers.Interface(abi).encodeFunctionData(approval,args),
      request:{type:'contractExecution',contractAddress:a.address,abiFunctionSignature:approval,abiParameters:args}}:
      {phase:'transfer',to:route.target,data:route.data,request:route.request};
    const estimate=await gas(p,o,step);
    must(f.native>=estimate.cost,'gas');
    const capacity=o.source===5042?F.capacity({raw:f.raw,native:f.native,token:o.token,gas:estimate.cost,allocation:f.allocated,reserve:f.reserve}):null;
    const remaining=capacity&&capacity.available<f.available?capacity.available:f.available;
    must(!capacity||capacity.gasCovered,'gas');
    return {step,allowance,estimate,remaining:remaining-route.required,code:id([code,spenderCode])};
  }
  async function prepare(o,current=()=>true,mark=()=>{},gasBudget=null,signal){
    revoke(o);delete o.review;delete o.routes;
    change(o,'Quoting');
    const session=w.AuthManager?.getSessionToken?.(),rev=o.rev;
    const live=()=>!signal?.aborted&&current()&&rev===o.rev&&session===w.AuthManager?.getSessionToken?.()&&online(o);
    const {a,b,src}=metadata(o);
    await Promise.all([identity(o),recipient(o)]);
    const p=await provider(o.source,across(o)), f=await funding(o,p,a);
    must(live(),'identity');
    if(o.split?.percent){
      must(o.op==='batch'&&F.atomic(o.split.total,6)<=100000000n,'amount');
      const budget=f.available*F.atomic(o.split.total,6)/100000000n;
      const net=gasBudget??w.AgentIntelligence.allocate(budget,1,w.AgentIntelligence.policy('MULTISEND'),true).principal;
      w.AgentOrchestration.allocateRows(o,net);
      w.AgentOrchestration.summarize(o);
    }
    if(o.percent){
      // Arc's native balance also pays gas. Re-quote at most once with the
      // observed capacity. A different cost on the second pass cannot overdraw.
      const portion=gasBudget==null?f.available*F.atomic(o.percent,6)/100000000n:gasBudget;
      must(portion>0n&&portion<=f.available,'funds');
      o.amount=F.format(portion,a.decimals);
    }
    let exactQuote;
    if(o.exact){
      must(o.op==='swap'&&!o.percent&&o.requestedOutput&&w.LiFiAdapter?.getExactOutput,'exact');
      const desired=F.atomic(o.requestedOutput,b.decimals);
      exactQuote=await w.LiFiAdapter.getExactOutput({tokenIn:o.token,tokenOut:o.output,fromChainId:o.source,
        toChainId:o.source,fromAddress:o.owner,toAddress:o.owner,slippageBps:o.slippage,
        amountInRaw:desired,review:true,context:[o.scope,o.wallet,o.simulation===true],signal});
      must(live(),'identity');
      must(exactQuote?.ok,failure(exactQuote?.code));
      must(typeof exactQuote.amountInRaw==='bigint'&&exactQuote.amountInRaw>0n&&exactQuote.minOutRaw>=desired,'minimum');
      o.amount=F.format(exactQuote.amountInRaw,a.decimals);
      exactQuote={...exactQuote,executable:true};
    }
    const raw=F.atomic(o.amount,a.decimals);
    must(raw>0n,'amount');
    const {fee,required}=debit(o,raw);
    o.balance=F.format(f.available,a.decimals);
    if(o.op==='batch'){o.fee=F.format(fee,a.decimals);o.debit=F.format(required,a.decimals);}
    const {route,list,reason}=await routes(o,raw,a,b,signal,exactQuote,p);
    must(live(),'identity');
    if(o.providers)for(const [key,state] of Object.entries(o.providers))mark(key,state);
    o.routes=list;mark(o.op,route?'provider response':'unavailable');
    must(route,reason);
    o.review={...(route.native?{cctp:route.native}:{}),provider:route.label,quoteId:route.qid,minimum:route.minimum,estimate:route.expected,tool:route.tool,
      expires:route.expires,fees:route.fees,seconds:route.seconds,impact:route.impact,contract:route.target,
      spender:route.spender,calldataHash:w.ethers.keccak256(route.data),required:F.format(required,a.decimals),
      native:src.nativeCurrency.symbol};
    must(f.available>=required,'funds');
    const inspected=await inspect(o,route,p,a,f);
    must(live()&&route.expires>now(),'expired');
    const {step,estimate,remaining,allowance}=inspected;
    if(remaining<0n&&o.percent==='100'&&o.token==='USDC'&&o.source===5042&&gasBudget==null)
      return prepare(o,current,mark,required+remaining,signal);
    if(remaining<0n&&o.split?.percent&&o.split.total==='100'&&o.token==='USDC'&&gasBudget==null){
      const net=w.AgentIntelligence.allocate(required+remaining,1,w.AgentIntelligence.policy('MULTISEND'),true).principal;
      return prepare(o,current,mark,net,signal);
    }
    must(remaining>=0n,'funds');
    Object.assign(o.review,{phase:step.phase,allowance:F.format(allowance,a.decimals),gas:F.format(estimate.cost,18),
      remaining:F.format(remaining,a.decimals),stepHash:w.ethers.keccak256(step.data)});
    mark('allowance','read');mark('gas','estimated');
    if(o.simulation){change(o,'Simulation');return;}
    if(o.wallet==='circle'){
      must(w.SecureSignerProvider?.isCircleMode(),'signer');
      o.review.permission=await policy(o,route);
    }
    must(live()&&route.expires>now(),'expired');
    change(o,'Ready for review');mark(o.op,'prepared');
    tickets.set(o,{seal:terms(o),session,route,inspected});
  }

  // Keep the irreversible boundary separate from quote, preview and status reads.
  // Journal the claim before making an ambiguous provider call. A missing response
  // is reconciled by execution ID, never by submitting a second transaction.
  const restricted=(key,fn)=>w.navigator?.locks?w.navigator.locks.request(key,fn):fn();
  function active(o,row){
    return online(o)&&row.key===opKey(o,row.phase)&&row.digest===terms(o);
  }
  async function commit(o,current,save){
    if(busy.has(o.id)||!valid(o))return false;
    busy.add(o.id);
    const ticket=tickets.get(o),key=opKey(o,ticket.inspected.step.phase);
    const {route,inspected}=ticket, {step}=inspected;
    const live=()=>current()&&online(o)&&ticket.session===w.AuthManager?.getSessionToken?.()&&
      terms(o)===ticket.seal&&o.review.expires>now();
    try{
      return await restricted('agent-route:'+id(o.scope),async()=>{
        must(live()&&valid(o),'expired');
        const prev=read(o,'transfer')||read(o,step.phase);
        if(prev){
          must(active(o,prev),'storage');
          o.submitted=prev;change(o,'Pending verification');await save();return false;
        }
        revoke(o);
        change(o,'Awaiting authorization');
        await save();
        const {a}=metadata(o),p=await provider(o.source,across(o));
        await Promise.all([identity(o),recipient(o)]);
        if(route.native){
          const offers=await boundedQuote(async signal=>w.AgentCctp.quote(o,route.required,p,await provider(o.destination,true),signal));
          must(offers.some(x=>x.key===route.key&&x.data===route.data)&&live(),'changed');
        }
        const f=await funding(o,p,a);
        must(f.available>=route.required,'funds');
        if(o.percent||o.split?.percent)must(f.available===F.atomic(o.balance,a.decimals),'changed');
        if(o.op==='batch'){
          const actual=await batch(o,a,F.atomic(o.amount,a.decimals));
          must(actual.target===route.target&&actual.data===route.data,'changed');
        }
        const fresh=await inspect(o,route,p,a,f);
        must(fresh.remaining>=0n&&live()&&fresh.step.phase===step.phase&&fresh.step.data===step.data&&fresh.step.to===step.to&&
          fresh.code===inspected.code&&fresh.estimate.cost<=inspected.estimate.cost&&
          fresh.estimate.limit<=inspected.estimate.limit&&fresh.estimate.price<=inspected.estimate.price&&
          w.ethers.keccak256(step.data)===o.review.stepHash,'changed');
        const req=permission(o,route),circle=o.wallet==='circle',authId=o.review.permission?.authId;
        let signer,claim,held=false,started=false,row;
        try{
          if(circle){
            must(w.SecureSignerProvider?.isCircleMode()&&!w.AIWallet.isEmergencyStopped(),'signer');
            const validated=await policy(o,route,authId);
            must(validated.authId===authId&&live(),'permission');
            signer=await w.SecureSignerProvider.getSigner(p);
            must(signer?.isRemote===true&&same(signer.address,o.owner),'identity');
            claim=await w.AutonomaExecutionGate.authorizeAutonomaExecution({...req,authId,chainId:o.source,
              destinations:req.recipients.map(r=>r.addr),simulationHash:o.review.stepHash,executionId:key,
              estimatedGas:o.review.gas,slippage:o.slippage/100});
            must(claim?.ok&&claim.claimKey&&!claim.delegated&&claim.auth?.id===authId&&
              same(claim.agentWallet,o.owner)&&live(),'permission');
          }else{
            signer=w.__App.signer;
            must(same(await signer.getAddress(),o.owner)&&await chain(w.__App.provider)===o.source,'identity');
          }
          const {price,limit,tip}=fresh.estimate;
          const tx={chainId:o.source,from:o.owner,to:step.to,data:step.data,value:0n,gasLimit:limit,
            ...(tip>0n?{maxFeePerGas:price,maxPriorityFeePerGas:tip}:{gasPrice:price})};
          if(circle){
            tx.nonce=await w.AgentScheduleExecutor.nextNonce(p,o.owner);
            must(live()&&w.AgentAuthorization.reserve(authId,key,req),'permission');
            held=true;
          }
          const canSend=()=>live()&&(!circle||(!w.AIWallet.isEmergencyStopped()&&w.SecureSignerProvider.isCircleMode()&&
              w.AgentAuthorization.checkHold(authId,key,req.operation)));
          must(canSend(),'permission');
          row={operation:o.id,phase:step.phase,key,digest:ticket.seal,stepHash:o.review.stepHash,
            target:step.to,time:now(),state:'Awaiting signature'};
          write(o,step.phase,row);o.submitted=row;
          change(o,row.state);await save();
          must(canSend()&&await chain(circle?p:w.__App.provider)===o.source&&canSend(),'changed');
          started=true;
          const result=circle?await w.AgentScheduleExecutor.broadcast(signer,p,tx,{
            operation:req.operation,executionId:key,amount:req.amount,destination:req.destination||null,
            circle:step.request,manualReview:true,checkPermission:canSend,
            ...(authId.startsWith('srv-')&&step.phase==='transfer'?{grantId:authId}:{})
          }):(await signer.sendTransaction(tx)).hash;
          if(hash(result)){row.hash=result;row.state='Submitted';}
          else row.state='Pending verification';
          write(o,step.phase,row);
          if(active(o,row)){change(o,row.state);await save();}
          return true;
        }catch(e){
          if(!started||e?.beforeSubmission||(!circle&&(e?.code===4001||e?.code==='ACTION_REJECTED'))){
            if(held&&online(o))w.AgentAuthorization.settle(key,false);
            if(row){row.state='Cancelled';write(o,step.phase,row);}
            if(online(o)){change(o,row?'Cancelled':'Draft',e.code===4001||e.code==='ACTION_REJECTED'?'rejected':'permission');await save();}
            return false;
          }
          row.state='Pending verification';write(o,step.phase,row);
          if(online(o)){change(o,row.state,'pending');await save();}
          return true;
        }
      });
    }catch(e){
      if(online(o)&&!terminal(o.state)){
        revoke(o);change(o,o.submitted?'Pending verification':'Draft',e.message==='storage'?'storage':'changed');await save();
      }
      return false;
    }finally{busy.delete(o.id);}
  }
  const transferTopic=()=>w.ethers.id('Transfer(address,address,uint256)');
  function transfers(rc,token,from,to){
    return (rc.logs||[]).filter(l=>!l.removed&&same(l.address,token)&&l.topics?.[0]===transferTopic()&&
      (!from||same(l.topics[1],w.ethers.zeroPadValue(from,32)))&&
      (!to||same(l.topics[2],w.ethers.zeroPadValue(to,32)))&&/^0x[0-9a-f]{64}$/i.test(l.data)).map(l=>BigInt(l.data));
  }
  const sum=values=>values.reduce((n,v)=>n+v,0n);
  const receipt=(r,h)=>r&&r.status===1&&Number(r.blockNumber)>0&&same(r.hash||r.transactionHash,h);
  function batchEvidence(o,rc,token){
    const expected=o.rows.map(r=>[r.addr,r.amount]);
    if(F.atomic(o.fee,F.units[o.token])>0n)expected.push([o.feeAddress,o.fee]);
    const paid=new Map();
    for(const [to,amount] of expected){
      if(!addr(to))return false;
      if(!paid.has(lower(to)))paid.set(lower(to),transfers(rc,token,o.owner,to));
      const list=paid.get(lower(to)),i=list.indexOf(F.atomic(amount,F.units[o.token]));
      if(i<0)return false;
      list.splice(i,1);
    }
    return sum(transfers(rc,token,o.owner))===F.atomic(o.review.required,F.units[o.token]);
  }
  async function destination(o,row,b){
    const response=await w.LiFiAdapter.getStatus(row.hash,{fromChainId:o.source,toChainId:o.destination,bridge:o.review.tool});
    const s=response?.data;
    if(!response?.ok||!same(s?.sending?.txHash,row.hash)||Number(s.sending.chainId)!==o.source)return null;
    const received=s.receiving;
    if(s.status!=='DONE'||s.substatus!=='COMPLETED'||Number(received?.chainId)!==o.destination||
       !hash(received.txHash)||!same(received.token?.address,b.address)||
       !same(s.toAddress||received.toAddress,o.to||o.owner)||!same(s.fromAddress||s.sending.fromAddress,o.owner))return null;
    const p=await provider(o.destination),rc=await p.getTransactionReceipt(received.txHash);
    if(!receipt(rc,received.txHash))return null;
    const total=sum(transfers(rc,b.address,null,o.to||o.owner));
    if(total<F.atomic(o.review.minimum,b.decimals)||String(total)!==String(received.amount))return null;
    return {hash:received.txHash,amount:F.format(total,b.decimals)};
  }
  async function reviewClaim(o,current){
    const row=read(o,'transfer');
    const session=w.AuthManager?.getSessionToken?.();
    must(row&&active(o,row)&&current()&&o.sourceConfirmed&&verified.has(o)&&o.claimable&&!read(o,'claim'),'pending');
    const quote=await w.AgentCctp.claimTerms(o,row);
    must(active(o,row)&&current()&&session===w.AuthManager?.getSessionToken?.(),'identity');
    claims.set(o,{quote,session});
    return {from:quote.tx.from,cost:quote.cost};
  }
  async function claim(o,current,save){
    const ticket=claims.get(o);
    if(!ticket||busy.has(o.id))return false;
    claims.delete(o);busy.add(o.id);
    try{
      return await restricted('agent-route:'+id(o.scope),async()=>{
        const row=read(o,'transfer'),{quote,session}=ticket;
        const key=opKey(o,'claim'),tx=quote.tx;
        const profile=()=>JSON.parse(F.identity()).slice(0,3).join('|');
        const account=profile(),agent=w.CircleAgent?.peekAddress();
        const unchanged=()=>account===profile()&&agent===w.CircleAgent?.peekAddress()&&
          session===w.AuthManager?.getSessionToken?.()&&terms(o)===row.digest&&now()<quote.expires;
        must(row&&active(o,row)&&current()&&unchanged()&&o.claimable&&!read(o,'claim'),'changed');
        const fresh=await w.AgentCctp.claimTerms(o,row);
        must(unchanged()&&current()&&active(o,row)&&same(fresh.tx.from,tx.from)&&fresh.tx.data===tx.data&&
          fresh.tx.gasLimit<=tx.gasLimit&&fresh.tx.gasPrice<=tx.gasPrice,'changed');
        // Switching networks can detach the source chat. Recheck the same
        // account, session, signer and reviewed bytes after the wallet prompt.
        await w.ensureNetwork(o.destination);
        const wallet=w.__App,signer=wallet.signer;
        const check=async()=>same(await signer.getAddress(),tx.from)&&
          await chain(wallet.provider)===o.destination&&unchanged();
        must(await check()&&!read(o,'claim'),'identity');
        const result=await wallet.provider.call(tx);
        must(BigInt(result)===1n&&await check()&&!read(o,'claim'),'changed');
        const mark={operation:o.id,key,phase:'claim',digest:row.digest,state:'Pending verification',time:now()};
        write(o,'claim',mark);
        try{
          const submitted=await signer.sendTransaction(tx);
          if(hash(submitted?.hash))mark.hash=submitted.hash;
        }catch(e){
          if(e?.code===4001||e?.code==='ACTION_REJECTED')mark.state='Rejected';
          else throw Error('pending');
        }finally{write(o,'claim',mark);}
        return !!mark.hash;
      });
    }finally{
      busy.delete(o.id);
      if(current()&&online(o))await track(o,current,save);
    }
  }
  async function track(o,current,save){
    if(!online(o)||terminal(o.state)||busy.has(o.id))return;
    busy.add(o.id);
    try{
      const row=read(o,'transfer')||read(o,'approval');
      if(!row || (row.phase==='approval'&&o.approved===row.hash&&row.hash))return;
      const live=()=>current()&&active(o,row);
      must(live(),'identity');
      o.submitted=row;
      if(row.state==='Cancelled'){change(o,'Cancelled','rejected');return;}
      const p=await provider(o.source,across(o));
      if(o.wallet==='circle'&&(!hash(row.hash)||o.review.permission?.authId?.startsWith('srv-'))){
        const s=await w.SecureSignerProvider.getOperationStatus(row.key);
        if(s?.ok&&hash(s.txHash)){
          must(!row.hash||same(s.txHash,row.hash),'evidence');row.hash=s.txHash;
        }
        if(row.phase==='transfer'&&o.review.permission?.authId?.startsWith('srv-'))must(s?.ok&&['confirmed','failed'].includes(s.status),'pending');
      }
      must(live(),'identity');
      if(!hash(row.hash)){change(o,'Pending verification','pending');return;}
      const [rc,tx]=await Promise.all([p.getTransactionReceipt(row.hash),p.getTransaction(row.hash)]);
      must(live(),'identity');
      if(!rc||!tx){change(o,'Confirming');return;}
      must(same(tx.hash,row.hash)&&same(tx.from,o.owner)&&same(tx.to,row.target)&&Number(tx.chainId)===o.source&&
        tx.value===0n&&same(w.ethers.keccak256(tx.data),row.stepHash)&&
        same(rc.hash||rc.transactionHash,row.hash)&&Number(rc.blockNumber)>0,'evidence');
      const {a,b}=metadata(o);
      const settle=confirmed=>{
        if(o.wallet==='circle')w.AgentAuthorization.settle(row.key,confirmed);
      };
      if(rc.status===0){settle(false);change(o,'Failed','reverted');return;}
      must(receipt(rc,row.hash),'evidence');
      if(row.phase==='approval'){
        const token=new w.ethers.Contract(a.address,abi,p);
        const n=await token.allowance(o.owner,o.review.spender);
        must(live()&&n>=F.atomic(o.review.required,a.decimals),'evidence');
        settle(false);o.approved=row.hash;delete o.submitted;
        change(o,'Approval confirmed','refresh');return;
      }
      if(o.op==='batch')must(batchEvidence(o,rc,a.address),'evidence');
      else{
        must(sum(transfers(rc,a.address,o.owner))===F.atomic(o.amount,a.decimals),'evidence');
        if(o.review.cctp){
          w.AgentCctp.source(o,rc);
          const block=await p.getBlock(rc.blockNumber);
          must(hash(rc.blockHash)&&same(block?.hash,rc.blockHash)&&live(),'evidence');
        }
        if(o.op==='swap'){
          const got=sum(transfers(rc,b.address,null,o.owner));
          must(got>=F.atomic(o.review.minimum,b.decimals),'evidence');
          o.received=F.format(got,b.decimals);
        }
      }
      const newlyConfirmed=!o.sourceConfirmed;
      verified.add(o);o.sourceConfirmed=true;
      if(rc.gasUsed!=null&&rc.gasPrice!=null)o.actualGas=F.format(BigInt(rc.gasUsed)*BigInt(rc.gasPrice),18);
      if(o.wallet==='circle'&&newlyConfirmed){
        try{w.AIWallet.recordReviewedOperation(o);settle(true);}
        catch(e){o.sourceConfirmed=false;throw e;}
      }
      if(across(o)){
        change(o,'Cross-chain processing');
        const claimRow=o.review.cctp?read(o,'claim'):null;
        const received=o.review.cctp?await w.AgentCctp.receive(o,row,claimRow?.state==='Rejected'?null:claimRow,live):await destination(o,row,b);
        if(!live()||!received)return;
        o.destinationHash=received.hash;o.received=received.amount;
      }
      change(o,'Completed');o.completedAt=now();
      if(o.rows)for(const r of o.rows)r.state='Confirmed';
      // A refresh failure must never reverse finality or retry a payment.
      try {
        if(o.wallet==='circle') {
          const state=await w.AIWallet.readOperational(o.token,true);
          if(live())o.updatedBalance=typeof state?.available==='bigint'?F.format(state.available,a.decimals):null;
        } else if(live()&&typeof w.refreshBalance==='function')await w.refreshBalance();
      }catch{if(live())o.updatedBalance=null;}
    }catch(e){
      if(current()&&o.submitted&&!terminal(o.state))change(o,'Pending verification',e.message==='evidence'?'evidence':'pending');
    }finally{
      busy.delete(o.id);
      if(current()&&online(o)){
        if(o.submitted){o.submitted.state=o.state;write(o,o.submitted.phase,o.submitted);}
        await save();
      }
    }
  }
  w.AgentRouteReview=Object.freeze({verified:o=>verified.has(o),prepare,valid,commit,track,revoke,change,terminal,metadata,online,
    compatible,compare,ranked,compareWallets,batchEvidence,destination,debit,net,ownDestination,provider,reviewClaim,claim});
})(window);
