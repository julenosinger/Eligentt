// One private SQLite object per verified account, Circle wallet and chain.
// No public Worker route, signing keys, RPC transport or background execution.
const day = 86400000;
const operations = ['payment','scheduled','recurring','multisend','swap','bridge','crosschain','x402','treasury','vault','contract'];
const assets = ['USDC','EURC','cirBTC'];
const addr = x=>typeof x==='string' && /^0x[\da-f]{40}$/i.test(x) && BigInt(x)!==0n;
const key = x=>typeof x==='string' && /^[\w|.:-]{1,240}$/.test(x) && !Object.hasOwn(Object.prototype,x);
const hash = x=>typeof x==='string' && /^0x[a-f0-9]{64}$/i.test(x);
const encode = JSON.stringify;
const read = JSON.parse;
function check(ok,error='invalid_input',status=400) {
  if (!ok) throw Object.assign(new Error(error),{status});
}
function decimal(x, digits=18) {
  check(typeof x==='string' && x.length<=98 && /^(0|[1-9]\d*)(\.\d+)?$/.test(x),'invalid_amount');
  const [a,b='']=x.split('.');
  check(b.length<=digits,'amount_precision');
  return BigInt(a+b.padEnd(18,'0'));
}
function format(n) {
  const s=n.toString().padStart(19,'0');
  return (s.slice(0,-18)+'.'+s.slice(-18)).replace(/\.?0+$/,'');
}
function list(a,p) {
  check(Array.isArray(a)&&a.length>0&&a.every(p),'invalid_scope');
  return [...new Set(a)];
}
function grant(input,now) {
  const {mode,expiresAt,timeWindow,validFrom}=input;
  check(['once','session','custom','device','automation'].includes(mode),'invalid_mode');
  check(Number.isSafeInteger(expiresAt)&&expiresAt>now,'invalid_expiration');
  check(validFrom==null || (Number.isSafeInteger(validFrom)&&validFrom>=0&&validFrom<expiresAt));
  const allowedOperations=list(input.allowedOperations,x=>operations.includes(x));
  const allowedTokens=list(input.allowedTokens,x=>assets.includes(x));
  const allowedNetworks=list(input.allowedNetworks,x=>typeof x==='string'&&/^[a-zA-Z0-9 _.-]{1,60}$/.test(x));
  const addresses=a=>list(a,x=>addr(x)||(x==='*'&&a.length===1)).map(x=>x.toLowerCase());
  const allowedRecipients=addresses(input.allowedRecipients);
  const allowedContracts=addresses(input.allowedContracts??['*']);
  const digits=allowedTokens.includes('cirBTC')?8:6;
  function limit(x){
    if(x==null||x==='')return null;
    const n=decimal(x,digits);check(n>0n,'invalid_limit');return format(n);
  }
  const maxUses=mode==='once'?1:(input.maxUses==null||input.maxUses===''?null:Number(input.maxUses));
  check(maxUses===null||Number.isSafeInteger(maxUses)&&maxUses>0,'invalid_max_uses');
  if(timeWindow)check(Number.isInteger(timeWindow.start)&&Number.isInteger(timeWindow.end)&&
    timeWindow.start>=0&&timeWindow.start<timeWindow.end&&timeWindow.end<=24,'invalid_window');
  if(mode==='automation')check(key(input.automationId),'missing_automation');
  return {mode,expiresAt,validFrom:validFrom??now,maxUses,allowedOperations,allowedTokens,allowedNetworks,
    allowedRecipients,allowedContracts,timeWindow:timeWindow?{start:timeWindow.start,end:timeWindow.end}:null,
    maxSpending:limit(input.maxSpending),dailyLimit:limit(input.dailyLimit),maxPerTx:limit(input.maxPerTx),
    automationId:mode==='automation'?input.automationId:null};
}
function visible(g,who){
  return g.session===null&&g.device===null ||
    (g.mode==='session' && !!who.session && g.session===who.session && !!who.tab && g.tab===who.tab) ||
    (g.mode==='device' && !!who.device && g.device===who.device);
}
function publicGrant(g) {
  const {session,tab,device,...row}=g;
  return row;
}
function enforce(g,x,who,now,existing=false) {
  check(g && visible(g,who) && g.status==='active' && g.validFrom<=now && g.expiresAt>now,'permission_inactive',403);
  if(g.boundIntent)check(x.intentId===g.boundIntent,'wrong_intent',403);
  if(g.timeWindow){
    const h=new Date(now).getUTCHours();
    check(h>=g.timeWindow.start && h<g.timeWindow.end,'outside_window',403);
  }
  check(g.allowedOperations.includes(x.operation)&&(!x.scheduled||g.allowedOperations.includes('scheduled'))&&
    (!x.recurring||g.allowedOperations.includes('recurring'))&&(!g.automationId||g.automationId===x.automationId),
    'operation_denied',403);
  check(x.chain===5042 && g.allowedNetworks.some(n=>['arc','arcmainnet','5042'].includes(n.toLowerCase().replace(/[ _-]/g,''))) &&
    g.allowedTokens.includes(x.asset),'asset_or_chain_denied',403);
  for (const [value,allowed] of [[x.to,g.allowedRecipients],[x.contract,g.allowedContracts]])
    check(addr(value)&&(allowed.includes('*')||allowed.includes(value.toLowerCase())),'address_denied',403);
  const n=decimal(x.amount,x.asset==='cirBTC'?8:6);
  check(n>0n && (!g.maxPerTx||n<=decimal(g.maxPerTx)),'transaction_limit',403);
  const pending=Object.values(g.holds);
  const reserved=pending.reduce((s,h)=>s+decimal(h.amount),0n)+(existing?0n:n);
  check(!g.maxSpending || decimal(g.usedSpending)+reserved<=decimal(g.maxSpending),'total_limit',409);
  check(!g.dailyLimit || decimal(g.dailyUsed)+reserved<=decimal(g.dailyLimit),'daily_limit',409);
  check(!g.maxUses || g.useCount+pending.length+(existing?0:1)<=g.maxUses,'use_limit',409);
}
function clean(s,n=8000) {
  check(typeof s==='string' && s.length<=n,'invalid_text');
  // Do not retain credentials, session artifacts, OTPs or mnemonic-like input.
  if(/private.?key|seed.?phrase|recovery.?phrase|mnemonic|\bbearer\s+|cookie\s*[:=]|(?:api.?key|secret|password|senha|token|authorization)\s*[:=]|elligente_s(?:id|t)=|(?:login|otp|code|código)\D{0,15}\d{4,8}\b|^\s*\d{4,8}\s*$|(?:sk|rk|pk)-[\w-]{12,}|\beyJ[\w-]+\.[\w.-]+|[a-z0-9+/_-]{48,}|^(?:[a-z]+\s+){11,23}[a-z]+$/i.test(s.trim()))return '[Sensitive content omitted]';
  return s;
}
function message(m){
  check(key(m.id)&&['user','ai'].includes(m.role),'invalid_message');
  const text=clean(m.text,24000);
  return {id:m.id,text,role:m.role,ts:Number.isSafeInteger(m.ts)?m.ts:null,
    lang:m.lang==='pt'?'pt':'en',provider:['deepseek','openai','anthropic'].includes(m.provider)?m.provider:null,
    reference:hash(m.reference)?m.reference:null,trace:key(m.trace)?m.trace:null};
}
function prefs(p){
  const supported={language:['pt','en','auto'],network:['Arc Mainnet','current'],wallet:['Circle','personal'],
    asset:assets,balance:['available','total'],confirmation:['detailed','standard']};
  const result={};
  for(const [k,v] of Object.entries(p)){
    check(Object.hasOwn(supported,k)&&supported[k].includes(v),'invalid_preference');
    result[k]=v;
  }
  return result;
}
export {key, clean, message, prefs, check};
export class AgentStatePreview {
  constructor(ctx){
    this.store=ctx.storage;
    this.sql=this.store.sql;
    this.exec('CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,id))');
    this.exec('CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, ref TEXT, data TEXT)');
    this.exec('CREATE INDEX IF NOT EXISTS events_kind ON events(kind,seq)');
  }
  exec(sql,...v){return this.sql.exec(sql,...v).toArray()}
  get(kind,id){const r=this.exec('SELECT value FROM records WHERE kind=? AND id=?',kind,id)[0];return r?read(r.value):null}
  put(kind,id,row){this.exec('INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value',kind,id,encode(row))}
  all(kind){return this.exec('SELECT value FROM records WHERE kind=?',kind).map(r=>read(r.value))}
  event(kind,ref,data){
    return this.exec('INSERT INTO events(kind,ref,data) VALUES(?,?,?) RETURNING seq',kind,ref,encode(data))[0].seq;
  }
  audit(name,g,x,now){
    return this.event('audit',g?.id??x?.grantId??'',{
      name,at:now,version:g?.revision,executionId:x?.id,intentId:x?.intentId,chain:5042,
      amount:x?.amount,asset:x?.asset,operation:x?.operation,txHash:x?.txHash,state:x?.status
    });
  }
  release(g,x,now,reason){
    check(Object.hasOwn(g.holds,x.id),'reservation_missing',409);
    delete g.holds[x.id];
    x.status='failed';x.reason=reason;x.updatedAt=now;
    this.put('operation',x.id,x);
    this.audit('allowance_released',g,x,now);
  }
  refresh(g,now){
    if(!g)return;
    let dirty=false;
    if(now-g.dailyReset>=day){g.dailyUsed='0';g.dailyReset+=day*Math.floor((now-g.dailyReset)/day);dirty=true}
    if(g.status==='active'&&now>=g.expiresAt){
      g.status='expired';g.revision++;this.audit('permission_expired',g,null,now);dirty=true;
    }
    for(const id of Object.keys(g.holds)){
      const x=this.get('operation',id);
      // Only a proof that was never claimed may time out. An uncertain
      // submission is retained indefinitely until evidence resolves it.
      if(x?.status==='reserved' && (now>=x.proofUntil || g.status!=='active')){
        this.release(g,x,now,'unused_proof');dirty=true;
      }
    }
    if(dirty)this.put('grant',g.id,g);
  }
  permissions(cmd,who,now){
    const {action,id}=cmd;
    if(action==='revokeAll'){
      let revoked=0;
      for(const g of this.all('grant')){
        if(g.status!=='active')continue;
        g.status='revoked';g.revokedAt=now;g.updatedAt=now;g.revision++;
        this.refresh(g,now);this.put('grant',g.id,g);this.audit('permission_revoked',g,null,now);
        revoked++;
      }
      return {revoked};
    }
    if(action==='permissions'){
      const grants=this.all('grant').filter(g=>visible(g,who));
      for(const g of grants)this.refresh(g,now);
      const pending=grants.flatMap(g=>Object.keys(g.holds).map(k=>this.get('operation',k)))
        .filter(x=>x&&x.status!=='reserved').map(x=>({id:x.id,state:x.status,hash:x.txHash||null}));
      const audit=this.exec("SELECT * FROM events WHERE kind='audit' AND seq<? ORDER BY seq DESC LIMIT 100",cmd.before||Number.MAX_SAFE_INTEGER)
        .filter(r=>grants.some(g=>g.id===r.ref)).map(r=>({seq:r.seq,grantId:r.ref,...read(r.data)}));
      return {grants:grants.map(publicGrant),pending,audit,now};
    }
    check(key(id),'invalid_id');
    const prev=this.get('grant',id);
    this.refresh(prev,now);
    if(prev)check(visible(prev,who),'permission_scope',403);
    check((prev?.revision??0)===cmd.revision,'version_conflict',409);
    if(action==='revoke'){
      check(prev,'unknown_grant',404);
      prev.status='revoked';prev.revokedAt=now;prev.updatedAt=now;prev.revision++;
      this.refresh(prev,now);this.put('grant',id,prev);this.audit('permission_revoked',prev,null,now);
      return {grant:publicGrant(prev)};
    }
    check(!prev || (!prev.boundIntent&&['active','expired'].includes(prev.status)),'closed_permission',409);
    const rules=grant(cmd.rules,now);
    check(!prev||prev.mode===rules.mode,'scope_change_requires_new_grant',409);
    check(rules.mode!=='session'||who.session&&who.tab,'tab_required');
    check(rules.mode!=='device'||who.device,'device_required');
    const g={id,createdAt:now,dailyReset:now,usedSpending:'0',dailyUsed:'0',useCount:0,holds:{},
      ...prev,...rules,boundIntent:prev?.boundIntent||cmd.boundIntent||null,updatedAt:now,status:'active',revision:cmd.revision+1,
      session:rules.mode==='session'?who.session:null,tab:rules.mode==='session'?who.tab:null,
      device:rules.mode==='device'?who.device:null};
    const holds=Object.values(g.holds);
    const reserved=holds.reduce((s,h)=>s+decimal(h.amount),0n);
    check((!g.maxUses||g.maxUses>=g.useCount+holds.length) &&
      (!g.maxSpending||decimal(g.maxSpending)>=decimal(g.usedSpending)+reserved)&&
      (!g.dailyLimit||decimal(g.dailyLimit)>=decimal(g.dailyUsed)+reserved),'limit_below_committed',409);
    this.put('grant',id,g);
    this.audit(!prev?'permission_created':prev.status==='expired'?'permission_renewed':'permission_updated',g,null,now);
    return {grant:publicGrant(g)};
  }


