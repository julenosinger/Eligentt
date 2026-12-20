/* Document terms only. ScheduleEngine owns the record; no background loop,
 * signer, chain fallback, fee destination or independent queue lives here. */
(function(w){
  'use strict';
  const F=w.AgentFinance, day=86400000, ongoing=new Map();
  const C=()=>w.AutonomaConversation;
  const requireThat=(test,reason)=>{if(!test)throw Error(reason);};
  const clean=x=>String(x||'').replace(/[<>&"'\x00-\x1f]/g,'').trim();
  const digest=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(v)))),x=>x.toString(16).padStart(2,'0')).join('');
  function rowsOf(rows){
    const selected=rows.filter(r=>r.selected!==false);
    requireThat(selected.length,'Select at least one payment.');
    return selected.map((r,i)=>{
      const row=F.normalize({addr:r.addr||r.address,token:r.token,amount:r.amount,chainId:5042});
      requireThat(['USDC','EURC','cirBTC'].includes(row.token)&&(!r.network||r.network==='Arc_Mainnet'),
        'Check token and destination network.');
      return {...row,addr:row.addr.toLowerCase(),name:clean(r.name),rowId:i+1};
    });
  }
  function when(text,zone=C().timezone(),now=Date.now()){
    const s=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    const minutes=s.match(/(?:daqui a|in) (\d+) (?:minutos?|minutes?)/);
    const local=C().localParts(now,zone);
    if(minutes){
      const n=Number(minutes[1]);
      requireThat(n>0&&Number.isSafeInteger(n),'Check the time.');
      return {wall:new Date(C().localParts(now+n*60000,zone)).toISOString().slice(0,16),freq:'once'};
    }
    const business=/proximo dia util|next (?:working|business) day/.test(s);
    const cal=C().calendar(s,undefined,now,zone);
    if(business){
      cal.date=local-local%day;
      do cal.date+=day;while([0,6].includes(new Date(cal.date).getUTCDay()));
    }
    const iso=cal.date!=null?new Date(cal.date+(cal.minute||0)*60000).toISOString():'';
    return {wall:iso.slice(0,cal.minute==null?10:16),freq:cal.freq,business};
  }
  function calendar(d,now=Date.now()){
    if(d.mode==='execute'||d.mode==='review')return {freq:'once',zone:d.zone,startAt:null,max:1};
    requireThat(['schedule','recurring','payroll'].includes(d.mode),'Select an execution method.');
    const freq=d.mode==='schedule'?'once':d.freq;
    requireThat(['once','daily','weekly','biweekly','monthly','custom'].includes(freq)&&
      !(d.mode==='recurring'&&freq==='once'),'Choose a frequency.');
    requireThat(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(d.wall),'Select a date and time.');
    const local=Date.parse(d.wall+'Z');
    requireThat(isFinite(local)&&new Date(local).toISOString().slice(0,16)===d.wall,'Invalid date.');
    const startAt=C().atZone(local,d.zone);
    requireThat(Date.parse(startAt)>now,'Select a future time.');
    const max=freq==='once'?1:d.max?Number(d.max):null;
    const interval=freq==='custom'?Number(d.interval):1;
    for(const n of [interval,max])requireThat(n===null||Number.isSafeInteger(n)&&n>=1,'Use a positive whole number.');
    const end=freq!=='once'&&d.end?d.end:null;
    if(end)requireThat(/^\d{4}-\d\d-\d\d$/.test(end)&&end>=d.wall.slice(0,10)&&
      new Date(end).toISOString().startsWith(end),'Check the end date.');
    return {freq,zone:d.zone,startAt,max,interval,end,minute:(local%day)/60000,day:new Date(local).getUTCDate()};
  }
  function next(cal,from,n){
    if(cal.freq==='once'||cal.max&&n>=cal.max)return null;
    const iso=cal.freq==='custom'?C().atZone(C().localParts(Date.parse(from),cal.zone)+cal.interval*day,cal.zone):
      C().nextOccurrence(cal,from);
    if(cal.end&&new Date(C().localParts(Date.parse(iso),cal.zone)).toISOString().slice(0,10)>cal.end)return null;
    return iso;
  }
  function count(cal){
    if(!cal.end)return cal.max;
    const date=new Date(C().localParts(Date.parse(cal.startAt),cal.zone)),end=new Date(cal.end);
    let n;
    if(cal.freq==='monthly'){
      n=(end.getUTCFullYear()-date.getUTCFullYear())*12+end.getUTCMonth()-date.getUTCMonth()+1;
      const last=new Date(Date.UTC(end.getUTCFullYear(),end.getUTCMonth()+1,0)).getUTCDate();
      if(end.getUTCDate()<Math.min(cal.day,last))n--;
    }else{
      const step=({daily:1,weekly:7,biweekly:14})[cal.freq]||cal.interval;
      n=Math.floor((end.getTime()-date.getTime()+cal.minute*60000)/day/step)+1;
    }
    return Math.min(n,cal.max||n);
  }
  async function wallet(scope){
    const a=w.AuthManager;
    requireThat(a?.isAuthenticated?.(),'Session expired. Sign in again.');
    const s=await w.CircleAgent.getStatus(true),addr=w.CircleAgent.peekAddress();
    requireThat(scope===F.scope()&&F.chain()===5042,'Wallet or network changed. Review again.');
    requireThat(a.isAuthenticated()&&s?.error!=='invalid_session','Session expired. Sign in again.');
    requireThat(s?.ok&&s.ready&&s.isPerUser&&!s.needsProvision&&s.walletId&&s.userId&&s.userId===a.getProfile()?.id&&
      s.chainId===5042&&addr&&s.walletAddress.toLowerCase()===addr.toLowerCase(),'Verify your individual Circle wallet.');
    return {address:addr.toLowerCase(),walletId:s.walletId,user:s.userId};
  }
  // One existing automation grant, one reviewed leaf per Schedule ID. The
  // coordinator sees only the root. Pages verifies inclusion against the ABI.
  async function coverage(d,rows,cal,owner) {
    const source=await digest([d.scope,owner.user,owner.walletId,d.chatId,d.documentId]);
    const selected=d.rows.flatMap((r,i)=>r.selected===false?[]:[i+1]);
    const cycles=count(cal)||0;
    const plan=[d.mode,cal.freq,cycles,cal.interval||1,cal.zone,cal.end||'',clean(d.period),clean(d.reference)];
    const leaves=await Promise.all(rows.map(async(r,i)=>{
      const id='SCH_DOC_'+await digest([source,selected[i]]);
      const contract=w.AgentScheduleExecutor.circleToken(r.token).address.toLowerCase();
      return digest(['document-payment-v1',plan,id,r.addr,r.token,contract,String(F.atomic(r.amount,F.units[r.token]))]);
    }));
    let level=leaves;
    const paths=rows.map(()=>[]);
    for(let stride=1;level.length>1;stride*=2){
      for(let i=0;i<paths.length;i++){
        const j=Math.floor(i/stride);
        const peer=level[j%2?j-1:j+1];
        if(peer)paths[i].push(peer);
      }
      const next=[];
      for(let j=0;j<level.length;j+=2)
        next.push(level[j+1]?digest([level[j],level[j+1]].sort()):level[j]);
      level=await Promise.all(next);
    }
    return {automationId:'doc1.'+level[0],plan,paths};
  }
  async function verifyLine(s,t){
    const {plan,path}=t.documentProof,r=t.rows[0];
    requireThat(JSON.stringify(plan)===JSON.stringify([t.mode,t.cal.freq,count(t.cal)||0,t.cal.interval||1,
      t.cal.zone,t.cal.end||'',t.period,t.reference]),'Reviewed schedule changed.');
    let node=await digest(['document-payment-v1',plan,s.id,r.addr,r.token,t.contracts[0].toLowerCase(),String(F.atomic(r.amount,F.units[r.token]))]);
    for(const peer of path)node=await digest([node,peer].sort());
    requireThat(t.documentScope==='doc1.'+node,'Payment not covered by this document permission.');
  }
  // Caps are metered in token units by the existing coordinator. Never display
  // this shared allowance as an estimated price or an aggregated USD value.
  function permission(review){
    const {terms:t,coverage:scope}=review,cal=t.cal,n=count(cal)||1;
    const units=t.rows.map(r=>F.atomic(r.amount,18));
    const total=units.reduce((a,b)=>a+b,0n),max=units.reduce((a,b)=>a>b?a:b);
    const start=Date.parse(cal.startAt);
    const days=({daily:1,weekly:7,biweekly:14,monthly:31,custom:cal.interval})[cal.freq]||1;
    const through=cal.end?Date.parse(cal.end+'T23:59:59Z'):start+days*(n-1)*day;
    const expiresAt=Math.ceil((Math.max(start,through)+day)/60000)*60000;
    requireThat(Number.isSafeInteger(n*t.rows.length)&&Number.isFinite(new Date(expiresAt).getTime()),'Check the schedule duration.');
    return {mode:'automation',automationId:scope.automationId,allowedNetworks:['Arc Mainnet'],
      allowedOperations:['payment','scheduled',...(cal.freq==='once'?[]:['recurring'])],
      allowedTokens:[...new Set(t.rows.map(r=>r.token))],allowedRecipients:[...new Set(t.rows.map(r=>r.addr))],
      allowedContracts:[...new Set(t.contracts.map(x=>x.toLowerCase()))],expiresAt,
      maxPerTx:F.format(max,18),maxUses:t.rows.length*n,maxSpending:F.format(total*BigInt(n),18)};
  }
  function authorize(rows,cal,id,scheduled,automationId,documentScope){
    const az=w.AgentAuthorization;
    // Diagnose a scoped denial without treating local, expired or unrelated
    // permissions as candidates. A single grant must cover every line.
    const active=az.getActive(),remote=w.AgentSync?.remote?.();
    const matches=g=>(!id||g.id===id)&&(!remote||g.remote);
    const applies=g=>!g.automationId||g.automationId===automationId||g.automationId===documentScope;
    const payment=g=>az.checkOperationPermission(g,'payment');
    const auths=active.filter(g=>matches(g)&&payment(g));
    const eligible=auths.filter(g=>applies(g)&&(!scheduled||g.allowScheduled)&&
      (cal.freq==='once'||g.allowRecurring));
    if(documentScope)eligible.sort((a,b)=>Number(b.automationId===documentScope)-Number(a.automationId===documentScope));
    let reason,exact;
    for(const g of eligible){
      if(reason&&!exact&&eligible[0].automationId===documentScope)exact=reason;
      if(scheduled&&g.timeWindow){
        const hour=new Date(cal.startAt).getUTCHours();
        if(hour<g.timeWindow.start||hour>=g.timeWindow.end){
          reason='Scheduled time outside the allowed UTC window.';continue;
        }
      }
      if(scheduled&&g.expiresAt<=Date.parse(cal.startAt)){reason='Permission expires before the scheduled time.';continue;}
      if(g.mode==='once'&&(rows.length>1||cal.freq!=='once')){
        reason='One-time permission covers only one payment. Review a document permission.';continue;
      }
      let used=0n,valid=true;
      for(const [i,r] of rows.entries()){
        const result=az.preview({operation:'payment',authId:g.id,amount:r.amount,asset:r.token,destination:r.addr,
          scheduled,documentScope,network:'Arc Mainnet',contract:w.AgentScheduleExecutor.circleToken(r.token).address});
        if(!result.valid){
          reason=/Destination not/.test(result.reason)?'Recipient not covered · payment '+(i+1)+'.':result.reason;
          valid=false;break;
        }
        used+=F.atomic(r.amount,18);
        const a=result.allowance;
        if(a.usesRemaining!=null&&a.usesRemaining<=i)reason='Insufficient transaction allowance. Review '+rows.length+' payments.';
        else if(a.remaining!=null&&used>F.atomic(a.remaining,18))reason='Insufficient total allowance.';
        else if(a.dailyRemaining!=null&&used>F.atomic(a.dailyRemaining,18))reason='Insufficient daily allowance.';
        else continue;
        valid=false;break;
      }
      if(valid)return g;
    }
    if(reason)throw Error(exact||reason);
    const past=az.getOwned().filter(g=>matches(g)&&applies(g)&&payment(g)&&(!scheduled||g.allowScheduled));
    if(past.some(g=>g.status==='active'&&g.validFrom>Date.now()))throw Error('Permission not yet active.');
    if(past.some(g=>g.status==='depleted'))throw Error('Permission already consumed.');
    if(past.some(g=>g.status==='expired'||g.status==='active'&&g.expiresAt<=Date.now()))throw Error('Permission expired.');
    if(past.some(g=>g.status==='revoked'))throw Error('Permission revoked.');
    if(auths.some(g=>g.automationId?.startsWith('doc1.')&&!applies(g)))
      throw Error('Permission restricted to another document.');
    if(auths.some(applies)){
      if(scheduled&&!auths.some(g=>applies(g)&&g.allowScheduled))throw Error('Scheduled payments are not enabled.');
      if(cal.freq!=='once')throw Error('Permission required for recurring payments.');
    }
    if(auths.length)throw Error('Permission restricted to another automation.');
    if(remote&&active.some(g=>!g.remote&&payment(g)))throw Error('Local permission only. Review Circle account permissions.');
    throw Error('Review payment'+(scheduled?' and scheduled':'')+(cal.freq!=='once'?' and recurring':'')+' permissions.');
  }
  function fundsFor(rows,reviews){
    const amounts=F.totals(rows);
    let gas=0n,native=null,reserve=0n;
    const funds={},available={},remaining={},required={};
    for(const [i,r] of rows.entries()){
      const {funds:f,estimate:e}=reviews[i];
      requireThat(f&&e?.cost>0n,reviews[i].checks?.find(x=>!x.passed&&['Balance','Gas estimate','Wallet'].includes(x.name))?.reason||
        'Balance or gas estimate unavailable.');
      gas+=e.cost;
      if(native===null||native>f.native)native=f.native;
      if(reserve<f.reserve)reserve=f.reserve;
      if(!funds[r.token]||funds[r.token].raw>f.raw)funds[r.token]=f;
    }
    requireThat(native!==null&&native>=gas+reserve,'Insufficient native USDC for gas and reserve.');
    for(const [token,value] of Object.entries(amounts)){
      const f=funds[token],digits=F.units[token],amount=F.atomic(value,digits);
      const a=F.capacity({token,raw:f.raw,native,reserve,allocation:f.allocated,gas});
      const before=F.capacity({token,raw:f.raw,native,reserve,allocation:f.allocated});
      available[token]=F.format(before.available,digits);
      requireThat(a.available>=amount,'Insufficient '+token+' after gas and allocations. Available '+available[token]+'.');
      remaining[token]=F.format(a.available-amount,digits);
      required[token]=value;
    }
    required.USDC=F.format(F.atomic(amounts.USDC||0,18)+gas,18);
    return {gas:String(gas),reserve:String(reserve),native:String(native),amounts,available,remaining,required,
      allocated:Object.fromEntries(Object.entries(funds).map(([k,v])=>[k,F.format(v.allocated,F.units[k])]))};
  }
  async function review(d,selectedTime){
    const rows=rowsOf(d.rows),cal=selectedTime||calendar(d),scheduled=!!cal.startAt;
    const session=w.AuthManager?.getSessionToken?.();
    const owner=await wallet(d.scope);
    let syncFailed=false;
    try{
      await w.AgentSync?.refresh();
      syncFailed=!!w.AgentSync?.required?.()&&!w.AgentSync.remote();
    }catch{syncFailed=true;}
    const pay=rows.map(r=>[r.addr,r.token,r.amount]);
    const fingerprint=await digest([owner.user,owner.walletId,5042,pay,d.mode,cal.startAt,cal.freq,cal.interval,d.repeat||'']);
    const id='SQ_'+fingerprint;
    const previous=ScheduleEngine.getAll().find(s=>s.batch?.fingerprint===fingerprint&&s.id!==d.replace);
    if(previous)return {existing:previous.id};
    let grant,issue;
    const scope=scheduled&&d.chatId&&d.documentId?await coverage(d,rows,cal,owner):null;
    try{
      requireThat(!syncFailed,'Permission synchronization failed. Retry before continuing.');
      grant=authorize(rows,cal,null,scheduled,id,scope?.automationId);
    }
    catch(e){issue=e.message;}
    const results=[];
    for(let i=0;i<rows.length;i+=4){
      results.push(...await Promise.all(rows.slice(i,i+4).map(r=>w.AIWallet.reviewPayment({token:r.token,
        amount:r.amount,to:r.addr,authId:grant?.id,startAt:cal.startAt,documentScope:scope?.automationId}))));
      requireThat(d.scope===F.scope(),'Identity changed.');
    }
    requireThat(session===w.AuthManager?.getSessionToken?.()&&w.AuthManager.isAuthenticated(),'Session changed. Review again.');
    if(grant&&cal.startAt&&grant.expiresAt<=Date.parse(cal.startAt))issue='Permission expires before the first occurrence.';
    const money=fundsFor(rows,results);
    requireThat(rows.every((r,i)=>results[i].estimate.data?.slice(10,74)===r.addr.slice(2).padStart(64,'0')),
      'Recipient changed during review.');
    for(const r of results){
      const failure=r.checks.find(x=>!x.passed);
      if(failure)issue=issue||failure.reason;
    }
    const terms={owner,rows,cal,mode:d.mode,chain:5042,scope:d.scope,documentId:d.documentId,chatId:d.chatId,
      name:clean(d.name)||'Circle payments',reference:clean(d.reference),period:clean(d.period),fingerprint,
      ...(scope&&grant?.automationId===scope.automationId?{documentScope:scope.automationId}:{}),
      grant:grant?.id,revision:grant?.revision||0,expiresAt:grant?.expiresAt,
      gas:results.map(r=>String(r.estimate.cost)),contracts:rows.map(r=>w.AgentScheduleExecutor.circleToken(r.token).address)};
    return {id,terms,money,issue,coverage:scope,seal:await digest(terms),uses:grant?.maxUses,limit:grant?.maxSpending};
  }
  // Never derive a row identity from the payee alone. The same payee may
  // legitimately appear twice. The server reads the prefix as automationId.
  function items(id,rows,n){
    return rows.map(({rowId})=>{
      const key=id+'|o'+n+'.p'+rowId;
      return {rowId,status:'waiting',key,intentId:key,taskId:key};
    });
  }
  function task(s){
    if(s?.documentPayment){
      const state=s.documentPayment,item=state.items[0];
      return {id:s.id,_scheduleId:s.id,documentPayment:true,type:'payment',operation:'payment',
        asset:s.token,amount:s.amount,chain:s.network,destination:s.address,
        created:Date.parse(s.created),txHash:item.txHash||null,
        status:s.status==='Active'?(item.status==='waiting'?'pending':'running'):s.status.toLowerCase(),
        progress:s.status==='Completed'?100:0,progressLabel:state.phase};
    }
    const b=s.batch,rows=b.items.map((i,k)=>({...b.terms.rows[k],...i}));
    const confirmed=rows.filter(i=>i.status==='confirmed').length;
    return {id:s.id,_scheduleId:s.id,batch:true,type:'Sequential',amount:s.amount,asset:s.token,
      destination:s.name,created:s.created,operation:'payment',rows,progress:Math.floor(100*confirmed/rows.length),
      progressLabel:confirmed+'/'+rows.length+' · '+b.phase,
      status:({Completed:'completed',Paused:'paused',Cancelled:'cancelled',Failed:'failed'})[s.status]||
        (rows.some(i=>i.status!=='waiting')?'running':'pending')};
  }
  // The document identifies a submission, the source line identifies one payment.
  // Keep the due time in the reviewed terms, never in the retry key.
  const offsets=Object.freeze({now:60000,m30:1800000,h1:3600000,d1:86400000});
  function shortcut(key,zone,time=Date.now()){
    requireThat(Object.hasOwn(offsets,key),'Select a schedule.');
    return {freq:'once',max:1,zone,startAt:new Date(time+offsets[key]).toISOString(),shortcut:key};
  }
  async function schedule(d,seen,live,confirmedAt=Date.now()){
    requireThat(live()&&seen?.seal&&!seen.issue&&seen.terms.mode!=='review','Review payments first.');
    const t=structuredClone(seen.terms);
    requireThat(t.documentId&&t.chatId&&t.scope===F.scope()&&await digest(t)===seen.seal,'Document changed. Review again.');
    const session=w.AuthManager.getSessionToken?.();
    if(t.cal.shortcut==='now')t.cal=shortcut('now',t.cal.zone,confirmedAt);
    const checked=await review(d,t.cal);
    requireThat(!checked.existing,'A matching schedule exists. Check Schedule.');
    requireThat(!checked.issue,checked.issue);
    // The time of a "now" review changes its content fingerprint, not its identity.
    requireThat(checked.terms.gas.every((v,i)=>BigInt(v)<=BigInt(t.gas[i]))&&
      await digest({...checked.terms,gas:t.gas,fingerprint:t.fingerprint})===await digest(t),
      'Payment, gas or authorization changed. Review again.');
    const source=await digest([t.scope,t.owner.user,t.owner.walletId,t.chatId,t.documentId]);
    const lines=d.rows.flatMap((r,i)=>r.selected===false?[]:[i+1]);
    const records=await Promise.all(t.rows.map(async (r,i)=>{
      const line=lines[i],fingerprint=await digest([source,line]),id='SCH_DOC_'+fingerprint;
      const row={...r,rowId:1},terms={...t,source,line,fingerprint,rows:[row],contracts:[t.contracts[i]],gas:[t.gas[i]]};
      if(t.documentScope){
        const {automationId,plan,paths}=checked.coverage;
        requireThat(automationId===t.documentScope,'Permission changed. Review the document.');
        terms.documentProof={plan,path:paths[i]};
      }
      const title=t.name==='Circle payments'?(t.mode==='payroll'?'Payroll':'Doc Payment'):t.name;
      return {id,intentId:id,scope:t.scope,type:'payment',createdBy:'autonoma_doc',executor:'agent',agentExecution:true,
        authId:t.grant,agentAddress:t.owner.address,name:title+' to '+r.addr.slice(0,6)+'…',
        token:r.token,amount:r.amount,total:r.amount,address:r.addr,network:'Arc_Mainnet',fromNetwork:'Arc_Mainnet',
        toNetwork:'Arc_Mainnet',recipients:[{addr:r.addr,amount:r.amount,token:r.token,chainId:'Arc_Mainnet',note:r.name}],
        gas:F.format(BigInt(t.gas[i]),18),freq:t.cal.freq,maxEx:t.cal.max||0,nextRun:t.cal.startAt,
        status:'Active',execCount:0,executionHistory:[],created:new Date(confirmedAt).toISOString(),
        documentPayment:{version:0,terms,seal:await digest(terms),items:items(id,[row],1),approvedAt:confirmedAt,phase:'Waiting'}};
    }));
    return serial(Symbol(source),()=>{
      requireThat(live()&&t.scope===F.scope()&&w.AuthManager.isAuthenticated()&&session===w.AuthManager.getSessionToken?.()&&
        w.CircleAgent.peekAddress()?.toLowerCase()===t.owner.address,'Review in the original account and conversation.');
      ScheduleEngine.reload();
      const prior=ScheduleEngine.getAll().filter(s=>s.documentPayment?.terms.source===source);
      requireThat(!ScheduleEngine.getAll().some(s=>s.id!==d.replace&&s.batch?.terms.documentId===t.documentId),
        'A previous schedule exists for this document. Check Schedule.');
      const result={created:0,failed:0,skipped:0,zone:t.cal.zone,at:t.cal.startAt};
      if(prior.length){
        // A restored draft must never fill in a different set of lines or reschedule
        // missing/deleted obligations without a new explicit review.
        result.skipped=records.filter(r=>prior.some(s=>s.id===r.id&&s.address===r.address&&
          s.token===r.token&&s.amount===r.amount&&s.network===r.network&&s.freq===r.freq)).length;
        result.failed=records.length-result.skipped;
        result.at=prior[0].documentPayment.terms.cal.startAt;
        return result;
      }
      requireThat(Date.now()<t.expiresAt&&Date.parse(t.cal.startAt)>Date.now(),'Time or permission expired. Choose a future time.');
      if(d.replace){
        const old=current(d.replace);
        requireThat(old.status==='Paused'&&old.batch.items.every(x=>['waiting','prepared'].includes(x.status)),
          'Review the previous schedule.');
        control(old.id,'cancel');
      }
      for(const record of records){
        try{
          requireThat(live()&&t.scope===F.scope()&&Date.parse(t.cal.startAt)>Date.now(),'Schedule changed.');
          persist(record,true);
          result.created++;
        }catch{
          ScheduleEngine.reload();
          result.failed++;
        }
      }
      return result;
    },'elligentt:document-schedules');
  }
  const stateOf=s=>s?.documentPayment||s?.batch;
  function current(id){
    ScheduleEngine.reload();
    const s=ScheduleEngine.getById(id);
    requireThat(stateOf(s)&&s.scope===F.scope()&&stateOf(s).terms.scope===s.scope,'Check account and schedule.');
    return structuredClone(s);
  }
  function persist(s,create=false){
    requireThat(s.scope===F.scope(),'Identity changed.');
    if(!create){
      const previous=current(s.id);
      requireThat(stateOf(previous).version===stateOf(s).version&&stateOf(previous).seal===stateOf(s).seal,
        'Batch changed. Refresh its status.');
    }
    stateOf(s).version++;
    const result=create?ScheduleEngine.create(s):ScheduleEngine.update(s.id,s);
    requireThat(result?.id===s.id,'Batch could not be saved.');
    const saved=current(s.id);
    requireThat(JSON.stringify(stateOf(saved))===JSON.stringify(stateOf(s))&&(!s.documentPayment||!create||samePayment(saved))&&saved.status===s.status&&saved.nextRun===s.nextRun,
      'Storage unavailable. Check Schedule before continuing.');
    if(s.documentPayment)return saved; // Queue already reads individual Schedule records.
    if(create)w.ExecutionQueue.enqueue({circleSchedule:s.id});
    else w.ExecutionQueue.updateStatus(s.id,s.status,{circleSchedule:s.id});
    return saved;
  }
  function serial(key,fn,lock='elligentt:circle:'+key){
    if(ongoing.has(key))return ongoing.get(key);
    const work=w.navigator?.locks?w.navigator.locks.request(lock,fn):Promise.resolve().then(fn);
    ongoing.set(key,work);
    return work.finally(()=>ongoing.delete(key));
  }
  async function commit(d,seen,live){
    requireThat(d.mode!=='review'&&seen&&!seen.issue&&seen.seal&&live(),'Review payments first.');
    const checked=await review(d);
    if(checked.existing)return current(checked.existing);
    requireThat(!checked.issue&&checked.id===seen.id&&checked.terms.gas.every((v,i)=>BigInt(v)<=BigInt(seen.terms.gas[i]))&&
      await digest({...checked.terms,gas:seen.terms.gas})===seen.seal&&await digest(seen.terms)===seen.seal,
      'Payment, gas or authorization changed. Review again.');
    const {terms:t,id,seal}=seen;
    return serial('create:'+id,()=>{
      requireThat(live()&&t.scope===F.scope()&&w.AuthManager.isAuthenticated(),'Review in the original conversation.');
      ScheduleEngine.reload();
      if(ScheduleEngine.getById(id))return current(id);
      requireThat(Date.now()<t.expiresAt&&(!t.cal.startAt||Date.parse(t.cal.startAt)>Date.now()),
        'Time or permission expired. Review again.');
      const tokens=Object.keys(checked.money.amounts);
      const record={id,scope:t.scope,createdBy:'autonoma_circle',executor:'agent',agentExecution:true,
        type:'payment',intentId:id,authId:t.grant,name:t.name,network:'Arc_Mainnet',agentAddress:t.owner.address,
        token:tokens.length===1?tokens[0]:'Multiple',amount:tokens.length===1?checked.money.amounts[tokens[0]]:null,
        total:tokens.length===1?checked.money.amounts[tokens[0]]:null,recipients:t.rows,
        gas:F.format(BigInt(seen.money.gas),18),freq:t.cal.freq,nextRun:t.cal.startAt||new Date().toISOString(),
        maxEx:t.cal.max||0,execCount:0,status:'Active',executionHistory:[],created:new Date().toISOString(),
        batch:{version:0,terms:t,fingerprint:t.fingerprint,seal,items:items(id,t.rows,1),
          approvedAt:Date.now(),phase:t.cal.startAt?'Authorized · waiting':'Authorized · queued'}};
      if(d.replace){
        const old=current(d.replace);
        requireThat(old.status==='Paused'&&old.batch.items.every(x=>['waiting','prepared'].includes(x.status)),'Review the previous schedule.');
        control(old.id,'cancel');
      }
      return persist(record,true);
    });
  }
  const uncertain=i=>['submitting','unknown','submitted'].includes(i.status);
  function control(id,cmd){
    const s=current(id),b=s.batch;
    requireThat(['Active','Paused'].includes(s.status),'Batch already closed.');
    if(cmd==='cancel'){
      b.cancelled=true;
      for(const i of b.items)if(['waiting','prepared'].includes(i.status))i.status='cancelled';
      const open=b.items.some(uncertain);
      s.status=open?'Active':'Cancelled';
      b.phase=open?'Cancelled remaining · reconciling':'Cancelled remaining';
    }else if(cmd==='pause'&&s.status==='Active'&&!b.cancelled){
      s.status='Paused';b.phase='Paused';
    }else if(cmd==='resume'&&s.status==='Paused'&&!b.cancelled){
      s.status='Active';b.phase='Awaiting revalidation';
    }else throw Error('Refresh batch status.');
    return persist(s);
  }
  function samePayment(s){
    const t=s.documentPayment.terms,r=t.rows[0],dest=s.recipients?.[0];
    return t.rows.length===1&&s.id===s.intentId&&s.createdBy==='autonoma_doc'&&
      s.address===r.addr&&s.amount===r.amount&&s.total===r.amount&&s.token===r.token&&
      s.recipients.length===1&&dest.addr===r.addr&&dest.amount===r.amount&&dest.token===r.token&&
      dest.chainId==='Arc_Mainnet'&&s.toNetwork===dest.chainId&&s.fromNetwork===dest.chainId&&
      s.gas===F.format(BigInt(t.gas[0]),18)&&s.maxEx===(t.cal.max||0)&&s.execCount===s.executionHistory.length;
  }
  async function verify(s){
    const b=stateOf(s),t=b.terms;
    requireThat(t.scope===F.scope()&&s.scope===t.scope&&F.chain()===t.chain&&t.chain===5042&&
      (s.documentPayment? s.id==='SCH_DOC_'+t.fingerprint&&samePayment(s):s.id==='SQ_'+t.fingerprint)&&s.authId===t.grant&&s.agentAddress===t.owner.address&&s.freq===t.cal.freq&&
      b.items.length===t.rows.length&&b.items.every((i,k)=>i.rowId===k+1&&i.key===s.id+'|o'+(s.execCount+1)+'.p'+(k+1))&&
      s.network==='Arc_Mainnet'&&s.executor==='agent'&&s.type==='payment'&&s.agentExecution&&
      (!t.cal.startAt||s.nextRun===(s.execCount?next(t.cal,s.executionHistory[0].due,s.execCount):t.cal.startAt))&&
      b.seal===await digest(t),'Reviewed terms changed. Check Schedule.');
    if(t.documentScope)await verifyLine(s,t);
    const owner=await wallet(t.scope);
    requireThat(JSON.stringify(owner)===JSON.stringify(t.owner),'Circle identity changed.');
  }
  function complete(s){
    const b=stateOf(s),t=b.terms;
    requireThat(b.items.every(i=>i.status==='confirmed'),'Reconciliation required.');
    s.execCount++;
    s.executionHistory.unshift({ts:new Date().toISOString(),due:s.nextRun,status:'executed',rows:b.items,
      ...(s.documentPayment?{txHash:b.items[0].txHash,to:s.address}:{}),
      sender:t.owner.address,amount:s.amount,token:s.token});
    const date=b.cancelled?null:next(t.cal,s.nextRun,s.execCount);
    s.nextRun=date;
    if(!date){s.status='Completed';b.phase='Confirmed';}
    else{
      b.items=items(s.id,t.rows,s.execCount+1);b.phase='Waiting for next occurrence';
      if(Date.parse(date)<=Date.now()){s.status='Paused';b.phase='Missed occurrence · review before resuming';}
    }
    return persist(s);
  }
  w.AgentDocumentBatch=Object.freeze({schedule,shortcut,wallet,permission,stateOf,rowsOf,when,calendar,count,next,authorize,review,fundsFor,task,
    current,persist,serial,commit,control,uncertain,verify,complete});
})(window);
