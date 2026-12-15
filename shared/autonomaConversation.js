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
  function detect(s,previous) {
    if (/\b(in english|em ingles)\b/.test(s)) return 'en';
    if (/\b(em portugues|in portuguese)\b/.test(s)) return 'pt';
    if (/\b(espere|anterior|porque|voce|tenho|como|transacoes|permissoes|carteiras?|quanto|qual|quais|explique|portugues|recebi|preco|faturas?|divida|cobranca|envi\w+|manda\w*|meu|pague|saldo|pagamento|troca\w*|troque|agora|amanha|agend\w+|altere?|para|quero|na verdade|por|toda|mostr\w+|esse|minha|ola|cancele)\b/.test(s)) return 'pt';
    if (/\b(why|permissions|what|how|the|send|show|my|explain|english|bridge to|into|to|change|tomorrow|schedule|cancel|instead|every|please|pay|which|balance|hello|previous|for)\b/.test(s)) return 'en';
    return previous || language();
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
  function interpret(message,last,ctx={}) {
    const s=fold(message),lang=detect(s,last?.lang);
    if (last && last.scope!==(ctx.scope || F.scope()))last=null;
    if (/\b(?:usdt|dai|btc|wbtc|sol|doge|bnb|xrp|avax|brl|usd|eur)\b/i.test(s) && !/cotacao|preco|price/.test(s))throw Error('asset');
    if (/\b(?:withdraw|retirar|mint|burn|stake|unstake|borrow|emprestar|approve|aprovar)\b/.test(s))return null;
    const explicit=/\b(send|sent to|enviar?|envie|envia|manda[r]?|mande|pagar?|pague|pay|transferir|transfer|transfira|s[e3]nd|envair|eniva)\b/.test(s);
    const correction=/^(?:na verdade|nao[, ]|agora|actually|no[, ]|instead|make it|change|altera|altere|aumente|reduza|corrija|troca para|use |mude|replace|update|same|em vez)/.test(s);
    const schedule=/\b(hoje|today|agenda[r]?|agende|schedule|recurring|recorrente|tomorrow|amanha|every|tod[ao]s?|proxima|next (?:monday|friday)|ultimo dia|last day|horario|as \d+|at \d+|durante \w+ meses|for \w+ months)\b/.test(s);
    const swap=/\b(?:swap|swpa|troc(?:a[r]?|ar|ar?ia)|troque|converter|converta|convert|exchange)\b/.test(s) && !(last && /^agora troca para/.test(s));
    const networks=networkList(s);
    const bridge=/\b(bridge|ponte|cross.chain|brid[g]?e|brigde)\b/.test(s) || (explicit && (networks.length>=2 ||
      (networks.length===1 && networks[0]!==F.chain() && /\b(?:to|para) (?:a |o )?(?:base|ethereum|arc|arbitrum|polygon|optimism|avalanche)\b/.test(s))));
    const another=/outro (endereco|destinatario|contato)|another (recipient|address)|different recipient/.test(s);
    const repeat=/same amount|mesmo valor|outr[oa] rota|another route|different route|repita|repeat/.test(s);
    const asked=/\?|^(quanto|qual|what|which|how|simule|simulate|quote|cote)\b/.test(s);
    if (/\b(?:cancel(?:ar|e)?|desistir|descarte|discard|never mind)\b/.test(s) && !/proxima ocorrencia|next occurrence/.test(s))
      return last ? {cancel:true,lang} : null;
    // Preserve specialized flows (including cross-chain payroll, x402, bank,
    // templates, billing and bulk) rather than guessing an individual transfer.
    if (/\b(invoice|fatura|x402|bank|banco|lote|batch|payroll|folha|multisend|multi.send|template|modelo|payment link|link de pagamento|swap[s]|trocas|cada funcionario)\b/.test(s))return null;
    const addr=message.match(/0x[a-f0-9]{40}\b/ig)||[];
    if(addr.length>1)return null;
    const withoutTime=s.replace(/\b\d{4}-\d\d-\d\d\b|(?:as |at |horario para )?\d{1,2}:\d{2}|\b(?:as|at|todo dia|durante|por (?=\d+ meses)|for (?=\d+ months)) \d+(?:h(?:oras?)?)?\b|0x[\w]+/g,' ');
    const pct=withoutTime.match(/(\d+(?:[.,]\d+)?)\s*%/);
    const {names,amounts}=F.parts(withoutTime);
    const changeOnly=last && (/\b(?:em portugues|in english|em ingles|in portuguese)\b/.test(s) || networks.length || correction || schedule || repeat || another || asked || addr.length || names.length ||
      amounts.length || /^(?:para |to |for |destino |da |on |no |na |from |sim$|yes$)/.test(s) ||
      (last.missing==='recipient' && s.split(' ').length<=4));
    if(!explicit && !swap && !bridge && !schedule && !changeOnly) return null;
    if(/\b(?:nao envie|nao mande|do not send|don't send|do not pay)\b/.test(s))return {cancel:true,lang};
    const op=swap?'swap':bridge || (last?.op==='bridge' && another)?'bridge':explicit?'payment':last?.op || 'payment';
    const fresh=!last || (last.op!==op && !repeat) ||
      (last.submitted && !repeat) || (explicit && !correction && !repeat && !schedule && !asked && (amounts.length || names.length));
    const d={...(fresh?{}:last),op,lang,scope:ctx.scope || F.scope(),id:fresh?crypto.randomUUID():last.id,
      rev:(fresh?0:last.rev)+1,source:fresh?(ctx.chain || F.chain()):last.source};
    delete d.missing;delete d.quote;delete d.submitted;
    d.simulation=/\b(?:simule|simulate|simulation|simulacao|simular|only a quote|apenas cotacao)\b/.test(s) || (d.simulation && !explicit);
    if(last?.submitted && repeat){d.id=crypto.randomUUID();d.rev=1;}
    if (/\b(carteira pessoal|personal wallet|evm wallet)\b/.test(s))d.wallet='personal';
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
    if (pct || /\b(half|metade)\b/.test(s)){
      if(/[-+]\s*\d/.test(s))throw Error('amount');
      d.percent=pct?.[1]||'50';delete d.amount;
    } else if (amounts.length) {
      d.amount=F.decimal(amounts[0],F.units[d.token]??18);delete d.percent;
    }
    if (d.token && d.amount) d.amount=F.decimal(d.amount,F.units[d.token]);
    if (d.op==='bridge' && d.destination===d.source) throw Error('network');
    if (d.op==='swap' && d.token && d.token===d.output)throw Error('asset');
    if (another)delete d.recipient;
    if (op==='bridge' && /minha propria|my own|mesma carteira|same wallet/.test(s)){delete d.recipient;delete d.needsTarget;}
    const downstream=op==='swap' && /\b(depois|then|after)\b.*\b(send|envi\w+|mand\w+)\b/.test(s);
    if (downstream)d.thenSend=true;
    const target=message.match(/(?:^|\s)(?:para|pro|pra|to|for)\s+(?:o |a )?([^,?!;\n]+?)(?=\s+(?:amanh[ãa]|tomorrow|[àa]s |at |na |on |todo |toda |every |em (?:USDC|EURC|cirBTC))|[.?!,;]*$)/i);
    if (addr.length===1) d.recipient=recipient(addr[0]);
    else if(/0x[a-z0-9]*/i.test(message))throw Error('recipient');
    else if ((op==='payment' || d.thenSend) && !another) {
      const after=downstream && message.match(/(?:enviar|mandar|send)\b.*?\b(?:para|to)\s+(.+?)\.?$/i);
      const name=after?.[1] || target?.[1] || (last?.missing==='recipient' && !amounts.length && !names.length && !schedule && !asked && !explicit && !correction ? message : '');
      if (name && !/^\d|^(usdc|eurc|cirbtc|eth|arc|base|ethereum|polygon|optimism|amanha|tomorrow|next |proxima |my own|mim\b)/.test(fold(name)))d.recipient=recipient(name,ctx.contacts||contacts());
    }
    if(another)d.needsTarget=true;
    if(d.recipient?.address)d.needsTarget=false;
    if(d.recipient?.chain){
      const id=fold(d.recipient.chain).replace(/_/g,' ');
      const expected=d.destination||d.source;
      if(Number(id)!==expected && id!==fold(chainName(expected)) && id!==fold(chainName(expected))+' mainnet')throw Error('network');
    }
    if(schedule && op==='payment')d.calendar=calendar(s,d.calendar,ctx.now,ctx.zone);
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
    chat.documentRows=lines;
    chat.documentId=crypto.randomUUID();
    const batch=parseRows(lines.join('\n'),contacts());
    chat.reviewRows=batch.rows;
    return rowsCard(batch,t,chat.documentId);
  }
  function splitPayment(s){
    const words={dois:2,duas:2,two:2,tres:3,three:3,quatro:4,four:4,cinco:5,five:5};
    const m=s.match(/(?:divida|dividir|split|divide)\s+([\d.,]+)\s+(usdc|eurc|cirbtc)\s+(?:entre|among|between)\s+(\d+|\w+)\s+(?:pessoas|people|recipients|contatos)/);
    if(!m)return null;
    const n=Number(words[m[3]] || m[3]),token=F.token(m[2]),digits=F.units[token],raw=F.atomic(m[1],digits);
    if(!Number.isSafeInteger(n) || n<2 || raw<BigInt(n) || raw%BigInt(n))throw Error('split');
    return {token,count:n,each:F.format(raw/BigInt(n),digits)};
  }
  async function readBalances(s,t) {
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
    return intro(...lines);
  }
  async function activity(s,t,ctx) {
    if(/\b(agenda|agendamentos?|scheduled|schedules?|amanha|tomorrow)\b/.test(s) && !/cancel|pause|agende|schedule (?:a|this) /.test(s)){
      const zone=timezone(),tomorrow=calendar('amanhã',null,Date.now(),zone).date;
      const rows=ctx.schedules().filter(x=>x.nextRun && (!/amanha|tomorrow/.test(s) ||
        Math.floor(localParts(Date.parse(x.nextRun),zone)/86400000)*86400000===tomorrow));
      return intro(t('Agendamentos','Schedules')+' · '+zone,...rows.map(x=>[x.status,timeLabel({startAt:x.nextRun,zone},ctx.lang),x.amount,x.token].join(' · ')),
        rows.length?'':t('Nenhum nessa seleção.','No schedules in this selection.'));
    }
    if(/pending|pendente|etapa|progress|andamento|status/.test(s)){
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
    const b=await w.CircleAgent?.getTransactions?.();
    if(!b?.ok || b.isPerUser!==true || b.chainId!==F.chain() || !Array.isArray(b.transactions) || !agent() || b.walletAddress?.toLowerCase()!==agent().toLowerCase())return notReady(t);
    const entries=b.transactions.slice().sort((a,b)=>Date.parse(b.createDate)-Date.parse(a.createDate));
    const incoming=/recebi|received|income/.test(s),outgoing=/gastei|paguei|spent|paid/.test(s);
    if(incoming || outgoing){
      const zone=timezone(), now=localParts(Date.now(),zone);
      const dt=new Date(now),day=now-now%86400000;
      const since=/semana|week/.test(s)?day-86400000*((dt.getUTCDay()+6)%7):/mes|month/.test(s)?Date.UTC(dt.getUTCFullYear(),dt.getUTCMonth(),1):0;
      const included=[],seen=new Set();
      for(const x of entries) {
        if(!x.id || seen.has(x.id) || Date.parse(x.createDate)>Date.now() || !['COMPLETE','CONFIRMED'].includes(x.state)||!x.txHash ||
          !Number.isFinite(Date.parse(x.createDate)) || localParts(Date.parse(x.createDate),zone)<since ||
          x.transactionType!==(incoming?'INBOUND':'OUTBOUND'))continue;
        const token=F.token(x.token?.symbol);
        if(!token || x.amounts?.length!==1 || typeof x.amounts[0]!=='string')continue;
        included.push({token,amount:F.decimal(x.amounts[0],F.units[token])});seen.add(x.id);
      }
      return intro(t('Subtotal das transferências identificadas no histórico recente · Circle','Subtotal of identified transfers in recent Circle history'),
        ...Object.entries(F.totals(included)).map(([k,v])=>v+' '+k),!included.length?t('Sem evidência suficiente.','Insufficient evidence.'):'');
    }
    return intro('Circle Agent Wallet',...entries.slice(0,/\b(?:ultimo|ultima)\b|last transfer/.test(s)?1:10).map(x=>
      [x.createDate,x.transactionType,x.state,Array.isArray(x.amounts)?x.amounts.join(', '):'',x.token?.symbol].filter(Boolean).join(' · ')),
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
    if(who?.address)rows.push([who.name,who.address].filter(Boolean).join(' · '));
    if (who?.ambiguous)rows.push(t('Vários contatos com esse nome. Informe o endereço.','Multiple contacts match. Enter the address.'));
    else if(who?.query)rows.push(t('Contato não localizado.','Contact not found.'));
    if(c){
      rows.push(({once:t('Uma vez','Once'),monthly:t('Mensal','Monthly'),weekly:t('Semanal','Weekly'),daily:t('Diário','Daily')})[c.freq]);
      if(c.startAt)rows.push(timeLabel(c,d.lang),c.months?c.months+t(' meses',' months'):'',t('Requer o executor ativo no navegador.','Requires the browser executor to be active.'));
    }
    if(d.missing && !who?.ambiguous)rows.push(d.op==='payment' && d.missing==='token'?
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
    let controls='';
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
    if(d.recipient?.name) {
      const saved=recipient(d.recipient.name,contacts());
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
  async function inquiry(s,prior,t,ctx,current){
    if(/%|metade|half/.test(s) && !s.includes('?'))return null;
    const parts=[];
    const question=/\?|^(?:how|what|who|which|why|explain|show|tell|where|can i|can you|mostre|quais?|qual|quanto|como|onde|o que|por que|porque|explique|posso|espere|wait)\b/.test(s);
    const help=/^(?:explique|como funciona|o que e|explain|what is|how (?:do|does|can|to))\b/.test(s);
    const balance=/\b(?:saldo[s]?|balances?|quanto (?:eu )?tenho|how much do i have|quanto posso enviar|how much can i (?:transfer|send))\b/.test(s);
    const address=question && /wallet|carteir[ao]s?|endereco|address/.test(s) &&
      (!balance || /address|enderec|qual .*carteira|which wallet/.test(s)) && !/como funciona|explain|explique|how does/.test(s);
    if(address && !/explique|explain/.test(s)){
      const a=personal();
      if(!/circle/.test(s)||/evm|pessoal|personal|wallets|carteiras/.test(s))
        parts.push(intro(t('Carteira pessoal','Personal wallet'),validAddress(a)?a:t('Não conectada','Not connected')));
      if(!/^(?:what is my |qual e a minha )?(?:evm|personal wallet|carteira pessoal)/.test(s)){
        const b=await bounded(Promise.resolve().then(()=>w.CircleAgent?.getStatus(true))).catch(()=>null);
        const ok=b?.ready && b.isPerUser && b.chainId===5042 && F.chain()===5042 &&
          validAddress(agent()) && agent().toLowerCase()===b.walletAddress?.toLowerCase();
        parts.push(intro('Circle AI Smart Wallet · Arc Mainnet',ok?agent():t('Verifique sua sessão e a carteira Circle.','Check your session and Circle wallet.')));
      }
    }
    if((question||/^(?:quero alterar|change my|review|manage|editar)/.test(s)) &&
        /permiss|permits?|autorizac|limite|spending limit|daily limit/.test(s)){
      const active=w.AgentAuthorization?.getActive?.();
      parts.push(intro(t('Permissões ativas','Active permissions'),...(active?.length?active.map(a=>
        [a.agentWallet,a.allowedOperations?.join(', ')||w.AgentAuthorization.fmtAllowedOps(a),
          a.allowedTokens.join(', '),a.allowedNetworks.join(', '),new Date(a.expiresAt).toISOString()].join(' · ')):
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
    if(balance && !/%|metade|half|troque|swap \d|enviar \d/.test(s))parts.push(await bounded(readBalances(s+(available?' available':''),t)));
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

  async function respond(message,ctx) {
    const s=fold(message);
    const chat=ctx.chat,scope=F.scope();
    const prior=chat.draft?.scope===scope?chat.draft:null;
    delete chat.management;
    const lang=detect(s,chat.lang),t=translate(lang);
    ctx.lang=chat.lang=lang;
    const current=()=>ctx.current() && scope===F.scope();
    try {
      if (/^(?:cancele?|cancelar|discard|descarte)\b/.test(s) && chat.documentRows){
        delete chat.documentRows;delete chat.reviewRows;delete chat.documentId;
        return intro(t('Lote descartado.','Batch discarded.'));
      }
      if (/^(?:cancele?|cancelar|discard|descarte)\b/.test(s) && chat.split) {
        delete chat.split;return intro(t('Divisão descartada.','Split discarded.'));
      }
      if(/^(?:retom\w*|continue|resume|voltar? (?:para |ao )?|prosseguir)\b/.test(s)){
        if(!prior)return intro(t('Não há rascunho nesta conversa.','No draft in this conversation.'));
        if(prior.submitted)return intro(t('Confira a solicitação existente.','Check the existing request.'))+open('aiwallet','AI Smart Wallet');
        return render({...prior,lang});
      }
      const info=await inquiry(s,prior,t,ctx,current);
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
          !/%|metade|half|troque|swap \d|enviar \d/.test(s))return await bounded(readBalances(s,t));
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
      if((/\?|^(?:why|quais|porque|por que|qual|how|can you|where|is it|who|quando|onde|tell me)\b/.test(s)) &&
        !/\b(?:simul\w+|quote|cote|route|rota|slippage)\b/.test(s))return null;
      const d=interpret(message,prior,{scope});
      if(d)d.lang=lang;
      if (d && !d.cancel){
        delete chat.draft;
        delete chat.documentId;delete chat.reviewRows;delete chat.documentRows;delete chat.split;
      }
      if(!d)return null;
      if(d.cancel) {
        if(prior?.submitted)return intro(t('A solicitação já foi encaminhada. Consulte o estado antes de cancelar.','Already submitted. Review its status before cancelling.'))+open('aiwallet','AI Smart Wallet');
        delete chat.draft;
        return intro(t('Rascunho descartado. Nenhuma operação enviada.','Draft discarded. Nothing submitted.'));
      }
      delete d.available;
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
        const v=capacity.value;
        const available=d.wallet==='personal' && v?.chainId===d.source && v?.asset===d.token && Number(v?.decimals)===F.units[d.token]?v.atomic:v?.available;
        if(typeof available==='bigint')d.available=F.format(available,F.units[d.token]);
      }
      if(!current())return notReady(t);
      chat.draft=d;
      return render(d);
    } catch(error) {
      if(prior && chat.draft===prior && !prior.submitted)prior.rev++;
      if(error.message==='split')return intro(t('A divisão não é exata. Informe os valores por pessoa.','Uneven split. Specify each amount.'));
      if(error.message==='asset')return intro(t('Confirme o ativo suportado. Nada foi enviado.','Check the supported asset. Nothing sent.'));
      if(error.message==='time')return intro(t('Confira a data futura, a hora e o fuso.','Check the future date, time and time zone.'));
      if(error.message==='network')return intro(t('Selecione a rede de origem correta no aplicativo.','Select the correct source network in the application.'));
      return intro(t('Não pude verificar esses dados. Confira valor, ativo e origem.','Could not verify this information. Check amount, asset and source.'));
    }
  }
  w.AutonomaConversation=Object.freeze({language,detect,translate,interpret,calendar,nextOccurrence,recipient,
    percent,parseRows,splitPayment,chainName,rowsCard,quote,render,respond,reviewable,revalidate,readBalances,activity});
})(window);
