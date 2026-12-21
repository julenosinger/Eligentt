/* Conversational adapter for existing one-time Circle schedules.
 * Proposals live in the scoped chat. The executor owns the occurrence claim
 * and the only write. No provider text is interpreted as consent. */
(function(w){
  'use strict';
  const C=w.AutonomaConversation,F=w.AgentFinance,P=w.AgentPayment;
  const fold=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const clean=s=>fold(s).replace(/[!?.]+$/,'').replace(/\b(pagamnto|pagameto|pagamneto|pagmto|pgto)\b/g,'pagamento')
    .replace(/\b(agendmento|agendamnto|agendameto)\b/g,'agendamento').replace(/\b(horairo|horaro|horaroi)\b/g,'horario')
    .replace(/\b(colca|colocaa|coloque)\b/g,'coloca').replace(/\b(pra|praa)\b/g,'para').replace(/\bpro\b/g,'para o')
    .replace(/\b(amanah|amanhae|amanhan)\b/g,'amanha').replace(/\b(paymnt|paymet)\b/g,'payment')
    .replace(/\b(schedueld|scheduld|sheduled)\b/g,'scheduled').replace(/\b(reshedule|reschdule)\b/g,'reschedule')
    .replace(/[’]/g,"'");
  const esc=v=>String(v??'').replace(/[&<>"']/g,x=>'&#'+x.charCodeAt(0)+';');
  const intro=s=>'<div class="aut-intro">'+esc(s)+'</div>';
  const prefix=/^(?:(?:na verdade|entao|actually|instead|please|por favor|agora|ok|eu|quero que|quero|vc|voce|pode|poderia|preciso|can you|could you|would you|please|i want to|i need to|i would like to|let's|vamos)[, ]+)+/;
  const edit=/\b(mud[ae]r?|alter[ae]r?|edit[ae]r?|troc(?:a|ar)|troque|coloca[r]?|deix[ae]r?|corrig[ae]|corrij[ae]|pass[ae]r?|remarc(?:a|ar)|remarque|reagend[ae]r?|adi[ae]r?|atras[ae]r?|antecip[ae]r?|(?:re)?ajust[ae]r?|modifiqu?e?|change|switch|edit|correct|modify|set|replace|update|move|reschedule|postpone|delay|push back|bring forward|advance|shift|make it)\b/;
  const subject=/\b(agenda|agendad[oa]s?|agendamentos?|agendei|programad[oa]s?|schedules?|scheduled|upcoming|future|pagamentos?|payments?|transacoes|transfers?)\b/;
  const excluded=/\b(documento?s?|documents?|csv|batch|multisend|lote|recorrente|recurring|payroll|folha|swap|bridge|crosschain|invoice|fatura|x402|wallet permissions|permissoes|autorizacao|permission|contatos salvos|gas reserve|reserva de gas|theme|tema|language|idioma|preferences|preferencias|senha|password|login|every week|toda semana|semanal|mensal|occurrence|ocorrencia)\b/;
  const explicitId=/\bsch-[a-z0-9_-]+\b/i;
  const day=86400000;
  const zoneOf=s=>s.calendar?.zone||C.timezone();
  const local=(ms,zone)=>C.localParts(ms,zone);
  const midnight=ms=>ms-ms%day;
  const when=s=>s.calendar?.startAt||s.nextRun;
  const version=s=>s.scheduleVersion||1;
  const ref=s=>({id:s.id,version:version(s)});
  const same=(s,r)=>!!s&&s.id===r.id&&version(s)===r.version;
  const terms=s=>({amount:s.amount,address:s.address,calendar:{...s.calendar},name:s.name});
  const progress=s=>w.AgentScheduleExecutor.scheduleProgress(s);
  const status=s=>{
    if(s.executionHistory?.[0]?.status==='skipped')return 'Skipped';
    if(!['Active','Paused'].includes(s.status))return s.status;
    const log=progress(s);
    if(log)return ({failed:'Failed',blocked:'Failed',cancelled:'Cancelled',submitted:'Submitted',
      execution_unknown:'Pending verification',awaiting_auth:'Authorization required',retry_pending:'Retry pending'})[log.status]||'Processing';
    return s.advancedAt?'Processing':s.status;
  };
  function rows(){
    if(F.chain()!==5042||!w.AuthManager?.isAuthenticated?.()||!w.CircleAgent?.peekAddress?.())return [];
    const scope=F.scope(),wallet=w.CircleAgent.peekAddress().toLowerCase();
    ScheduleEngine.reload();
    return [...new Map(ScheduleEngine.getAll().filter(s=>s.scope===scope&&
      (!s.agentAddress||s.agentAddress.toLowerCase()===wallet)&&
      (ScheduleEngine.individual(s)||s.documentPayment)).map(s=>[s.id,s])).values()];
  }
  function classify(raw,context=false){
    const s=clean(raw).replace(prefix,'');
    if(excluded.test(s)||/\b(do not|dont|don't|nao (?:quero|mude|troque|cancele|execute|pague|altere)|how (?:do|can) i|como (?:faco|posso)|if i|se eu)\b/.test(s))return null;
    if(/^(?:o que e|o que significa|what is|what's|how does|como funciona) (?:um |uma |a |an |the )?(?:pagamento agendado|scheduled payment|agendamento|schedule)\b/.test(s))return null;
    const direct=subject.test(s)||explicitId.test(s)||context&&/\b(esse|essa|este|ele|dele|isso|it|this|that|his|her)\b/.test(s);
    const query=/^(?:me |voce |meu |my )?(?:quant\w*|exib\w*|mostr\w*|listar?|liste|consult\w*|ver|veja|quais|qual|cade|quando|tem|tenho|resumo|por que|porque|status|historico|como esta|o que|show|tell|list|view|check|find|what|which|why|how much|when|history|details?|detalhes|give|upcoming|agenda$|schedules|schedule$|pagamentos? agendados|agendamentos?|scheduled payments?)\b/.test(s);
    if(!context&&/\b(?:payment history|historico de pagamentos|transaction history|recent payments|pagamentos recentes|last payment)\b/.test(s)&&
       !/\b(?:schedule|scheduled|agendado|agendamento)\b/.test(s))return null;
    if(query&&(subject.test(s)||explicitId.test(s)||direct&&/\b(status|history|historico|falh\w*|fail\w*|when|quando|details|detalhes)\b/.test(s)||/\b(proxim[oa]s?|hoje|amanha|today|tomorrow|this month|este mes|future|upcoming|falhou|failed)\b/.test(s)&&
      /\b(agend\w+|envia\w*|paga\w*|pay|transfer\w*|falhou|failed)\b/.test(s))&&
      !/\b(saldo|balance|taxa|fee|received|recebi|sent|enviei|gastei)\b/.test(s)){
      if(/\b(why|por que|porque|motivo|reason|history|historico)\b/.test(s))return 'history';
      if(/\b(status|detalhes|detail|details|quando|when|ultimo|ultima|last|latest|most recent)\b/.test(s)||explicitId.test(s))return 'details';
      return 'list';
    }
    if(!context&&!direct&&!/\b(schedule|agend\w+|instead of|em vez de)\b/.test(s))return null;
    if(/\b(cancel[ae]r?|cancel|desmarcar?|desmarque|exclua|remove|delete|stop)\b/.test(s))return 'cancel';
    if(/\b(paus[ae]r?|pause|suspend[ae]?|suspender|hold|freeze)\b/.test(s))return 'pause';
    if(/\b(reativ[ae]r?|retom[ae]r?|despaus[ae]r?|resume|unpause|reactivate|restart)\b/.test(s))return 'resume';
    if(/\b(agora|imediatamente|now|right away|immediately)\b/.test(s)&&
       (/\b(execut[ae]r?|execute|antecip[ae]r?|run|bring forward)\b/.test(s)||
        /\b(em vez de|instead of|this payment|esse pagamento|scheduled payment|agendado)\b/.test(s)))return 'now';
    if(edit.test(s)||/^(?:execute|executar|run) (?:daqui|em |in )/.test(s))return 'edit';
    if(explicitId.test(s))return 'details';
    return null;
  }

  function book(){
    const entries=C.contacts(),map=new Map(),byLabel=new Map();
    for(const c of entries){
      for(const label of [c.name,c.alias,c.nickname,c.company,c.businessName,c.name?.split(' ')[0],...(Array.isArray(c.aliases)?c.aliases:[])]){
        if(!label)continue;
        const key=fold(label);
        if(!byLabel.has(key))byLabel.set(key,[]);
        byLabel.get(key).push(c);
      }
    }
    for(const [label,group] of byLabel){
      const item=C.matchContact(label,group);
      if(item.address||item.ambiguous)map.set(label,item);
    }
    return [...map].sort(([a],[b])=>b.length-a.length);
  }
  function contact(text,labels){
    const s=' '+text.replace(/'s\b/g,'').replace(/[,!?]/g,' ')+' ';
    return labels.find(([key])=>s.includes(' '+key+' '))?.[1];
  }
  const contactName=(addr,labels)=>labels.find(([,c])=>c.address?.toLowerCase()===addr?.toLowerCase())?.[1].name;
  function period(s,zone,now){
    const d=new Date(midnight(local(now,zone))),today=+d,y=d.getUTCFullYear(),m=d.getUTCMonth();
    if(/\b(depois de amanha|day after tomorrow)\b/.test(s))return [today+2*day,today+3*day];
    if(/\b(amanha|tomorrow)\b/.test(s))return [today+day,today+2*day];
    if(/\b(hoje|today)\b/.test(s))return [today,today+day];
    if(/\b(semana|week)\b/.test(s)){
      const monday=today-(d.getUTCDay()+6)%7*day+(/proxima|que vem|next/.test(s)?7*day:0);
      return [monday,monday+7*day];
    }
    const weekday=C.weekdays.findIndex(n=>new RegExp('\\b'+n+'\\b').test(s));
    if(weekday>=0)return [weekday%7];
    const numeric=s.match(/\b(\d\d?)\/(\d\d?)\/(\d{4})\b/);
    if(numeric){const t=Date.UTC(+numeric[3],+numeric[2]-1,+numeric[1]);return [t,t+day];}
    const iso=s.match(/\b\d{4}-\d\d-\d\d\b/);
    if(iso){const t=Date.parse(iso[0]);return [t,t+day];}
    const month=C.months.findIndex(n=>new RegExp('\\b'+n+'\\b').test(s));
    const mm=month>=0?month%12:m+(/proximo mes|mes que vem|next month/.test(s)?1:0);
    const year=Number(s.match(/\b20\d\d\b/)?.[0]||y);
    const date=s.match(/\bdia (\d{1,2})\b/)||month>=0&&(s.match(/(\d{1,2}) (?:de )?[a-z]+/i)||s.match(new RegExp(C.months[month]+' (\\d{1,2})\\b')));
    if(date){const t=Date.UTC(year,mm,+date[1]);return [t,t+day];}
    if(month>=0||/\b(mes|month)\b/.test(s))return [Date.UTC(year,mm,1),Date.UTC(year,mm+1,1)];
    return null;
  }
  function pick(input,all,kind,focus,labels,now=Date.now()){
    let s=clean(input),id=s.match(explicitId)?.[0];
    if(id){s=s.replace(id,'');if(explicitId.test(s))return [];}
    const byId=id?all.filter(r=>fold(r.id)===id):all;
    const target=kind==='edit'&&/\b(destinatario|recebedor|beneficiario|recipient|destination|endereco|address)\b/.test(s);
    if(kind==='edit')s=s.split(/\b(?:make it|para|pra|to|for|coloca|por|by|daqui|em|as|at)\b/)[0];
    if(kind==='now')s=s.split(/\b(?:em vez de|instead of)\b/)[0];
    const source=target&&!/\b(pagamento|payment|agendamento|schedule)\b/.test(s)?null:contact(s,labels);
    const address=target?null:s.match(/0x[\da-f]{40}/)?.[0];
    const amount=s.match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*(usdc|eurc|cirbtc)\b/)||s.match(/\b(?:de|of|for|o de|the one for)\s+(\d+[.,]\d+)\b/);
    const token=kind!=='edit'&&s.match(/\b(usdc|eurc|cirbtc)\b/)?.[0];
    const date=period(s,C.timezone(),now);
    const clock=s.match(/\b(\d{1,2})(?:(?:h|:)(\d{2})|h\b| horas?\b| ?(am|pm)\b)/);
    const at=clock&&((clock[3]?+clock[1]%12+(clock[3]==='pm'?12:0):+clock[1])*60+Number(clock[2]||0));
    const state=/pausad|paused/.test(s)?'Paused':/falh|failed/.test(s)?'Failed':/cancelados?|cancelled|canceled/.test(s)?'Cancelled':
      /concluid|completed|confirmed/.test(s)?'Completed':/processamento|processing|pending/.test(s)?'Processing':null;
    const last=/\b(ultim[oa]|last|latest|most recent)\b/.test(s);
    const filters=id||source||address||amount||token||date||clock||state||last;
    const named=/\b(?:(?:pagamento|payment|agendamento|schedule|transfer) (?:do|da|for|to)|pague o|paga o) [a-z]+\b/.test(s);
    if(!source&&!address&&!target&&(named||/\b\w+'s (?:scheduled )?(?:payment|transfer)/.test(s))&&
       !/\b(?:do|da|to|for) (?:mes|semana|this|the|last|next|que|hoje|amanha|today|tomorrow|monday|friday|me|now)\b|\btomorrow's\b/.test(s))return [];
    let list=byId.filter(r=>{
      const ms=Date.parse(when(r)),stamp=Number.isFinite(ms)?local(ms,C.timezone()):NaN;
      if(source&&![source,...(source.choices||[])].some(c=>c.address?.toLowerCase()===fold(r.address)))return false;
      if(address&&address!==fold(r.address)||token&&F.token(token)!==r.token)return false;
      if(amount&&(amount[2]&&F.token(amount[2])!==r.token||F.atomic(amount[1],18)!==F.atomic(r.amount,18)))return false;
      if(date&&(date.length===1?new Date(stamp).getUTCDay()!==date[0]:!(stamp>=date[0]&&stamp<date[1])))return false;
      if(clock&&stamp%day!==at*60000)return false;
      if(state&&!(focus&&kind==='history'&&!id&&!source&&!date&&!clock&&!amount))return state==='Processing'?['Processing','Submitted','Pending verification'].includes(status(r)):status(r)===state;
      if(kind==='list')return status(r)==='Active'&&Date.parse(r.nextRun)>now;
      return true;
    });
    if(last){
      const latest=Math.max(...list.map(r=>Date.parse(r.created)));
      return list.filter(r=>Date.parse(r.created)===latest);
    }
    if((!filters||kind==='history'&&state&&!id&&!source&&!date&&!clock&&!amount)&&focus&&kind!=='list')return list.filter(r=>r.id===focus);
    if(!id&&!state&&!focus&&['edit','pause','resume','cancel','now'].includes(kind)){
      const active=list.filter(r=>['Active','Paused'].includes(status(r)));
      if(active.length)list=active;
    }
    list.sort((a,b)=>Date.parse(when(a))-Date.parse(when(b)));
    const count=s.match(/(?:proxim[oa]s?|next|upcoming) (\d+|cinco|five)/)?.[1];
    return count?list.slice(0,Number(count)||5):list;
  }
  function revisedTime(text,calendar,now){
    const z=text.match(/\b(?:[a-z_]+\/[a-z_]+(?:\/[a-z_]+)?|utc|gmt)\b/i)?.[0];
    const zone=z?new Intl.DateTimeFormat('en',{timeZone:z}).resolvedOptions().timeZone:calendar.zone;
    let s=clean(text).replace(/mes que vem/g,'proximo mes').replace(fold(z),'').replace(/\b(?:horairo|hora) (?:para|to) /,'as ')
      .replace(/\b(\d{1,2}) horas?\b/g,'$1h').replace(/\b(\d{1,2})h(\d{2}) da manha\b/g,'$1:$2 am');
    const stamp=local(Date.parse(calendar.startAt),calendar.zone);
    const original={freq:'once',zone,date:midnight(stamp),minute:stamp%day/60000};
    const delta=s.match(/\b(\d+|uma?|duas|dois|tres|one|two|three|an?(?=\s))\s*(minutos?|minutes?|min|horas?|h|hours?|dias?|days?|semanas?|weeks?)\b/);
    if(delta&&!/daqui/.test(s)&&/\b(adi[ae]r?|postpone|delay|push back|atras[ae]r?|antecip[ae]r?|bring forward|advance|earlier|later)\b/.test(s)){
      const n=(Number(delta[1])||({duas:2,dois:2,two:2,tres:3,three:3}[delta[1]]||1))*
        (/antecip|bring forward|advance|earlier/.test(s)?-1:1);
      if(!Number.isSafeInteger(n)||/^0+$/.test(delta[1])||/\d/.test(s.replace(delta[0],'')))throw Error('time');
      const unit=delta[2][0],ms=/[dsw]/.test(unit)?Date.parse(C.atZone(stamp+n*day*(unit==='d'?1:7),zone)):
        Date.parse(calendar.startAt)+n*(unit==='h'?3600000:60000);
      if(!(ms>now))throw Error('time');
      const v=local(ms,zone);
      return {...original,date:midnight(v),minute:v%day/60000,startAt:new Date(ms).toISOString()};
    }
    if(/\b(proximo ano|next year)\b/.test(s)){
      const date=new Date(original.date),m=date.getUTCMonth();
      date.setUTCFullYear(date.getUTCFullYear()+1);
      if(date.getUTCMonth()!==m)throw Error('time');
      original.date=+date;s=s.replace(/proximo ano|next year/,'');
      original.startAt=C.atZone(original.date+original.minute*60000,zone);
    }
    const out=C.paymentTime(s,original,now,zone);
    if(out.calendar&&(out.calendar.issue||!out.calendar.startAt))throw Error('time');
    if(out.calendar)return out.calendar;
    if(z||original.startAt)return {...original,startAt:C.atZone(original.date+original.minute*60000,zone)};
    return calendar;
  }

  function revise(raw,row,labels,now=Date.now(),base=terms(row)){
    // Selectors precede the change. Never parse an identifier as money.
    const trimmed=raw.replace(explicitId,'').replace(/^.*?(?:pagamento|payment|agendamento)\s+(.+?)\s+(?=para |pra |to |for )/i,'');
    const s=clean(trimmed);
    const next={...base};
    const addr=trimmed.match(/0x[\da-f]{40}/ig)||[];
    const target=/\b(destinatario|beneficiario|recebedor|endereco|recipient|address|destination)\b/.test(clean(raw));
    if(addr.length>1||/\b0x/i.test(trimmed)&&(!addr.length||/\b0x/i.test(trimmed.replace(addr[0],'')))||
       /\b0x[\da-f]{40}\w/i.test(trimmed))throw Error('recipient');
    if(addr.length)next.address=F.normalize({amount:row.amount,token:row.token,addr:addr[0]}).addr;
    else if(target){
      const name=s.split(/\b(?:para|to|por|com|como|with|is)\b/).at(-1).trim();
      const c=C.matchContact(name,C.contacts());
      if(!c.address||c.chain&&![5042,'5042','Arc_Mainnet','Arc Mainnet'].includes(c.chain))throw Error('recipient');
      next.address=c.address;
    }
    let money=s.replace(/0x[a-z0-9]+/g,'').replace(/\b\d{4}-\d\d-\d\d|\b\d\d?\/\d\d?\/\d{4}\b/g,'')
      .replace(/\b(?:as |at )?\d{1,2}(?:h|:)\d{2}\b|\b\d{1,2}\s*(?:h|horas?|am|pm|minutos?|minutes?|mins?|days?|dias?|weeks?|semanas?|hours?)\b/g,'')
      .replace(/\b(?:dia |as |at |hora para |horario para |time to )\d{1,2}\b/g,'')
      .replace(new RegExp('\\b(?:\\d{1,2} (?:de )?)?(?:'+C.months.join('|')+')(?: \\d{1,2}\\b)?(?:,? (?:de )?\\d{4})?\\b','g'),'');
    if(/\b(?:as|at|horario para|hora para|time to)\s+\d+[.,]\d+/.test(s)||
       /\b(?:para|to) \d{1,2}$/.test(s)&&!/\b(?:valor|amount|dia|horario|hora|time)\b/.test(s))throw Error('time');
    const numbers=money.match(/(?<!\w)[+-]?\d+(?:[.,]\d+)*(?!\w)/g)||[];
    if(numbers.length>1||/\b(?:usdc|eurc|cirbtc|eth)\b/g.test(money)&&F.token(money.match(/\b(usdc|eurc|cirbtc|eth)\b/)[1])!==row.token||
       /\d[.,]{2,}|\s[.,]\d|\d\s*%/.test(money))throw Error('amount');
    if(numbers.length){
      if(!/\b(valor|amount|coloca|set|make it|usdc|eurc|cirbtc|para|to|price)\b/.test(money)&&!/^(\d+[.,]?\d*)$/.test(money))throw Error('amount');
      next.amount=F.decimal(numbers[0],F.units[row.token]);
    }
    const timing=s.replace(/0x[a-z0-9]+/g,'').replace(/\b(?:agendamento|agendado|scheduled|schedule)\b/g,'');
    next.calendar=revisedTime(timing,base.calendar,now);
    return next;
  }

  const selection=(s,options,labels,now)=>{
    const answer=clean(s);
    const index=answer.match(/^(?:(?:o|a|the|opcao|option|numero|number) )?(\d+|primeir[oa]|segund[oa]|terceir[oa]|quart[oa]|quint[oa]|first|second|third|fourth|fifth)(?: one)?$/)?.[1];
    if(index){
      const n=Number(index)||['primeir','segund','terceir','quart','quint','first','second','third','fourth','fifth']
        .findIndex(k=>index.startsWith(k))%5+1;
      return options[n-1]?[options[n-1]]:[];
    }
    if(!/\b(de|das|dos|on|at|for|the|o|a|option|opcao)\b/.test(answer)&&!explicitId.test(answer)&&!contact(answer,labels))return null;
    return pick(answer,options,'details',null,labels,now);
  };
  function propose(chat,row,kind,raw,labels,patch,source){
    const p={...ref(row),scope:row.scope,request:crypto.randomUUID(),kind,source};
    chat.scheduleFocus=row.id;
    if(!ScheduleEngine.individual(row)||!['Active','Paused'].includes(status(row)))p.kind=kind==='history'?'history':'details';
    if(p.kind==='resume'&&row.status==='Paused'&&Date.parse(row.nextRun)<=Date.now())p.kind='overdue';
    if(kind==='pause'&&row.status!=='Active'||kind==='resume'&&row.status!=='Paused')p.kind='details';
    if(p.kind==='edit'){
      const prev=chat.scheduleReview;
      const base=prev?.kind==='edit'&&prev.terms&&same(row,prev)?prev.terms:terms(row);
      try{p.terms=patch||revise(raw,row,labels,Date.now(),base);}
      catch(e){
        // A failed clarification must invalidate any older confirm button.
        chat.scheduleReview={...p,prompt:true,awaiting:e.message,terms:prev?.kind==='edit'&&same(row,prev)?prev.terms:undefined};
        throw e;
      }
      if(row.amount===p.terms.amount&&row.address===p.terms.address&&row.name===p.terms.name&&
        row.calendar.startAt===p.terms.calendar.startAt&&row.calendar.zone===p.terms.calendar.zone)p.prompt=true;
    }
    chat.scheduleReview=p;
    return p;
  }
  const read=(p,all)=>p.rows.map(r=>all.find(s=>same(s,r))).filter(Boolean);
  async function respond(raw,ctx,prior,t){
    const {chat}=ctx,s=clean(raw),scope=F.scope();
    const pending=chat.scheduleReview?.scope===scope?chat.scheduleReview:null;
    if(!pending&&chat.scheduleReview)delete chat.scheduleReview;
    const contextual=!!(pending||chat.scheduleFocus||prior?.submitted&&prior.calendar?.freq==='once');
    const say=(label,msg)=>{ctx.mark?.('schedules',label);return intro(msg);};
    const discard=()=>{delete chat.scheduleReview;return say('Review dismissed',t('Revisão descartada. O agendamento continua como estava.','Review dismissed. The schedule is unchanged.'));};
    if(pending&&/^(?:cancel(?:ar|a|e)?|descart[ae]|never mind|deixa pra la|keep schedule)(?: (?:essa |a |the )?(?:edit|edicao|proposta|review|selecao|selection|alteracao))?$/.test(s))return discard();
    if(/^(?:explain|explique|how to|how (?:do|can)|como (?:faco|posso)|nao |do not |don't )/.test(s)){
      delete chat.scheduleReview;return null;
    }
    const kind=classify(raw,contextual);
    const draft=prior&&!prior.submitted;
    const direct=/\b(?:agendamentos?|agendad[oa]s?|scheduled|schedules?|agenda|upcoming|reagend\w+|reschedule)\b/.test(s)||explicitId.test(s);
    if(draft&&!pending&&!direct&&kind!=='list'||excluded.test(s)||raw.includes('\n')){
      delete chat.scheduleReview;delete chat.scheduleFocus;return null;
    }
    if(!direct&&!pending&&prior?.submitted&&!prior.calendar&&!chat.scheduleFocus&&kind!=='list')return null;
    if(!kind&&!pending&&!direct){delete chat.scheduleFocus;return null;}
    if(!kind&&/^(?:schedule|agende|agenda|agendar|pay|pague|send|envie|paga|quero|i want|make|create|crie)\b/.test(s)){
      delete chat.scheduleReview;delete chat.scheduleFocus;return null;
    }
    const all=rows(),labels=book();
    const focus=chat.scheduleFocus||!pending?.rows&&prior?.calendar?.freq==='once'&&prior.submitted&&'SCH-'+prior.submitted;
    let action=kind,input=raw,options;
    try{
      if(['select','list'].includes(pending?.kind)&&!kind){
        const current=read(pending,all);
        if(current.length!==pending.rows.length){delete chat.scheduleReview;return say('Changed',t('A agenda mudou. Consulte novamente.','Schedules changed. Please check again.'));}
        options=selection(raw,current,labels,Date.now());
        if(options){action=pending.kind==='list'?'details':pending.action;input=pending.input;}
      }
      if(!action&&pending?.kind==='edit'&&pending.awaiting==='recipient'&&
         (/^0x/i.test(s)||C.matchContact(s,C.contacts()).address)){
        action='edit';input='Change recipient to '+raw;
      }
      if(!action&&pending?.kind==='edit'&&/^(?:\d|0x|as |at |amanha|tomorrow|sexta|para |valor |amount |destinatario |recipient )/.test(s))action='edit';
      if(!action){
        delete chat.scheduleReview;delete chat.scheduleFocus;
        if(direct&&ctx.clarifyPayment&&!/\d|0x|[?]|(swap|batch|send|pay |envie|paga |agende|schedule a )/.test(s)){
          const words=s.split(' ').filter(x=>/^(?:agendamento|scheduled|schedule|payment|pagamento|horario|time|valor|amount|outro|diferente|pending|pendente|another|different|defer|modify|details|later|antes|depois|suspender|suspenso|suspend|futuro|future)$/.test(x));
          const label=await ctx.clarifyPayment('SCHEDULE_CLARIFICATION. '+words.join(' ')).catch(()=>null);
          if(!ctx.current()||scope!==F.scope())return null;
          const known=['edit','now','resume','pause','cancel','history','details','list'].includes(label);
          return say('Clarification only',t('Qual agendamento deseja consultar ou alterar?','Which schedule would you like to review or change?')+(known?' · '+label:''));
        }
        return null;
      }
      if(!all.length&&/recorr|weekly|mensal|semanal|skip|occurrence|ocorrencia/.test(s))return null;
      if(!options)options=pick(input,all,action,focus,labels);
      if(action==='edit'&&pending?.kind==='edit'&&pending.id===options[0]?.id&&!same(options[0],pending)){
        delete chat.scheduleReview;
        return say('Version changed',t('A versão mudou. Consulte o pagamento novamente.','Version changed. Check the payment again.'));
      }
      if(!options.length){
        if(pending?.kind!=='select')delete chat.scheduleReview;
        return say('No match',t('Não encontrei esse agendamento nesta carteira e neste navegador. Confira o contato, a data ou o identificador.','No matching schedule for this wallet in this browser. Check the contact, date or ID.'));
      }
      if(action==='list'||options.length>1){
        chat.scheduleReview={scope,kind:action==='list'?'list':'select',rows:options.map(ref),action,input,request:crypto.randomUUID()};
        delete chat.scheduleFocus;
        return say('Read '+options.length+' schedules',action==='list'?t('Confira os pagamentos encontrados.','Here are the matching payments.'):
          t('Qual destes pagamentos?','Which of these payments?'));
      }
      const p=propose(chat,options[0],action,input,labels);
      if(p.kind==='overdue')return say('Overdue',t('O horário já passou. Deseja reagendar ou executar agora?','The original time has passed. Reschedule or execute now?'));
      if(p.prompt)return say('Awaiting changes',t('O que deseja alterar? Informe o novo valor, horário, data ou destinatário.','What would you like to change? Enter the new amount, time, date or recipient.'));
      return say('Read '+action+' · revision '+p.version,['history','details'].includes(p.kind)?
        t('Confira o estado registrado.','Here is the recorded status.'):t('Confira a proposta antes de confirmar.','Review the proposal before confirming.'));
    }catch(e){
      if(pending?.kind==='edit'&&pending===chat.scheduleReview)pending.prompt=true;
      return say('Needs clarification',e.message==='recipient'?t('Qual é o endereço completo ou o nome exato do contato?','What is the full address or exact contact name?'):
        e.message==='time'||e instanceof RangeError?t('Confira a data, o horário futuro e o fuso.','Check the future date, time and timezone.'):
        t('Confira o valor, ativo e destinatário. Nenhuma alteração foi aplicada.','Check amount, asset and recipient. No changes applied.'));
    }
  }

  function created(chat,row,ui,anchor){
    if(!ui.current())return false;
    if(!chat.scheduleReview){
      propose(chat,row,'details','',[]);
      chat.scheduleReview.title='Payment Scheduled';
      ui.save();
    }
    render(chat,ui,false,anchor);
    return true;
  }
  function fromSchedule(chat,id,command,patch,seen,ui){
    try{
      const row=rows().find(r=>r.id===id);
      if(!ui.current()||!row||version(row)!==seen)throw Error('Schedule changed. Check the selected record.');
      if(patch){
        const {addr,amount}=F.normalize({addr:patch.address,amount:patch.amount,token:row.token});
        const zone=zoneOf(row),stamp=local(Date.parse(patch.nextRun),zone);
        if(/[<>&"\x60]|[\u0000-\u001f]/.test(patch.name))throw Error('Check the schedule name.');
        patch={name:patch.name,address:addr,amount,calendar:{freq:'once',zone,date:midnight(stamp),minute:stamp%day/60000,startAt:patch.nextRun}};
      }
      P.clear({keepDocument:true});
      propose(chat,row,command==='toggle'?(row.status==='Paused'?'resume':'pause'):command,'',book(),patch,'Schedule');
      ui.reply('Review the selected schedule.','schedules','Read current version');
      render(chat,ui);
    }catch(e){if(ui.current())ui.reply(e.message,'schedules','Review unavailable');}
  }

  const button=(id,title,primary=false)=>'<button type="button" class="btn'+(primary?' primary':'')+'" data-action="'+id+'">'+esc(title)+'</button>';
  const line=(name,value)=>'<div>'+esc(name)+' · '+esc(value)+'</div>';
  const stamp=r=>new Date(when(r)).toLocaleString('en-US',{timeZone:zoneOf(r),month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function summary(r,labels){
    const who=contactName(r.address,labels);
    return line('Recipient',who||r.address)+(who?line('Address',r.address):'')+line('Amount',r.amount+' '+r.token)+
      line(r.advancedAt?'Original time':'Scheduled for',stamp(r)+' · '+zoneOf(r))+
      line('Network','Arc Mainnet · Circle AI Smart Wallet')+line('Status',status(r))+
      (r.documentPayment?line('Origin','Financial document · Manage in Schedule'):'');
  }
  function compare(r,next,labels){
    const cells=(name,old,value)=>'<span>'+name+'</span><span>'+esc(old)+'</span>'+(old!==value?'<strong>'+esc(value)+'</strong>':'<span>'+esc(value)+'</span>');
    const parts=x=>stamp(x).split(', ');
    const who=x=>(contactName(x.address,labels)||'')+' '+x.address;
    return line('Source','Circle AI Smart Wallet · Arc Mainnet')+
      '<div class="sch-compare"><span></span><b>Current</b><b>Updated</b>'+
      cells('Amount',r.amount+' '+r.token,next.amount+' '+r.token)+
      cells('Date',parts(r).slice(0,2).join(', '),parts(next).slice(0,2).join(', '))+
      cells('Time',parts(r).at(-1),parts(next).at(-1))+
      (zoneOf(r)!==zoneOf(next)?cells('Zone',zoneOf(r),zoneOf(next)):'')+cells('Frequency','One-time','One-time')+
      (r.name!==next.name?cells('Name',r.name,next.name):'')+
      (r.address!==next.address?cells('Recipient',who(r),who(next)):'')+'</div>'+
      (zoneOf(r)===zoneOf(next)?line('Timezone',zoneOf(r)):'')+
      (r.address===next.address?line('Recipient',who(r)):'');
  }
  function history(r){
    const events=(r.scheduleHistory||[]).map(x=>line('Revision '+x.version+' · '+x.kind,
      new Date(x.at).toLocaleString('en-US',{timeZone:zoneOf(r)})+' · '+x.source)+
      x.changed.map(k=>line(k,x.before[k]+' → '+x.after[k])).join('')).join('');
    const execution=(r.executionHistory||[]).map(h=>line(h.status,h.note||h.txHash||h.ts)).join('');
    return line('Schedule ID',r.id)+line('Created',r.created)+events+execution;
  }
  function listCard(list,labels,select){
    const totals={};
    let content='<b>'+(select?'Select Schedule':'Scheduled Payments')+'</b>'+line('Matching payments',list.length);
    for(const [i,r] of list.entries()){
      const active=status(r)==='Active'&&Date.parse(r.nextRun)>Date.now();
      if(active)totals[r.token]=(totals[r.token]||0n)+F.atomic(r.amount,F.units[r.token]);
      content+='<button type="button" data-action="pick'+i+'" class="btn sch-pick">'+esc(
        (contactName(r.address,labels)||r.address)+' · '+r.amount+' '+r.token+' · '+stamp(r)+' · '+zoneOf(r)+' · '+status(r)+
        (r.documentPayment?' · Document':'')+(select?' · '+r.id.slice(-8):''))+'</button>';
    }
    if(!select)for(const [asset,n] of Object.entries(totals))content+=line('Total scheduled',F.format(n,F.units[asset])+' '+asset);
    return content+button('view','View All Schedules')+button('dismiss','Cancel');
  }
  function view(id){
    w.showPage('schedule');w.schSetFilter('all');
    const el=id&&document.getElementById('sch-menu-'+id)?.closest('tr');
    if(el){el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'center'});}
  }
  const language=chat=>C.translate(chat.lang);
  function draft(p,r){
    const n=p.kind==='edit'?p.terms:r;
    return {op:'payment',source:5042,id:p.request,rev:p.version,token:r.token,amount:n.amount,recipient:{address:n.address},
      ...(p.kind==='now'?{}:{calendar:n.calendar}),pendingGrant:p.pendingGrant};
  }
  async function preflight(p,r,current,accepted){
    await P.wallet(p.scope);
    if((w.AgentSync?.remote()||w.AgentSync?.required?.())&&!await w.AgentSync.refresh())throw Error('Unable to refresh permissions. Retry.');
    if(!current())throw Error('Review changed.');
    const d=draft(p,r);
    if(d.calendar&&!(Date.parse(d.calendar.startAt)>Date.now()))throw Error('Choose a future date and time.');
    const opts={amount:d.amount,to:d.recipient.address,token:d.token,authId:accepted?.authId||r.authId,
      ...(d.calendar?{calendar:d.calendar,startAt:d.calendar.startAt}:{}),gasCeiling:accepted?.budget};
    let result=await w.AIWallet.reviewPayment(opts);
    if(!accepted&&result.permission&&!result.permission.valid&&current()){
      const other=await w.AIWallet.reviewPayment({...opts,authId:undefined});
      if(other.permission?.valid)result=other;
    }
    if(accepted&&(!result.valid||result.permission?.auth?.id!==accepted.authId||!result.estimate||
       result.estimate.cost>BigInt(accepted.budget)))throw Error('Conditions changed. Review the updated payment and permission.');
    return result;
  }

  let generation=0,activeView=null;
  function render(chat,ui,restore=false,anchor=null,notice=''){
    const p=chat.scheduleReview;
    if(!p||p.scope!==F.scope()||!ui.current())return;
    const ticket=++generation,panel=document.getElementById('aut-payment');
    const session=w.AuthManager.getSessionToken?.();
    const current=()=>ticket===generation&&p===chat.scheduleReview&&p.scope===F.scope()&&ui.current()&&
      w.AuthManager.isAuthenticated()&&session===w.AuthManager.getSessionToken?.()&&panel.isConnected;
    const t=language(chat),labels=book(),all=rows();
    const list=p.rows?read(p,all):null,r=all.find(x=>x.id===p.id);
    const shownStatus=r&&status(r);
    const fresh=()=>current()&&same(rows().find(x=>x.id===p.id),p);
    const show=html=>{
      const release=w.AgentChatView.hold(document.getElementById('aut-messages'));
      panel.innerHTML='<div class="sch-review" aria-live="polite">'+(notice?'<div role="status">'+esc(notice)+'</div>':'')+html+'</div>';
      release();
    };
    P.placeAfter(panel,anchor);
    delete panel.dataset.intent;
    let accepted=null,busy=false;
    activeView=()=>{
      if(!current()||busy||!panel.querySelector('.sch-review')||document.querySelector('#aut-messages #aut-permissions'))return;
      if(list?read(p,rows()).length!==p.rows.length:r&&(!fresh()||status(r)!==shownStatus))render(chat,ui,true);
    };
    const back=()=>button('dismiss','Cancel');
    const live=()=>rows().find(x=>x.id===p.id);
    const again=()=>button('refresh','Refresh')+button('view','View Schedule');
    const paint=async()=>{
      if(list){
        show(list.length===p.rows.length?listCard(list,labels,p.kind==='select'):'Schedules changed. Check the current agenda. '+button('view','View All Schedules'));
        return;
      }
      if(!r){show('Schedule unavailable for this account.');return;}
      if(p.kind==='details'&&p.title&&['Completed','Failed'].includes(r.status))delete p.title;
      if(!same(r,p)&&['details','history'].includes(p.kind)){p.version=version(r);delete p.title;}
      if(!same(r,p)){show('Schedule changed. Review the latest version. '+again());return;}
      const state=status(r),item=summary(r,labels);
      if(p.kind==='overdue'&&state==='Paused'){
        show(item+'The scheduled time has passed. '+button('edit','Reschedule')+button('now','Execute Now')+back());return;
      }
      if(['history','details'].includes(p.kind)||!['Active','Paused'].includes(state)||!ScheduleEngine.individual(r)){
        const reason=progress(r)?.reason||r.executionHistory?.[0]?.note;
        const receipt=r.executionHistory?.find(h=>h.confirmed&&h.status==='executed'&&/^0x[a-f0-9]{64}$/i.test(h.txHash));
        let controls=button('view','View Schedule',true);
        if(['Active','Paused'].includes(state)&&!r.documentPayment&&!r.advancedAt){
          controls+=button('edit','Edit Schedule')+(state==='Paused'?button('resume','Resume'):button('pause','Pause'))+
            button('cancel','Cancel Schedule')+button('now','Execute Now');
        }
        if(receipt)controls+='<details><summary>View Receipt</summary>'+line('Confirmed',receipt.txHash)+
          '<a target="_blank" rel="noopener noreferrer" href="https://explorer.arc.io/tx/'+receipt.txHash+'">View on Explorer</a></details>';
        if(!['Active','Paused','Completed','Failed','Cancelled'].includes(state))controls+=button('refresh','Check Status');
        show('<b>'+esc(p.title||'Scheduled Payment')+'</b>'+item+(reason?line('Execution',reason):'')+controls+
          (p.kind==='history'?history(r):button('history','View History')));
        return;
      }
      if(p.kind==='edit'&&p.prompt){show(item+(p.awaiting==='recipient'?'Enter the full address or exact contact name. ':'Enter the new amount, time, date or recipient in chat. ')+back());return;}
      const headline={edit:'Edit Scheduled Payment',pause:'Pause Scheduled Payment',cancel:'Cancel Scheduled Payment',
        resume:'Resume Scheduled Payment',now:'Execute Scheduled Payment Now'}[p.kind];
      const start='<b>'+headline+'</b>'+(p.kind==='edit'?compare(r,p.terms,labels):item);
      if(p.kind==='now'&&r.agentExecution===false){
        show(start+'Agent execution is off for this payment. '+button('view','View Schedule')+back());return;
      }
      const confirmation=button('confirm',{edit:'Confirm Changes',pause:'Confirm Pause',resume:'Confirm Resume',cancel:'Confirm Cancellation',
        now:'Confirm & Execute'}[p.kind],true);
      const cancel=button('dismiss',p.kind==='cancel'?'Keep Schedule':'Cancel');
      if(p.kind==='pause'||p.kind==='cancel'){
        show(start+(p.kind==='cancel'?'<p>This scheduled payment will be cancelled.</p>':'')+confirmation+cancel);
        return;
      }
      const editAgain=p.kind==='edit'?button('again','Edit Again'):'';
      show(start+'Checking wallet and permission… '+cancel);
      const check=await preflight(p,r,current);
      if(!current())return;
      if(!fresh()){show('Schedule changed. '+again());return;}
      const grant=check.permission?.auth;
      const valid=check.permission?.valid&&check.estimate&&check.valid;
      const info=check.permission?.valid?line('Permission',grant.id===r.authId?'Verified':'Different eligible permission · '+P.allowance(grant)):
        line('Permission',check.permission?.reason||'Review needed')+(grant?line('Available',P.allowance(grant)):'');
      const fees=check.estimate?line('Network fee budget',F.format(check.estimate.cost,18)+' USDC')+
        (r.token==='USDC'?line('Estimated total',F.format(F.atomic(draft(p,r).amount,18)+check.estimate.cost,18)+' USDC'):''):'';
      const failures=check.checks.filter(c=>!c.passed&&c.name!=='Permission Engine').map(c=>line(c.name,c.reason)).join('');
      if(valid)accepted={authId:grant.id,budget:String(check.estimate.cost)};
      show(start+fees+info+failures+(valid?confirmation:check.permission&&!check.permission.valid?
        button('authorize','Authorize via AI Smart Wallet',true):button('retry','Retry'))+editAgain+cancel);
    };
    const fail=e=>{if(current())show(line('Review needed',e.message)+button('retry','Retry')+button('again','Edit Again')+back());};
    panel.onclick=async e=>{
      const cmd=e.target.closest('button')?.dataset.action;
      if(!cmd||!current()||busy)return;
      try{
        if(cmd==='view')return view(r?.id);
        if(cmd==='dismiss'){
          delete chat.scheduleReview;activeView=null;
          P.clear({keepDocument:true});ui.reply(t('Revisão descartada. Nenhuma alteração aplicada.','Review dismissed. No changes applied.'),'schedules','Dismissed');return;
        }
        if(cmd==='retry')return render(chat,ui,true);
        if(cmd==='refresh'){
          const latest=live();if(!latest)return;
          if(['submitted','execution_unknown'].includes(progress(latest)?.status))await w.AgentScheduleExecutor.checkPaymentStatus(latest.id);
          if(!current())return;
          propose(chat,live(),'details','',labels);ui.save();return render(chat,ui,true);
        }
        if(cmd.startsWith('pick')){
          const i=Number(cmd.slice(4)),selected=rows().find(x=>same(x,p.rows[i]));
          if(!selected)throw Error('Schedule changed. Check the current agenda.');
          propose(chat,selected,p.kind==='list'?'details':p.action,p.input,labels);
          ui.save();return render(chat,ui,true);
        }
        if(!fresh()){show('Schedule changed. '+again());return;}
        if(['edit','again','now','pause','resume','cancel','history'].includes(cmd)){
          if(cmd==='again'&&p.kind==='edit')p.prompt=true;
          else propose(chat,r,cmd==='again'?'edit':cmd,'',labels);
          ui.save();render(chat,ui,true);
          if(cmd==='edit'||cmd==='again')document.getElementById('aut-input')?.focus({preventScroll:true});
          return;
        }
        if(cmd==='authorize'){
          const d=draft(p,r);
          return P.authorizeSchedule({d,scope:p.scope,current:fresh,save:()=>{p.pendingGrant=d.pendingGrant;ui.save();},
            revalidate:async()=>{if(!fresh())throw Error('Schedule changed.');},
            resumeSchedule:saved=>{if(fresh())render(chat,ui,false,null,saved?'Permission saved. Confirm the schedule separately.':'');}},panel);
        }
        if(cmd!=='confirm'||!accepted&&!['pause','cancel'].includes(p.kind))return;
        busy=true;show('Verifying the current schedule…');
        const saved=await w.AgentScheduleExecutor.revisePayment(p,accepted,current);
        if(!current())return;
        const changed=live();
        if(!changed||!changed.scheduleHistory?.some(x=>x.id===p.request))throw Error('Check schedule status.');
        const title={edit:'Schedule Updated',pause:'Schedule Paused',cancel:'Schedule Cancelled',resume:'Schedule Resumed',
          now:'Execution Requested'}[p.kind];
        propose(chat,changed,'details','',labels);chat.scheduleReview.title=title;
        ui.reply(t(({edit:'Agendamento atualizado.',pause:'Agendamento pausado.',resume:'Agendamento retomado.',
          cancel:'Agendamento cancelado.',now:'Execução solicitada. Confira o estado.'})[p.kind],title),
          'schedules.'+p.kind,'Saved revision '+saved.scheduleVersion+' · '+status(changed));
        render(chat,ui);
      }catch(err){busy=false;fail(err);}
    };
    paint().catch(fail);
    if(!restore)P.reveal(panel);
  }
  w.addEventListener('storage',e=>{if(e.key==='arcpay_schedules'||e.key?.includes('elligentt_agent_sched_exec_v1'))activeView?.();});
  w.addEventListener('autonoma:schedule-progress',()=>activeView?.());
  w.addEventListener('agent:identity',()=>{activeView=null;});
  if(typeof document!=='undefined')document.addEventListener('SCHEDULE_UPDATED',()=>activeView?.());
  w.AgentScheduleManagement=Object.freeze({classify,pick,revise,selection,preflight,respond,created,render,fromSchedule});
})(window);
