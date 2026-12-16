/* Document controls are created by the application only. Neither imported
 * content nor synchronized messages supply event handlers or authorization. */
(function(w){
  'use strict';
  const B=w.AgentDocumentBatch,F=w.AgentFinance;
  const safe=x=>String(x??'').replace(/[<>&"']/g,c=>'&#'+c.charCodeAt(0)+';');
  const button=(action,label,main=false)=>'<button type="button" class="aut-act '+(main?'primary':'')+
    '" data-pay="'+action+'">'+safe(label)+'</button>';
  const field=(k,v)=>'<div class="aut-rc-row"><span class="aut-rl">'+safe(k)+'</span><span class="aut-rv">'+safe(v)+'</span></div>';
  const input=(k,label,value,type='text',list='')=>'<label>'+safe(label)+'<input type="'+type+'" data-field="'+k+
    '" value="'+safe(value)+'" '+list+'></label>';
  const select=(k,label,options,value)=>'<label>'+label+'<select data-field="'+k+'">'+Object.entries(options).map(
    ([id,title])=>'<option value="'+id+'" '+(id===value?'selected':'')+'>'+title+'</option>').join('')+'</select></label>';
  const names={review:'Review batch in chat',execute:'Execute Now',schedule:'Schedule',recurring:'Recurring',
    payroll:'Payroll',crosschain:'Crosschain',swap_pay:'Swap & Pay'};
  const actions=(...buttons)=>'<div class="aut-act-bar">'+buttons.join('')+'</div>';
  const method='Sequential Circle Wallet Payments';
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
    const originalTitle=summary?.previousElementSibling;
    let d=display.edits?structuredClone(display.edits):original(),version=0,review=null,busy=false,mode='summary',detail='',warning='';
    const valid=()=>host.isConnected&&ctx.current()&&doc.scope===F.scope()&&d.chatId===ctx.chatId&&d.documentId===id;
    function save(){
      display.edits=display.batchId?undefined:structuredClone(d);
      ctx.save();
    }
    function show(){
      if(!host.isConnected)return;
      if(!valid()){
        host.innerHTML='<p>Account or network changed. Reopen this conversation.</p>';
        if(summary)summary.hidden=true;
        return;
      }
      if(summary)summary.hidden=mode!=='summary'||!!display.batchId;
      if(originalTitle)originalTitle.hidden=summary.hidden;
      const scroller=host.closest('#aut-messages');
      const reset=host.querySelector('.doc-lines')?.scrollTop||0;
      const message='<p role="status" aria-live="polite">'+safe(warning)+'</p>';
      if(display.batchId){
        try{
          const s=B.current(display.batchId),b=s.batch,t=b.terms;
          const paid=b.items.filter(i=>i.status==='confirmed').length;
          const pending=b.items.some(B.uncertain);
          host.innerHTML='<div class="aut-rc"><div class="aut-rc-body"><b>SEQUENTIAL PAYMENT BATCH</b>'+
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
        }catch{host.innerHTML='<p>Batch unavailable for this account. Check Schedule before importing again.</p>'+button('schedules','View Schedule');}
      }else if(mode==='summary'){
        host.innerHTML=message;
      }else if(mode==='cancelled'){
        host.innerHTML='<p>Draft cancelled. No payment submitted.</p>'+button('back','Back');
      }else if(mode==='other'){
        host.innerHTML='<div class="aut-rc"><div class="aut-rc-body"><b>'+names[d.mode]+'</b>'+
          field('Payments',d.rows.length)+field('Destination networks',[...new Set(d.rows.map(r=>r.network))].join(', '))+
          rowsHTML(d.rows)+'<p>Review the destination and route before continuing. No conversion or transfer has been made.</p>'+message+
          '</div>'+actions(button('legacy',d.mode==='crosschain'?'Review cross-chain execution':d.mode==='swap_pay'?'Open Swap':'Continue to review'),button('back','Back'),button('discard','Cancel'))+'</div>';
      }else{
        let total='Check selected payments';
        try{total=fmt(F.totals(B.rowsOf(d.rows)));}catch{}
        const duplicates=new Set(d.rows.filter(r=>r.selected).map(r=>r.addr.toLowerCase())).size<d.rows.filter(r=>r.selected).length;
        const contacts=(w.RecipientRegistry?.list?.()||[]).map(r=>'<option value="'+safe(r.addr||r.address)+'">'+safe(r.name)+'</option>').join('');
        host.innerHTML='<div class="aut-rc"><div class="aut-rc-body"><b>'+names[d.mode]+'</b>'+
          field('Execution method',method)+field('Source','Circle AI Smart Wallet · Arc Mainnet 5042')+
          field('Payment total',total)+field('Selected',d.rows.filter(r=>r.selected).length)+
          (duplicates?'<p>Repeated address. Each selected row is a separate transfer. Verify every line.</p>':'')+
          (mode==='edit'?editRows(d)+'<datalist id="doc-contacts">'+contacts+'</datalist>'+button('add','Add recipient'):
            options(d)+(review?reviewHTML(review):rowsHTML(d.rows.filter(r=>r.selected))))+
          (busy?'<p>Checking wallet, balances and authorization…</p>':'')+message+'</div>'+
          actions(...(busy?[]:mode==='edit'?[button('apply','Recalculate',true)]:[
            ...(d.mode==='review'?['execute','schedule','recurring','payroll'].map(k=>button(k,names[k],k==='execute')):[]),
            button('edit','Edit'),button('calculate',review?'Refresh balance':'Review payments',true),
            review&&!review.issue&&d.mode!=='review'?button('confirm',d.mode==='execute'?'Confirm payments':'Confirm and Schedule',true):'',
            button('permissions','Permission Center'),d.mode==='review'?button('v4','Review Multisend V4'):''
          ]),button('back','Back'),button('discard','Cancel'))+'</div>';
        for(const el of host.querySelectorAll('input,select'))el.disabled=busy||!!review;
      }
      const lines=host.querySelector('.doc-lines');if(lines)lines.scrollTop=reset;
      if(scroller&&mode!=='summary'&&!display.batchId&&mode!=='edit')scroller.scrollTop=scroller.scrollHeight;
    }
    function setMode(key){
      d.mode=key;
      if(key==='recurring'&&d.freq==='once')d.freq='weekly';
      if(key==='schedule'||key==='execute'||key==='payroll')d.freq='once';
      mode='form';
    }
    async function run(key,node){
      if(!valid()){show();return;}
      if(busy&&!['back','discard'].includes(key))return;
      ctx.select();warning='';
      if(key==='queue'){showPage('queue');renderQueue();return;}
      if(key==='schedules'){showPage('schedule');schSetFilter('all');return;}
      if(key==='permissions'){await w.AgentPayment.open('chat');return;}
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
          if(key==='resume')w.AgentScheduleExecutor.start();
          detail='';
        }else if(key==='editSchedule'){
          const s=B.current(display.batchId),t=s.batch.terms;
          if(s.status!=='Paused'||!s.batch.items.every(x=>['waiting','prepared'].includes(x.status)))throw Error('Pause before editing.');
          const c=t.cal;
          d={...original(),rows:t.rows.map(r=>({...r,selected:true})),name:t.name,mode:t.mode,period:t.period,reference:t.reference,
            replace:s.id,repeat:crypto.randomUUID(),freq:c.freq,zone:c.zone,interval:c.interval,max:c.max||'',end:c.end||'',
            wall:c.startAt?new Date(w.AutonomaConversation.localParts(Date.parse(c.startAt),c.zone)).toISOString().slice(0,16):''};
          display.batchId=null;mode='form';review=null;
          warning='The previous schedule stays paused until you confirm its replacement.';save();
        }else if(key==='refresh'){
          const s=B.current(display.batchId);
          if(s.batch.items.some(B.uncertain))await w.AgentScheduleExecutor.runDocumentBatch(s.id);
          warning='Status refreshed.';
        }else detail=key===detail?'':key;
        return show();
      }
      const ticket=++version,live=()=>ticket===version&&valid();
      if(key==='discard'||key==='back'){
        busy=false;
        if(d.replace&&key==='discard'){display.batchId=d.replace;mode='summary';}
        else mode=key==='discard'?'cancelled':mode==='edit'||review&&d.mode!=='review'?'form':'summary';
        if(key==='discard')d=original();
        review=null;save();show();return;
      }
      if(key==='confirm'){
        if(!node||!review||mode!=='form'||d.mode==='review'||review.issue)throw Error('Review payments first.');
        busy=true;show();
        const saved=await B.commit(d,review,live);
        display.batchId=saved.id;busy=false;review=null;save();show();
        w.AgentScheduleExecutor.start();
        if(!saved.batch.terms.cal.startAt&&saved.status==='Active')await w.AgentScheduleExecutor.runDocumentBatch(saved.id);
        if(valid())show();
        return;
      }
      review=null;
      if(key==='v4'||key==='legacy'){
        if(!node)return;
        if(key==='v4'&&JSON.stringify(d.rows)!==JSON.stringify(original().rows))
          throw Error('Review the original file again before switching methods. Unsaved edits do not transfer.');
        ctx.other(key==='v4'?'review':d.mode);return;
      }
      if(key==='edit'){mode='edit';}
      else if(key==='add'){d.rows.push({addr:'',token:'USDC',amount:'',selected:true,network:'Arc_Mainnet'});}
      else if(key==='remove')d.rows.splice(Number(node.closest('[data-line]').dataset.line),1);
      else if(Object.hasOwn(names,key)){
        if(doc.readOnly||doc.previewOnly||doc.format==='pdf'||doc.summary.errors.some(x=>!/duplicate address/i.test(x)))
          throw Error('Correct the reported file errors and import it again.');
        const existing=ctx.alternative();
        if(existing){warning='This file already has a Multisend review. Return to that review.';show();return;}
        setMode(key);
        if(key==='crosschain'||key==='swap_pay'||d.rows.some(r=>r.network!=='Arc_Mainnet'))mode='other';
      }
      if(key==='apply'){
        B.rowsOf(d.rows);mode='form';
      }
      save();
      if(mode==='form'&&(['review','execute','calculate'].includes(key)||key==='apply'&&['review','execute'].includes(d.mode))){
        if(d.mode==='payroll'&&(!d.period||!d.reference.trim()))throw Error('Enter a payroll reference and pay period.');
        busy=true;show();
        let result;
        try{result=await B.review(structuredClone(d));}
        finally{if(live())busy=false;}
        if(!live())return;
        if(result.existing){
          display.batchId=result.existing;save();warning='Matching batch found. No new payment created.';
        }else review=result;
      }
      show();
    }
    function trigger(key,node){
      const task=run(key,node),stamp=version;
      return task.catch(e=>{
        if(stamp!==version)return;
        if(!valid()){show();return;}
        busy=false;review=null;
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
      if(key==='freq')show();
    };
    host.onchange=()=>{if(valid()&&!busy)save();};
    root.addEventListener('click',event=>{
      const node=event.target.closest('button[data-pay]');
      if(!node||!root.contains(node)||!event.isTrusted)return;
      trigger(node.dataset.pay,node);
    });
    async function talk(text){
      const s=text.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
      const pt=/\b(agende|agendar|para|esses|esses|essa|minha|minutos|horas|nao|mostre|total de|quanto|quantas|altere|pagamentos|faca|abra|cancele|quero|folha|use minha|coloque|deixe|destinatario|planilha|pessoas|recibos|fila|agora)\b/.test(s);
      const t=(a,b)=>pt?a:b;
      if(!valid())return;
      if(/\b(?:abra|open|view)\b.*\b(?:fila|queue)\b/.test(s)){
        await trigger('queue');return t('Abri a fila de pagamentos.','Opened the payment queue.');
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
    host.controller={select:ctx.select,trigger,talk,update:()=>{if(display.batchId)show();},id:()=>display.batchId};
    show();
  }
  const cells=values=>values.map(x=>'<td>'+safe(x)+'</td>').join('');
  const link=(id,text)=>'<button type="button" class="btn" data-doc-open="'+safe(id)+'">'+text+'</button>';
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
