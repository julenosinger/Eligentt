/* Document controls are created by the application only. Neither imported
 * content nor synchronized messages supply event handlers or authorization. */
(function(w){
  'use strict';
  const B=w.AgentDocumentBatch,F=w.AgentFinance;
  const safe=x=>String(x??'').replace(/[<>&"']/g,c=>'&#'+c.charCodeAt(0)+';');
  const button=(action,label,main=false,icon='')=>'<button type="button" class="aut-act '+(action==='confirm'?'confirm':main?'primary':'')+
    '" data-pay="'+action+'">'+(icon?'<i aria-hidden="true" class="ti ti-'+icon+'"></i>':'')+safe(label)+'</button>';
  const field=(k,v)=>'<div class="aut-rc-row"><span class="aut-rl">'+safe(k)+'</span><span class="aut-rv">'+safe(v)+'</span></div>';
  const input=(k,label,value,type='text',list='')=>'<label>'+safe(label)+'<input type="'+type+'" data-field="'+k+
    '" value="'+safe(value)+'" '+list+'></label>';
  const select=(k,label,options,value)=>'<label>'+label+'<select data-field="'+k+'">'+Object.entries(options).map(
    ([id,title])=>'<option value="'+id+'" '+(id===value?'selected':'')+'>'+title+'</option>').join('')+'</select></label>';
  const names={review:'Review batch in chat',execute:'Execute Now',schedule:'Schedule',recurring:'Recurring',
    payroll:'Payroll',crosschain:'Crosschain',swap_pay:'Swap & Pay'};
  const actions=(...buttons)=>'<div class="aut-act-bar">'+buttons.join('')+'</div>';
  const fmt=o=>Object.entries(o).map(([k,v])=>F.scheduleAmount(v)+' '+k).join(' · ');
  const when=(iso,zone)=>iso?new Date(iso).toLocaleString('en-US',{timeZone:zone})+' · '+zone:'Now';
  const status=s=>B.task(s).progressLabel;
  const notice='Keep this application open, connected and signed in. Suspended tabs can delay execution.';
  const ongoing=s=>['Active','Paused'].includes(s.status)&&!s.batch.cancelled;
  const rowsHTML=(rows,items=[],gas=[])=>'<ol class="doc-lines">'+rows.map((r,i)=>{
    const x=items[i],h=x?.receipt?.hash;
    return '<li>'+safe(r.name)+' '+safe(r.addr)+'<br><b>'+safe(r.amount)+' '+safe(r.token)+'</b>'+
      (gas[i]?' · Gas ≤ '+F.format(BigInt(gas[i]),18)+' USDC':'')+
      (x?' · '+safe(x.status)+(x.reason?' · '+safe(x.reason):''):'')+
      (/^0x[a-f0-9]{64}$/i.test(h)?' · <a target="_blank" rel="noopener noreferrer" href="https://explorer.arc.io/tx/'+h+'">Receipt · '+safe(x.receipt.block)+'</a>':'')+'</li>';
  }).join('')+'</ol>';
  const editRows=d=>'<div class="doc-lines">'+d.rows.map((r,i)=>'<div class="doc-edit" data-line="'+i+'">'+
    '<label><input type="checkbox" data-field="selected" '+(r.selected===false?'':'checked')+'> Payment '+(i+1)+'</label>'+
    input('name','Name',r.name)+input('addr','Recipient address',r.addr,'text','list="doc-contacts"')+
    input('amount','Amount',r.amount,'text','inputmode="decimal"')+
    select('token','Asset',{USDC:'USDC',EURC:'EURC',cirBTC:'cirBTC'},r.token)+button('remove','Remove')+'</div>').join('')+'</div>';
  function options(d){
    const repeat=d.mode==='recurring'||d.mode==='payroll';
    const recurring=repeat&&d.freq!=='once';
    const scheduled=repeat||d.mode==='schedule';
    return (scheduled?'<div class="doc-form">'+input('name','Schedule name',d.name)+
      (d.mode==='payroll'?input('reference','Payment reference',d.reference)+input('period','Pay period',d.period,'month'):'')+
      input('date','Start date',d.wall.slice(0,10),'date')+input('time','Time',d.wall.slice(11),'time')+
      input('zone','Timezone',d.zone)+(repeat?select('freq','Frequency',{...(d.mode==='payroll'?{once:'Once'}:{}),
        daily:'Daily',weekly:'Weekly',biweekly:'Every two weeks',monthly:'Monthly',custom:'Custom interval'},d.freq):'')+
      (d.freq==='custom'?input('interval','Interval in days',d.interval,'number','min="1"'):'')+
      (recurring?input('max','Maximum executions',d.max,'number','min="1"')+input('end','End date',d.end,'date'):'')+'</div>':'')+
      (scheduled?'<p>'+notice+'</p>':'');
  }
  function reviewHTML(x){
    const {money:m,terms:t}=x;
    const n=B.count(t.cal);
    const total=n&&Object.fromEntries(Object.entries(m.required).map(([k,v])=>[k,F.format(F.atomic(v,18)*BigInt(n),18)]));
    return field('Individual Circle wallet',t.owner.address)+field('Recipients / transfers',t.rows.length)+
      field('Payment total · net',fmt(m.amounts))+field('Platform fee','No separate fee on direct transfers')+
      field('Estimated network budget',F.format(BigInt(m.gas),18)+' USDC')+field('Total required',fmt(m.required))+
      field('Available before gas',fmt(m.available))+field('Native USDC · includes ERC-20 view',F.format(BigInt(m.native),18)+' USDC')+field('Allocated',fmt(m.allocated))+
      field('Native reserve',F.format(BigInt(m.reserve),18)+' USDC')+field('Estimated remaining',fmt(m.remaining))+
      field('Next execution',when(t.cal.startAt,t.cal.zone))+field('Frequency',t.cal.freq==='custom'?'Every '+t.cal.interval+' days':t.cal.freq)+
      (t.cal.freq!=='once'?field('Occurrences',n||'Until cancelled')+field('Estimated total cost',n?fmt(total):'Open-ended')+
        field('Ends',t.cal.end||'Per settings'):'')+
      (t.mode==='payroll'?field('Payroll',t.reference+' · '+t.period):'')+
      field('Authorization',x.issue||'Active · '+(t.cal.startAt?'scheduled':'payment')+(t.cal.freq==='once'?'':' · recurring'))+
      (t.grant?field('Permission',t.grant)+field('Grant limit',x.limit||'Per permission')+field('Maximum uses',x.uses||'Per permission')+
        field('Valid until',when(t.expiresAt,t.cal.zone)):'')+
      '<p>Each transfer is independent. Partial completion is possible. Limits, gas and permission are checked again before each transfer.</p>'+
      rowsHTML(t.rows,[],t.gas);
  }
  function mount(root,doc,ctx){
    const id=doc.requestId,summary=root.querySelector('.aut-rc');
    const host=document.createElement('div');
    host.className='aut-doc';host.dataset.documentId=id;root.appendChild(host);
    const display=ctx.message;
    const original=()=>({scope:doc.scope,chatId:ctx.chatId,documentId:id,repeat:doc.repeat,name:'Circle payments',mode:'review',
      wall:'',zone:w.AutonomaConversation.timezone(),freq:'once',interval:'',max:'',end:'',reference:'',period:'',
      rows:doc.rows.map(r=>({name:r.name||r.note||'',addr:r.address,amount:r._amount,token:r._token,network:r._chain,selected:true}))});
    // Keep the imported analysis mounted for the lifetime of its message.
    // Detach stale controls instead of hiding the evidence behind the review.
    const controls=summary.querySelector('.aut-document-actions');
    const footer=controls?.parentElement;
    const history=document.createElement('div');
    history.className='aut-document-history';
    host.before(history);
    if(display.localFile?.name){
      const file=document.createElement('div');
      file.textContent=display.localFile.name;
      file.style.overflowWrap='anywhere';
      summary.before(file);
    }
    let d=display.edits?structuredClone(display.edits):original(),version=0,review=null,busy=false,mode='summary',detail='',warning='';
    const valid=()=>host.isConnected&&ctx.current()&&doc.scope===F.scope()&&d.chatId===ctx.chatId&&d.documentId===id;
    if(display.scheduleResult||display.batchId)doc.locked=true;
    const states=['summary','pick','form','edit','review','cancelled','other'];
    const ui=display.documentView;
    if(ui?.version===1&&!doc.locked&&states.includes(ui.mode))mode=ui.mode;
    let beforeEdit=mode==='edit'?ui?.beforeEdit:null;
    const R=ctx.R,trail=structuredClone(ui?.trail||[]);
    function save(pending){
      // The view stores navigation and normalized input only. A confirmation
      // cannot be restored without a fresh review for this account.
      display.documentView={version:1,mode:states.includes(mode)?mode:'summary',
        trail:structuredClone(trail),beforeEdit:mode==='edit'?structuredClone(beforeEdit):undefined};
      display.editedAt=Date.now();
      display.edits=display.batchId?undefined:structuredClone(d);
      // Only retain the user's time choice. Live permissions, callbacks and
      // the review seal are always obtained again after a chat is restored.
      if(pending)display.reviewTime=structuredClone(pending);
      else if(mode==='confirm'&&review&&!doc.locked)display.reviewTime=structuredClone(review.terms.cal);
      else delete display.reviewTime;
      ctx.save();
    }

    const local=(at,zone)=>new Intl.DateTimeFormat('en-US',{timeZone:zone,month:'2-digit',day:'2-digit',
      year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(at)).replace(',','');
    const back=()=>button('back','Back',false,'arrow-left');
    const routeButtons=()=>['execute','schedule','recurring','payroll'].map(k=>button(k,names[k],k==='execute'));
    function step(message){
      const note=busy?'<div role="status">Checking wallet, balances and authorization…</div>':message;
      const done=display.scheduleResult;
      if(done){
        const ok=done.created>0&&!done.failed&&!done.skipped;
        return R.intro(ok?'Payments scheduled.':done.created?'Some payments were scheduled.':'No new schedules created.')+
          R.card(R.head(ok?'check':'alert-triangle',ok?'Scheduled':'Check Schedule',
            {text:ok?'Complete':done.failed?'Incomplete':'Already scheduled',cls:ok?'live':'pending'}),
          R.row('Created',done.created,'green')+R.row('Failed',done.failed,done.failed?'red':'')+
          R.row('Skipped',done.skipped,done.skipped?'yellow':'')+R.row('For',local(done.at,done.zone),'blue')+
          (done.failed?'<p>Storage or schedule conflict. Check the saved payments before retrying.</p>':''),
          actions(button('schedules','View Schedules',true,'external-link'),!done.created&&!done.skipped?back():''));
      }
      if(mode==='edit'){
        const contacts=(w.RecipientRegistry?.list?.()||[]).map(r=>'<option value="'+safe(r.addr||r.address)+'">'+safe(r.name)+'</option>').join('');
        return R.card(R.head('edit','Edit payments'),editRows(d)+'<datalist id="doc-contacts">'+contacts+'</datalist>'+
          button('add','Add recipient')+note,actions(button('apply','Recalculate',true),back()));
      }
      const rows=B.rowsOf(d.rows),n=rows.length,label=n+' payment'+(n===1?'':'s');
      const totals=Object.entries(F.totals(rows));
      const repeated=new Set(rows.map(r=>r.addr)).size<n;
      const total=totals.map(([k,v])=>v+' '+k).join(' · ');
      const breakdown=R.row('Total',total,'green')+R.sep()+R.section('Totals by token')+
        totals.map(([k,v])=>R.row('· '+k,v,'green')).join('')+R.sep()+R.section('Totals by network')+
        R.row('· Arc Mainnet',totals.length===1?totals[0][1]:total,'purple')+
        (repeated?'<p>Repeated address. Each selected row is a separate payment. Check every line.</p>':'');
      const badge={text:label,cls:'live'};
      if(mode==='resume'&&display.reviewTime){
        const cal=display.reviewTime;
        const timing=cal.shortcut==='now'?'60 seconds after confirmation':local(cal.startAt,cal.zone);
        return R.card(R.head('calendar-event','Schedule Summary',badge),breakdown+
          '<details><summary>'+R.row('Scheduled for',timing,'blue')+'</summary>'+rowsHTML(rows)+'</details>'+
          '<p>Check the wallet, time and authorization again before scheduling.</p>'+note,
          actions(button('recheck','Review payments',true),back()));
      }
      if(mode==='pick'){
        return R.intro('When should I schedule '+(n===1?'this payment':'these <strong>'+n+'</strong> payments')+'?')+
          R.card(R.head('calendar-event','Schedule Batch',badge),breakdown+note,
            actions(button('now','Execute Now',true,'bolt'),button('m30','In 30 minutes',false,'clock'),
              button('h1','In 1 hour',false,'clock'),button('d1','In 1 day',false,'calendar'),
              button('custom','Custom date and time',false,'calendar-time'),back()));
      }
      if(mode==='confirm'&&review){
        const t=review.terms,c=t.cal,once=c.freq==='once',pay=t.mode==='payroll';
        const how=c.freq==='custom'?'Every '+c.interval+' days':c.freq;
        const timing=c.shortcut==='now'?'60 seconds after confirmation':local(c.startAt,c.zone);
        const label=pay?'Payroll':once?'One-time':'Recurring';
        const details=(!once?R.row('Frequency',how)+R.row('Occurrences',B.count(c)||'Until cancelled')+
          (c.end?R.row('Ends',safe(c.end)):''):'')+(pay?R.row('Payroll',safe(t.reference+' · '+t.period)):'');
        return R.intro(once&&!pay?'Confirm the one-time schedule:':'Confirm the '+label.toLowerCase()+' schedule:')+
          R.card(R.head('calendar-event','Schedule Summary',{text:label,cls:'live'}),
            R.row('Payments',n,'green')+breakdown+details+
            '<details><summary title="Payment details" style="display:block;cursor:pointer">'+
              R.row('Scheduled for',timing+' <i class="ti ti-chevron-down" aria-label="Payment details"></i>','blue')+
            '</summary>'+reviewHTML(review)+'</details>'+
            (!c.shortcut?R.row('Timezone',safe(c.zone)):'')+
            (review.issue?R.row('Review required',safe(review.issue),'yellow'):'')+note,
            actions(...(busy?[]:review.issue?[button('permissions','Permission Center')]:
              [button('confirm','Confirm and Schedule',true,'check')]),back()));
      }
      if(mode==='review'){
        return R.card(R.head('list','Review batch in chat',badge),breakdown+rowsHTML(rows)+note,
          actions(...routeButtons(),button('edit','Edit'),button('v4','Review Multisend V4'),back(),button('discard','Cancel')));
      }
      const payroll=d.mode==='payroll';
      return R.intro(payroll?'Review the payroll and choose a date:':d.mode==='recurring'?
        'How often should these payments repeat?':'Choose a future date and time:')+
        R.card(R.head(payroll?'briefcase':d.mode==='recurring'?'repeat':'calendar-time',
          payroll?'Payroll':d.mode==='recurring'?'Recurring Schedule':'Custom Date and Time',badge),
          breakdown+(payroll?rowsHTML(rows):'')+options(d)+note,
          actions(...(busy?[]:[button('calculate','Review payments',true),button('edit','Edit')]),back(),button('discard','Cancel')));
    }
    function show(){
      if(!host.isConnected)return;
      if(!valid())return;
      const restore=w.AgentChatView.hold(host.closest('#aut-messages'));
      const next=document.createElement('template');
      const initial=mode==='summary'&&!display.batchId&&!display.scheduleResult;
      const edited=initial&&JSON.stringify(original().rows)!==JSON.stringify(d.rows);
      if(controls){
        if(!initial||edited)controls.remove();
        else if(!controls.isConnected)footer.append(controls);
      }
      // Reconstruct only inert history from the existing scoped draft. Never
      // serialize a permission decision, an executable button or a review seal.
      const past=document.createElement('template'),done=display.scheduleResult;
      if((mode!=='pick'||done)&&trail.some(s=>s.mode==='pick')){
        past.innerHTML=R.card(R.head('calendar-event','Schedule Batch'),
          R.row('Payments',d.rows.filter(r=>r.selected).length)+R.row('Network','Arc Mainnet'));
      }
      if(done){
        const rows=d.rows.filter(r=>r.selected);
        past.innerHTML+=R.card(R.head('calendar-event','Schedule Summary'),
          R.row('Payments',rows.length)+R.row('Total',safe(fmt(F.totals(rows))))+
          R.row('Scheduled for',local(done.at,done.zone),'blue'));
      }
      w.AgentChatView.patch(history,past.content);
      const reset=host.querySelector('.doc-lines')?.scrollTop||0;
      const message=warning?'<p role="status" aria-live="polite">'+safe(warning)+'</p>':'';
      if(display.batchId){
        try{
          const s=B.current(display.batchId),b=s.batch,t=b.terms;
          const paid=b.items.filter(i=>i.status==='confirmed').length;
          const pending=b.items.some(B.uncertain);
          next.innerHTML='<div class="aut-rc"><div class="aut-rc-body"><b>SEQUENTIAL PAYMENT BATCH</b>'+
            field('Circle AI Smart Wallet',t.owner.address)+field('Network','Arc Mainnet · 5042')+field('Payment total',fmt(F.totals(t.rows)))+
            field('Progress',paid+' of '+t.rows.length+' confirmed')+field('State',(paid&&paid<t.rows.length?'Partial · ':'')+s.status+' · '+b.phase)+
            field('Completed occurrences',s.execCount)+(s.nextRun&&ongoing(s)?field('Next',when(s.nextRun,t.cal.zone)):'')+
            rowsHTML(t.rows,b.items)+(detail==='details'?field('Batch',s.id)+field('Scope',t.mode+' · '+t.cal.freq)+
              field('Reference',t.reference+' '+t.period)+field('Authorized until',when(t.expiresAt,t.cal.zone))+
              b.items.map(x=>field('Row '+x.rowId,x.key+' · '+(x.providerId||x.reason||x.status))).join(''):'')+
            (detail==='receipts'?'<h4>Receipts</h4>'+([...s.executionHistory.flatMap(h=>h.rows),...b.items]
              .filter((x,i,a)=>x.receipt&&a.findIndex(y=>y.key===x.key)===i).map(i=>field('Block '+i.receipt.block,i.receipt.hash)).join('')||
              'No confirmed receipts yet.'):'')+
            (detail==='cancel'?'<p>Submitted transfers still need reconciliation. Future occurrences will stop.</p>'+
              actions(button('yesCancel','Confirm cancellation'),button('close','Back')):'')+
            (ongoing(s)?'<p>'+notice+'</p>':'')+message+'</div>'+
            actions(button('queue','View Queue'),button('schedules','View Schedule'),button('details','View Details'),
              button('receipts','View Receipts'),button('refresh','Refresh'),ongoing(s)?button('cancel','Cancel Remaining'):'',
              ongoing(s)&&!pending?button(s.status==='Paused'?'resume':'pause',s.status==='Paused'?'Resume':'Pause'):'',
              s.status==='Paused'&&b.items.every(i=>i.status==='waiting')?button('editSchedule','Edit schedule'):'',
              button('permissions','Permission Center'),button('template','Save as Template'),
              !pending&&['Cancelled','Failed'].includes(s.status)&&b.items.some(i=>['waiting','prepared','cancelled'].includes(i.status))?
                button('remaining','Review unsent only'):'',
              !pending&&['Cancelled','Completed','Failed'].includes(s.status)?button('repeat','New separate batch'):'')+'</div>';
        }catch{next.innerHTML='<p>Batch unavailable for this account. Check Schedule before importing again.</p>'+button('schedules','View Schedule');}
      }else if(mode==='summary'&&!display.scheduleResult){
        next.innerHTML=message;
        if(edited){
          try{
            next.innerHTML+=ctx.analysis(B.rowsOf(d.rows));
          }catch{
            next.innerHTML+=button('edit','Check edits')+button('discard','Discard edits');
          }
        }
      }else if(mode==='cancelled'){
        next.innerHTML='<p>Draft cancelled. No payment submitted.</p>'+button('back','Back');
      }else if(mode==='other'){
        next.innerHTML='<div class="aut-rc"><div class="aut-rc-body"><b>'+names[d.mode]+'</b>'+
          field('Payments',d.rows.length)+field('Destination networks',[...new Set(d.rows.map(r=>r.network))].join(', '))+
          rowsHTML(d.rows)+'<p>Review the destination and route before continuing. No conversion or transfer has been made.</p>'+message+
          '</div>'+actions(button('legacy',d.mode==='crosschain'?'Review cross-chain execution':d.mode==='swap_pay'?'Open Swap':'Continue to review'),button('back','Back'),button('discard','Cancel'))+'</div>';
      }else{
        try{next.innerHTML=step(message);}
        catch(e){next.innerHTML=field('Check document',e.message)+button('edit','Edit')+back();}
        if(busy)for(const el of next.content.querySelectorAll('input,select,button'))el.disabled=mode==='confirm'||el.dataset.pay!=='back';
      }
      const opened=host.querySelector('details')?.open;
      if(opened&&next.content.querySelector('details'))next.content.querySelector('details').open=true;
      if(host.dataset.step===mode)w.AgentChatView.patch(host,next.content);
      else{host.dataset.step=mode;host.replaceChildren(next.content);}
      const lines=host.querySelector('.doc-lines');
      if(lines&&lines.scrollTop!==reset)lines.scrollTop=reset;
      restore();
    }
    function setMode(key){
      d.mode=key;
      if(key==='recurring'&&d.freq==='once')d.freq='weekly';
      if(key==='schedule'||key==='execute'||key==='payroll')d.freq='once';
      mode='form';
    }
    const selected=()=>valid()&&(!ctx.selected||ctx.selected());
    function chooseTime(){
      const prev=trail.pop();
      mode=prev?.mode==='form'?'form':'pick';
      review=null;
      delete display.reviewTime;
      warning=warning?warning+' The scheduled time has passed. Choose a new time.':'Time or permission expired. Choose a future time.';
      save();
    }
    async function recheck(cal,saved=false,failure=''){
      if(!selected()||busy||doc.locked)return;
      const stamp=++version;
      const current=()=>stamp===version&&selected()&&!doc.locked;
      warning=saved?'Permission saved.':failure;
      if(cal.shortcut==='now')cal=B.shortcut('now',cal.zone);
      if(Date.parse(cal.startAt)<=Date.now()){
        chooseTime();show();return;
      }
      busy=true;show();
      try{
        const refreshed=await B.review(structuredClone(d),cal);
        if(!current())return;
        if(refreshed.existing)throw Error('This document already has a schedule. Check Schedule.');
        review=refreshed;mode='confirm';
        if(cal.shortcut!=='now'&&Date.parse(cal.startAt)<=Date.now())chooseTime();
      }catch(e){
        if(!current())return;
        warning+=' '+e.message;
        if(review)review.issue='Review again before scheduling.';
        else mode=cal.shortcut?'pick':'form';
      }finally{
        if(stamp===version){
          busy=false;
          if(valid())show();
        }
      }
    }
    function permissions(){
      if(!review||mode!=='confirm'||!review.coverage)
        return w.AgentPayment.open('chat','',{kind:'history',anchor:host,current:selected});
      const seen=review,stamp=version,source=JSON.stringify(d);
      const current=()=>selected()&&stamp===version&&mode==='confirm'&&seen===review&&
        !doc.locked&&!busy&&JSON.stringify(d)===source;
      return w.AgentPayment.open('chat','',{kind:'document',anchor:host,review:seen,current,
        verify:async()=>{
          const owner=await B.wallet(d.scope);
          if(!current()||JSON.stringify(owner)!==JSON.stringify(seen.terms.owner))
            throw Error('Wallet or document changed. Return to the original review.');
        },
        resume:saved=>current()&&recheck(seen.terms.cal,saved)});
    }

    async function run(key,node){
      if(!valid()){show();return;}
      if(busy&&(mode==='confirm'||key!=='back'))return;
      w.AgentPayment?.dismissDocument();
      ctx.select();warning='';
      if(key==='recheck'&&mode==='resume'&&display.reviewTime)return recheck(display.reviewTime);
      if(key==='queue'){showPage('queue');renderQueue();return;}
      if(key==='schedules'){showPage('schedule');schSetFilter('all');return;}
      if(key==='permissions')return permissions();
      if(key==='template'){scheduleSaveAsTemplate(display.batchId);return;}
      if(display.batchId){
        if(key==='repeat'||key==='remaining'){
          const previous=B.current(display.batchId);
          if(!node||ongoing(previous)||previous.batch.items.some(B.uncertain))throw Error('Reconcile this batch first.');
          if(key==='repeat'&&!w.confirm('Start a new draft with the same recipients? Previously confirmed payments would be paid again.'))return;
          ctx.repeat(previous,key==='remaining');return;
        }
        if(key==='yesCancel'||key==='pause'||key==='resume'){
          B.control(display.batchId,key==='yesCancel'?'cancel':key);
          detail='';
        }else if(key==='editSchedule'){
          const s=B.current(display.batchId),t=s.batch.terms;
          if(s.status!=='Paused'||!s.batch.items.every(x=>['waiting','prepared'].includes(x.status)))throw Error('Pause before editing.');
          const c=t.cal;
          d={...original(),rows:t.rows.map(r=>({...r,selected:true})),name:t.name,mode:t.mode==='execute'?'schedule':t.mode,period:t.period,reference:t.reference,
            replace:s.id,repeat:crypto.randomUUID(),freq:c.freq,zone:c.zone,interval:c.interval,max:c.max||'',end:c.end||'',
            wall:c.startAt?new Date(w.AutonomaConversation.localParts(Date.parse(c.startAt),c.zone)).toISOString().slice(0,16):''};
          display.batchId=null;mode='form';review=null;
          warning='The previous schedule stays paused until you confirm its replacement.';save();
        }else if(key==='refresh'){
          B.current(display.batchId);
          warning='Status refreshed.';
        }else detail=key===detail?'':key;
        return show();
      }
      if(display.scheduleResult){
        if(key!=='back'||display.scheduleResult.created||display.scheduleResult.skipped)return;
        delete display.scheduleResult;
      }
      const ticket=++version,live=()=>ticket===version&&valid();
      if(key==='discard'||key==='back'){
        busy=false;
        if(key==='discard'){
          if(d.replace){display.batchId=d.replace;mode='summary';}
          else mode='cancelled';
          d=original();trail.length=0;
        }else{
          if(mode==='edit'&&beforeEdit)d=beforeEdit;
          const prev=trail.pop();
          mode=prev?.mode||'summary';
          if(prev){d.mode=prev.method;d.freq=prev.freq;}
        }
        review=null;save();show();return;
      }
      if(key==='confirm'){
        if(!node||!review||mode!=='confirm'||review.issue)throw Error('Review payments first.');
        const clickTime=Date.now();
        busy=true;show();
        const result=await B.schedule(structuredClone(d),review,live,clickTime);
        // A user may have switched chats after Schedule accepted the records.
        // Persist only that result in its owner. Never replay the request.
        if(!live()){
          if(ctx.owns?.()){display.scheduleResult=result;delete display.reviewTime;ctx.save();}
          return;
        }
        if(result.created||result.skipped)doc.locked=true;
        display.scheduleResult=result;busy=false;review=null;mode='result';save();show();return;
      }
      review=null;
      const remember=()=>trail.push({mode,method:d.mode,freq:d.freq});
      if(key==='v4'||key==='legacy'){
        if(!node)return;
        if(key==='v4'&&JSON.stringify(d.rows)!==JSON.stringify(original().rows))
          throw Error('Review the original file again before switching methods. Unsaved edits do not transfer.');
        ctx.other(key==='v4'?'review':d.mode);return;
      }
      if(key==='edit'){remember();beforeEdit=structuredClone(d);mode='edit';}
      else if(key==='add'){d.rows.push({addr:'',token:'USDC',amount:'',selected:true,network:'Arc_Mainnet'});}
      else if(key==='remove')d.rows.splice(Number(node.closest('[data-line]').dataset.line),1);
      else if(key==='apply'){
        B.rowsOf(d.rows);
        const prev=trail.pop();
        mode=prev?.mode==='form'?'form':'review';
        if(mode==='review')d.mode='review';
        if(mode==='review'&&!trail.length)trail.push({mode:'summary',method:'review',freq:'once'});
      }else if(Object.hasOwn(names,key)){
        if(doc.readOnly||doc.previewOnly||doc.format==='pdf'||doc.summary.errors.some(x=>!/duplicate address/i.test(x)))
          throw Error('Correct the reported file errors and import it again.');
        if(ctx.alternative())throw Error('This file already has a Multisend review. Return to that review.');
        remember();setMode(key);
        if(key==='crosschain'||key==='swap_pay'||d.rows.some(r=>r.network!=='Arc_Mainnet'))mode='other';
        else if(key==='review')mode='review';
        else if(key==='schedule')mode='pick';
        else if(key==='execute'){mode='pick';d.mode='schedule';key='now';}
      }else if(key==='custom'){remember();mode='form';}
      save();
      if((mode==='pick'&&['now','m30','h1','d1'].includes(key))||(mode==='form'&&key==='calculate')){
        if(d.mode==='payroll'&&(!d.period||!d.reference.trim()))throw Error('Enter a payroll reference and pay period.');
        const cal=mode==='pick'?B.shortcut(key,d.zone):B.calendar(d);
        busy=true;save(cal);show();
        const result=await B.review(structuredClone(d),cal);
        if(!live())return;
        busy=false;
        if(result.existing)throw Error('A matching schedule already exists. Check Schedule.');
        if(key!=='now'||node?.dataset.pay==='now')remember();
        review=result;mode='confirm';save();
      }
      show();
    }
    function trigger(key,node){
      const task=run(key,node),stamp=version;
      return task.catch(e=>{
        if(stamp!==version)return;
        if(!valid()){show();return;}
        if(mode==='confirm'&&review&&!doc.locked){
          const cal=review.terms.cal;
          busy=false;
          return recheck(cal,false,e.message);
        }
        if(mode==='confirm'&&review){
          const prev=trail.pop();
          mode=prev?.mode||'pick';
          if(prev){d.mode=prev.method;d.freq=prev.freq;}
          if(mode==='summary'){mode='pick';d.mode='schedule';}
        }
        busy=false;review=null;save();
        warning=e.message==='time'?'Check date and timezone. Avoid ambiguous or skipped local times.':e.message||'Check the document.';
        show();
      });
    }
    host.oninput=e=>{
      const key=e.target.dataset.field;
      if(!key||busy||!valid()||review)return;
      const line=e.target.closest('[data-line]');
      if(line)d.rows[Number(line.dataset.line)][key]=key==='selected'?e.target.checked:e.target.value;
      else if(key==='date'||key==='time'){
        const read=x=>host.querySelector('[data-field="'+x+'"]').value;
        d.wall=read('date')+'T'+read('time');
      }else if(Object.hasOwn(d,key))d[key]=e.target.value;
      save();
      if(key==='freq')show();
    };

    root.addEventListener('click',event=>{
      const node=event.target.closest('button[data-pay]');
      if(!node||!root.contains(node)||!event.isTrusted)return;
      const before=host.dataset.step;
      trigger(node.dataset.pay,node).then(()=>{
        if(!selected()||before===host.dataset.step||w.AgentPayment?.inlineActive())return;
        const target=mode==='summary'?summary:host;
        const list=host.closest('#aut-messages');
        if(!list)return;
        const bounds=list.getBoundingClientRect(),r=target.getBoundingClientRect();
        if(r.top<bounds.top||r.bottom>bounds.bottom)
          list.scrollTop+=r.top-bounds.top-8;
      });
    });
    async function talk(text){
      const s=text.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
      const pt=/\b(agende|agendar|para|esses|esses|essa|minha|minutos|horas|nao|mostre|total de|quanto|quantas|altere|pagamentos|faca|abra|cancele|quero|folha|use minha|coloque|deixe|destinatario|planilha|pessoas|recibos|fila|agora)\b/.test(s);
      const t=(a,b)=>pt?a:b;
      if(!valid()||busy)return;
      // A new, addressed payment is not a command to repeat a recorded file.
      // Let the normal conversation parser validate the entire instruction.
      if((display.batchId||display.scheduleResult)&&/^(?:pague|pay|send|transfer|envie|mande|transfira|agende|schedule)\b/.test(s)&&
        /\d\s*(?:usdc|eurc|cirbtc)\b.*\b(?:para|pra|to|for)\s+\S/.test(s))return;
      if(/\b(?:abra|open|view)\b.*\b(?:fila|queue)\b/.test(s)){
        await trigger('queue');return t('Abri a fila de pagamentos.','Opened the payment queue.');
      }
      if(display.scheduleResult){
        if(/quantas pessoas|how many.*paid|batch status/.test(s)){
          ScheduleEngine.reload();
          const records=ScheduleEngine.getAll().filter(r=>r.documentPayment?.terms.documentId===id);
          const paid=records.filter(r=>r.executionHistory.some(h=>h.status==='executed')).length;
          return t('Registros com recibo confirmado','Schedules with a confirmed receipt')+' · '+paid+'/'+records.length;
        }
        if(/recibos|receipts|pagamentos|payments|agende|schedule|execute|confirm/.test(s))
          return t('Confira os registros e recibos em Schedule. Nenhum novo pagamento foi solicitado.',
            'Check the records and receipts in Schedule. No new payment requested.');
        return;
      }
      if(display.batchId){
        const item=B.current(display.batchId),b=item.batch;
        if(/^(?:cancele|cancel|stop)\b.*(pagamentos|payments|remaining|restantes)/.test(s)){
          await trigger('cancel');return t('Revise o cancelamento no cartão.','Review cancellation on the card.');
        }
        if(/recibos|receipts/.test(s)){await trigger('receipts');return t('Confira os recibos no lote.','See batch receipts.');}
        if(/pendentes|pending payments|quantas pessoas|quanto ainda falta|how many.*paid|how much.*left|batch status/.test(s)){
          const unpaid=b.terms.rows.filter((_,i)=>b.items[i].status!=='confirmed');
          return t('Confirmados','Confirmed')+' '+(b.items.length-unpaid.length)+'/'+b.items.length+
            (unpaid.length?' · '+t('Sem confirmação','Unconfirmed')+' '+fmt(F.totals(unpaid)):'');
        }
        if(/^(execute|pay now|agende|schedule these|confirm|coloque|pague)\b/.test(s))
          return t('Lote já registrado. Consulte a fila.','Batch already recorded. Check the queue.');
        return;
      }
      if(/^(?:nao|do not|don.t|never)\b|(?:total|quanto).*(?:pagamentos|lote|arquivo|batch|file)|(?:show|mostre).*(?:total|sum)/.test(s)){
        let total;
        try{total=fmt(F.totals(B.rowsOf(d.rows)));}catch{return t('Revise as linhas.','Check the payment rows.');}
        return t('Total dos pagamentos selecionados','Selected payment total')+' · '+total+' · '+t('Nada foi enviado.','Nothing submitted.');
      }
      if(/^(?:altere|change|edit|corrija|adjust)\b.*(?:destinatario|recipient|terceiro|third|linha|row)/.test(s)){
        const i=/terceiro|third/.test(s)?2:Number(s.match(/(?:row|linha|recipient|destinatario) (\d+)/)?.[1])-1;
        await trigger('edit');
        host.querySelector('[data-line="'+i+'"] [data-field="amount"]')?.focus();
        return t('Edite a linha e recalcule antes de confirmar.','Edit the row and recalculate before confirming.');
      }
      if(/^(?:how|what|why|can|could|is|does|como|quando|posso|por que|o que|qual)\b|\?$/.test(s))return;
      let key;
      if(/^(?:transforme|turn|use|make|prepare|create|crie|payroll|folha).*?(?:payroll|folha)/.test(s)||s==='payroll')key='payroll';
      else if(/^(?:agende|agendar|deixe agendado|schedule|execute daqui a|quero pagar amanha|pay tomorrow|execute in)\b/.test(s)&&
        !/0x[a-f0-9]+|\b(?:usdc|eurc|cirbtc)\b/.test(s)){
        let c;
        try{c=B.when(s,d.zone);}catch{return t('Confira o horário e o fuso.','Check the time and timezone.');}
        key=c.freq==='once'?'schedule':'recurring';d.wall=c.wall||'';
        await trigger(key);
        if(c.wall&&mode==='pick')await trigger('custom');
        if(key==='recurring'){d.freq=c.freq;show();save();}
        return c.business?t('Selecione o horário e confira feriados locais.','Select a time and check local holidays.'):
          t('Revise a data, a hora e as permissões no cartão.','Review the date, time and permission on the card.');
      }else if(/^(?:execute agora|execute now|pay now|coloque .*pagamentos na fila|queue these payments|faca um pagamento por vez|pay one at a time)[.!]?$/.test(s))key='execute';
      else if(/^(?:use minha circle wallet|use my circle wallet|review batch|revise o lote)[.!]?$/.test(s))key='review';
      if(key){
        await trigger(key);
        return t('Confira o cartão do lote. Nenhum pagamento foi enviado.','Check the batch card. No payment was sent.');
      }
    }
    if(display.reviewTime&&!doc.locked){
      const cal=display.reviewTime;
      if(!trail.length)trail.push({mode:'summary',method:'review',freq:'once'});
      mode=cal.shortcut?'pick':'form';
      if(cal.shortcut!=='now'&&trail.at(-1).mode!==mode)trail.push({mode,method:d.mode,freq:d.freq});
      if(!selected())mode='resume';
      else queueMicrotask(()=>{if(selected()&&!busy&&!review)recheck(cal);});
    }
    host.controller={select:ctx.select,trigger:key=>trigger(key),talk,
      resume:()=>{
        if(!selected()||doc.locked)return;
        if(display.reviewTime&&!w.AgentPayment?.inlineActive()){
          ++version;busy=false;
          return recheck(display.reviewTime);
        }
        if(busy){++version;busy=false;warning='Check Schedule before continuing.';show();}
      },
      refreshPermission:()=>{
        if(!busy&&selected()&&mode==='confirm'&&review&&!w.AgentPayment?.inlineActive())
          return recheck(review.terms.cal);
      },update:()=>{if(display.batchId)show();},id:()=>display.batchId};
    show();
  }
  const cells=values=>values.map(x=>'<td>'+safe(x)+'</td>').join('');
  const link=(id,text)=>'<button type="button" class="btn" data-doc-open="'+safe(id)+'">'+text+'</button>';
  w.addEventListener('agent:permissions',()=>{
    document.querySelectorAll('#aut-messages .aut-doc').forEach(node=>node.controller?.refreshPermission?.());
  });
  function scheduleRow(s){
    const t=s.batch.terms;
    return '<tr data-sequential>'+cells([s.name,'Circle · Sequential',fmt(F.totals(t.rows)),'Arc Mainnet',s.freq,
      s.nextRun?when(s.nextRun,t.cal.zone):'—',s.execCount,status(s),s.status])+'<td>'+link(s.id,'View Details')+'</td></tr>';
  }
  function queueRow(t){
    return '<tr data-sequential>'+cells([t.id.slice(0,12),'Sequential',t.destination,fmt(F.totals(t.rows)),t.status,t.progressLabel])+
      '<td>'+link(t.id,'View in chat')+'<details><summary>View Details</summary>'+rowsHTML(t.rows,t.rows)+'</details></td></tr>';
  }
  document.addEventListener('click',e=>{
    const btn=e.target.closest?.('[data-doc-open]');
    if(e.isTrusted&&btn?.closest('#sch-tbody,#queue-tbody'))w.autOpenDocumentBatch(btn.dataset.docOpen);
  });
  function refresh(e){
    const s=e.detail?.item||e.detail;
    if(!s?.batch)return;
    for(const el of document.querySelectorAll('#aut-messages .aut-doc'))if(el.controller?.id()===s.id)el.controller.update();
    if(document.querySelector('#page-queue.active'))renderQueue();
  }
  document.addEventListener('SCHEDULE_UPDATED',refresh);
  document.addEventListener('SCHEDULE_CREATED',refresh);
  w.addEventListener('storage',e=>{
    if(e.key!=='arcpay_schedules')return;
    ScheduleEngine.reload();
    if(document.querySelector('#page-queue.active'))renderQueue();
    if(document.querySelector('#page-schedule.active'))renderSchedules();
    for(const el of document.querySelectorAll('#aut-messages .aut-doc'))el.controller?.update();
  });
  w.AgentDocumentView=Object.freeze({mount,button,names,queueRow,scheduleRow});
})(window);
