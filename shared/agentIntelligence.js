/* Local, read-only reasoning. No sender, signer, payment intent, grant or
 * remote storage handle belongs in this module. The catalog describes the
 * highest supported handoff, never authority granted to a language model. */
(function(w){
  'use strict';
  const F=w.AgentFinance;
  const catalog=Object.freeze([
    ['Balance','balance','aiwallet','READ ANALYZE'],
    ['Wallet information','wallet_info','aiwallet','READ'],
    ['Transaction history','history','aiwallet','READ ANALYZE TRACK'],
    ['Send Assets','send','send','SIMULATE PREPARE'],
    ['Batch Payments','batch','batch','ANALYZE SIMULATE PREPARE TRACK'],
    ['Payment Links','paymentLinks.list','invoices','READ PREPARE TRACK'],
    ['Invoices','invoices.list','invoices','READ PREPARE TRACK'],
    ['Swap','swap','swap','QUOTE SIMULATE PREPARE TRACK'],
    ['Bridge','bridge','bridge','QUOTE SIMULATE PREPARE TRACK'],
    ['Capital Hub','capital','capital-hub','READ TRACK'],
    ['Circle Gateway','gateway','capital-hub','READ TRACK'],
    ['Schedule','schedules','schedule','READ PREPARE TRACK'],
    ['Queue','queue.list','queue','READ'],
    ['Recipients','contacts.list','recipients','READ'],
    ['Templates','templates','templates','READ'],
    ['Reports','reports','reports','ANALYZE'],
    ['Tax','tax','tax','READ'],
    ['Liquidity','liquidity','pool','READ'],
    ['RWA','rwa','rwa','READ'],
    ['x402 Payments','x402','send','READ'],
    ['AI Smart Wallet','wallet','aiwallet','READ AUTHORIZE EXECUTE TRACK']
  ].map(([label,key,page,ops])=>Object.freeze({label,key,page,ops:Object.freeze(ops.split(' ')),
    // Only a wallet can execute. These proposal tools request a wallet review.
    requiresWalletReview:['batch','swap','bridge'].includes(key),
    moduleOnly:['templates','reports','tax','liquidity','rwa','x402'].includes(key)})));
  // The backend still owns the actual model tool definitions. Only the
  // matching subset may read local data, with independently typed arguments.
  const readKeys=new Set(catalog.filter(c=>!c.moduleOnly&&c.ops.includes('READ')).map(c=>c.key));
  function readAllowed(name,args){
    if(!args||typeof args!=='object'||Array.isArray(args))return false;
    const key=name==='contacts.get'||name==='contacts.search'?'contacts.list':name;
    if(!readKeys.has(key))return false;
    const names=Object.keys(args);
    if(key==='contacts.list'){
      const k=name==='contacts.get'?'name':'query';
      return name==='contacts.list'&&!names.length||names.length===1&&names[0]===k&&
        typeof args[k]==='string'&&args[k].trim().length>0&&!/[\r\n]/.test(args[k]);
    }
    if(key==='history')return !names.length||names.length===1&&names[0]==='limit'&&Number.isSafeInteger(args.limit)&&args.limit>0;
    return !names.length;
  }
  const tokenRe=/\b(usdc|eurc|cirbtc)\b/g;
  const adr=/^0x[0-9a-f]{40}$/i;
  const fold=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  const validAddress=a=>adr.test(a)&&!/^0x0+$/i.test(a);
  const boundary=/^(?:agora (?:eu )?quero falar de outra coisa|outro assunto|mude? de assunto|vamos mudar de assunto|new topic|change (?:the )?subject|let.s (?:change topics|talk about something else)|something else)\b/;
  const avoid=/\b(?:nao (?:envie|pague|mande|transfira|execute|autorize|quero enviar)|sem (?:pagar|enviar|executar|autorizar)|(?:never|don['’]?t|do not|without) (?:execute|authorize|pay|transfer|send|sending|paying)|just (?:show|explain)|apenas (?:mostre|explique))\b/;
  function kind(s){
    if(boundary.test(s))return 'topic';
    if(avoid.test(s))return 'readonly';
    if(/\b(?:se eu tivesse|if i had|suponha que|suppose i have|imagine que eu tenha)\b/.test(s))return 'scenario';
    if(/^(?:me explique|explique|descreva|o que (?:significa|e)|como funciona|what (?:does|is|are)|explain|tell me about|how does|how do .* work)\b/.test(s)&&
      !/\b(?:minh[ao]s?|meu[s]?|my|i have|tenho|quanto|how much|price|preco)\b/.test(s))return 'concept';
    if(/(?:compar|compare|cheapest|menor custo).*(?:transfer|envi)|(?:transfer|envi).*(?:cheapest|menor custo)/.test(s))return 'compare';
    if(/(?:invoice|fatura).*(?:acompanhar|monitor|track|seguir)/.test(s))return 'invoice';
    if(/\b(?:swap|converter|convert|converta|trocar)\b.*\b(?:e enviar|and send|and then send|e transferir|and transfer)\b/.test(s))return 'exchange';
    if(/\b(?:mantendo|deixando|guardando|manter|keeping|leaving|keep|leave)\s+\d+(?:[.,]\d+)?\s+(?:usdc|eurc|cirbtc)\b/.test(s))return 'keep';
    if(/\b(?:divida|dividir|split|divide)\b/.test(s)&& /(?:destinatarios|pessoas|people|recipients|contatos)\b/.test(s))return /%/.test(s)?'reserve':'split';
    if(/(?:quanto (?:posso|consigo) enviar|how much can i send|maximum i can send|quanto (?:custaria|custa) enviar|how much would it cost to send)/.test(s))return 'capacity';
    if(/^(?:quanto vou pagar de taxa|qual (?:e )?a taxa|what (?:is|s) the fee|how much (?:is|will i pay in) (?:the )?fee)/.test(s))return 'fee';
    if(/\b(?:resumo|summary|compar\w*|fluxo|cash ?flow|breakdown|por ativo|by (?:asset|network)|por rede|duplicate\w*|duplicad\w*|inconsistenc\w*|frequentes?|frequent|movimentacao|activity|report|relatorio)\b/.test(s)&&
       /\b(?:transa\w*|transfer\w*|financeir\w*|financial|diario|semanal|mensal|daily|weekly|monthly|semana|mes|week|month|hoje|today|ontem|yesterday|entradas|saidas|cash ?flow|fluxo|destinatarios|recipients|movimentac\w*|period\w*|pagamentos|payments|extrato|activity)\b/.test(s))return 'analysis';
    if(/(?:enviei|sent|recebi|received|paguei|paid).*(?:ontem|yesterday|passad[ao]|last (?:month|week))/.test(s))return 'analysis';
    return 'conversation';
  }
  // The account timezone determines calendar boundaries, including DST.
  function period(s,now,zone){
    const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const day=ms=>{
      const parts=Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,p.value]));
      return Date.UTC(+parts.year,+parts.month-1,+parts.day);
    };
    const today=day(now),d=new Date(today),month=/\b(mes|mensal|month|monthly|months|meses)\b/.test(s);
    const week=/\b(semana|semanal|week|weekly|weeks|semanas)\b/.test(s);
    const start=month?Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1):
      week?today-(d.getUTCDay()+6)%7*86400000:today;
    const before=month?Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-1,1):start-(week?7:1)*86400000;
    const compare=/compar|versus|\bvs\b/.test(s),prior=/ontem|yesterday|passad[ao]|last (?:month|week)/.test(s);
    const any=month||week||/hoje|today|diario|daily|ontem|yesterday/.test(s)||compare;
    return {day,ranges:!any?[[0,today+86400000]]:compare?[[start,today+86400000],[before,start]]:
      prior?[[before,start]]:[[start,today+86400000]]};
  }
  function analysis(rows,s,{now,zone,owner,personal,registry}){
    if(!validAddress(owner))throw Error('wallet');
    const {ranges,day}=period(s,now,zone);
    const ids=new Map(),events=new Map(),bad=new Set();
    let duplicate=0,invalid=0,pending=0;
    const wallet=owner.toLowerCase();
    const own=new Set([owner,personal].filter(validAddress).map(x=>x.toLowerCase()));
    const groups=ranges.map(([start,end])=>({start,end,totals:{},frequent:new Map(),outgoing:[]}));
    for(const r of rows){
      const at=Date.parse(r?.createDate);
      if(!Number.isFinite(at)||at>now||!r.id||!/^0x[a-f0-9]{64}$/i.test(r.txHash)||
         (r.logIndex!=null&&(!Number.isSafeInteger(r.logIndex)||r.logIndex<0))) {invalid++;continue;}
      const g=groups.find(x=>day(at)>=x.start&&day(at)<x.end);
      if(!g)continue;
      const incoming=r.transactionType==='INBOUND';
      const from=r.sourceAddress?.toLowerCase(),to=r.destinationAddress?.toLowerCase();
      const token=F.token(r.token?.symbol),digits=token==='USDC'&&r.token.isNative?18:F.units[token];
      const address=registry?.[5042]?.tokens?.[token]?.address;
      const hash=r.txHash.toLowerCase(),key=hash+'#'+(r.logIndex??'');
      const conflict=()=>{invalid++;bad.add(key);if(ids.has(r.id))bad.add(ids.get(r.id));};
      if(!['COMPLETE','CONFIRMED'].includes(r.state)){pending++;if(events.has(key))conflict();bad.add(key);continue;}
      if((!incoming&&r.transactionType!=='OUTBOUND')||(incoming?to:from)&&(incoming?to:from)!==wallet||
         (from&&!validAddress(from))||(to&&!validAddress(to))||r.blockchain&&r.blockchain!=='ARC'||
         !['USDC','EURC','cirBTC'].includes(token)||r.token.isNative&&token!=='USDC'||
         r.token.decimals!=null&&r.token.decimals!==digits||
         r.token.tokenAddress&&address?.toLowerCase()!==r.token.tokenAddress.toLowerCase()||
         r.amounts?.length!==1||typeof r.amounts[0]!=='string'){conflict();continue;}
      let value;
      try{value=F.atomic(r.amounts[0],digits)*10n**BigInt(18-digits);}catch{conflict();continue;}
      if(!value){conflict();continue;}
      if(ids.has(r.id)&&ids.get(r.id)!==key){conflict();continue;}
      ids.set(r.id,key);
      const other=incoming?from:to;
      const direction=own.has(other)?'internal':incoming?'in':'out';
      const old=events.get(key);
      if(old){
        if(value!==old.value||token!==old.token||direction!==old.direction||other!==old.other||old.g!==g)conflict();
        else duplicate++;
      }else events.set(key,{hash,g,value,token,direction,other,r,incoming});
    }
    const indexed=new Set([...events.values()].filter(x=>x.r.logIndex!=null).map(x=>x.hash));
    for(const [k,x] of events){
      if(bad.has(k))continue;
      if(x.r.logIndex==null&&indexed.has(x.hash)){invalid++;continue;}
      const {g,token,direction,value,other}=x;
      const total=g.totals[token]??={in:0n,out:0n,internal:0n,seen:new Set()};
      total[direction]+=value;total.seen.add(direction);
      if(!x.incoming)g.outgoing.push(x.r);
      if(direction==='out'&&other)g.frequent.set(other,(g.frequent.get(other)||0)+1);
    }
    return {groups,duplicate,invalid,pending};
  }
  function report(a,t,zone,now){
    const iso=ts=>new Date(ts).toISOString().slice(0,10);
    const lines=[t('Histórico recente da Circle · subtotais','Recent Circle history · subtotals')+' · Arc Mainnet (5042) · '+zone+' · '+new Date(now).toISOString()];
    for(const g of a.groups){
      if(g.start)lines.push(iso(g.start)+' – '+iso(g.end-1));
      for(const [token,v] of Object.entries(g.totals)){
        for(const [k,label] of [['in',t('Entradas','Incoming')],['out',t('Saídas','Outgoing')],['internal',t('Entre carteiras próprias','Own wallets')]]){
          if(v.seen.has(k))lines.push(label+' · '+F.format(v[k],18)+' '+token);
        }
        const flow=v.in-v.out;
        lines.push(t('Fluxo externo identificado','Identified external flow')+' · '+(flow<0n?'-':'')+F.format(flow<0n?-flow:flow,18)+' '+token);
      }
      if(!Object.keys(g.totals).length)lines.push(t('Sem dados confirmados suficientes.','Insufficient confirmed records.'));
      for(const [a,n] of [...g.frequent].sort((x,y)=>y[1]-x[1]).slice(0,5))lines.push(t('Destinatário','Recipient')+' · '+a+' × '+n);
    }
    lines.push(t('Duplicadas / inconsistentes ou incompletas / sem confirmação','Duplicates / inconsistent or incomplete / unconfirmed')+' · '+[a.duplicate,a.invalid,a.pending].join(' / '),
      t('Transferências não comprovam receita ou despesa. Gás e taxas não incluídos.','Transfers do not establish income or expenses. Gas and fees excluded.'));
    return lines;
  }
  function policy(key){
    const fees=typeof ElligenteFees!=='undefined'?ElligenteFees:w.ElligenteFees;
    const bps=fees?.[key+'_FEE_BPS'];
    return Number.isSafeInteger(bps)&&bps>=0&&bps<=10000?BigInt(bps):null;
  }
  function allocate(total,count,bps,budget=false){
    if(typeof total!=='bigint'||total<=0n||!Number.isSafeInteger(count)||count<1||total<BigInt(count))throw Error('split');
    if(bps!=null&&(typeof bps!=='bigint'||bps<0n||bps>10000n))throw Error('policy');
    const n=BigInt(count);
    // Largest equal principal that fits principal + floor(principal*bps/10000).
    if(budget&&bps==null)throw Error('policy');
    const each=budget?((total+1n)*10000n-1n)/(10000n+bps)/n:total/n;
    if(!each)throw Error('split');
    const principal=n*each,fee=bps==null?null:principal*bps/10000n;
    return {each,principal,fee,debit:fee==null?null:principal+fee,remainder:total-principal-(budget?fee:0n)};
  }
  const counts={dois:2,duas:2,two:2,tres:3,three:3,quatro:4,four:4,cinco:5,five:5};
  function numbers(s){
    if(/[-+]\s*\d|\d[eE][+-]?\d|\b(?:usdt|btc|eth|dai|sol|brl)\b/.test(s))throw Error('amount');
    return Array.from(s.matchAll(/\b(\d+(?:[.,]\d+)?)\s*(usdc|eurc|cirbtc)\b/g));
  }
  function draftPlan(s,type,previous,scope){
    const tokens=[...s.matchAll(tokenRe)].map(m=>F.token(m[1]));
    const amounts=numbers(s);
    if((s.match(/%/g)||[]).length>1||/\d[.,]\d+[.,]\d+/.test(s))throw Error('amount');
    if(amounts.length>1||tokens.length>(type==='exchange'?2:1)||/0x|gateway|metamask|evm|personal|pessoal|ethereum|sepolia|testnet|polygon|arbitrum|\bbase\b/.test(s))throw Error('scope');
    const p=previous?{...previous,rev:previous.rev+1}:{scope,type,rev:1,token:tokens[0]||'USDC',count:1};
    if(previous&&type==='exchange'&&tokens.length===1&&/\b(?:output|destino|saida)\b/.test(s))p.output=tokens[0];
    else if(tokens[0])p.token=tokens[0];
    const change=previous&&s.match(/^(?:altere|mude|troque|change|update|make it|na verdade|actually)(?: (?:o valor|the amount))?(?: para| to)?\s+(\d+(?:[.,]\d+)?)[.! ]*$/);
    if(change&&type!=='reserve')p.amount=F.decimal(change[1],F.units[p.token]);
    if(amounts.length)p.amount=F.decimal(amounts[0][1],F.units[p.token]);
    if(type==='exchange'){
      if(tokens.length===2)p.output=tokens[1];
      if(!p.amount||!p.output||p.token===p.output)throw Error('asset');
    }
    if(type==='split'||type==='reserve'){
      const m=s.match(/\b(\w+) (?:people|recipients|pessoas|destinatarios|contatos)\b/);
      if(m)p.count=counts[m[1]]||Number(m[1]);
      if(p.count<2||!Number.isSafeInteger(p.count))throw Error('split');
      if(type==='reserve'){
        const pct=s.match(/(\d+(?:[.,]\d+)?)\s*%/);
        if(pct)p.percent=F.decimal(pct[1],6);
        if(!p.percent||F.atomic(p.percent,6)>=100000000n||amounts.length)throw Error('percent');
      }
    }
    if((type==='split'||type==='keep')&&!p.amount)throw Error('amount');
    if(p.amount)p.amount=F.decimal(p.amount,F.units[p.token]);
    return p;
  }
  const edit=/^(?:altere|mude|corrija|troque|agora|na verdade|change|switch|update|instead|make it|actually)\b/;
  const net=/\b(?:depois das taxas|apos (?:as )?taxas|cada pessoa|liquido|after fees|after the fees|each (?:person|recipient)|net amount)\b/;
  const resume=/^(?:retome|resume|continue|recalcule|recalculate)\b/;
  async function respond(message,s,env){
    const {chat,t,intro,open,prior,current,bounded,notReady,scope,mark}=env;
    const type=kind(s);
    const previous=chat.plan||(/^(?:resume (?:the )?plan|retome (?:o )?plano)/.test(s)?chat.pausedPlan:null);
    const old=previous?.scope===scope?previous:null;
    // A count-only plan has no payees yet. Retain explicitly supplied
    // addresses separately and never generate a placeholder recipient.
    let slots=null;
    if(old?.type==='split'){
      if(/^(?:adicione este endereco|inclua este endereco|add this address|include this address)[.! ]*$/.test(s))
        return intro(t('Informe o endereço a adicionar ao grupo.','Provide the address to add to the group.'));
      const remove=s.match(/^(?:retire|remova|exclua|remove|delete) (?:o |a |the )?(?:(?:linha|row) )?(primeir[oa]|first|segund[oa]|second|terceir[oa]|third|quart[oa]|fourth|quint[oa]|fifth|\d+)(?: pessoa| destinatario| recipient)?[!. ]*$/);
      const add=message.trim().match(/^(?:adicione|inclua|add|include)(?: (?:este (?:endereço|endereco)|this address|recipient))?\s+(0x[\da-f]{40})[.!]?$/i);
      const more=/^(?:adicione mais uma pessoa|inclua mais um destinatario|add (?:one more|another) (?:person|recipient))[.! ]*$/.test(s);
      const inspect=/^(?:quanto ficara para cada um|how much (?:will )?each(?: person)?(?: get)?|e quanto vou pagar de taxa|quanto vou gastar de taxas|how much (?:are|will i pay in) fees)[?! .]*$/.test(s);
      if(remove||add||more||inspect){
        const assigned={...old.assigned};
        let count=old.count;
        if(remove){
          const pos=Number(remove[1])||1+[/primeir|first/,/segund|second/,/terceir|third/,/quart|fourth/,/quint|fifth/].findIndex(re=>re.test(remove[1]));
          if(pos<1||pos>count||count<=2)return intro(t('Confira a posição e a quantidade de pessoas.','Check the position and number of recipients.'));
          delete assigned[pos];
          for(const key of Object.keys(assigned).map(Number).sort((a,b)=>a-b))if(key>pos){assigned[key-1]=assigned[key];delete assigned[key];}
          count--;
        }else if(more||add){
          if(!Number.isSafeInteger(count+1))return intro(t('Confira a quantidade.','Check the number of recipients.'));
          count++;
          if(add)assigned[count]=F.normalize({addr:add[1],amount:old.amount,token:old.token}).addr;
        }
        slots=inspect?old:{...old,count,assigned,rev:old.rev+1};
      }
    }
    const noData=()=>intro(notReadyText(t));
    const unsafe=()=>intro(t('Confirme a origem, o ativo, os valores e a rede. Nenhuma operação foi enviada.','Check the source, asset, amounts and network. Nothing was submitted.'));
    const wait=t('pendente','pending');
    const consent=t('Simulação. Revise cada etapa e autorize separadamente. Nada enviado.','Simulation. Review and authorize each step separately. Nothing submitted.');
    if(type==='topic'){
      chat.contextStart=chat.messages?.length||0;
      chat.paused=true;
      if(chat.plan){chat.pausedPlan=chat.plan;delete chat.plan;delete chat.split;}
      return intro(t('Claro. Sobre o que você quer conversar?','Of course. What would you like to discuss?'));
    }
    if(type==='readonly'){
      return intro(t('Somente consulta. Nenhuma operação será enviada.','Read only. Nothing will be sent.'))+
        (prior&&!prior.submitted?env.render({...prior,simulation:true}):'');
    }
    if(type==='concept'){env.discuss();return null;}
    if(type==='scenario'){
      const m=s.match(/(?:tivesse|had|have|tenha)\s+(?:\$ *)?(\d+(?:[.,]\d+)?)\s*(dolares|dollars|usd|usdc|eurc|cirbtc)\b/);
      if(!m||/[-+]\s*\d/.test(s))return unsafe();
      const unit=F.token(m[2])||'USD',digits=F.units[unit]??2;
      const amount=F.decimal(m[1],digits);
      const lines=[t('Cenário hipotético, antes das taxas e do gás','Hypothetical scenario, before fees and gas')+' · '+amount+' '+unit];
      if(unit==='USD')lines.push(t('Não presumo conversão entre dólares e USDC.','There is no assumed conversion between dollars and USDC.'));
      else if(policy('SEND_ASSETS')!=null){
        const v=allocate(F.atomic(amount,digits),1,policy('SEND_ASSETS'),true);
        lines.push('Send Assets · '+F.format(v.each,digits)+' '+unit+' + '+F.format(v.fee,digits)+' '+unit+t(' de taxa, antes do gás.',' fee, before gas.'));
      }
      return intro(...lines);
    }
    if(type==='analysis'){
      if(/gateway|personal|metamask|pessoal|evm|testnet|ethereum|sepolia|arbitrum|\bbase\b/.test(s))return noData();
      const rows=await bounded(env.loadHistory());
      if(!current())return noData();
      const now=Date.now(),zone=env.zone();
      const a=analysis(rows,s,{now,zone,owner:env.owner(),personal:env.personal(),registry:env.registry});
      mark('history','analyzed');
      const lines=report(a,t,zone,now);
      let gas='';
      if(/\b(gas|taxas|fees)\b/.test(s)){
        for(const g of a.groups){
          if(g.outgoing.length)gas+=await bounded(env.gas(g.outgoing));
        }
      }
      return current()?intro(...lines)+gas:noData();
    }
    const module=catalog.find(x=>s===fold(x.label)||['open ','abrir ','abra ','show me '].some(z=>s===z+fold(x.label)));
    if(module&&module.moduleOnly)return intro(t('Consulte a tela do módulo.','Review this in the module.'))+open(module.page,module.label);
    if(type==='invoice'){
      return intro(t('Plano de cobrança','Billing plan'),t('1. Revise o cliente, ativo, rede, valor e vencimento em Billing.','1. Review customer, asset, network, amount and due date in Billing.'),
        t('2. Confirme a criação. O acompanhamento depende do ID da fatura e da liquidação.','2. Confirm creation. Tracking requires the invoice ID and settlement.'),
        t('Nenhuma fatura criada.','No invoice created.'))+open('invoices','Billing');
    }
    if(type==='compare'){
      const list=numbers(s);
      const lines=[t('Compare na mesma rede e para o mesmo destino.','Compare on the same network for the same destination.')];
      if(list.length===1){
        const token=F.token(list[0][2]),digits=F.units[token],amount=F.atomic(list[0][1],digits);
        for(const [label,key] of [['Send Assets','SEND_ASSETS'],['Batch Payments','MULTISEND']]){
          const fee=allocate(amount,1,policy(key)).fee;
          if(fee!=null)lines.push(label+' · '+F.format(fee,digits)+' '+token+' + '+t('gás','gas'));
        }
      }
      return intro(...lines,t('Circle · transferência direta depende do gás. Sem estimativas atuais para todas as rotas não há menor custo comprovado.','Circle · direct transfer requires gas. The cheapest route is unknown without current estimates for every option.'))+open('send','Send Assets');
    }
    if(!slots&&(type==='capacity'||type==='fee')){
      if(prior?.calendar||prior?.wallet==='personal'||prior?.op&&prior.op!=='payment'||/gateway|metamask|pessoal|personal|testnet|ethereum|sepolia|arbitrum|\bbase\b/.test(s))return unsafe();
      const names=s.match(tokenRe)||[],args=numbers(s);
      if(/\d/.test(s)&&!args.length)return unsafe();
      if(F.chain()!==5042||names.length>1||args.length>1||/0x/.test(s))return unsafe();
      const token=F.token(names[0])||prior?.token||'USDC',amount=args[0]?.[1]||prior?.amount;
      const digits=F.units[token],fmt=n=>F.format(n,digits)+' '+token;
      const addr=prior?.recipient?.address;
      const lines=['Circle AI Smart Wallet · Arc Mainnet (5042)'];
      if(amount&&validAddress(addr)&&!prior.submitted&&!/(?:\bto\b|\bpara\b)/.test(s)){
        const r=await bounded(w.AIWallet?.reviewPayment?.({token,amount:F.decimal(amount,digits),to:addr}));
        if(!current()||typeof r?.estimate?.cost!=='bigint'||r.estimate.cost<0n||typeof r.funds?.available!=='bigint'||r.funds.gasCovered===false)return noData();
        lines.push(t('Gás estimado','Estimated gas')+' · '+F.format(r.estimate.cost,18)+' USDC',
          t('Disponível após reservas e gás estimado','Available after reserves and estimated gas')+' · '+fmt(r.funds.available));
        if(F.atomic(amount,digits)>r.funds.available)lines.push(t('Saldo insuficiente.','Insufficient funds.'));
        mark('balance','estimate');
      }else{
        const v=await bounded(w.AIWallet?.readOperational?.(token));
        if(!current()||typeof v?.available!=='bigint'||v.available<0n)return noData();
        lines.push(t('Disponível antes do gás','Available before gas')+' · '+fmt(v.available));
        if(amount&&policy('SEND_ASSETS')!=null){
          const a=allocate(F.atomic(amount,digits),1,policy('SEND_ASSETS'));
          lines.push(t('Alternativa em Send Assets · taxa','Send Assets alternative · fee')+' '+fmt(a.fee)+' · '+t('débito antes do gás','debit before gas')+' '+fmt(a.debit));
        }
        lines.push(t('Informe valor e destinatário para estimar gás.','Provide amount and recipient for a gas estimate.'));
        mark('balance','read');
      }
      return intro(...lines,new Date().toISOString());
    }
    if(old&&/^(?:cancel|cancele|cancelar|discard|descarte)(?: (?:the |o )?(?:plan|plano))?[.! ]*$/.test(s)){
      delete chat.plan;delete chat.split;
      return intro(t('Plano descartado. Nada enviado.','Plan discarded. Nothing sent.'));
    }
    const follow=old&&(net.test(s)||resume.test(s)||edit.test(s)&&(/\d[.! ]*$/.test(s)||/%|\d+\s+(?:usdc|eurc|cirbtc)|\b(?:pessoas|destinatarios|recipients|people|usdc|eurc|cirbtc)\b/.test(s))&&!/\b(?:send|enviar?|envie|pay|pague|bridge)\b/.test(s));
    const op=slots?'split':follow?old.type:type;
    if(!['reserve','keep','split','exchange'].includes(op))return;
    if(F.chain()!==5042)return unsafe();
    if(!slots&&follow&&/\b(?:wallet|carteira|network|rede|chain|address|endereco)\b/.test(s)&&!resume.test(s))return unsafe();
    const p=slots||draftPlan(s,op,follow?old:null,scope);
    if(p.assigned&&Object.keys(p.assigned).some(k=>Number(k)>p.count))return unsafe();
    const digits=F.units[p.token],fmt=n=>F.format(n,digits)+' '+p.token;
    const lines=[t('Plano','Plan')+' · '+p.rev+' · Arc Mainnet (5042)'];
    let split;
    if(op==='exchange'){
      lines.push('Circle AI Smart Wallet · Swap · '+p.amount+' '+p.token+' → '+p.output);
      const q=await bounded(env.quote({op:'swap',source:F.chain(),token:p.token,output:p.output,amount:p.amount})).catch(()=>null);
      if(!current())return noData();
      mark('swap',q?'estimate':'unavailable');
      lines.push(q?'1. ≈ '+q.estimated+' '+q.asset+' · min '+q.minimum+' · '+t('taxa','fee')+' USD '+(q.fee??'—')+' · '+t('gás','gas')+' USD '+(q.gas??'—')+' · '+new Date(q.expiresAt).toISOString():'1. '+t('Cotação indisponível.','Quote unavailable.'),
        t('2. Aguarde a liquidação e confirme a quantia recebida. Revise destinatário, saldo e novo gás antes de transferir.','2. Wait for settlement and verify actual proceeds. Review recipient, balance and new gas before transferring.'));
    }else{
      let total;
      if(op!=='split'){
        const v=await bounded(w.AIWallet?.readOperational?.(p.token));
        if(!current()||typeof v?.available!=='bigint'||v.available<0n)return noData();
        const saved=op==='keep'?F.atomic(p.amount,digits):(v.available*F.atomic(p.percent,6)+99999999n)/100000000n;
        if(saved>=v.available)return intro(t('Sem saldo disponível após o valor reservado.','No available balance after the retained amount.'));
        total=v.available-saved;
        lines.push('Circle AI Smart Wallet · '+fmt(v.available)+' · '+new Date().toISOString(),
          '1. '+t('Manter','Keep')+' '+fmt(saved)+' · '+t('restante antes do gás','remainder before gas')+' · '+fmt(total));
        mark('balance','read');
      }else total=F.atomic(p.amount,digits);
      if(op==='keep')lines.push(t('2. Informe o destino para incluir o gás na revisão.','2. Supply a recipient to include gas at review.'));
      else{
        const a=allocate(total,p.count,policy('MULTISEND'),op==='reserve');
        lines.push('Batch Payments · '+p.count+' × '+fmt(a.each),
          t('Taxa adicional','Additional fee')+' · '+(a.fee==null?wait:fmt(a.fee)),
          t('Débito antes do gás','Debit before gas')+' · '+(a.debit==null?wait:fmt(a.debit)),
          t('Sobra indivisível','Unassigned remainder')+' · '+fmt(a.remainder),
          t('Confirme a carteira de origem no módulo. Saldo Circle não garante fundos na carteira pessoal.','Verify the source wallet in the module. Circle funds do not establish a personal wallet balance.'));
        if(op==='split'&&p.assigned&&Object.keys(p.assigned).length){
          lines.push(...Object.entries(p.assigned).map(([index,addr])=>index+' · '+addr));
          lines.push(t('Faltam endereços','Missing addresses')+' · '+(p.count-Object.keys(p.assigned).length));
          if(!a.remainder)split={token:p.token,count:p.count,each:F.format(a.each,digits),assigned:p.assigned};
        }else if(!a.remainder&&op==='split'){
          split={token:p.token,count:p.count,each:F.format(a.each,digits)};
          lines.push(t('Informe os destinatários separados por ponto e vírgula.','Enter recipients separated by semicolons.'));
        }else lines.push(t('Revise o saldo, a sobra e o gás antes de distribuir.','Review balance, remainder and gas before allocating.'));
        mark('batch','simulation');
      }
    }
    if(!current())return noData();
    delete chat.pausedPlan;
    chat.plan=p;
    if(split)chat.split=split;else delete chat.split;
    if(chat.draft&&!chat.draft.submitted)chat.paused=true;
    return intro(...lines,consent)+(op==='exchange'?open('swap','Swap'):'');
  }
  const notReadyText=t=>t('Não foi possível confirmar os dados atuais. Confira a sessão e tente consultar novamente.','Could not verify current data. Check your session and retry the read.');
  w.AgentIntelligence=Object.freeze({kind,fold,readAllowed,respond,analysis,report,period,allocate,catalog,draftPlan,policy});
})(window);
