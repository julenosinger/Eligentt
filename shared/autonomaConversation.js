/* Drafts belong to the existing encrypted chat. This module never creates an
 * intent, grants approval, signs, or runs a schedule. Confirmation is handled
 * by the existing application controllers. */
(function (w) {
  'use strict';
  const F=w.AgentFinance;
  const fold=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  const validAddress=s=>/^0x[a-f0-9]{40}$/i.test(s) && !/^0x0+$/i.test(s) && (!w.ethers?.isAddress || w.ethers.isAddress(s));
  const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const symbols=['USDC','EURC','cirBTC'];
  const networkNames={5042:'Arc Mainnet',5042002:'Arc Testnet',11155111:'Sepolia',84532:'Base Sepolia',421614:'Arbitrum Sepolia',11155420:'Optimism Sepolia',80002:'Polygon Amoy',1:'Ethereum',8453:'Base',42161:'Arbitrum',10:'Optimism',137:'Polygon',43114:'Avalanche'};
  const labels={payment:['Pagamento','Payment'],swap:['Swap','Swap'],bridge:['Bridge','Bridge'],schedule:['Agendamento','Schedule']};
  const language=()=>{
    let lang;
    try {
      const saved=JSON.parse(w.localStorage?.getItem('elligentt_settings_store_v1')||'{}');
      lang=w.SettingsStore?.getLanguage?.() || saved.language || w.localStorage?.getItem('elligentt_language');
    } catch { /* Storage may be unavailable in private windows. */ }
    // The application defaults to English regardless of browser locale.
    // Language detection below applies to replies, never to the interface.
    return /^pt\b/i.test(lang || 'en')?'pt':'en';
  };
  const translate=lang=>(pt,en)=>lang==='pt'?pt:en;
  const ui=(pt,en)=>translate(language())(pt,en);
  // Correct only common command typos. Never rewrite an address, amount,
  // contact or token. Folded text is used for intent recognition only.
  function normalized(s) {
    return fold(s).replace(/\b(envair|eniva|envei|evnie)\b/g,'envie')
      .replace(/\b(sned|s[e3]dn|s3nd)\b/g,'send').replace(/\b(sadlo|slado|saldp)\b/g,'saldo')
      .replace(/\b(balnace|balane|ballance)\b/g,'balance').replace(/\b(tranfer|trasnfer)\b/g,'transfer');
  }
  function detect(s,previous) {
    if (/\b(in english|em ingles)\b/.test(s)) return 'en';
    if (/\b(em portugues|in portuguese)\b/.test(s)) return 'pt';
    if (/^(?:compare as |separe |se eu |resumo |outra coisa|dividir |analise |gastei |movimentacao |destinatarios |procure |busque |remova |exclua |inclua |adicione |calcule |nao |me explique |ontem |quanto )/.test(s))return 'pt';
    if (/^(?:today|change |switch |remove |add |leave |split |if i |compare |what |which |how |daily |weekly |monthly |show |summari[sz]e |find |search |new topic|don.t |do not |keep |set aside |check |explain )/.test(s))return 'en';
    if (/\b(onde paramos|o que|sessao|por favor|posso|cancele|verifique|agendados|minhas|meus|sobrara|descontando|utilize|antes|disponivel|recebido|limites|crie|consulte|faca|prepare um|metade|retome|destinatario|repetir|altere|pessoal|depois|espere|anterior|porque|voce|tenho|como|transacoes|permissoes|carteiras?|quanto|qual|quais|explique|portugues|recebi|preco|faturas?|divida|cobranca|envi\w+|manda\w*|meu|pague|saldo|pagamento|troca\w*|troque|agora|amanha|agend\w+|altere?|para|quero|na verdade|por|toda|mostr\w+|esse|minha|ola|cancele)\b/.test(s)) return 'pt';
    if (/\b(resume|where we|check|list|continue in|half|split|my|available|personal|remaining|latest|last|money|paid|repeat|recipient|fees|can|give|use|why|permissions|what|how|the|send|show|my|explain|english|bridge to|into|to|change|tomorrow|schedule|cancel|instead|every|please|pay|which|balance|hello|previous|for)\b/.test(s)) return 'en';
    const preference=w.AgentSync?.preferences?.().language;
    return previous || (['pt','en'].includes(preference)?preference:language());
  }
  function timezone() {
    return w.SettingsStore?.getTimezone?.() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }
  function localParts(date,zone) {
    const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const p=Object.fromEntries(fmt.formatToParts(date).map(k=>[k.type,Number(k.value)]));
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);
  }
  // Use calendar arithmetic in the requested zone. Reject gaps and ambiguous
  // wall times rather than moving an approved date through a DST transition.
  function atZone(local,zone) {
    const offsets=new Set([-86400000,0,86400000].map(delta=>localParts(local+delta,zone)-local-delta));
    const valid=[...offsets].map(x=>local-x).filter(x=>localParts(x,zone)===local);
    if(valid.length!==1) throw Error('time');
    return new Date(valid[0]).toISOString();
  }
  function monthDate(y,m,day) {
    const last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
    return Date.UTC(y,m,day==='last'?last:Math.min(day,last));
  }
  function nextOccurrence(calendar,from) {
    if(!['daily','weekly','biweekly','monthly'].includes(calendar.freq) || !Number.isInteger(calendar.minute) ||
      calendar.minute<0 || calendar.minute>=1440)throw Error('time');
    const d=new Date(localParts(Date.parse(from),calendar.zone));
    let day;
    if(calendar.freq==='monthly') day=monthDate(d.getUTCFullYear(),d.getUTCMonth()+1,calendar.day);
    else day=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+({daily:1,weekly:7,biweekly:14}[calendar.freq]||0));
    return atZone(day+calendar.minute*60000,calendar.zone);
  }
  function calendar(text,previous,now=Date.now(),zone=timezone()) {
    if(previous?.zone && previous.zone!==zone)throw Error('time');
    const s=fold(text);
    const out={...previous,zone,freq:previous?.freq || 'once'};
    const local=localParts(now,zone), today=local-local%86400000;
    const d=new Date(today);
    const clock=s.match(/(?:\bas |\bat |\bhorario (?:para )?|\btime (?:to )?|\b(?=\d{1,2}:\d{2}))(\d{1,2})(?::(\d\d))?\s*(?:h(?:oras?)?|o'clock|am|pm)?\b/);
    if (clock) {
      let h=Number(clock[1]);const m=Number(clock[2]||0);
      if (/([ap]m)$/.test(clock[0])) {
        if (h<1 || h>12) throw Error('time');
        h=h%12+(clock[0].endsWith('pm')?12:0);
      }
      if (h>23 || m>59) throw Error('time');
      out.minute=h*60+m;
    }
    const month=s.match(/\b(?:todo dia|every month on(?: the)?|monthly on)\s+(\d{1,2})/);
    const last=/ultimo dia do mes|last day of (the |each )?month/.test(s);
    const weekdays=['domingo|sunday','segunda|monday','terca|tuesday','quarta|wednesday','quinta|thursday','sexta|friday','sabado|saturday'];
    const week=weekdays.findIndex(re=>new RegExp('\\b('+re+')\\b').test(s));
    const offset=(out.minute||0)*60000;
    const iso=s.match(/\b(\d{4})-(\d\d)-(\d\d)\b/);
    if(iso) {
      const ms=Date.UTC(+iso[1],+iso[2]-1,+iso[3]);
      if(new Date(ms).toISOString().slice(0,10)!==iso[0]) throw Error('time');
      out.date=ms;out.freq='once';
    } else if (month || last) {
      out.day=last?'last':Number(month[1]);
      if(!last && (out.day<1 || out.day>31)) throw Error('time');
      out.freq=month || /todo|cada|every|each/.test(s)?'monthly':'once';
      out.date=monthDate(d.getUTCFullYear(),d.getUTCMonth(),out.day);
      if (out.date+offset<=local && out.freq==='monthly') out.date=monthDate(d.getUTCFullYear(),d.getUTCMonth()+1,out.day);
    } else if (week>=0) {
      out.freq=/\b(tod[ao]s?|every|weekly|semanal)\b/.test(s)?'weekly':'once';
      out.date=today+86400000*((week-d.getUTCDay()+7)%7 || 7);
    } else if (/\b(amanha|tomorrow|hoje|today)\b/.test(s)) {
      out.date=today+(/amanha|tomorrow/.test(s)?86400000:0);out.freq='once';
    } else if (/\b(daily|every day|todo dia|todos os dias)\b/.test(s)){
      out.freq='daily';out.date=today+(today+offset<=local?86400000:0);
    }
    if(/\b(?:mensal|monthly)\b/.test(s) && !month && !last && week<0) {
      out.freq='monthly';
      if(out.date!=null)out.day=new Date(out.date).getUTCDate();
    }
    const months=s.match(/(?:durante|por|for) (\d+|seis|six) (?:meses|months)/);
    if(months) {
      out.months=/seis|six/.test(months[1])?6:Number(months[1]);
      if (!Number.isSafeInteger(out.months) || out.months<=0) throw Error('time');
    }
    delete out.startAt;delete out.endAt;
    if(out.date!=null && out.minute!=null) {
      out.startAt=atZone(out.date+offset,zone);
      if(Date.parse(out.startAt)<=now) throw Error('time');
      if(out.months){
        const first=new Date(out.date);
        const end=monthDate(first.getUTCFullYear(),first.getUTCMonth()+out.months,out.day || first.getUTCDate());
        out.endAt=atZone(end+offset,zone);
      }
    }
    return out;
  }

  function recipient(input,contacts) {
    const value=String(input||'').trim().replace(/[.!?,;]+$/,'').trim();
    if(validAddress(value)) return {address:value};
    const key=fold(value).replace(/^@/,'');
    const byAddress=new Map();
    for (const r of contacts || []) {
      const addr=r.addr || r.address;
      if(!validAddress(addr) || !key) continue;
      if([r.name,r.alias,r.nickname,...(Array.isArray(r.aliases)?r.aliases:[])].some(x=>fold(x).replace(/^@/,'')===key))
        byAddress.set(addr.toLowerCase(),{address:addr,name:r.name||value,chain:r.chainId});
    }
    if(byAddress.size===1)return [...byAddress.values()][0];
    return {query:value,ambiguous:byAddress.size>1};
  }
  const contacts=()=>{ w.RecipientRegistry?.refresh();return w.RecipientRegistry?.list() || []; };
  function percent(available,rate,digits) {
    const pct=F.atomic(rate,6);
    if(pct<=0n || pct>100000000n || typeof available!=='bigint' || available<=0n)throw Error('percent');
    // A percentage of available atoms is bounded above by the requested share.
    const amount=available*pct/100000000n;
    if(!amount)throw Error('percent');
    return F.format(amount,digits);
  }
  function networkList(s) {
    const ids={arc:5042,ethereum:1,base:8453,polygon:137,optimism:10,arbitrum:42161,avalanche:43114};
    const test=/\b(?:sepolia|amoy|testnet)\b/.test(s);
    if(test)Object.assign(ids,{arc:5042002,ethereum:11155111,base:84532,polygon:80002,arbitrum:421614,optimism:11155420});
    return [...s.matchAll(/\b(arc|ethereum|base|polygon|optimism|arbitrum|avalanche)\b/g)].map(x=>ids[x[1]]);
  }
  // A quoted name can include a currency, number or a command word. Keep
  // a discussion out of every draft parser, including the legacy fallback.
  function quotedDiscussion(message) {
    if(/^\[CSV\]|[\r\n\t]|0x[a-f0-9]{40}/i.test(message))return false;
    const s=fold(message);
    const prose=s.replace(/"[^"\n]+"|“[^”\n]+”|‘[^’\n]+’|«[^»\n]+»/g,' ');
    if(prose===s || !/\b(?:apelido|apelidei|nome|expressao|titulo|metafora|nickname|named|called|title|phrase|metaphor|explain|explique)\b/.test(prose))return false;
    return !/\b(?:send|pay|bridge|swap|schedule|transfer|envie|enviar|pague|pagamento|ponte|troque|agende|transferir|transfira|simule|quote|simulate)\b/.test(prose);
  }
  // Limit edit distance to a single insertion, deletion, substitution or
  // transposition. Never apply these suggestions to financial fields.
  function near(a,b){
    if(!a||!b||Math.abs(a.length-b.length)>1||Math.min(a.length,b.length)<3)return false;
    let i=0;
    while(i<a.length&&a[i]===b[i])i++;
    if(a.length!==b.length)return a.slice(i+Number(a.length>b.length))===b.slice(i+Number(b.length>a.length));
    return a.slice(i+1)===b.slice(i+1)||a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2);
  }
  const verbs=['send','transfer','envie','enviar','mande','pague','pagar','transfira','transfere','pagamento','payment'];
  function paymentWords(s){
    // Only the verb slot is eligible. Contact names may also be common words.
    const x=s.replace(/^((?:(?:please|can you|por favor|quero|preciso|faca um|fazer um|make a)\s+)*)([a-z]{4,14})(?=\s)/,
      (all,prefix,word)=>{
        if(verbs.includes(word)||/^(?:sent|lend|spend|read|end|senders|save|same|sends|find|trade|sender|time|need|show|when|onde|mude|troca|manda|para|agenda)$/.test(word))return all;
        const options=verbs.filter(v=>near(word,v));
        return options.length===1&&/\d|\b(usdc|eurc|cirbtc|para|to|pra|pro)\b/.test(s)?prefix+options[0]:all;
      });
    return x.replace(/\b(?:cinquenta centavos de|fifty cents of|half a|meio|meia|um|uma|one|dois|duas|two)\s+(?=usdc\b|eurc\b|cirbtc\b)/g,
      m=>(/^(?:um|one)/.test(m)?'1':/^(?:dois|duas|two)/.test(m)?'2':'0.5')+' ');
  }
  const months=['janeiro','fevereiro','marco','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro',
    'january','february','march','april','may','june','july','august','september','october','november','december'];
  const weekdays=['domingo','segunda','terca','quarta','quinta','sexta','sabado','sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  // Remove only recognized temporal spans before extracting the principal.
  // A partial calendar always stays scheduled, even when a date is invalid.
  function paymentTime(text,previous,now=Date.now(),zone=timezone()){
    const out={...previous,freq:'once',zone};
    let s=text,seen=false,dates=0,clocks=0,relative=false;
    const local=localParts(now,zone),today=local-local%86400000,d=new Date(today);
    let y=d.getUTCFullYear(),m=d.getUTCMonth();
    const mark=()=>{seen=true;return ' ';};
    const setDate=day=>{dates++;out.date=day;return mark();};
    const exact=(year,month,day)=>{
      const ms=Date.UTC(year,month,day);
      if(day<1||month<0||month>11||new Date(ms).getUTCMonth()!==month)out.issue='date';
      return setDate(ms);
    };
    const clock=(h,min,period)=>{
      clocks++;
      if(period){
        if(h<1||h>12)out.issue='clock';
        h=h%12+(/pm|tarde|noite/.test(period)?12:0);
      }
      if(h>23||min>59)out.issue='clock';
      out.minute=60*h+min;
      return mark();
    };
    delete out.issue;delete out.startAt;
    s=s.replace(/\b(?:daqui(?: a)?|em|in)\s+(\d+|uma?|duas|dois|one|two|an?)\s*(minutos?|minutes?|mins?|horas?|hours?|h|dias?|days?|semanas?|weeks?)\b/g,
      (_,n,u)=>{
        n=Number(n)||(/duas|dois|two/.test(n)?2:/^0+$/.test(n)?0:1);
        if(!Number.isSafeInteger(n)||n<1||n>100000){out.issue='date';return mark();}
        if(/^(?:d|w|s)/.test(u))return setDate(today+86400000*n*(/^(w|s)/.test(u)?7:1));
        const at=now+n*(u.startsWith('h')?3600000:60000),stamp=localParts(at,zone);
        out.startAt=new Date(at).toISOString();relative=true;clocks++;
        out.minute=stamp%86400000/60000;
        return setDate(stamp-stamp%86400000);
      });
    s=s.replace(/\b(?:as |at |horario (?:para )?|time (?:to )?)?(\d{1,2})(?::|h)(\d{2})\s*(am|pm|da manha|da tarde|da noite)?\b/g,
      (_,h,min,p)=>clock(+h,+min,p))
      .replace(/\b(?:as |at |horario (?:para )?|time (?:to )?)?(\d{1,2})\s*(am|pm|da manha|da tarde|da noite|h(?:oras?)?)\b/g,(_,h,p)=>clock(+h,0,p.startsWith('h')?'':p))
      .replace(/\b(?:as|at|horario para|time to)\s+(\d{1,2})\b/g,(_,h)=>clock(+h,0))
      .replace(/\b(?:meio[- ]dia|noon|midnight|meia[- ]noite)\b/g,v=>clock(/noon|dia/.test(v)?12:0,0));
    s=s.replace(/\b(?:proximo mes|next month)\b/g,()=>{m=(m+1)%12;if(!m)y++;out.month=m;out.year=y;return mark();});
    if(previous?.month!=null&&!seen){m=previous.month;y=previous.year;}
    s=s.replace(/\b(\d{4})-(\d\d)-(\d\d)\b/g,(_,y,m,d)=>exact(+y,m-1,+d))
      .replace(/\b(\d\d?)\/(\d\d?)\/(\d{4})\b/g,(_,a,b,year)=>{
        if(a<=12&&b<=12&&a!==b)out.issue='date';
        return exact(+year,(a>12?b:a)-1,+(a>12?a:b));
      })
      .replace(/\b(?:depois de amanha|(?:the )?day after tomorrow|amanha|tomorrow|hoje|today)\b/g,
        v=>setDate(today+86400000*(/depois|after/.test(v)?2:/hoje|today/.test(v)?0:1)))
      .replace(/\b(?:primeiro|ultimo|first|last) (?:dia|day)(?: (?:do|deste|of this|of the))?(?: (?:mes|month))?\b/g,v=>setDate(monthDate(y,m,/ultimo|last/.test(v)?'last':1)))
      .replace(new RegExp('\\b(?:dia )?(\\d{1,2})(?: de | )('+months.join('|')+')(?: (?:de )?(\\d{4}))?\\b','g'),
        (_,day,month,year)=>exact(+(year||y),months.indexOf(month)%12,+day))
      .replace(new RegExp('\\b('+months.join('|')+') (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?\\b','g'),
        (_,month,day,year)=>exact(+(year||y),months.indexOf(month)%12,+day))
      .replace(/\bdia (\d{1,2})\b/g,(_,day)=>exact(y,m,+day))
      .replace(new RegExp('\\b(?:proxima |proximo |next )?('+weekdays.join('|')+')(?:-feira)?\\b','g'),
        (_,day)=>setDate(today+86400000*((weekdays.indexOf(day)%7-d.getUTCDay()+7)%7||7)));
    s=s.replace(new RegExp('\\b(?:em |in )?('+months.join('|')+')(?: (?:de )?(\\d{4}))?\\b','g'),(_,month,year)=>{
      out.month=months.indexOf(month)%12;out.year=+(year||y);
      delete out.date;return mark();
    });
    if(!dates&&out.month!=null&&previous?.date!=null&&seen)exact(out.year,out.month,new Date(previous.date).getUTCDate());
    s=s.replace(/\b(?:ontem|yesterday)\b/g,()=>setDate(today-86400000));
    s=s.replace(/\b(?:proxim[ao] (?:fim de semana|final de semana|semana|ano|dia util)|next (?:weekend|week|year)|dia util|business day|mais tarde|later|tonight|amanha cedo|de manha|morning|afternoon|evening|cedo|a tarde|a noite|daqui (?:a )?alguns minutos|in a few minutes|depois|fim do dia|end of day)\b/g,v=>{
      if(/semana|week|ano|year|util|business/.test(v))delete out.date;
      else delete out.minute;
      return mark();
    });
    if(/\b(?:agenda[r]?|agende|agendado|schedule|marque|horario|daqui|as \d|at \d|dia \d|(?:in|em) \d+ (?:months?|meses|years?|anos))\b/.test(s))seen=true;
    // Time markers not resolved above prohibit falling through to immediate.
    if(/\b(?:tonite|afternoon|amanha|amanhan|amanh|tomm?or+o?w|later|end of|depois|amanhecer|noite|tarde|manha|midday|proxim[ao]|next|futuro|future|weekday|weekend|mes que vem|semana que vem|mais tarde|soon|yesterday)\b|\b\d{1,2}[\/:]\d{1,2}\b/.test(s)){
      out.issue='date';seen=true;
    }
    if(!seen)return {s};
    if(!dates&&!out.date&&clocks&&out.month==null&&!/\b(?:semana|week|weekend|ano|year|util|business)\b/.test(text))out.date=today;
    if(dates>1||clocks>1||previous?.zone&&previous.zone!==zone||/\b(?:utc|gmt|est|pst|edt|pdt|brasilia)\b|[a-z]+\/[a-z_]+/i.test(text))out.issue='date';
    if(out.issue==='date')s=s.replace(/\b(?:utc|gmt|est|pst|edt|pdt|brasilia)\b|[a-z]+\/[a-z_]+/gi,' ');
    if(!relative&&!out.issue&&out.date!=null&&out.minute!=null){
      try{out.startAt=atZone(out.date+out.minute*60000,zone);}
      catch{out.issue='clock';}
    }
    if(out.date<today||out.startAt&&Date.parse(out.startAt)<=now)out.issue='past';
    if(out.issue){delete out.startAt;if(out.issue==='clock')delete out.minute;else delete out.date;}
    s=s.replace(/\s+/g,' ').trim().replace(/(?:^| )(?:(?:de|em|na|no|pro|para|pra|for|on|at|in|ou|or|do|of|the|as) ?)+[.,! ]*$/,'').trim();
    return {s,calendar:out};
  }

  // The original local directory predates account tags. Never carry
  // untagged suggestions across an identity change in this application.
  let legacyReader;
  function matchContact(input,list){
    const key=fold(input).replace(/[.!?,;]+$/,'').replace(/^@/,'');
    const exact=new Map(),possible=new Map();
    const uid=w.AuthManager?.getProfile?.()?.id;
    if(!uid||w.AuthManager?.isAuthenticated?.()===false)return {query:input};
    legacyReader??=uid;
    for(const c of list){
      const owner=c.userId??c.ownerId??c.accountId??legacyReader;
      const address=c.addr||c.address;
      if((owner!=null&&owner!==uid)||!validAddress(address)||!key)continue;
      const labels=[c.name,c.id,c.alias,c.nickname,c.company,c.businessName,...(Array.isArray(c.aliases)?c.aliases:[])].filter(Boolean)
        .map(x=>fold(x).replace(/^@/,''));
      if(c.name)labels.push(fold(c.name).split(/\s/)[0]);
      const item={name:c.name||input,address,chain:c.chainId,contactId:c.id};
      if(labels.includes(key))exact.set(address.toLowerCase(),item);
      else if(labels.some(x=>near(key,x)))possible.set(address.toLowerCase(),item);
    }
    if(exact.size===1)return [...exact.values()][0];
    const choices=[...(exact.size?exact:possible).values()].slice(0,8);
    return {query:input,ambiguous:exact.size>1,choices};
  }

  function interpret(message,last,ctx={}) {
    if(quotedDiscussion(message))return null;
    let s=normalized(message);
    const lang=detect(s,last?.lang);
    if (last && last.scope!==(ctx.scope || F.scope()))last=null;
    if (/\b(?:usdt|dai|btc|wbtc|sol|doge|bnb|xrp|avax|brl|usd|eur)\b/i.test(s) && !/cotacao|preco|price/.test(s))throw Error('asset');
    if (/\b(?:withdraw|retirar|mint|burn|stake|unstake|borrow|emprestar|approve|aprovar)\b/.test(s))return null;
    const editRecipient=last?.op==='payment'&&s.match(/^(?:troca|troque|substitua|replace)\s+(?:o |a )?(.+?)\s+(?:pel[ao]|por|with)\s+(.+?)[.!]*$/);
    if(editRecipient){
      if(!['destinatario','recipient',fold(last.recipient?.name),fold(last.recipient?.name).split(' ')[0]].includes(editRecipient[1]))throw Error('recipient');
      s='muda para '+editRecipient[2];
    }
    if(last?.op==='payment'&&last.missing==='time'&&/^\d{1,2}[.! ]*$/.test(s)&&last.calendar?.date!=null)s='at '+s;
    if(last?.op==='payment')s=s.replace(/^(?:troca|troque|mude|muda) (o horario|o destinatario)/,'altere $1');
    if(!/\b(?:swap|bridge|crosschain|troca|troque|ponte|multisend|batch|payroll|invoice|fatura)\b/.test(s))s=paymentWords(s);
    const explicit=/\b(send|sent to|(?:prepare|start|make|fazer|faca|preparar|marque) (?:um |a )?(?:pagamento|payment)|enviar?|envie|envia|manda[r]?|mande|pagar?|pague|pay|transferir|transfer|transfira|transfere|s[e3]nd|envair|eniva)\b/.test(s);
    const correction=/^(?:muda|coloca|coloque|usa |troque para|switch to|na verdade|nao[, ]|agora|actually|no[, ]|instead|make it|change|altera|altere|aumente|reduza|corrija|troca para|use |mude|replace|update|same|em vez)/.test(s);
    let schedule=/\b(hoje|today|agenda[r]?|agende|schedule|recurring|recorrente|mensal|monthly|tomorrow|amanha|every|tod[ao]s?|proxima|next (?:monday|friday)|ultimo dia|last day|horario|as \d+|at \d+|durante \w+ meses|for \w+ months)\b/.test(s);
    const swap=!(last?.op==='payment' && /^(?:troque|troca|mude|change|switch) (?:o ativo |the asset )?(?:para|to) (?:usdc|eurc|cirbtc)[.! ]*$/.test(s)) && /\b(?:swap|swpa|troc(?:a[r]?|ar|ar?ia)|troque|converter|converta|convert|exchange)\b/.test(s) && !(last && /^agora troca para/.test(s));
    const networks=networkList(s);
    const bridge=/\b(bridge|ponte|cross.chain|brid[g]?e|brigde)\b/.test(s) || (explicit && (networks.length>=2 ||
      (networks.length===1 && networks[0]!==F.chain() && /\b(?:to|para) (?:a |o )?(?:base|ethereum|arc|arbitrum|polygon|optimism|avalanche)\b/.test(s))));
    const another=/outro (endereco|destinatario|contato)|another (recipient|address)|different recipient/.test(s);
    const sameTarget=/same recipient|mesmo destinatario/.test(s);
    const repeat=/same amount|mesmo valor|same recipient|mesmo destinatario|outr[oa] rota|another route|different route|repita|repeat/.test(s);
    const asked=/\?|^(quanto|qual|what|which|how|simule|simulate|quote|cote)\b/.test(s);
    if (/\b(?:cancel(?:ar|e|a)?|desistir|descarte|discard|never mind)\b/.test(s) && !/proxima ocorrencia|next occurrence/.test(s))
      return last ? {cancel:true,lang} : null;
    // Preserve specialized flows (including cross-chain payroll, x402, bank,
    // templates, billing and bulk) rather than guessing an individual transfer.
    if (/\b(invoice|fatura|x402|bank|banco|lote|batch|payroll|folha|multisend|multi.send|template|modelo|payment link|link de pagamento|swap[s]|trocas|cada funcionario)\b/.test(s))return null;
    const addr=message.match(/0x[a-f0-9]{40}\b/ig)||[];
    if(addr.length>1)return null;
    if(addr.length&&!validAddress(addr[0]))throw Error('recipient');
    if(last?.submitted&&!explicit&&!repeat&&(correction||schedule))throw Error('submitted');
    const one=!swap&&!bridge&&(!last||last.op==='payment'||explicit)&&
      (explicit||schedule||last||/^(?:marque|agende)\b/.test(s))&&
      !/\b(?:every|tod[ao]s?|cada|diari[ao]|monthly|daily|weekly|semanal|mensal|recorrente|recurring|durante|for \w+ months)\b/.test(s)&&
      (!last?.calendar||last.calendar.freq==='once'||explicit);
    const nowRequest=one&&/\b(?:imediatamente|immediately|right now|(?:pay|pagar|send|enviar) (?:agora|now)|(?:agora|now)[.! ]*$)/.test(s);
    const previous=explicit&&!correction&&!repeat&&/\d/.test(s.replace(/0x\w+/g,''))&&!/^(?:schedule this|agende ess)/.test(s)?null:last?.calendar;
    const when=one?paymentTime(s,previous,ctx.now,ctx.zone):{s};
    if(one&&when.calendar&&previous?.issue==='past'&&when.calendar.startAt&&when.calendar.date===previous.date&&
       !/\b(?:today|hoje)\b/.test(s))throw Error('time');
    if(nowRequest&&when.calendar)throw Error('time');
    if(when.calendar)schedule=true;
    const choose=last?.recipient?.choices?.length&&s.match(/^(?:opcao |option |#)?([1-8])[.!]?$/);
    const choice=choose&&last.recipient.choices[Number(choose[1])-1];
    if(choose&&!choice)throw Error('recipient');
    const withoutTime=choice?'':when.s.replace(/\b\d{4}-\d\d-\d\d\b|(?:as |at |horario para )?\d{1,2}:\d{2}|\b(?:as|at|todo dia|durante|por (?=\d+ meses)|for (?=\d+ months)) \d+(?:h(?:oras?)?)?\b|0x[\w]+/g,' ');
    const pct=withoutTime.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const {names,amounts}=F.parts(withoutTime);
    if(one&&amounts.some(a=>/^[1-9]\d{0,2}[.,]\d{3}$/.test(a)))throw Error('ambiguous');
    if(one&&last?.token&&!names.length&&/\b\d+(?:[.,]\d+)?\s+[a-z]{3,7}\b(?!\s*(?:$|[.!?]))/.test(withoutTime)&&
       /\b\d+(?:[.,]\d+)?\s+(?!para\b|pra\b|pro\b|to\b|for\b|from\b|com\b|por\b|the\b)[a-z]{3,7}\s+(?:to|para|pra|pro)\b/.test(withoutTime))throw Error('asset');
    const changeOnly=last && (choice || nowRequest || /metade (?:desse|deste) valor|half (?:of )?(?:that|this) amount/.test(s) || /\b(?:em portugues|in english|em ingles|in portuguese)\b/.test(s) || networks.length || correction || schedule || repeat || another || asked || addr.length || names.length ||
      amounts.length || /^(?:para |to |for |destino |da |on |no |na |from |sim$|yes$)/.test(s) ||
      (last.missing==='recipient' && s.split(' ').length<=4));
    if(!explicit && !swap && !bridge && !schedule && !changeOnly) return null;
    if(/\b(?:nao envie|nao mande|do not send|don't send|do not pay)\b/.test(s))return {cancel:true,lang};
    const asTarget=/\b(?:para|to|pra)\s+(?:(?:a |the )?(?:minha |my )?)?(?:carteira (?:pessoal|evm)|(?:personal|evm) wallet)\b/.test(s);
    const asSource=/\b(?:from|da|de|using|use|usar)\s+(?:(?:a |the )?(?:minha |my )?)?(?:carteira (?:pessoal|evm)|(?:personal|evm) wallet)\b/.test(s);
    const op=swap?'swap':bridge || (last?.op==='bridge' && another)?'bridge':explicit?'payment':last?.op || 'payment';
    const fresh=!last || (last.op!==op && !repeat) ||
      (last.submitted && !repeat) || (explicit && !correction && !repeat && (!schedule||one) && !asked && (amounts.length || names.length));
    const d={...(fresh?{}:last),op,lang,scope:ctx.scope || F.scope(),id:fresh?crypto.randomUUID():last.id,
      rev:(fresh?0:last.rev)+1,source:fresh?(ctx.chain || F.chain()):last.source};
    delete d.missing;delete d.quote;delete d.submitted;
    delete d.paymentReview;delete d.lastCheck;delete d.pendingGrant;
    d.simulation=/\b(?:simule|simulate|simulation|simulacao|simular|only a quote|apenas cotacao)\b/.test(s) || (d.simulation && !explicit);
    if(last?.submitted && repeat){d.id=crypto.randomUUID();d.rev=1;}
    if (asTarget && (asSource || addr.length || op!=='payment'))throw Error('recipient');
    if (!asTarget && /\b(carteira pessoal|personal wallet|evm wallet)\b/.test(s))d.wallet='personal';
    if (/\b(carteira do agente|agent wallet|circle)\b/.test(s))d.wallet='circle';
    if (/\b(testnet|sepolia|amoy)\b/.test(s) && !networks.length)throw Error('network');
    if(networks.length>2)throw Error('network');
    if(d.op!=='swap'){delete d.output;delete d.thenSend;}
    if(d.op!=='bridge')delete d.destination;
    if(d.op!=='payment')delete d.calendar;
    if(d.op==='payment' && networks.length>1)throw Error('network');
    if(networks.length>=2){d.source=networks[0];d.destination=networks[1];}
    else if(networks.length===1) {
      if(d.op==='bridge' && !/\b(from|origem|source|de|da) (?:a )?(?:arc|ethereum|base|arbitrum|polygon|optimism|avalanche)\b/.test(s))d.destination=networks[0];
      else d.source=networks[0];
    }
    if (names.length>2 || amounts.length>1 || (op!=='swap' && names.length>1))throw Error('amount');
    if (op==='swap' && names.length===1 && d.token && !amounts.length && /(?:para|por|into|to|for|destino)\s+(usdc|eurc|cirbtc|eth)\b/.test(s)) d.output=names[0];
    else if(names.length)d.token=names[0];
    if(op==='swap' && names.length===2)d.output=names[1];
    if (/\b(metade (?:desse|deste|do mesmo) valor|half (?:of )?(?:that|this|the same) amount)\b/.test(s)){
      if(!last?.amount || !last.token || last.token!==d.token || amounts.length || pct)throw Error('amount');
      d.amount=percent(F.atomic(last.amount,F.units[d.token]),'50',F.units[d.token]);
      delete d.percent;
    } else if (pct || /\b(half|metade)\b/.test(s)){
      if(/[-+]\s*\d/.test(s))throw Error('amount');
      d.percent=pct?.[1]||'50';delete d.amount;
    } else if (amounts.length) {
      d.amount=F.decimal(amounts[0],F.units[d.token]??18);delete d.percent;
    }
    if (d.token && d.amount) d.amount=F.decimal(d.amount,F.units[d.token]);
    if (d.op==='bridge' && d.destination===d.source) throw Error('network');
    if (d.op==='swap' && d.token && d.token===d.output)throw Error('asset');
    if (another)delete d.recipient;
    if(sameTarget && (!last?.recipient?.address || last.op!=='payment'))throw Error('recipient');
    if (asTarget) {
      const address=personal();
      d.wallet='circle';
      d.recipient=validAddress(address)?{address,personal:true}:{personal:true};
    }
    if (op==='bridge' && /minha propria|my own|mesma carteira|same wallet/.test(s)){delete d.recipient;delete d.needsTarget;}
    const downstream=op==='swap' && /\b(depois|then|after)\b.*\b(send|envi\w+|mand\w+)\b/.test(s);
    if (downstream)d.thenSend=true;
    const targetText=one?when.s.replace(/\s+(?:immediately|agora|now|please|por favor)[!. ]*$/,'').trim():message;
    const before=one&&targetText.match(/\b(?:pay|send|transfer|pague|pagar?|envie|enviar?|mande|mandar?|transferir|transfira|transfere)\s+(?:o |a )?([a-z@][\w@ .'-]*?)(?=\s+\d|[.! ]*$)/i);
    const target=targetText.match(/(?:^|\s)(?:para|pro|pra|to|for)\s+(?:o |a )?([^,?!;\n]+?)(?=\s+(?:amanh[ãa]|tomorrow|[àa]s |at |na |on |todo |toda |every |em (?:USDC|EURC|cirBTC))|[.?!,;]*$)/i);
    if(choice)d.recipient={...choice};
    else if (addr.length===1) d.recipient=recipient(addr[0]);
    else if(/0x[a-z0-9]*/i.test(message))throw Error('recipient');
    else if ((op==='payment' || d.thenSend) && !another && !asTarget && !sameTarget) {
      const after=downstream && message.match(/(?:enviar|mandar|send)\b.*?\b(?:para|to)\s+(.+?)\.?$/i);
      const name=after?.[1] || target?.[1] || before?.[1] || (last?.missing==='recipient' && !amounts.length && !names.length && !schedule && !asked && !explicit && !correction ? message : '');
      if (name && /[a-z0-9]/.test(fold(name)) && !/^\d|^(usdc|eurc|cirbtc|eth|arc|base|ethereum|polygon|optimism|amanha|tomorrow|next |proxima |my own|mim\b|agora\b|now\b|para\b|to\b|the same|o mesmo|it\b|my\b|this\b|esse\b|in\b|me\b)/.test(fold(name))){
        const book=ctx.contacts||contacts();
        d.recipient=one?matchContact(name,book):recipient(name,book);
      }
    }
    if(one&&/^(?:(?:altere|muda|troque) (?:o )?destinatario|(?:use|usa) esse endereco|change (?:the )?recipient)[.! ]*$/.test(s))delete d.recipient;
    if(another)d.needsTarget=true;
    if(d.recipient?.address)d.needsTarget=false;
    if(d.recipient?.chain){
      const id=fold(d.recipient.chain).replace(/_/g,' ');
      const expected=d.destination||d.source;
      if(Number(id)!==expected && id!==fold(chainName(expected)) && id!==fold(chainName(expected))+' mainnet')throw Error('network');
    }
    if(nowRequest){d.previousTime=d.calendar;delete d.calendar;}
    else if(when.calendar){
      d.calendar=/deixa agendado/.test(s)&&d.previousTime?d.previousTime:when.calendar;
    }else if(schedule && op==='payment')d.calendar=calendar(s,d.calendar,ctx.now,ctx.zone);
    if(/outr[ao] rota|another route|different route/.test(s))d.route=(d.route||0)+1;
    else if(names.length||amounts.length||networks.length)d.route=0;
    d.missing=!d.token?'token':(!d.amount&&!d.percent)?'amount':op==='swap'&&!d.output?'output':
      op==='bridge'&&!d.destination?'destination':(op==='payment'||d.thenSend||d.needsTarget)&&!d.recipient?.address?'recipient':
      d.calendar && !d.calendar.startAt?'time':null;
    return d;
  }


  const intro=(...lines)=>'<div class="aut-intro" style="overflow-wrap:anywhere">'+lines.filter(Boolean).map(escape).join('<br>')+'</div>';
  const btn=(action,label)=>'<button type="button" class="das-btn review" onclick="'+action+'">'+escape(label)+'</button>';
  const open=(page,label)=>btn("showPage('"+page+"')",label);
  const chainName=n=>networkNames[n] || w.CHAIN_REGISTRY?.[n]?.name || String(n);
  const personal=()=>w.CapitalHub?.wallet?.();
  const agent=()=>w.CircleAgent?.peekAddress?.();
  const notReady=t=>intro(t('Dados indisponíveis. Atualize a carteira ou entre novamente.','Data unavailable. Refresh the wallet or sign in again.'));
  const timeLabel=(cal,lang)=>new Date(cal.startAt).toLocaleString(lang==='pt'?'pt-BR':'en-US',{timeZone:cal.zone})+' · '+cal.zone;
  const bounded=async job=>{
    let timer;
    try { return await Promise.race([job,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error('timeout')),12000);})]); }
    finally { clearTimeout(timer); }
  };

  function parseRows(input,book) {
    const repeated=new Set(),rows=[],errors=[];
    for(const [i,line] of input.split(/\r?\n/).entries()) {
      if(!line.trim() || (!i && /^(address|recipient|endereco|destinatario)[,;\t]/.test(fold(line))))continue;
      try {
        const m=line.match(/^\s*(.+?)\s*(?:[;,\t—–]| - |\s)\s*(\d+(?:[.,]\d+)*)\s*(?:[;,\t]|\s)\s*(USDC|EURC|cirBTC)\s*\.?\s*$/i);
        if(!m)throw Error('format');
        const who=recipient(m[1],book);
        const item=F.normalize({addr:who.address,token:m[3],amount:m[2]});
        const key=item.addr.toLowerCase()+':'+item.token;
        if(repeated.has(key))throw Error('duplicate');
        repeated.add(key);
        rows.push({...item,line:i+1});
      }catch{errors.push(i+1);}
    }
    return {rows,errors,totals:F.totals(rows)};
  }
  function rowsCard(batch,t,id) {
    return intro(t('Dados para revisão · sem envio','Data for review · nothing sent'),
      ...batch.rows.map(r=>'#'+r.line+' · '+r.addr+' · '+r.amount+' '+r.token),
      ...Object.entries(batch.totals).map(([symbol,amount])=>t('Total ','Total ')+amount+' '+symbol),
      batch.errors.length?t('Verifique as linhas ','Check rows ')+batch.errors.join(', '):'')+
      (id && batch.rows.length && !batch.errors.length?btn("autReviewRows('"+id+"')",ui('Revisar lote','Review batch')):'');
  }
  function batchPreview(chat,lines,t) {
    delete chat.draft;
    delete chat.plan;delete chat.paused;
    chat.documentRows=lines;
    chat.documentId=crypto.randomUUID();
    const batch=parseRows(lines.join('\n'),contacts());
    chat.reviewRows=batch.rows;
    return rowsCard(batch,t,chat.documentId);
  }
  function splitPayment(s){
    const words={dois:2,duas:2,two:2,tres:3,three:3,quatro:4,four:4,cinco:5,five:5};
    const m=s.match(/(?:divida|dividir|split|divide)\s+([\d.,]+)\s+(usdc|eurc|cirbtc)\s+(?:(?:igualmente|equally|evenly)\s+)?(?:entre|among|between)\s+(\d+|\w+)\s+(?:pessoas|people|recipients|contatos|destinatarios)/);
    if(!m)return null;
    const n=Number(words[m[3]] || m[3]),token=F.token(m[2]),digits=F.units[token],raw=F.atomic(m[1],digits);
    if(!Number.isSafeInteger(n) || n<2 || raw<BigInt(n))throw Error('split');
    if(raw%BigInt(n)){
      const error=Error('split');
      error.breakdown={count:n,each:F.format(raw/BigInt(n),digits),remainder:F.format(raw%BigInt(n),digits),token};
      throw error;
    }
    return {token,count:n,each:F.format(raw/BigInt(n),digits)};
  }
  async function readBalances(s,t,ctx) {
    const all=/total|todas|all balances/.test(s);
    const hub=/capital hub|gateway|unified balance/.test(s);
    const evm=/pessoal|personal|evm|metamask/.test(s);
    const circle=/agent|agente|circle wallet|carteira circle/.test(s);
    const selected=F.parts(s).names;
    if(/\b(usdt|btc|sol|dai|bnb)\b/.test(s))return notReady(t);
    const assets=selected.length?[...new Set(selected)]:symbols;
    const lines=[];
    const unknown=t('indisponível','unavailable');
    const amounts=(symbol,raw)=>typeof raw==='bigint'&&raw>=0n?F.format(raw,F.units[symbol])+' '+symbol:symbol+' · '+unknown;
    if(all || circle || (!hub && !evm)){
      const b=F.chain()===5042 && await Promise.resolve().then(()=>w.CircleAgent?.getBalance()).catch(()=>null);
      lines.push('Circle Agent Wallet · Arc Mainnet');
      if (!b?.ok || !b.isPerUser || b.chainId!==5042 || !agent() ||
          b.walletAddress?.toLowerCase()!==agent().toLowerCase()) lines.push(unknown);
      else {
        const data=w.CircleAgent.formatBalance(b);
        for(const sym of assets){
          const value=data[sym];
          const row=b.balances?.find(r=>F.token(r.token?.symbol)===sym);
          const qty=row?.token?.isNative && sym==='USDC'?18:F.units[sym];
          const meta=row?.token,registry=typeof CHAIN_REGISTRY!=='undefined'?CHAIN_REGISTRY:w.CHAIN_REGISTRY;
          const configured=registry?.[5042]?.tokens?.[sym]?.address;
          if(meta&&(meta.decimals!=null&&Number(meta.decimals)!==qty||meta.isNative&&sym!=='USDC'||
             !meta.isNative&&meta.tokenAddress&&meta.tokenAddress.toLowerCase()!==configured?.toLowerCase())){
            lines.push(sym+' · '+unknown);continue;
          }
          lines.push(value==null?sym+' · '+unknown:F.decimal(value,qty,true)+' '+sym);
        }
        if(/disponivel|available|operacional|operational|reserv|gas|locked|bloque/.test(s)){
          for(const sym of selected.length?assets:['USDC']){
            const v=await Promise.resolve().then(()=>w.AIWallet?.readOperational?.(sym)).catch(()=>null);
            lines.push(t('Disponível após reservas','Available after reserves')+' · '+amounts(sym,v?.available));
            if(v)lines.push(t('Alocações','Allocations')+' · '+amounts(sym,v.allocated),
              sym==='USDC'?t('Reserva de gás','Gas reserve')+' · '+F.format(v.reserve,18)+' USDC':'');
          }
        }
      }
    }
    if(evm || all) {
      lines.push(t('Carteira pessoal','Personal wallet')+' · '+chainName(F.chain()));
      const address=personal();
      const rows=await Promise.allSettled(assets.map(async sym=>{
        if(!validAddress(address))return null;
        const r=await w.CapitalHub.walletBalanceOnChain(sym,F.chain());
        return r?.asset===sym && r.chainId===F.chain() && Number(r.decimals)===F.units[sym]?r.atomic:null;
      }));
      rows.forEach((r,i)=>lines.push(amounts(assets[i],r.value)));
    }
    if(hub || all){
      lines.push('Capital Hub · Circle Gateway');
      let state=w.CapitalHub?.gateway();
      if(state && state.state!=='ok' && personal() && typeof ubGatewayFetch==='function'){
        try{await ubGatewayFetch();state=w.CapitalHub.gateway();}catch{state=null;}
      }
      const valid=!!personal() && state?.state==='ok' && state.ts>0 && state.ts<=Date.now() && Date.now()-state.ts<=90000;
      for(const sym of assets){
        const domains=state?.assets?.[sym]?.rows?.map(row=>row.domain)||[];
        const raw=valid && domains.length>0 && domains.length===new Set(domains).size?w.CapitalHub.total(state,sym):null;
        lines.push(amounts(sym,raw));
      }
    }
    if(all)lines.push(t('Saldos separados por origem. Não some representações do mesmo saldo.','Balances by source. Overlapping holdings are not added.'));
    ctx?.mark?.('balance',lines.some(x=>x.includes(unknown))?'partial or unavailable':'result shown');
    lines.push(t('Consulta','Checked')+' · '+new Date().toISOString());
    return intro(...lines);
  }
  function historyLimit(s){
    const names={one:1,uma:1,two:2,duas:2,three:3,tres:3,four:4,quatro:4,five:5,cinco:5,ten:10,dez:10};
    const match=s.match(/\b(?:ultimas?|ultimos?|last|latest|recent|history)\s+(\d+|\w+)/);
    const n=match && (names[match[1]]||Number(match[1]));
    return Number.isSafeInteger(n)&&n>0?n:/\b(?:ultimo|ultima)\b|last (?:transaction|transfer|payment)\b/.test(s)?1:10;
  }
  async function recent(resolveAmounts,audit=false) {
    const scope=F.scope(),owner=agent();
    const b=await w.CircleAgent?.getTransactions?.({resolveAmounts});
    if(scope!==F.scope() || !b?.ok || !b.isPerUser || b.chainId!==5042 || b.chainId!==F.chain() ||
       !Array.isArray(b.transactions) || !validAddress(owner) || b.walletAddress?.toLowerCase()!==owner.toLowerCase() ||
       b.transactions.some(x=>!x || (x.walletId && b.walletId && x.walletId!==b.walletId) ||
         (x.blockchain && x.blockchain!=='ARC')))throw Error('identity');
    if(audit)return b.transactions;
    const ids=new Set();
    return b.transactions.filter(x=>{
      if(!x.id || ids.has(x.id) || !Number.isFinite(Date.parse(x.createDate)) || Date.parse(x.createDate)>Date.now())return false;
      ids.add(x.id);return true;
    }).sort((a,b)=>Date.parse(b.createDate)-Date.parse(a.createDate));
  }
  const evmHash=value=>typeof value==='string' && /^0x[a-f0-9]{64}$/i.test(value);
  async function receiptFor(row){
    const scope=F.scope(),owner=agent(),p=w.AgentWalletManager?.getAgentProvider?.();
    if(!evmHash(row?.txHash) || !p || !validAddress(owner) || F.chain()!==5042)return null;
    const chain=p.send?await p.send('eth_chainId',[]):(await p.getNetwork()).chainId;
    if(Number(chain)!==5042 || scope!==F.scope())return null;
    const receipt=await p.getTransactionReceipt(row.txHash);
    if(!receipt || scope!==F.scope() || receipt.hash?.toLowerCase()!==row.txHash.toLowerCase() ||
       receipt.from?.toLowerCase()!==owner.toLowerCase() || !Number.isSafeInteger(receipt.blockNumber) ||
       receipt.blockNumber<=0 || ![0,1].includes(receipt.status))return null;
    return receipt;
  }
  async function historyEvidence(entries,s,t,ctx){
    const fees=/taxas|fees|(?:gastei|spent).*gas/.test(s);
    const rows=entries.filter(x=>x.transactionType==='OUTBOUND' || x.transactionType==='CONTRACT_EXECUTION');
    if(!fees){
      const row=rows[0],r=await receiptFor(row);
      if(!r)return intro(t('Última saída sem recibo verificável. Confira o histórico Circle.','Latest outgoing transaction has no verified receipt. Check Circle history.'),row?.state);
      return intro(r.status===1?t('Recibo confirmado na Arc Mainnet','Receipt confirmed on Arc Mainnet'):t('Revertida na Arc Mainnet','Reverted on Arc Mainnet'),
        t('Bloco','Block')+' '+r.blockNumber,r.hash)+
        '<a target="_blank" rel="noopener noreferrer" href="https://explorer.arc.io/tx/'+r.hash+'">View on Explorer</a>';
    }
    // Bound by the existing Circle page. Do not duplicate fees for multiple
    // entries referring to the same transaction. Failed mined calls also cost gas.
    const distinct=[...new Map(rows.filter(x=>evmHash(x.txHash)).map(x=>[x.txHash.toLowerCase(),x])).values()];
    const values=await Promise.allSettled(distinct.map(receiptFor));
    let count=0,total=0n;
    for(const {value:r} of values){
      if(typeof r?.gasUsed==='bigint' && r.gasUsed>0n && typeof r.gasPrice==='bigint' && r.gasPrice>0n){
        count++;total+=r.gasUsed*r.gasPrice;
      }
    }
    return count?intro(t('Subtotal de gás · recibos recentes verificados','Gas subtotal · verified recent receipts')+' ('+count+'/'+distinct.length+')',
      F.format(total,18)+' USDC',t('Taxas comerciais excluídas.','Excludes service fees.')):notReady(t);
  }

  async function activity(s,t,ctx) {
    if(/\b(agenda|agendamentos?|agendados|scheduled|schedules?|amanha|tomorrow)\b/.test(s) && !/cancel|pause|agende|schedule (?:a|this) /.test(s)){
      const zone=timezone(),tomorrow=calendar('amanhã',null,Date.now(),zone).date;
      const rows=ctx.schedules().filter(x=>x.nextRun && (!/amanha|tomorrow/.test(s) ||
        Math.floor(localParts(Date.parse(x.nextRun),zone)/86400000)*86400000===tomorrow));
      return intro(t('Agendamentos','Schedules')+' · '+zone,...rows.map(x=>[x.status,timeLabel({startAt:x.nextRun,zone},ctx.lang),x.amount+' '+x.token].join(' · ')),
        rows.length?'':t('Nenhum nessa seleção.','No schedules in this selection.'));
    }
    if(/pending|pendente|etapa|progress|andamento|status/.test(s) && !/ultima transferencia|last transfer/.test(s)){
      const rows=w.AIWallet?.getIntents?.() || [];
      const pending=rows.filter(x=>!['failed','rejected','cancelled','expired','reverted'].includes(x.status) &&
        !(x.status==='executed'&&x.confirmed && x.txHash && (!/bridge|crosschain/i.test(x.op)||x.destinationConfirmed)));
      const ops=w.CapitalHub?.ops?.().filter(x=>['Pending','Processing','Requires Review'].includes(x.status))||[];
      return intro(t('Pendências locais','Local pending operations'),
        ...pending.map(r=>[r.op,r.amount,r.token,r.status==='executed'?t('aguardando confirmação','awaiting confirmation'):r.status].join(' · ')),
        ...ops.map(r=>['Gateway',r.type,r.amount,r.asset,r.status].join(' · ')),
        (!pending.length&&!ops.length)?t('Nenhuma nessa seleção.','None in this selection.'):'',
        t('Uma confirmação na origem não comprova a chegada ao destino.','Source confirmation alone does not establish delivery.'));
    }
    const proof=/taxas|fees|(?:gastei|spent).*gas|(?:confirmad|confirmed|status|verifique|check).*(?:transfer|payment|pagamento)|(?:transfer|payment|pagamento).*(?:confirmad|confirmed|status)/.test(s);
    const entries=await recent(!proof).catch(()=>null);
    ctx.mark?.('history',entries?'result shown':'unavailable');
    if(!entries)return notReady(t);
    if (proof)
      return historyEvidence(entries,s,t,ctx);
    const incoming=/recebi|received|income/.test(s),outgoing=/gastei|paguei|spent|paid|enviei|have i sent|did i send|sent this/.test(s);
    if(incoming || outgoing){
      const zone=timezone(), now=localParts(Date.now(),zone);
      const dt=new Date(now),day=now-now%86400000;
      const since=/semana|week/.test(s)?day-86400000*((dt.getUTCDay()+6)%7):/mes|month/.test(s)?Date.UTC(dt.getUTCFullYear(),dt.getUTCMonth(),1):/hoje|today/.test(s)?day:0;
      const included=[],seen=new Set();
      for(const x of entries) {
        const key=evmHash(x.txHash)?x.txHash.toLowerCase()+':'+(x.logIndex??''):x.id;
        if(!x.id || seen.has(key) || Date.parse(x.createDate)>Date.now() || !['COMPLETE','CONFIRMED'].includes(x.state)||!x.txHash ||
          !Number.isFinite(Date.parse(x.createDate)) || localParts(Date.parse(x.createDate),zone)<since ||
          x.transactionType!==(incoming?'INBOUND':'OUTBOUND'))continue;
        const token=F.token(x.token?.symbol);
        if(!token || x.amounts?.length!==1 || typeof x.amounts[0]!=='string')continue;
        const decimals=token==='USDC' && x.token.isNative?18:F.units[token];
        const registry=typeof CHAIN_REGISTRY!=='undefined'?CHAIN_REGISTRY:w.CHAIN_REGISTRY;
        const address=registry?.[5042]?.tokens?.[token]?.address;
        if(!symbols.includes(token) || x.token.decimals!=null && x.token.decimals!==decimals ||
           x.token.tokenAddress && x.token.tokenAddress.toLowerCase()!==address?.toLowerCase())continue;
        const amount=F.atomic(x.amounts[0],decimals);
        if(amount<=0n)continue;
        included.push({token,amount:amount*10n**BigInt(18-decimals)});seen.add(key);
      }
      const sums=new Map();
      for (const {token,amount} of included)sums.set(token,(sums.get(token)||0n)+amount);
      return intro(t('Subtotal das transferências identificadas no histórico recente · Circle','Subtotal of identified transfers in recent Circle history'),
        ...Array.from(sums,([k,v])=>F.format(v,18)+' '+k),!included.length?t('Sem evidência suficiente.','Insufficient evidence.'):'');
    }
    return intro('Circle Agent Wallet',...entries.slice(0,historyLimit(s)).map(x=>
      [x.createDate,x.transactionType,x.state,Array.isArray(x.amounts) && x.amounts.length && x.token?.symbol
        ? x.amounts.join(', ')+' '+x.token.symbol : t('Valor indisponível','Amount unavailable')].filter(Boolean).join(' · ')),
      entries.length?'':t('Sem transações.','No transactions.'));
  }

  // Quotes are display-only. Retain no calldata, approval or executable payload.
  async function quote(d,now=Date.now()) {
    const to=d.op==='bridge'?d.destination:d.source;
    const out=d.op==='bridge'?d.token:d.output;
    const addr=d.wallet==='personal'?personal():agent();
    const amount=F.atomic(d.amount,F.units[d.token]);
    if((d.wallet!=='personal' && d.source!==5042) || !validAddress(addr) || d.source!==F.chain() || !to || (out===d.token && to===d.source))return null;
    const options={tokenIn:d.token,tokenOut:out,amountInRaw:amount,chainId:d.source,
      fromChainId:d.source,toChainId:to,userAddress:addr,slippageBps:100};
    const target=d.op==='bridge' && d.recipient?.address;
    let routes;
    if(d.op==='bridge'){
      const decision=await w.LiFiAdapter?.getRoutes({...options,fromAddress:addr,toAddress:target||addr});
      if(!decision?.ok)return null;
      routes=decision.routes.map(r=>({...r,expectedOutRaw:r.toAmountRaw,minOutRaw:r.toAmountMinRaw,estimatedTime:r.executionDuration}));
    } else {
      const decision=await w.SwapAggregator?.getBestQuote(options);
      routes=decision?.quotes || (decision?.best?[decision.best]:[]);
    }
    const good=routes.filter(q=>q.ok && q.executable!==false && (!q._rawRoute ||
      (Number(q._rawRoute.fromChainId)===d.source && Number(q._rawRoute.toChainId)===to &&
       String(q._rawRoute.fromAmount)===String(amount) && (!q._rawRoute.toAddress || q._rawRoute.toAddress.toLowerCase()===(target||addr).toLowerCase()))) && typeof q.expectedOutRaw==='bigint' && q.expectedOutRaw>0n &&
      typeof q.minOutRaw==='bigint' && q.minOutRaw>0n && q.minOutRaw<=q.expectedOutRaw &&
      (q.amountInRaw==null || q.amountInRaw===amount) && (!q.tokenIn || q.tokenIn===d.token) && (!q.tokenOut || q.tokenOut===out) &&
      (q.fromChainId??q.chainId??d.source)===d.source && (q.toChainId??to)===to &&
      (q.expiresAt??(q._fetchedAt??now)+160000)>Date.now());
    good.sort((a,b)=>a.expectedOutRaw>b.expectedOutRaw?-1:a.expectedOutRaw<b.expectedOutRaw?1:0);
    const q=good[d.route||0];
    if(!q)return null;
    return {route:q.label||q.source,count:good.length,asset:out,
      estimated:F.format(q.expectedOutRaw,F.units[out]),minimum:F.format(q.minOutRaw,F.units[out]),
      expiresAt:Math.min(now+160000,q.expiresAt??(q._fetchedAt??now)+160000),
      fee:q.feeCostUSD??null,gas:q.gasCostUSD??null,impact:q.priceImpact??null,
      seconds:q.estimatedTime??null,slippageBps:options.slippageBps};
  }


  function supportsAgentReview(d) {
    if(d.op==='payment')return symbols.includes(d.token) && validAddress(d.recipient?.address);
    if(d.route || !d.quote || d.quote.expiresAt<=Date.now() || d.thenSend || d.recipient)return false;
    // Other supported routes stay in the full provider selection interface.
    if(d.op==='bridge')return d.token==='USDC' && [1,8453,42161,10,137].includes(d.destination);
    return d.op==='swap' && symbols.includes(d.token) && symbols.includes(d.output) && d.token!==d.output;
  }
  const missing={
    token:['Qual ativo deseja usar?','Which asset should I use?'],
    output:['Para qual ativo?','Which token should you receive?'],
    amount:['Qual é o valor?','What amount?'],
    recipient:['Para quem? Informe o contato ou endereço.','Who should receive it? Enter a contact or address.'],
    destination:['Qual é a rede de destino?','Which destination network?'],
    time:['Qual é a data e o horário?','Which date and time?']
  };

  function render(d) {
    const t=translate(d.lang), q=d.quote, c=d.calendar, who=d.recipient;
    const type=c?'schedule':d.op;
    const rows=[t('Rascunho','Draft')+' · '+t(...labels[type]),
      (d.wallet==='personal'?t('Carteira pessoal','Personal wallet'):'Circle Agent Wallet')+' · '+chainName(d.source)+
        (d.destination?' → '+chainName(d.destination):''),
      [d.percent?d.percent+'%':'',d.amount,d.token,d.output?'→ '+d.output:''].filter(Boolean).join(' ')];
    if(d.simulation)rows.push(t('Simulação · nenhuma operação enviada.','Simulation · nothing submitted.'));
    if(d.thenSend)rows.push(t('Depois, enviar apenas o valor efetivamente recebido. Etapa separada, sem autorização automática.','Then send only the actual confirmed output. Separate step, no automatic authorization.'));
    if(who?.personal)rows.push(t('Origem Circle','Circle source')+' · '+(validAddress(agent())?agent():t('Verifique a sessão','Verify session')),
      who.address?t('Destino pessoal','Personal destination'):t('Conecte a carteira pessoal de destino.','Connect the destination wallet.'));
    if(who?.address)rows.push([who.name,who.address].filter(Boolean).join(' · '));
    if(who?.ambiguous)rows.push(t('Encontrei vários destinatários. Escolha um deles.','I found multiple matching recipients.'));
    else if(who?.choices?.length)rows.push(t('Você quis dizer','Did you mean')+' '+who.choices[0].name+'?');
    else if(who?.query)rows.push(t('Contato não localizado.','Contact not found.'));
    if(c){
      rows.push(({once:t('Uma vez','Once'),monthly:t('Mensal','Monthly'),weekly:t('Semanal','Weekly'),daily:t('Diário','Daily')})[c.freq]);
      if(c.startAt)rows.push(timeLabel(c,d.lang),c.months?c.months+t(' meses',' months'):'',t('Requer o executor ativo no navegador.','Requires the browser executor to be active.'));
    }
    if(d.missing==='time'){
      rows.push(c.issue==='past'?t('O horário já passou. Qual é a nova data?','This time has passed. Which date should I use?'):
        c.issue?t('Confira a data, a hora e o fuso.','Check the date, time and time zone.'):
        c.date!=null?t('Qual o horário do pagamento?','What time would you like to schedule this payment?'):
        c.minute!=null?t('Em qual data?','Which date should I use?'):t(...missing.time));
    }else if(d.missing && !who?.choices?.length&&!who?.ambiguous)rows.push(d.op==='payment' && d.missing==='token'?
      t('Qual ativo deseja enviar?','Which asset would you like to send?'):t(...missing[d.missing]));
    if (d.available) rows.push(d.wallet==='personal'?t('Saldo da carteira','Wallet balance')+' · '+d.available+' '+d.token:t('Disponível após reservas','Available after reserves')+' · '+d.available+' '+d.token);
    if (d.op==='bridge' && !d.needsTarget && !who && validAddress(d.wallet==='personal'?personal():agent()))
      rows.push(t('Destino','Destination')+' · '+(d.wallet==='personal'?personal():agent()));
    if(d.op!=='payment' && (!d.missing || d.thenSend && d.missing==='recipient')){
      if(!d.available)rows.push(t('Saldo disponível não verificado.','Available balance not verified.'));
      if(!q)rows.push(t('Cotação indisponível para esta rota.','Quote unavailable for this route.'));
      else rows.push(t('Estimativa','Estimate')+' · '+q.route+' · '+q.estimated+' '+q.asset,
        t('Mínimo','Minimum')+' · '+q.minimum+' '+q.asset,
        t('Taxa da rota','Route fee')+' · '+(q.fee==null?'—':'≈ $'+q.fee)+' · '+t('Gás','Gas')+' · '+(q.gas==null?'—':'≈ $'+q.gas),
        'Slippage · '+F.format(BigInt(q.slippageBps),2)+'% · '+t('Impacto','Impact')+' · '+(q.impact??'—'),
        (q.seconds?q.seconds+' s · ':'')+t('Válida até ','Valid until ')+new Date(q.expiresAt).toLocaleTimeString(d.lang==='pt'?'pt-BR':'en-US'),
        t('Referência. Confirme a rota e o mínimo no módulo antes de executar.','Indicative. Check the route and minimum in the module before execution.'));
    }
    let controls=who?.choices?.length?who.choices.map((r,i)=>btn("autPickRecipient('"+d.id+"',"+d.rev+","+(i+1)+")",
      (i+1)+'. '+r.name+' · '+r.address.slice(0,6)+'…'+r.address.slice(-4))).join(''):who?.query?open('recipients','Recipients'):'';
    if(!d.missing && !d.simulation){
      const independent=!symbols.includes(d.token) || d.wallet==='personal' || d.source!==5042 || d.source!==F.chain();
      if(d.op!=='payment'|| independent){
        const page=d.op==='payment'?(d.calendar?'schedule':'send'):d.op;
        controls=open(page,ui('Revisar em ','Review in ')+({swap:'Swap',bridge:'Bridge',schedule:ui('Agendamentos','Schedule'),send:ui('Envios','Send')})[page]);
      }
      // A quote has no action on the wallet. The explicit Circle action always
      // resolves an in-memory revision and uses the existing policy engine.
      if(!independent && !d.submitted && supportsAgentReview(d) && d.op!=='payment'){
        controls+=btn("autReviewDraft('"+d.id+"',"+d.rev+")",d.op==='bridge'?
          ui('Autorizar via CCTP · nova cotação','Authorize via CCTP · new quote'):
          ui('Autorizar swap do agente · nova cotação','Authorize agent swap · new quote'));
      }
      if(!independent && d.op==='payment' && !d.submitted){
        controls=btn("autReviewDraft('"+d.id+"',"+d.rev+")",c?ui('Autorizar agendamento','Authorize schedule'):ui('Autorizar na AI Smart Wallet','Authorize via AI Smart Wallet'));
      }
    }
    return intro(...rows)+controls;
  }
  function reviewable(d,id,rev) {
    return !!(d && d.id===id && d.rev===rev && d.scope===F.scope() && d.source===F.chain() && d.source===5042 &&
      supportsAgentReview(d) && !d.missing && !d.submitted && !d.simulation && d.wallet!=='personal');
  }
  async function revalidate(d) {
    if(!reviewable(d,d.id,d.rev) || !agent())throw Error('identity');
    F.normalize({addr:d.recipient?.address||agent(),token:d.token,amount:d.amount,chainId:d.source});
    if(d.op!=='payment'){
      const again=await bounded(quote(d));
      if(!again || ['route','asset','minimum','estimated','slippageBps','fee','gas'].some(k=>d.quote[k]!==again[k]))throw Error('changed');
    }
    if(d.recipient?.personal && (!validAddress(personal()) || d.recipient.address.toLowerCase()!==personal().toLowerCase()))throw Error('recipient');
    if(d.recipient?.name) {
      const saved=d.op==='payment'?matchContact(d.recipient.contactId||d.recipient.name,contacts()):recipient(d.recipient.name,contacts());
      if(d.op==='payment'&&(saved.name!==d.recipient.name||saved.chain!==d.recipient.chain||saved.contactId!==d.recipient.contactId))throw Error('recipient');
      if(saved.address?.toLowerCase()!==d.recipient.address.toLowerCase())throw Error('recipient');
    }
    if(d.percent) {
      const v=await w.AIWallet.readOperational(d.token);
      if(percent(v?.available,d.percent,F.units[d.token])!==d.amount)throw Error('changed');
    }
    if(d.calendar && (d.calendar.zone!==timezone() || !(Date.parse(d.calendar.startAt)>Date.now())))throw Error('time');
    if(d.scope!==F.scope())throw Error('identity');
  }

  // Interruptions are read-only. Never pass a question through the command
  // parser just because the last draft was waiting for an amount or a name.
  const guide=[
    [/circle (?:ai smart )?wallet|carteira circle|ai smart wallet/,'AI Smart Wallet','Consulte a carteira Circle individual, permissões e execuções.','Check your individual Circle wallet, permissions and executions.'],
    [/evm|personal wallet|carteira pessoal/,'Personal wallet','A carteira conectada é independente da carteira Circle.','Your connected wallet is independent of the Circle wallet.'],
    [/capital hub|gateway/,'Capital Hub · Circle Gateway','Confira os saldos por rede antes de depositar, enviar ou sacar.','Check balances by network before depositing, sending or withdrawing.'],
    [/bridge|ponte/,'Bridge','Escolha origem, destino e ativo. Compare rotas, custo e tempo antes de confirmar.','Choose source, destination and asset. Compare routes, fees and times before confirming.'],
    [/swap|troca/,'Swap','Selecione os ativos e compare cotações e o mínimo a receber.','Choose assets and compare quotes and minimum output.'],
    [/multisend|batch|lote/,'Batch Payments · Multisend','Revise as linhas, destinatários e totais antes de confirmar um lote.','Check rows, recipients and totals before approving a batch.'],
    [/billing|invoice|fatura|payment link|cobranca/,'Billing · Invoices · Payment Links','Crie uma fatura ou link e acompanhe a situação da cobrança.','Create an invoice or a link and track its payment status.'],
    [/schedule|queue|agenda|fila/,'Schedule · Queue','Verifique horários, recorrências e a fila de execução.','Review timing, recurrence and queued operations.'],
    [/liquidity|liquidez/,'Liquidity','Consulte o pool, ativos do par e posições.','Inspect pools, token pairs and positions.'],
    [/\brwa\b/,'RWA','Confira o ativo, a rede e a cotação antes de negociar.','Review the asset, chain and quote before trading.'],
    [/recipient|template|destinatario|modelo/,'Recipients · Templates','Revise contatos e modelos salvos antes de reutilizá-los.','Check saved contacts and templates before reuse.'],
    [/reports?|tax\b|imposto|relatorio/,'Reports · Tax','Confira o período e as transações incluídas nos relatórios.','Review the period and the transactions included in reports.'],
    [/x402/,'x402','Confira a solicitação HTTP de pagamento e o destinatário no Send Assets.','Inspect the HTTP payment request and recipient in Send Assets.'],
    [/send assets|enviar ativos/,'Send Assets','Escolha carteira, rede, ativo, valor e destinatário. Confira os custos antes de confirmar.','Choose wallet, chain, asset, amount and recipient. Review costs before confirming.'],
    [/history|historico/,'Transaction history','Confira o estado e o hash de cada operação na carteira de origem.','Check status and transaction hash in the source wallet.']
  ];
  // All financial answers stay in the browser. Reuse the wallet's scoped
  // operational read and transfer review, never a model-supplied balance.
  async function financialInquiry(s,prior,t,ctx,current) {
    const query=/\?|^(?:confira|exiba|show|list|tell|before|how|what|which|check|quanto|qual|quais|antes|verifique|mostre|consulte|calcule|calculate|compare|estimate|estime|is my|did my)\b/.test(s);
    const clarification=()=>intro(t('Confira ativo, valor e destinatário para calcular o saldo após o gás.','Specify asset, amount and recipient to calculate funds after gas.'));
    if(query && /\b(?:saldo|balance|disponivel|available)\b/.test(s) && /(?:historico|history|ultimas? (?:transacoes|transferencias)|recent transactions|last transfers)/.test(s)) {
      const wallet=await bounded(readBalances(s,t,ctx));
      if(!current())return notReady(t);
      return wallet+await bounded(activity(s,t,ctx));
    }
    if(query && /(?:metade|half|\d\s*%)/.test(s) && /saldo|balance|available|disponivel/.test(s)) {
      const match=s.match(/(\d+(?:[,.]\d+)?)\s*%/);
      const names=F.parts(s).names;
      const token=names[0]||prior?.token||'USDC';
      if(F.chain()!==5042 || !symbols.includes(token) || names.length>1 ||
        /[-+]\s*\d|pessoal|personal|gateway|capital hub|evm|\b(?:usdt|btc|usd|dai|eth)\b/.test(s) ||
        (s.match(/%/g)||[]).length>1 || (!match && !/half|metade/.test(s)))return notReady(t);
      const data=await bounded(w.AIWallet?.readOperational?.(token));
      if(!data || typeof data.available!=='bigint')return notReady(t);
      const rate=match?.[1]||'50',pct=F.atomic(rate,6);
      if(pct>100000000n || data.available<0n)throw Error('percent');
      const share=data.available*pct/100000000n;
      return intro(t('Saldo operacional após reservas, antes do gás','Operational balance after reserves, before gas')+
        ' · '+F.format(data.available,F.units[token])+' '+token,rate+'% · '+F.format(share,F.units[token])+' '+token);
    }
    // A substring like "sobr" also matches "sobre" (about), and "restar"
    // occurs in "restart". Neither should trigger a review of a prior payment.
    const remainingFunds=/\b(?:sobr(?:as?|am|ou|avam?|ando|assem?)|(?:sobr|rest)ar(?:a|am|ao|iam?|em|mos|ei|emos)?|saldo (?:restante|apos)|left (?:after|if)|remain(?:ing)? (?:balance|after|if)|would be left)\b/;
    if (query && remainingFunds.test(s) && !/limite|allowance|permission|autorizac/.test(s)) {
      const {amounts,names}=F.parts(s);
      if(amounts.length>1 || names.length>1 || /swap|bridge|usdt|\bbtc\b|gateway|capital hub|personal balance|saldo pessoal/.test(s))return clarification();
      const draft=prior?.op==='payment' && !prior.submitted && prior.wallet!=='personal' && !prior.calendar?prior:null;
      const token=names[0]||draft?.token;
      if(!symbols.includes(token)||(!amounts.length&&!draft?.amount)||F.chain()!==5042)return clarification();
      const digits=F.units[token],amount=F.decimal(amounts[0]??draft.amount,digits);
      const raw=F.atomic(amount,digits);
      const target=s.match(/0x[a-f\d]{40}\b/g)||[];
      if(target.length>1 || /0x/.test(s)&&!target.length)return clarification();
      const to=target[0] || (/para (a )?minha carteira pessoal|to my personal wallet/.test(s)?personal():
        !/\b(para|to) \S/.test(s)?draft?.recipient?.address:null);
      if(validAddress(to)){
        const r=await bounded(w.AIWallet?.reviewPayment?.({token,amount,to}));
        if(!r?.funds || !r.estimate || r.funds.gasCovered===false)return clarification();
        const left=r.funds.available-raw;
        return intro(t('Simulação para','Estimate for')+' '+to,
          t('Gás estimado','Estimated gas')+' · '+F.format(r.estimate.estimated,18)+' USDC',
          left<0n?t('Saldo operacional insuficiente.','Insufficient operational funds.'):
          t('Restante após o orçamento de gás','Remaining after gas budget')+' · '+F.format(left,digits)+' '+token);
      }
      const data=await bounded(w.AIWallet?.readOperational?.(token));
      if(!data)return notReady(t);
      return intro(data.available<raw?t('Saldo operacional insuficiente.','Insufficient operational funds.'):
        t('Restante antes do gás','Remaining before gas')+' · '+F.format(data.available-raw,digits)+' '+token)+clarification();
    }
    if(query && /(?:ultima cotacao|last quote|best quote|melhor cotacao|compare.*(?:routes|rotas))/.test(s)) {
      if(prior && ['swap','bridge'].includes(prior.op) && !prior.missing && !prior.submitted &&
        !networkList(s).some(n=>![prior.source,prior.destination].includes(n)) &&
        !F.parts(s).names.some(n=>![prior.token,prior.output].includes(n))){
        const fresh=await bounded(quote(prior)).catch(()=>null);
        return render({...prior,lang:ctx.lang,simulation:true,quote:fresh,available:undefined});
      }
      const dest=networkList(s).map(chainName).join(' → ');
      return intro(t('Informe o valor, os ativos e as redes para comparar as rotas atuais.','Specify amount, assets and networks to compare current routes.'),dest)+
        (/bridge|base|enviar|cross.chain/.test(s)?open('bridge','Bridge'):open('swap','Swap'));
    }
    if(query && /(?:enviei|sent this|have i sent|how much did i send|taxas?.*(?:gastei|paguei)|gastei.*taxas|spent.*fees|fees.*paid|pagamentos (?:estao )?agendados|last transaction|ultima transacao|ultima transferencia|last payment|last \w+ transfers|latest \w+ transfers|ultimas? (?:\d+|cinco) (?:transacoes|transferencias))/.test(s))
      return bounded(activity(s,t,ctx));
    if(query && /ativos possuo|tokens do i (?:have|own)|assets do i (?:hold|own|have)|por carteira|por rede|per wallet|by wallet|by network|per network/.test(s))
      return bounded(readBalances(s+' all balances',t,ctx));
    if(/^(?:crie|criar|create|make|prepare|gere|gerar)\b/.test(s) && /cobranca|charge|fatura|invoice|payment link|link de pagamento/.test(s)) {
      const isInvoice=/fatura|invoice/.test(s);
      const {names,amounts}=F.parts(s);
      if(names.length>1 || amounts.length>1)throw Error('amount');
      if(/usdt|dai|brl|\bbtc\b/.test(s))throw Error('asset');
      // Preserve complete requests for the existing invoice/link engine.
      if(!/cobranca|charge/.test(s) && names.length && amounts.length)return null;
      const value=amounts[0]&&names[0]?F.decimal(amounts[0],F.units[names[0]])+' '+names[0]:'';
      return intro(isInvoice?t('Fatura · confira cliente, valor e vencimento.','Invoice · review client, amount and due date.'):
        t('Cobrança · confira destinatário, valor e validade.','Charge · review recipient, amount and expiration.'),value,
        t('Continue em Billing. Nenhuma cobrança emitida.','Continue in Billing. Nothing issued.'))+open('invoices','Billing');
    }
    if(query && /(?:cobrancas?|charges?)\b/.test(s) && /pendente|pending|open/.test(s)){
      return ['links','invoices'].map(key=>{
        const rows=ctx.records(key).filter(i=>/^(pending|outstanding|unpaid|open|active)$/i.test(i.status));
        return intro(key==='links'?t('Links de pagamento','Payment links'):t('Faturas','Invoices'),
          ...rows.map(i=>[i.id,i.label||i.toName,i.total??i.amount,i.currency||i.token,i.status].filter(x=>x!=null).join(' · ')),
          !rows.length?t('Sem registros identificados para esta conta.','No matching records for this account.'):'');
      }).join('')+open('invoices','Billing');
    }
    return null;
  }

  async function inquiry(s,prior,t,ctx,current){
    if (/\b(?:envie|enviar|send|transfer|transferir|pague|pay)\b/.test(s) && !s.includes('?') &&
        /(?:para|to|pra) (?:a )?(?:minha |my )?(?:carteira pessoal|personal wallet)/.test(s))return null;
    if(/%|metade|half/.test(s) && !s.includes('?'))return null;
    const parts=[];
    const question=/\?|^(?:check|consult|list|how|what|who|which|why|explain|show|tell|where|can i|can you|mostre|quais?|qual|quanto|como|onde|o que|por que|porque|explique|posso|espere|wait)\b/.test(s);
    const help=/^(?:explique|como funciona|o que e|explain|what is|how (?:do|does|can|to))\b/.test(s);
    const balance=/\b(?:saldo[s]?|balances?|quanto (?:eu )?tenho|how much do i have|quanto posso enviar|how much can i (?:transfer|send))\b/.test(s);
    const address=question && /wallet|carteir[ao]s?|endereco|address/.test(s) &&
      (!balance || /address|enderec|qual .*carteira|which wallet/.test(s)) && !/como funciona|explain|explique|how does/.test(s);
    if(address && !/explique|explain/.test(s) && (!help || /\b(?:my|minha|meu|address|endereco)\b/.test(s))){
      const a=personal();
      if(!/circle/.test(s)||/evm|pessoal|personal|wallets|carteiras/.test(s))
        parts.push(intro(t('Carteira pessoal','Personal wallet'),validAddress(a)?a:t('Não conectada','Not connected')));
      if(!/^(?:what is my |qual e a minha )?(?:evm|personal wallet|carteira pessoal)/.test(s)){
        const b=await bounded(Promise.resolve().then(()=>w.CircleAgent?.getStatus(true))).catch(()=>null);
        const ok=b?.ready && b.isPerUser && b.chainId===5042 && F.chain()===5042 &&
          validAddress(agent()) && agent().toLowerCase()===b.walletAddress?.toLowerCase();
        ctx.mark?.('wallet_info',ok?'result shown':'unavailable');
        parts.push(intro('Circle AI Smart Wallet · Arc Mainnet',ok?agent():t('Verifique sua sessão e a carteira Circle.','Check your session and Circle wallet.')));
      }
    }
    if((question||/^(?:quero alterar|change my|review|manage|editar)/.test(s)) &&
        /permiss|permits?|autorizac|limite|spending limit|daily limit|allowance|spending power/.test(s)){
      const active=w.AgentAuthorization?.getActive?.();
      ctx.mark?.('permissions',active?'result shown':'unavailable');
      parts.push(intro(t('Permissões ativas','Active permissions'),...(active?.length?active.map(a=>
        [a.agentWallet,a.allowedOperations?.join(', ')||w.AgentAuthorization.fmtAllowedOps(a),
          a.allowedTokens.join(', '),a.allowedNetworks.join(', '),new Date(a.expiresAt).toISOString(),
          a.allowedRecipients?.join(', '),a.usedSpending!=null?t('Utilizado','Used')+' · '+a.usedSpending:'',
          w.AgentPayment?.allowance?.(a,ctx.lang),a.maxPerTx?t('Por operação','Per transaction')+' · '+a.maxPerTx:''].join(' · ')):
        [active?t('Nenhuma ativa nesta conta.','None active for this account.'):t('Consulta indisponível.','Lookup unavailable.')]))+
        btn('AgentPayment.open()','Review permissions'));
    }
    if(/(?:recusad|rejeitad|denied|rejected|failed|falhou)/.test(s) && question){
      const why=prior?.lastCheck || w.AIWallet?.getIntents?.().find(x=>x.id===prior?.submitted)?.reason;
      parts.push(intro(why?t('Última verificação deste pagamento','Last check for this payment'):
        t('Não há motivo confirmado neste rascunho. Confira permissões, saldo operacional e gás no histórico da carteira.',
          'No verified reason for this draft. Check permissions, operational balance and gas in wallet history.'),why)+open('aiwallet','AI Smart Wallet'));
    }
    const fee=question && /\bgas\b|taxa de rede|network fee|transfer fee/.test(s) && !/gas reserve|reserva de gas/.test(s);
    const available=/disponivel|available|quanto posso enviar|how much can i (?:send|transfer)/.test(s);
    if((balance || /(?:quanto (?:eu )?tenho disponivel|how much is available|disponivel no capital hub)/.test(s)) && !/%|metade|half|troque|swap \d|enviar \d/.test(s))parts.push(await bounded(readBalances(s+(available?' available':''),t,ctx)));
    if((fee||available && balance) && !/hub|gateway|evm|personal|pessoal/.test(s)){
      if(prior?.op==='payment'&&!prior.missing && !prior.submitted && !prior.calendar && prior.wallet!=='personal'){
        const r=await bounded(Promise.resolve().then(()=>w.AIWallet.reviewPayment({
          token:prior.token,to:prior.recipient.address,amount:prior.amount}))).catch(()=>null);
        if(r?.estimate && r.funds)parts.push(intro(t('Gás estimado','Estimated gas')+' · '+F.format(r.estimate.estimated,18)+' USDC',
          t('Disponível após reservar gás, antes dos limites','Available after gas budget, before limits')+
          ' · '+F.format(r.funds.available,F.units[prior.token])+' '+prior.token));
        else parts.push(intro(t('Estimativa de gás indisponível.','Gas estimate unavailable.')));
      }else parts.push(intro(t('O saldo operacional ainda não desconta o custo da rede. Para estimar o gás, informe ativo, valor e destinatário.',
        'Operational balance excludes the network cost calculation. To estimate gas, specify asset, amount and recipient.')));
    }
    if(question && /redes suportadas|supported (?:networks|chains)/.test(s))
      parts.push(intro(t('Rede atual','Current network')+' · '+chainName(F.chain()),t('As opções dependem da operação. Consulte o seletor de redes.','Options depend on the operation. Check the network selector.')));
    if(!parts.length && help && !/[\d]+ (?:usdc|eurc|cirbtc)/.test(s)){
      const matches=guide.filter(([re])=>re.test(s));
      if(matches.length)parts.push(intro(t('Guia do aplicativo · disponibilidade conforme a conta e a rede','App guide · availability depends on account and network'),
        ...matches.map(([,name,pt,en])=>name+' · '+t(pt,en))));
    }
    if(!parts.length)return null;
    return current()?parts.join(''):notReady(t);
  }

  // Ask the configured interpreter about ambiguous phrasing only. No address
  // book, values, past transcript, model-authored terms or write tool is used.
  async function clarifyPayment(s,prior,ctx,t){
    if(!ctx.clarifyPayment||s.length>240||/[?\n;]|(?:swap|bridge|batch|folha|lote|invoice|fatura|payroll|recurr|cross.chain|x402|saldo|balance|history|historico|explain|explique)/.test(s)||
       !/\b(?:usdc|eurc|cirbtc)\b/.test(s)||!/\d/.test(s))return null;
    let redacted=s;
    for(const c of contacts()){
      for(const label of [c.name,c.alias,c.nickname,c.company,c.businessName,...(Array.isArray(c.aliases)?c.aliases:[])]){
        if(!label)continue;
        for(const word of fold(label).split(/\s+/))if(word.length>1)redacted=redacted.replaceAll(word,'[recipient]');
      }
    }
    const text=redacted.replace(/0x[a-z0-9]+/gi,'[address]').replace(/\d[\d.,]*/g,'[number]')
      .replace(/\b(?:usdc|eurc|cirbtc)\b/g,'[asset]').replace(/\b(?:to|for|pra|para|pro|with|com) .*/,v=>v.split(' ')[0]+' [recipient]');
    const kind=prior?.op==='payment'&&!prior.submitted?(prior.calendar?'scheduled':'immediate'):'none';
    const label=await ctx.clarifyPayment('PAYMENT_CLARIFICATION. Draft '+kind+'. Phrase '+text).catch(()=>null);
    if(!ctx.current())return null;
    if(label==='scheduled')return intro(t('Para qual data e horário deseja agendar o pagamento?', 'Which date and time should the payment be scheduled for?'));
    if(label==='edit'&&kind!=='none')return intro(t('Qual campo do pagamento deseja alterar?', 'Which payment detail would you like to change?'));
    if(label==='cancel'&&kind!=='none')return intro(t('Deseja cancelar o rascunho? Digite “cancelar” para descartá-lo.', 'Cancel this draft? Type “cancel” to discard it.'));
    if(label==='immediate')return intro(t('Quer pagar agora? Informe o pedido com “pague”, valor, ativo e destinatário.', 'Send now? Include “send”, amount, token and recipient.'));
    return intro(t('É um pagamento imediato ou agendado?', 'Is this an immediate or scheduled payment?'));
  }

  async function respond(message,ctx) {
    const s=normalized(message);
    const chat=ctx.chat,scope=F.scope();
    const resuming=/^(?:retom\w*|resume|continue|voltar? ao|prosseguir)\b/.test(s);
    const prior=chat.draft?.scope===scope&&(!chat.paused||resuming)?chat.draft:null;
    if (!ctx.current())return null;
    const lang=detect(s,chat.lang),t=translate(lang);
    ctx.lang=chat.lang=lang;
    // A submitted draft is not editable. Resolve a separate management
    // request against persisted schedules before attempting draft correction.
    if(w.AgentScheduleManagement&&!quotedDiscussion(message)){
      const response=await w.AgentScheduleManagement.respond(message,ctx,prior,t);
      if(response||!ctx.current()||scope!==F.scope())return response;
    }
    const recalled=w.AgentMemory?.recall(message,chat,lang);
    if(recalled)return intro(recalled);
    if(quotedDiscussion(message)){ctx.discuss?.();return null;}
    const current=()=>ctx.current() && scope===F.scope();
    try {
      const archive=w.AgentMemory?.archive?.(message,ctx.archives?.()||[],lang);
      if(archive)return intro(...archive);
      if(prior?.op==='payment'&&!prior.submitted&&chat.operations?.some(o=>!o.submitted&&o.id===chat.operationId)&&
         /^(?:change|mude|muda|troque|altere|cancel\w*|coloca|na verdade|actually)\b/.test(s)&&
         !/\b(payment|pagamento|swap|bridge|lote|batch)\b/.test(s))
        return intro(t('Qual operação você quer alterar?', 'Which operation would you like to change?'));
      if(/\bpix\b/.test(s)&&/\b(fazer|pagar|mandar|enviar|send|pay)\b/.test(s))
        return intro(t('O envio aqui é pela blockchain, sem Pix bancário. Quer enviar USDC pela Arc?','This is a blockchain transfer. Would you like to send USDC on Arc?'));
      const editing=prior?.op==='payment'&&!prior.submitted&&/^(?:troca|troque|muda|coloca|altere|change the recipient|cancel[ae]?\b|usa minha circle|quero pagar agora|nao, deixa agendado)/.test(s)&&
        !/\b(?:swap|bridge|por (?:eurc|usdc|cirbtc)|para (?:eurc|usdc|cirbtc) na)\b/.test(s);
      if(w.AgentOrchestration&&!editing){
        const result=await w.AgentOrchestration.respond(message,s,{chat,scope,t,current,bounded,prior,mark:ctx.mark,track:ctx.track,discuss:ctx.discuss,
          intro:(...lines)=>intro(...lines.map(escape))});
        if(!current())return notReady(t);
        if(result!==undefined)return result;
      }
      if(w.AgentIntelligence&&!editing){
        const result=await w.AgentIntelligence.respond(message,s,{
          chat,t,intro,open,prior,current,bounded,scope,quote,render,owner:agent,personal,
          loadHistory:()=>recent(true,true),zone:timezone,registry:typeof CHAIN_REGISTRY!=='undefined'?CHAIN_REGISTRY:w.CHAIN_REGISTRY,
          gas:rows=>historyEvidence(rows,'fees',t,ctx),mark:(name,outcome)=>ctx.mark?.(name,outcome),
          discuss:()=>ctx.discuss?.()
        });
        if(!current())return notReady(t);
        if(result!==undefined)return result;
      }
      if(resuming&&prior)delete chat.paused;
      const remove=s.match(/^(?:remove|remova|exclua|delete) (?:o |a |the )?(?:destinatario|recipient|linha|row) (\d+)[.! ]*$/);
      const add=message.match(/^(?:adicione|inclua|add|include) (?:o |a |the )?(?:destinat[aá]rio|recipient|linha|row) (.+)$/i);
      if(chat.documentRows&&(remove||add)){
        const rows=chat.documentRows.slice();
        if(remove){
          const i=Number(remove[1])-1;
          if(!rows[i]||rows.length<2)return intro(t('Confira a linha ou cancele o lote.','Check the row or cancel the batch.'));
          rows.splice(i,1);
        }else rows.push(add[1]);
        return batchPreview(chat,rows,t);
      }
      if (/^(?:cancele?|cancelar|discard|descarte)\b/.test(s) && chat.documentRows){
        delete chat.documentRows;delete chat.reviewRows;delete chat.documentId;
        return intro(t('Lote descartado.','Batch discarded.'));
      }
      if (/^(?:cancele?|cancelar|discard|descarte)\b/.test(s) && chat.split) {
        delete chat.split;return intro(t('Divisão descartada.','Split discarded.'));
      }
      if(/^(?:altere (?:somente |apenas )?o valor|change (?:only )?the amount|utilize outro token|use another token|use a different asset)[.! ]*$/.test(s)){
        if(!prior || prior.submitted)return intro(t('Não há rascunho editável.','No editable draft.'));
        const draft={...prior,rev:prior.rev+1,lang};
        delete draft.quote;delete draft.available;delete draft.percent;delete draft.lastCheck;
        draft.missing=/token|asset/.test(s)?'token':'amount';
        delete draft[draft.missing];
        chat.draft=draft;
        return render(draft);
      }
      if(/(?:repita|repetir|repeat|redo).*(?:ultimo pagamento|pagamento anterior|last payment|previous payment)/.test(s) && !s.includes('?')){
        // A past payment is a reference, never a new approval. A fresh draft
        // deliberately carries neither nonce nor schedule nor authorization.
        const intent=w.AIWallet?.getIntents?.().filter(x=>x.scope===scope && x.op==='payment' &&
          x.status==='executed' && x.confirmed===true && evmHash(x.txHash) && validAddress(x.to) &&
          symbols.includes(x.token) && x.id===prior?.submitted).at(0);
        if(!intent || F.chain()!==5042 || !agent())return intro(t('Abra o pagamento confirmado nesta conversa e confira o destino.','Open the confirmed payment in this conversation and check the recipient.'))+open('aiwallet','AI Smart Wallet');
        const change=/outro valor|different amount|new amount|novo valor/.test(s);
        const {amounts,names}=F.parts(s);
        if(amounts.length>1 || names.some(n=>n!==intent.token) || /0x|outro destinatario|different recipient/.test(s))
          return intro(t('Informe os novos dados em um pagamento separado.','Start a separate payment with the new details.'));
        const amount=amounts[0] || (!change?intent.amount:null);
        const d={id:crypto.randomUUID(),scope,source:5042,rev:1,lang,op:'payment',wallet:'circle',token:intent.token,
          recipient:{address:intent.to},missing:amount?null:'amount'};
        if(amount)d.amount=F.decimal(amount,F.units[d.token]);
        chat.draft=d;
        return render(d);
      }
      if(/^(?:retom\w*|continue|resume|voltar? (?:para |ao )?|prosseguir)\b/.test(s)){
        if(!prior)return intro(t('Não há rascunho nesta conversa.','No draft in this conversation.'));
        if(prior.submitted)return intro(t('Confira a solicitação existente.','Check the existing request.'))+open('aiwallet','AI Smart Wallet');
        return render({...prior,lang});
      }
      if(prior?.op==='payment'&&!prior.submitted&&/^(?:remova|exclua|remove|clear) (?:o |the )?(?:recipient|destinatario)[.! ]*$/.test(s)){
        const d={...prior,rev:prior.rev+1,lang,missing:'recipient'};
        delete d.recipient;delete d.quote;delete d.lastCheck;delete d.available;
        chat.draft=d;
        return render(d);
      }
      if(/^(?:qual (?:e )?a diferenca entre (?:as )?minhas carteiras|what.s the difference between my wallets|how do my wallets differ)/.test(s)){
        return intro(t('Circle é a carteira individual do agente. A carteira pessoal usa seu provedor EVM. Capital Hub mostra o saldo unificado da Circle Gateway.','Circle is your individual agent wallet. Your personal wallet uses your EVM provider. Capital Hub shows the unified Circle Gateway balance.'));
      }
      if(/^(?:quanto tenho (?:na|no) (?:metamask|carteira circle|circle|gateway)|quanto tenho disponivel no gateway|how much (?:do i have |is available |is )(?:on|in) (?:metamask|circle|gateway))/.test(s))
        return await bounded(readBalances(s,t,ctx));
      if(/(?:gastei|spent|paid|paguei).*(?:gas|taxas|fees)/.test(s))return await bounded(activity('fees',t,ctx));
      if(/(?:minhas movimentacoes anteriores|my (?:previous|past) movements)/.test(s))return await bounded(activity(s,t,ctx));
      const answer=await financialInquiry(s,prior,t,ctx,current);
      if(answer)return current()?answer:notReady(t);
      if (!current())return notReady(t);
      const info=!editing&&await inquiry(s,prior,t,ctx,current);
      if(info)return info;
      if(/^(?:ol[aá]|oi|hello|hi|hey|o que voce consegue fazer|what can you do)\b/.test(s))return null;
      const split=splitPayment(s);
      if(split) {
        delete chat.draft;
        chat.split=split;
        return intro(split.count+' × '+split.each+' '+split.token,t('Informe os contatos ou endereços separados por ponto e vírgula.','Enter contacts or addresses separated by semicolons.'));
      }
      if(chat.split && message.includes(';') && !message.includes('\n')){
        const list=message.split(';');
        if(list.length!==chat.split.count)return intro(t('Confira o número de destinatários.','Check the number of recipients.'));
        if(Object.entries(chat.split.assigned||{}).some(([i,address])=>list[Number(i)-1].trim().toLowerCase()!==address.toLowerCase()))
          return intro(t('A lista não confere com o endereço informado. Revise as posições.','The list does not match the supplied address. Review the positions.'));
        const lines=list.map(name=>name.trim()+' — '+chat.split.each+' '+chat.split.token);
        delete chat.split;
        return batchPreview(chat,lines,t);
      }
      const edit=message.match(/^(?:corrija|altere|change|correct)?\s*(?:a )?(?:linha|row)\s+(\d+)\s*(?:para |to |: *)?(.+)$/i);
      if(edit && chat.documentRows){
        const i=Number(edit[1])-1;
        if(i<0 || i>=chat.documentRows.length || edit[2].includes('\n'))return intro(t('Confira a linha.','Check the row.'));
        chat.documentRows[i]=edit[2];
        return batchPreview(chat,chat.documentRows,t);
      }
      if (message.includes('\n') && /[,;\t—–]/.test(message) && /\b(?:USDC|EURC|cirBTC)\b/i.test(message)){
        return batchPreview(chat,message.split(/\r?\n/),t);
      }
      if(/\b(saldo[s]?|balance[s]?|quanto (?:eu )?tenho|quanto (?:esta )?reservado|how much do i have|reserva de gas|gas reserve)\b/.test(s) &&
          !/%|metade|half|troque|swap \d|enviar \d/.test(s))return await bounded(readBalances(s,t,ctx));
      if(/\b(pause|pausar|suspend|skip|cancel(?:e|ar)? (?:a )?proxima|cancel (?:the )?next|cancelar agendamento)\b/.test(s)){
        const skip=/proxima|next|skip/.test(s);
        const options=ctx.schedules().filter(r=>r.status==='Active' && r.scope===scope && Date.parse(r.nextRun)>Date.now());
        const rows=options.map(r=>({id:r.id,when:r.nextRun,token:r.token,amount:r.amount,name:r.name,scope:r.scope}));
        chat.management={id:crypto.randomUUID(),skip,rows};
        return intro(t('Confira a ocorrência em Agendamentos. Nenhuma alteração foi aplicada.','Review the occurrence in Schedule. No changes applied.'))+
          rows.map((r,i)=>intro(r.name || r.id,timeLabel({startAt:r.when,zone:timezone()},lang),r.amount+' '+r.token)+
            btn("autChangeSchedule('"+chat.management.id+"',"+i+")",skip?ui('Cancelar só esta ocorrência','Cancel this occurrence only'):ui('Pausar','Pause'))).join('')+
          open('schedule',ui('Agendamentos','Schedule'));
      }
      if(/\b(agendamentos|pagamentos (?:tenho |para )?(?:para )?amanha|scheduled payments|history|historico|gastei|recebi|paguei|spent|received|pending|pendentes?|ultim[ao]s? (?:pagamentos?|transferencias?|transacoes)|(?:latest|last|recent) transactions|recent payments|last transfer|em qual etapa|in progress)\b/.test(s) &&
         !/\b(cobrancas?|faturas?|invoices?|payment links?|links? de pagamento)\b/.test(s))
        return await bounded(activity(s,t,ctx));
      if(/\b(preco|cotacao usd|price|valor em dolar)\b/.test(s) && !/swap|troca/.test(s)) {
        const sym=F.parts(s).names[0];
        const q=sym && await bounded(Promise.resolve().then(()=>ctx.market?.(sym))).catch(()=>null);
        const age=Date.now()-q?.timestamp;
        if(!q || q.asset!==sym.toLowerCase() || q.currency!=='USD' || q.chainId!==F.chain() || !q.source ||
          !(age>=0 && age<120000) || !/^[1-9]\d*$/.test(q.raw))return intro(t('Preço atual indisponível.','Current price unavailable.'));
        return intro(sym+(q.proxy?t(' (referência BTC)',' (BTC proxy)'):'')+' · ≈ '+F.format(BigInt(q.raw),18)+' USD · '+q.source+' · '+new Date(q.timestamp).toISOString());
      }
      if(/\b(cobranca|faturas?|invoices?|links? de pagamento|payment links?)\b/.test(s) &&
        /pending|pendente|tenho|show|mostr|list|quais|which/.test(s)){
        const kind=/link/.test(s)?'links':'invoices';
        const items=ctx.records(kind).filter(r=>!/pendente|pending/.test(s)||/pending|outstanding|unpaid|open|active/i.test(r.status));
        return intro(kind==='links'?t('Links de pagamento','Payment links'):t('Faturas','Invoices'),...items.map(i=>
          [i.id,i.label||i.toName,i.total??i.amount,i.currency||i.token,i.status].filter(x=>x!=null).join(' · ')),
          items.length?'':t('Sem registros identificados para esta conta.','No matching records for this account.'));
      }
      if(/^(?:explique|explain|how (can|do|to)|como (faco|posso)|what is|o que e)\b/.test(s))return null;
      if(/^(?:simule|simular|simulate|simulation|simulacao)\b/.test(s) && !/swap|bridge|troque|envie|send|transfer|pay/.test(s))
        return intro(t('Informe operação, valor e ativo para simular.','Specify the operation, amount and asset to simulate.'));
      if(!/^can you (?:please )?(?:send|transfer|pay) .+\b(?:to|for)\b/.test(s)&&(/\?|^(?:why|quais|porque|por que|qual|how|can you|where|is it|who|quando|onde|tell me)\b/.test(s)) &&
        !/\b(?:simul\w+|quote|cote|route|rota|slippage)\b/.test(s))return null;
      if(/^(?:tell me|explain|what|how|discuss|why|como|o que|qual|quais|explique|descreva|por que|porque|me explique|gostaria de entender)\b/.test(s) &&
         !/\b(simule|quote|cote|rota|route)\b/.test(s))return null;
      if(/\b(?:e depois|depois disso|em seguida|and then|then)\b/.test(s) &&
         /\b(?:envie|send|pague|pay|transfer|agende|schedule|troque|swap|bridge)\b/.test(s) &&
         !/\b(?:troque|swap|convert)\b.*\b(?:depois|then)\b.*\b(?:send|envi\w+)\b/.test(s))
        return intro(t('Separe as etapas para revisar valor, destino e autorização de cada operação.','Review one step at a time, with separate amounts, recipients and permissions.'),
          ...message.split(/\b(?:e depois|depois disso|em seguida|and then|then)\b/i).map((x,i)=>(i+1)+'. '+x.trim()));
      const d=interpret(message,prior,{scope});
      if(d)d.lang=lang;
      if(!d)return await clarifyPayment(s,prior,ctx,t);
      if(d.cancel) {
        if(prior?.submitted)return intro(t('A solicitação já foi encaminhada. Consulte o estado antes de cancelar.','Already submitted. Review its status before cancelling.'))+open('aiwallet','AI Smart Wallet');
        delete chat.draft;
        return intro(t('Rascunho descartado. Nenhuma operação enviada.','Draft discarded. Nothing submitted.'));
      }
      delete d.available;
      // An unspecified asset never inherits a stale token after a topic
      // switch. Ask for it before calculating a fractional transfer.
      if(d.percent && d.token){
        const v=d.wallet!=='personal' && d.source===5042 && await bounded(w.AIWallet?.readOperational(d.token));
        if(!v)return notReady(t);
        d.amount=percent(v.available,d.percent,F.units[d.token]);d.available=F.format(v.available,F.units[d.token]);
      }
      if(d.op!=='payment' && (!d.missing || d.thenSend && d.missing==='recipient')){
        const [route,capacity]=await Promise.allSettled([bounded(quote(d)),
          d.source===F.chain() && (d.wallet==='personal'?bounded(w.CapitalHub?.walletBalanceOnChain(d.token,d.source)):
            bounded(w.AIWallet?.readOperational?.(d.token)))]);
        d.quote=route.value||null;
        ctx.mark?.(d.op,d.quote?'estimate':'unavailable');
        const v=capacity.value;
        const available=d.wallet==='personal' && v?.chainId===d.source && v?.asset===d.token && Number(v?.decimals)===F.units[d.token]?v.atomic:v?.available;
        if(typeof available==='bigint')d.available=F.format(available,F.units[d.token]);
      }
      if(!current())return notReady(t);
      if (d.recipient?.personal && d.recipient.address && !validAddress(agent()))return notReady(t);
      delete chat.plan;delete chat.paused;delete chat.pausedPlan;
      delete chat.management;
      delete chat.documentId;delete chat.reviewRows;delete chat.documentRows;delete chat.split;
      chat.draft=d;
      if(d.op==='payment'&&d.recipient?.name)ctx.mark?.('RecipientRegistry','Local contact matched for review');
      return render(d);
    } catch(error) {
      if(prior && chat.draft===prior && !prior.submitted && !s.includes('?') && current())prior.rev++;
      if(error.breakdown){
        const {count,each,remainder,token}=error.breakdown;
        return intro(t('A divisão não é exata.','Uneven split.'),count+' × '+each+' '+token,
          t('Restante','Remainder')+' · '+remainder+' '+token,
          t('Especifique quem recebe a diferença antes da revisão.','Specify who receives the remainder before review.'));
      }
      if(error.message==='split')return intro(t('A divisão não é exata. Informe os valores por pessoa.','Uneven split. Specify each amount.'));
      if(error.message==='submitted')return intro(t('Essa solicitação já foi encaminhada. Consulte seu estado.','Already submitted. Check the existing request.'));
      if(error.message==='ambiguous')return intro(t('Confirme o valor sem separador de milhar.','Confirm the amount without a thousands separator.'));
      if(error.message==='recipient')return intro(t('Confira o contato ou informe o endereço completo.','Check the contact or enter the full address.'));
      if(error.message==='asset')return intro(t('Confirme o ativo suportado. Nada foi enviado.','Check the supported asset. Nothing sent.'));
      if(error.message==='time')return intro(t('Confira a data futura, a hora e o fuso.','Check the future date, time and time zone.'));
      if(error.message==='network')return intro(t('Selecione a rede de origem correta no aplicativo.','Select the correct source network in the application.'));
      return intro(t('Não pude verificar esses dados. Confira valor, ativo e origem.','Could not verify this information. Check amount, asset and source.'));
    }
  }
  async function toolRead(call,t,ctx) {
    if(!ctx.current())return notReady(t);
    const scope=F.scope();
    try{
      const html=await bounded(call.name==='balance'?readBalances('circle wallet',t):
        call.name==='wallet_info'?inquiry('what is my circle wallet address?',null,t,ctx,ctx.current):
        activity(call.name==='schedules'?'schedules':'history '+(call.arguments.limit||10),t,ctx));
      return html && ctx.current() && scope===F.scope()?html:notReady(t);
    }catch{return notReady(t);}
  }
  w.AutonomaConversation=Object.freeze({paymentTime,contacts,matchContact,months,weekdays,networkList,quotedDiscussion,toolRead,language,detect,translate,interpret,timezone,atZone,localParts,calendar,nextOccurrence,recipient,
    percent,parseRows,splitPayment,chainName,rowsCard,quote,render,respond,reviewable,revalidate,readBalances,activity});
})(window);