  ledger(cmd,who,now){
    const {action,id}=cmd;
    check(key(id)&&id.length>=8,'invalid_execution_id');
    let x=this.get('operation',id);
    if(action==='lookup')return {record:x};
    if(action==='reserve'){
      const {grantId,intentId,requestHash,proofUntil}=cmd;
      check(key(grantId)&&key(intentId)&&key(requestHash)&&Number.isSafeInteger(proofUntil)&&proofUntil>now);
      const g=this.get('grant',grantId);
      this.refresh(g,now);
      check(g&&visible(g,who),'unknown_permission',403);
      if(x){
        x=this.get('operation',id);
        check(x.grantId===grantId && x.requestHash===requestHash && x.intentId===intentId,'execution_conflict',409);
        check(x.status==='reserved' && x.session===who.session && x.revision===g.revision,
          'reconciliation_required',409);
        enforce(g,x,who,now,true);
        return {reserved:true,repeated:true};
      }
      check(!this.get('intent',intentId),'duplicate_intent',409);
      x={...cmd.terms,id,requestHash,intentId,grantId,proofUntil,revision:g.revision,session:who.session,
        status:'reserved',createdAt:now,updatedAt:now};
      enforce(g,x,who,now);
      g.holds[id]={amount:x.amount,at:now};
      this.put('grant',grantId,g);this.put('operation',id,x);this.put('intent',intentId,{id});
      for(const name of ['intent_created','intent_reviewed','intent_authorized','allowance_reserved'])this.audit(name,g,x,now);
      return {reserved:true};
    }
    check(x && x.requestHash===cmd.requestHash,'execution_conflict',409);
    const g=this.get('grant',x.grantId);
    if(action==='claim'){
      check(x.status==='reserved'&&x.proofUntil>now&&x.session===who.session&&x.revision===g.revision&&
        x.grantId===cmd.grantId&&Object.hasOwn(g.holds,id),'stale_or_duplicate',409);
      this.refresh(g,now);enforce(g,x,who,now,true);
      x.status='executing';
      this.audit('execution_requested',g,x,now);
    }else{
      if(cmd.txHash){
        check(hash(cmd.txHash)&&(!x.txHash||x.txHash===cmd.txHash.toLowerCase()),'receipt_conflict',409);
        const ref=cmd.txHash.toLowerCase(),linked=this.get('receipt',ref);
        check(!linked||linked.id===id,'duplicate_receipt',409);
        x.txHash=ref;this.put('receipt',ref,{id});
      }
      if(cmd.circleId){
        check(key(cmd.circleId)&&(!x.circleId||x.circleId===cmd.circleId),'operation_conflict',409);
        const linked=this.get('circle',cmd.circleId);
        check(!linked||linked.id===id,'duplicate_operation',409);
        x.circleId=cmd.circleId;this.put('circle',cmd.circleId,{id});
      }
      if(['confirmed','failed'].includes(x.status)){
        check(action==='resolve'&&x.status===cmd.result,'result_conflict',409);
        return {state:x.status,repeated:true};
      }
      check(['executing','uncertain','submitted'].includes(x.status),'not_dispatched',409);
      if(action==='submitted'||action==='uncertain'){
        const state=x.txHash||x.circleId?'submitted':'uncertain';
        if(state!==x.status)this.audit(state==='submitted'?'transaction_submitted':'execution_unknown',g,{...x,status:state},now);
        x.status=state;
      }else{
        check(action==='resolve'&&['confirmed','failed'].includes(cmd.result));
        check(cmd.txHash || (cmd.result==='failed' && !x.txHash && cmd.circleId && cmd.providerFailed),'evidence_required',409);
        this.refresh(g,now);
        if(cmd.result==='confirmed'){
          check(Object.hasOwn(g.holds,id),'missing_reservation',409);
          delete g.holds[id];g.useCount++;
          g.usedSpending=format(decimal(g.usedSpending)+decimal(x.amount));
          g.dailyUsed=format(decimal(g.dailyUsed)+decimal(x.amount));g.lastUsed=now;
          if(g.status==='active'&&((g.maxUses&&g.useCount>=g.maxUses)||
             (g.maxSpending&&decimal(g.usedSpending)>=decimal(g.maxSpending))))g.status='depleted';
          x.status='confirmed';this.audit('allowance_consumed',g,x,now);
        }else this.release(g,x,now,'confirmed_failure');
        this.put('grant',g.id,g);
        this.audit('transaction_'+x.status,g,x,now);
        this.audit('transaction_reconciled',g,x,now);
      }
    }
    x.updatedAt=now;this.put('operation',id,x);
    return {state:x.status};
  }
  memory(cmd,now){
    const {action,id}=cmd;
    if(action==='changes'){
      const cursor=cmd.cursor??0;
      check(Number.isSafeInteger(cursor)&&cursor>=0);
      const rows=this.exec("SELECT seq,ref FROM events WHERE kind='memory' AND seq>? ORDER BY seq LIMIT 31",cursor);
      const page=rows.slice(0,30);
      const items=[...new Set(page.map(row=>row.ref))].map(k=>this.get('chat',k));
      return {cursor:page.at(-1)?.seq??cursor,more:rows.length>30,items,preferences:this.get('prefs','user')};
    }
    if(action==='preferences'){
      const prev=this.get('prefs','user');
      check((prev?.revision??0)===cmd.revision,'preference_conflict',409);
      const preferences={revision:cmd.revision+1,values:prefs(cmd.values),updatedAt:now};
      this.put('prefs','user',preferences);
      return {preferences};
    }
    check(key(id),'invalid_conversation');
    const prev=this.get('chat',id);
    if(action==='messages'){
      check(prev&&!prev.deleted,'missing_conversation',404);
      const after=cmd.after??0;
      check(Number.isSafeInteger(after)&&after>=0);
      const page=this.exec('SELECT rowid AS seq,value FROM records WHERE kind=? AND rowid>? ORDER BY rowid LIMIT 51','msg:'+id,after);
      return {messages:page.slice(0,50).map(r=>read(r.value)),after:page[Math.min(page.length,50)-1]?.seq??after,more:page.length>50,revision:prev.revision};
    }
    if(prev?.deleted){
      check(action==='remove','conversation_deleted',409);
      return {item:prev};
    }
    const revision=prev?.revision??0;
    check(revision===cmd.revision,'conversation_conflict',409);
    let item={id,revision:revision+1,updatedAt:now};
    if(action==='remove'){
      this.exec('DELETE FROM records WHERE kind=?','msg:'+id);
      item.deleted=true;
    }else{
      check(action==='save'&&Array.isArray(cmd.messages)&&cmd.messages.length<=50);
      let count=prev?.count??0;
      for(const m of cmd.messages){
        const next=message(m);
        const old=this.get('msg:'+id,m.id);
        if(old)check(encode(old)===encode(next),'message_conflict',409);
        else{this.put('msg:'+id,m.id,next);count++}
      }
      item={...item,count,title:clean(cmd.title,320),archived:cmd.archived===true,
        createdAt:prev?.createdAt??(Number.isSafeInteger(cmd.ts)?cmd.ts:now),
        lang:cmd.lang==='pt'?'pt':'en',summary:clean(cmd.summary||'',2000),
        draft:cmd.draft?{topic:clean(cmd.draft.topic,400),expiresAt:cmd.draft.expiresAt}:null};
      if(item.draft)check(Number.isSafeInteger(item.draft.expiresAt)&&item.draft.expiresAt<=now+day);
      if(prev&&count===prev.count&&['title','archived','lang','summary','draft'].every(k=>encode(prev[k])===encode(item[k])))
        return {item:prev};
    }
    this.put('chat',id,item);this.event('memory',id,{});
    return {item};
  }
  run(cmd,who,now){
    const action=cmd.action;
    if(action==='health')return {schema:1,storage:'sqlite',ready:this.exec("SELECT COUNT(*) n FROM sqlite_master WHERE name='records'")[0].n===1};
    check(who?.session,'session_required',401);
    if(['save','remove','changes','messages','preferences'].includes(action))return this.memory(cmd,now);
    if(['configure','permissions','revoke','revokeAll'].includes(action))return this.permissions(cmd,who,now);
    if(action==='trace'){
      const {requestId,provider,model,events,elapsed}=cmd;
      check(key(requestId)&&key(provider)&&key(model)&&Array.isArray(events));
      this.event('trace',requestId,{at:now,provider,model,events,elapsed});
      this.exec("DELETE FROM events WHERE kind='trace' AND seq<(SELECT seq FROM events WHERE kind='trace' ORDER BY seq DESC LIMIT 1 OFFSET 99)");
      return {};
    }
    if(action==='traces')return {traces:this.exec("SELECT ref,data FROM events WHERE kind='trace' ORDER BY seq DESC LIMIT 20")
      .map(r=>({requestId:r.ref,...read(r.data)})).filter(r=>r.at>now-7*day)};
    return this.ledger(cmd,who,now);
  }
  async fetch(request){
    try{
      const {command,actor}=await request.json();
      const result=this.store.transactionSync(()=>this.run(command,actor,Date.now()));
      return Response.json({ok:true,...result});
    }catch(e){
      const known=[400,401,403,404,409].includes(e.status);
      return Response.json({ok:false,error:known?e.message:'storage_unavailable'},{status:known?e.status:503});
    }
  }
}
export default {fetch:()=>new Response(null,{status:404})};
