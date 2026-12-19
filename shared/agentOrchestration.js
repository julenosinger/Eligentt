/* The conversation edits data, never grants consent. Only the live review
 * control can invoke AgentRouteReview.commit. No model-supplied calldata. */
(function(w){
  'use strict';
  const F=w.AgentFinance,R=w.AgentRouteReview, C=()=>w.AutonomaConversation;
  const fold=x=>String(x||'').normalize('NFD').replace(/’/g,"'").replace(/\p{M}/gu,'').trim().toLowerCase();
  const personal=()=>w.__App?.walletAddress;
  const circle=()=>w.CircleAgent?.peekAddress();
  const symbols=/\b(usdc|eurc|cirbtc|eth)\b/gi;
  const addresses=/\b0x[0-9a-f]{40}\b/gi;
  const network=/\b(ethereum|arc|base|arbitrum|optimism|polygon|avalanche)\b/g;
  const edit=/^(actually|instead|make it|change|refresh|remove|delete|exclude|select|use|replace|add|include|update|switch|recalculate|edit|set|now|slippage|agora|na verdade|retire|remova|exclua|selecione|use|inclua|troque para|mude|corrija|atualize|adicione|recalcule|altere|alterar|edite)\b/;
  const cancel=/^(?:cancel(?:e|ar)?|discard|descarte|nao quero mais|stop|never mind|esqueca)(?: (?:my |a |o |the |este |esta )?(?:bridge|swap|batch|payments|lote|rascunho|draft|operation|operacao|multisend))?[. !]*$/;
  const info=/^(?:(?:me |please )?(?:como funciona|como fazer|what is|what are|how (?:does|do|can|to)|why|por que|e seguro|is it safe|difference between|qual (?:e )?a diferenca|explique|fale sobre|explain|define|o que (?:e|significa)|tell me about))\b/;
  const hypot=/\b(simule|simulacao|simular|simulate|simulation|estimate only|only (?:a )?quote|nao (?:envie|execute|pague)|sem (?:enviar|executar)|do not|don.t|hypothetical|se eu|what if|if i|apenas (?:cotacao|calcule|mostre))\b/;
  const tools=/\b(swap|swpa|trocar?|troque|converta|converter|convert|exchange|comprar|buy)\b/;
  const cross=/\b(bridge|brigde|ponte|cross.chain)\b/;
  const send=/\b(pagar?|pague|pay|enviar?|envie|manda[r]?|mande|transferir|transfira|transfer|send)\b/;
  const multiple=/\b(lote|multi.?send|batch|payroll|divida|split|divide|distribute|distribua|rateie)\b/;
  const status=/\b(status|acompanhe|acompanhar|track|receipt|recibo|terminou|completed|recover|recupere|pendentes?|pending|confirmed|confirmad[oa])\b/;
  const cost=/\b(routes?|rota[s]?|cheapest|mais barata|fastest|mais rapida|g[aá]s|cost|fee[s]?|taxas?|custo|liquido|net output|receber|quanto recebo|quanto gasto|estimad[oa]|eta|price impact|best quote|melhor cotacao|duplicates?|duplicad[oa]s?)\b/;
  const titles={swap:'Swap',bridge:'Bridge',crosschain:'Cross-chain payment',batch:'Batch payment'};
  const across=o=>o?.op==='bridge'||o?.op==='crosschain';
  const is=(a,b)=>!!a&&!!b&&a.toLowerCase()===b.toLowerCase();
  const protocol=/\b(cctp|li\.?fi)\b/;
  const ownTarget=/\b(?:send it to|send to|receive (?:on|in)|envie para|enviar para|receber (?:na|em)|destino|destination wallet|recipient wallet|use as destination)\b/;
  const checkStatus=/^(?:where is my bridge|did the recipient receive it|show me the transaction|what is the status|minha transferencia chegou|o destinatario recebeu|onde esta minha (?:bridge|ponte)|mostre o comprovante)\b/;
  const modules={swap:'swap',bridge:'bridge',crosschain:'send',batch:'batch'};
  const reasons={
    cctp:'No verified native CCTP V2 route for these terms. Review available alternatives.',
    iris:'Circle fee data is unavailable. Refresh or choose another provider.',
    contact:'Enter one exact saved name for this network or a valid address.',
    ownership:'Verify control on the destination network. Choose another recipient if needed.',
    identity:'Check the selected account, wallet and network.',session:'Sign in again to verify your personal Circle wallet.',
    signer:'Check your Circle signer in AI Smart Wallet.',wallet:'Choose Circle or your connected wallet.',
    circleNetwork:'Circle uses its Arc account. Choose a compatible source explicitly.',
    network:'Check both networks and the active chain.',asset:'Verify the token and contract for each network.',
    amount:'Check the amount, precision and remaining units.',split:'Review the unallocated units before adding payments.',
    contract:'Verify the active contract and spender in the original module.',changed:'Terms changed. Refresh and review again.',
    selection:'That route or comparison is unavailable. Review current alternatives.',
    minimum:'This quote does not guarantee the requested output.',
    route:'Check the provider, contract and minimum received. Choose another compatible route.',rate:'The quote service is busy. Refresh later.',
    providerAuth:'The provider rejected this quote request. Check the provider connection.',
    liquidity:'No available liquidity for these terms. Compare other routes.',timeout:'The quote timed out. Refresh to try again.',
    provider:'The provider did not return a usable quote. Try another route.',
    quote:'No live quote for these terms. Check the available routes.',rpc:'Network data unavailable. Check the chain and refresh.',
    receiver:'The configured fee recipient could not be verified. Review the existing batch flow.',
    funds:'Insufficient available funds after reservations and network costs.',gas:'Check gas, liquidity and the transaction simulation.',
    permission:'Review the operation, wallet, recipients and remaining permission in AI Smart Wallet.',
    stopped:'Emergency stop is active. Check your wallet settings.',policy:'Review spending, network, gas and permission settings in AI Smart Wallet.',
    rows:'Check each recipient, amount, asset and network. No rows were sent.',
    expired:'Quote expired. Refresh before review.',pending:'Check the original transaction. Do not resubmit.',
    evidence:'Receipt details need reconciliation. Do not resubmit.',reverted:'Transaction reverted on chain.',
    rejected:'The wallet request was declined.',refresh:'Allowance confirmed. Review the transaction with fresh data.',
    storage:'Check local storage and the original operation before continuing.',gateway:'Use the existing Gateway authorization in Capital Hub.',
    exact:'The selected connector quotes exact input. Specify the amount to spend.',
    target:'Provide an explicit receiving address for the destination network.',
    mixed:'Review each network and asset separately. Groups may settle independently.',
    participants:'Enter the recipients and amounts or attach a payment list.',cancelled:'Nothing submitted.',
    document:'Correct the source rows or select a valid set explicitly.',slippage:'Check the slippage setting in Swap.',
    batch:'Review the individual payments before choosing a group.',topic:'Draft paused. Resume to request a fresh review.'
  };
  const requireValue=(v,k)=>{if(!v)throw Error(k);};
  function book(){
    w.RecipientRegistry?.refresh?.();return w.RecipientRegistry?.list?.()||[];
  }
  function wallet(s){
    if(/\b(gateway|capital hub)\b/.test(s))return 'gateway';
    if(/\b(nao (?:use|quero usar)|do not use|don.t use)\b/.test(s))return 'choose';
    const c=/\b(circle|agent wallet|carteira do agente)\b/.test(s);
    const p=/\b(metamask|walletconnect|connected wallet|personal wallet|external wallet|evm|carteira (?:que esta |que esta )?(?:conectada|pessoal|externa))\b/.test(s);
    return c&&p?'choose':c?'circle':p?'personal':null;
  }
  const preference=/^(?:use|choose|select|escolha|prefiro|selecione) (?:the |a |o )?(?:route |rota )?(best return|maior retorno|fastest(?: route)?|mais rapida|lowest cost|menor custo|cheapest|mais barata|recommended|recomendada|[1-9]\d*)$/;
  function routeChoice(s){
    const m=s.replace(/[.!?]+$/,'').match(preference);
    if(!m||/^\d+$/.test(m[1])&&!/\b(?:route|rota)\b/.test(s))return null;
    return /^\d+$/.test(m[1])?{index:Number(m[1])-1}:{mode:/best|retorno/.test(m[1])?'return':
      /fastest|rapida/.test(m[1])?'fastest':/cost|custo|cheap|barata/.test(m[1])?'cost':'recommended'};
  }
  const inverse=/^(?:reverse (?:the )?(?:pair|tokens)|swap (?:the )?tokens around|inverta (?:o par|os tokens|os ativos))\b/;
  const wallets=/\b(which (?:of my )?wallets?|compare (?:my |both )?wallets|can i use (?:my )?circle|qual (?:das minhas )?carteiras?|consigo fazer (?:isso )?pela circle|compare (?:as |minhas )?carteiras|cada carteira|each wallet)\b/;
  // Classify the same boundaries the named payment parser consumes. A comma
  // between digits belongs to the amount. AgentFinance validates its precision.
  const paymentBreak=/(?:,(?!\d)|(?<!\d),|;|\n|\b(?:e|and)\b)\s*(?:(?:send|pay|transfer|envie|mande|pague|transfira)\s+)?(?=\d)/i;
  function paymentList(text){
    const rows=text.split(paymentBreak);
    return rows.length>1&&/\d/.test(rows[0])&&rows.slice(1).some(row=>/\b(para|to|for)\b/.test(row));
  }
  // A literal address must not hide a second payee from the address book.
  // An exact contact name containing "and" or "e" remains one recipient.
  function namedGroup(text,list){
    const tail=text.match(/\b(?:para|pra|to|for|entre|between|among)\s+(.+)$/i)?.[1];
    if(!tail||paymentList(text))return;
    const names=tail.replace(/^(?:cada um de |each of )/i,'').split(/[,;]|\s+(?:and|e)\s+/i).map(n=>n.trim());
    if(names.length<2)return;
    list||=book();
    if(C().recipient(tail,list).address)return;
    if(names.some(name=>{
      const r=C().recipient(name,list);
      return r.name||r.ambiguous;
    }))return names;
  }
  function classify(text,prev){
    const s=fold(text).replace(/[?!.,]+$/,'');
    if(prev&&/^what is (?:the |my )?(?:gas cost|net output(?: after fees)?|remaining balance)$/.test(s))return 'inspect';
    if(across(prev)&&checkStatus.test(s))return 'track';
    if(!s||info.test(s)||C().quotedDiscussion(text))return 'discussion';
    if(/\b(assunto|outra coisa|new topic|something else|change the subject|mudar de tema)\b/.test(s))return 'topic';
    if(cancel.test(s))return prev?'cancel':null;
    if(/\b(schedule|every (?:day|week)|recorrente|agendar?|agende|amanha|tomorrow|invoice|fatura|x402|liquidity|liquidez|payment link|turbo|withdraw|deposit|deposito|saque)\b/.test(s))return null;
    if(prev&&/\b(andamento|ja chegou|ja caiu|foi recebida|has it arrived|did it arrive|has my transfer arrived|track my transfer)\b/.test(s))return 'track';
    if(status.test(s)&&!/\b(new|nova|novo)\b/.test(s))return prev?'track':null;
    const addrs=text.match(addresses)||[], chains=s.match(network)||[];
    const batch=multiple.test(s)||(send.test(s)&&(addrs.length>1||/\bcada\b|\beach\b/.test(s)||paymentList(s)||!!namedGroup(text)));
    const swap=tools.test(s),bridge=cross.test(s)||(send.test(s)&&chains.length&&/\b(to|para|da|from|on|na|no|em)\b/.test(s)&&
      (chains.length>1||C().networkList(s)[0]!==F.chain()));
    const payee=addrs.length||/\b(?:pay|pague)\s+[a-z@]|\b(?:to|para)\s+(?!a |o |my |minha |the |arc\b|base\b|polygon\b|arbitrum\b|avalanche\b|ethereum\b|optimism\b)[a-z@]/.test(s);
    if(across(prev)&&!prev.submitted&&!R.terminal(prev.state)){
      if(/^(?:use (?:this address|este endereco|my saved recipient)|send it to|envie para|change (?:the )?(?:recipient|destination|network|source)|choose another|back to|receive in|usar destinatario)\b/.test(s)&&!/\d/.test(s.replace(addresses,'')))return 'edit';
      if(/^(?:compare|show me the|which route|what will i receive|how much will i receive|use the safest|quero a rota|qual e a mais|quanto vou receber)/.test(s))return 'inspect';
      if(protocol.test(s)&&!send.test(s)&&!swap&&!cross.test(s))return 'edit';
    }
    if(prev&&!prev.submitted&&!R.terminal(prev.state)){
      if(prev.op==='swap'&&/^(?:para|to) (?:eurc|usdc|cirbtc)$/.test(s))return 'edit';
      if(wallets.test(s))return 'wallets';
      if(/^(?:do not send|nao pague|don't send|simulacao apenas|simulation only|apenas simule)\b/.test(s))return 'edit';
      if(prev.op!=='batch'&&(routeChoice(s)||inverse.test(s)))return 'edit';
      if(/^(?:atualize (?:o )?preco|refresh (?:the )?price|recalcule (?:as )?rotas|update (?:the )?quote)\b/.test(s))return 'refresh';
      if(/^(?:nao execute|nao envie|do not execute|don't execute|simulate only|apenas (?:uma )?simulacao|quero (?:usar|utilizar)|i want to use|nao quero conectar|i don't want to connect|troque o valor|vou receber quanto se enviar|quanto (?:vou )?receb[oe]r? (?:por|se enviar)|how much (?:if i send|will i get for)|por (?:eurc|usdc|cirbtc)|into (?:eurc|usdc|cirbtc))\b/.test(s))return 'edit';
      if(prev.op==='batch'&&/^(?:divida metade|split half|troque o valor do|altere o valor do|change the (?:first|second|third) payment)\b/.test(s))return 'edit';
      if(!/\d/.test(s)&&/\b(custa menos|mais barata|mais rapida|melhor opcao|mais economica|compare as cotacoes|best option|lowest cost|best return|quanto chega|saldo depois|saldo restante|remaining balance|quanto ficara|each person|cotar alternativas|quanto vou receber)\b/.test(s))return 'inspect';
      if(/^(?:resume|retome|retomar|continue|prepare for review|preparar para revisao|atualizar cotacao|atualize a cotacao|refresh quote)\b/.test(s))return 'refresh';
      if(prev.plan&&/^(?:change|edit|replace|mude|altere|edite) (?:a )?(?:step|etapa) [12]\b/.test(s))return 'edit';
      if(edit.test(s)&&(!send.test(s)||!/\b(para|to)\b/.test(s))&&(!swap&&!bridge||/^troque para/.test(s)))return 'edit';
      if(/^(?:\d+(?:[.,]\d+)?%?\s*)?(?:usdc|eurc|cirbtc|eth|ethereum|arc|base|arbitrum|optimism|polygon)|^\d+(?:[.,]\d+)?%?$|^0x[0-9a-f]{40}/.test(s)||addrs.length&&!send.test(s)&&!bridge&&!swap)return 'edit';
      if(cost.test(s)&&(!/\d/.test(s)||!(swap||bridge||batch)))return 'inspect';
    }
    if(prev&&!prev.submitted&&!R.terminal(prev.state)&&
       /^(?:quero receber .*(?:outra carteira|outro endereco)|use (?:o )?saldo do gateway|show only a simulation|mostre apenas uma simulacao)\b/.test(s))return 'edit';
    if(swap&&/\b(depois|then|after|e (?:envie|enviar)|and (?:send|transfer))\b/.test(s))return 'swap';
    if(bridge&&!swap&&(!batch||/\b(then|depois)\b/.test(s)))return payee?'crosschain':'bridge';
    if(batch)return 'batch';
    if(swap)return 'swap';
    return null;
  }
  function resolve(label,list,chain){
    const item=C().recipient(label.trim(),list);
    requireValue(item.address&&!item.ambiguous,'rows');
    if(item.chain)requireValue([String(chain),fold(C().chainName(chain)),fold(R.net(chain)?.id).replaceAll('_',' ')]
      .includes(fold(item.chain).replaceAll('_',' ')),'network');
    return item;
  }
  function pairRows(text,list,chain){
    const items=text.replace(/^(?:send|envie|mande|transfira|transfer|pague|pay|batch|multisend|adicione|add|inclua|include)\s+/i,'')
      .split(paymentBreak);
    const found=items.map(t=>t.trim().match(/^(\d+(?:[.,]\d+)?)\s*(USDC|EURC|cirBTC)?\s+(?:para|pra|to|for)\s+(.+)$/i));
    requireValue(found.length&&found.every(Boolean),'rows');
    const tokens=[...new Set(found.map(m=>F.token(m[2])).filter(Boolean))];
    return found.map(m=>{
      const r=resolve(m[3],list,chain),token=m[2]?F.token(m[2]):tokens.length===1?tokens[0]:null;
      return {...F.normalize({amount:m[1],token,addr:r.address}),name:r.name||'',chainId:chain};
    });
  }
  function distribute(raw,weights){
    requireValue(raw>0n&&weights.length&&weights.every(v=>typeof v==='bigint'&&v>0n),'amount');
    const total=weights.reduce((s,v)=>s+v,0n);
    const values=weights.map(v=>raw*v/total);
    requireValue(values.every(v=>v>0n),'amount');
    return {values,remainder:raw-values.reduce((s,v)=>s+v,0n)};
  }
  function group(rows){
    const groups=new Map();
    for(const row of rows){
      const key=[row.chainId,row.token].join('/');
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(row);
    }
    return [...groups].map(([key,items])=>({key,rows:items,total:F.totals(items)[items[0].token]}));
  }
  function duplicates(rows){
    const seen=new Map(),dupes=new Set();
    rows.forEach((r,i)=>{
      const key=[r.chainId,r.token,lower(r.addr)].join('/');
      if(seen.has(key)){dupes.add(seen.get(key));dupes.add(i+1);}
      seen.set(key,i+1);
    });
    return [...dupes];
  }
  const lower=x=>String(x||'').toLowerCase();
  function makeBatch(o,text,s,list){
    let rows=o.rows||[],input=text.trim().replace(/\s+(?:using|with|via|usando|pela|com) (?:my |minha )?(?:circle|evm|metamask|connected wallet)(?: wallet)?[.!]?$/i,'');
    const ordinal=s.match(/\b(primeir[oa]|first|segund[oa]|second|terceir[oa]|third|quart[oa]|fourth|quint[oa]|fifth)\b/);
    const position=ordinal?1+[/primeir|first/,/segund|second/,/terceir|third/,/quart|fourth/,/quint|fifth/].findIndex(re=>re.test(ordinal[0])):null;
    if(rows.length&&/^(?:divida metade do saldo|split half (?:of )?(?:the |my )?balance)\b/.test(s)){
      requireValue(group(rows).length===1&&!/\d|0x/.test(s),'rows');
      o.split={token:o.token,total:'50',percent:true};
      delete o.remainder;
      return;
    }
    const remove=/^(?:retire|exclua|remova|remove|delete|exclude)\b/.test(s);
    const append=/^(?:adicione|inclua|add|include)\b/.test(s);
    const select=/^(?:select|selecione)\b/.test(s);
    if(rows.length&&(remove||select)){
      const index=/(?:last|ultim[oa])/.test(s)?[rows.length]:position?[position]:(s.match(/\d+/g)||[]).map(Number);
      requireValue(!position||!(s.match(/\b(primeir[oa]|first|segund[oa]|second|terceir[oa]|third|quart[oa]|fourth|quint[oa]|fifth|\d+)\b/g)?.length>1),'rows');
      requireValue(index.length&&index.every(i=>i>0&&i<=rows.length),'rows');
      const keep=(_,i)=>select===index.includes(i+1);
      if(select){
        o.excluded=(o.excluded||[]).concat(rows.filter((r,i)=>!keep(r,i)));
        delete o.split; // selecting a subset never reallocates discarded money
      }else if(o.split?.weights)o.split.weights=o.split.weights.filter(keep);
      rows=rows.filter(keep);
    }else if(rows.length&&/^(?:change|troque|altere|corrija|edit|set|mude)/.test(s)){
      const line=position?[ordinal[0],String(position)]:s.match(/\b(?:row|linha|recipient|destinatario)\s+(\d+)/);
      const {amounts,names}=F.parts(s.replace(line?.[0]||'',''));
      const aa=input.match(addresses)||[];
      requireValue((line?rows[Number(line[1])-1]:/\b(?:todos|todas|all|each|cada)\b/.test(s))&&
        amounts.length<=1&&names.length<=1&&aa.length<=1&&(amounts.length||names.length||aa.length)&&
        (!aa.length||line)&&(!/0x/.test(s)||aa.length===1),'rows');
      rows=rows.map((r,i)=>line&&i!==Number(line[1])-1?r:{...r,...F.normalize({
        amount:amounts[0]||r.amount,token:names[0]||r.token,addr:aa[0]||r.addr}),name:aa.length?'':r.name});
      delete o.split;
    }else if(!rows.length||append||input.match(addresses)){
      let addrs=input.match(addresses)||[];
      requireValue((input.match(/0x/ig)||[]).length===addrs.length,'rows');
      const split=/\b(split|divide|divid[air]|distribu\w+|rateie)\b/.test(s);
      const common=/\b(each|cada|per recipient)\b/.test(s);
      let created=[];
      let resolved=[];
      const labels=namedGroup(input,list);
      if(labels){
        requireValue(split||common,'participants');
        resolved=labels.map(name=>resolve(name,list,o.source));
        addrs=resolved.map(r=>r.address);
      }else if((split||common)&&!addrs.length&&/\b(between|among|entre|para|to)\b/.test(s)){
        const tail=input.split(/\b(?:entre|between|among|para|to)\b/i).at(-1).replace(/^(?:cada um de |each of )/i,'');
        if(!/^\s*(?:\d+|two|three|four|duas|tres|quatro|essas|these|estes)\b/i.test(fold(tail)))
          resolved=tail.split(/\s*(?:,|;|\s+(?:and|e)\s+)\s*/i).map(n=>resolve(n,list,o.source));
        addrs=resolved.map(r=>r.address);
      }
      if((split||common)&&addrs.length){
        const main=input.split(/\b(?:entre|between|among|para|to)\b/i)[0].replace(addresses,'');
        const {amounts,names}=F.parts(main);
        requireValue(names.length===1&&amounts.length===1,'rows');
        const token=names[0],digits=F.units[token],amount=F.decimal(amounts[0],digits);
        const weights=[...input.replace(addresses,'').matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map(m=>F.atomic(m[1],6));
        const ratio=input.match(/\b(\d+(?::\d+)+)\b/);
        const shares=ratio?ratio[1].split(':').map(BigInt):weights.length>1?weights:null;
        if(shares)requireValue(shares.length===addrs.length&&(ratio||shares.reduce((a,b)=>a+b,0n)===100000000n),'rows');
        if(split)o.split={token,total:amount,weights:shares?.map(String),percent:main.includes('%')};
        created=addrs.map((addr,i)=>({...F.normalize({addr,token,amount}),name:resolved[i]?.name||'',chainId:o.source}));
      }else if(addrs.length===1&&paymentList(input)){
        created=pairRows(input,list,o.source);
      }else if(addrs.length){
        if(append)input=input.replace(/^(?:add|inclua|include|adicione)\s+/i,'');
        const numeric=F.parts(input);
        if(o.split&&!numeric.amounts.length)created=addrs.map(addr=>({...F.normalize({addr,amount:o.split.total,token:o.split.token}),chainId:o.source}));
        else{
          requireValue(numeric.amounts.length===addrs.length||common,'rows');
          created=F.payments(input).map(r=>({...r,chainId:o.source}));
        }
      }else if(!split&&!common)created=pairRows(input,list,o.source);
      if(!created.length)throw Error('participants');
      if(append&&o.split){
        requireValue(!o.split.weights,'rows');
        if(F.parts(input).amounts.length)delete o.split;
      }
      rows=append?[...rows,...created]:created;
    }
    requireValue(rows.length,'participants');
    o.rows=rows;
    if(o.split&&!o.split.percent)allocateRows(o,F.atomic(o.split.total,F.units[o.split.token]));
    summarize(o);
  }
  function allocateRows(o,total){
    const {token,weights}=o.split,digits=F.units[token];
    requireValue(!weights||weights.length===o.rows.length,'rows');
    const a=distribute(total,weights?.map(BigInt)||o.rows.map(()=>1n));
    o.rows=o.rows.map((r,i)=>({...r,amount:F.format(a.values[i],digits),token}));
    o.remainder=F.format(a.remainder,digits);
  }
  function summarize(o){
    o.duplicates=duplicates(o.rows);
    const groups=group(o.rows);
    if(groups.length!==1){o.groups=groups.map(g=>({key:g.key,total:g.total}));delete o.amount;return;}
    delete o.groups;
    o.token=o.rows[0].token;o.amount=groups[0].total;
    const {required,fee}=R.debit(o,F.atomic(o.amount,F.units[o.token]));
    o.fee=F.format(fee,F.units[o.token]);o.debit=F.format(required,F.units[o.token]);
  }

  function draft(text,kind,prev,scope,lang,list=[]){
    const s=fold(text),fresh=!['edit','refresh'].includes(kind);
    const o=fresh?{id:crypto.randomUUID(),op:kind,source:F.chain(),scope,rev:0,events:[],
      wallet:circle()&&personal()?'choose':circle()?'circle':personal()?'personal':'choose'}:JSON.parse(JSON.stringify(prev));
    // Keep the historical draft shape for the bridge editor. Resolve the financial
    // operation separately, before preparing a quote or requesting authority.
    if(o.op==='crosschain'){o.op='bridge';if(fresh)o.needsTarget=true;}
    requireValue(!o.submitted&&!R.terminal(o.state)&&scope===o.scope,'identity');
    o.rev++;o.lang=lang;
    delete o.quoteLimited;delete o.providers;
    const pick=o.op==='batch'?null:routeChoice(s);
    if(pick){
      if(pick.index!=null){
        const previous=prev.routes?.[pick.index];
        requireValue(previous?.key&&previous.expires>Date.now(),'selection');
        o.choice={key:previous.key};
      }else o.choice=pick;
    }
    if(inverse.test(s)){
      requireValue(o.op==='swap'&&o.token&&o.output,'asset');
      [o.token,o.output]=[o.output,o.token];
      delete o.exact;delete o.requestedOutput;delete o.choice;delete o.amount;delete o.percent;
    }
    for(const k of ['review','routes','balance','feeAddress','fee','debit','remainder','reason','missing','armed'])delete o[k];
    o.simulation=!!o.simulation||hypot.test(s);
    if(/\b(?:prepare for review|preparar para revisao)\b/.test(s)&&!hypot.test(s))o.simulation=false;
    const stageEdit=prev?.plan&&kind==='edit'&&text.match(/^(?:change|edit|replace|mude|altere|edite) (?:a )?(?:step|etapa) 2 (?:to |para |: )?(.+)$/i);
    if(stageEdit){
      requireValue(/^(send|envie|transfer|transfira|divida|split|divide|distribua) /i.test(stageEdit[1]),'participants');
      o.plan={next:stageEdit[1],status:'Awaiting actual settlement'};
    }
    const stages=(stageEdit?'':text).split(/\s+(?:e depois|depois|and then|then|after that|e (?=envie|enviar|divida)|and (?=send|split|transfer))\s+/i);
    const first=stages.shift(),primary=pick||inverse.test(s)?'':first,p=fold(primary);
    if(stages.length){
      requireValue(stages.length===1&&/^(send|transfer|envie|enviar|split|divida|divide|distribua)\b/i.test(stages[0]),'amount');
      o.plan={next:stages[0],status:'Awaiting actual settlement'};
    }
    const isRoute=o.op==='bridge';
    const requestedProvider=isRoute&&p.match(protocol)?.[1];
    if(requestedProvider||isRoute&&pick){
      delete o.protocol;delete o.speed;delete o.delivery;
      if(requestedProvider){
        delete o.choice;
        o.protocol=requestedProvider==='cctp'?'cctp':'lifi';
        if(/fast|standard/.test(p))o.speed=/fast/.test(p)?1000:2000;
        if(/manual|forward/.test(p))o.delivery=/forward/.test(p)?'forward':'manual';
      }
    }
    if(isRoute&&/^(?:back to wallets|change source wallet)/.test(p))o.wallet='choose';
    const nextWallet=/^(?:nao quero conectar|i don't want to connect)\b/.test(p)?'choose':wallet(p);
    const targetWallet=isRoute&&nextWallet&&(
      ownTarget.test(p)||(!fresh&&prev.missing==='target'&&!/source|origem/.test(p)));
    if(nextWallet&&!targetWallet&&(!requestedProvider||/wallet|carteira/.test(p)))o.wallet=nextWallet;
    // A connected EOA is an implicit self-address only while it is the
    // source. Explicit destinations survive a change of funding wallet.
    if(isRoute&&o.defaultRecipient&&o.wallet!=='personal'){
      delete o.to;delete o.defaultRecipient;
    }
    o.owner=o.wallet==='personal'?personal():o.wallet==='circle'?circle():null;
    const networks=C().networkList(p);
    requireValue(networks.length<=2&&!(/\b(testnet|sepolia|amoy)\b/.test(p)&&!networks.length),'network');
    if(networks.length>1){
      requireValue(o.op==='bridge'||o.op==='swap','network');
      o.source=networks[0];o.destination=networks[1];
      if(o.op==='swap')o.op='bridge';
    }else if(networks.length){
      if(o.op==='bridge'&&!/\b(from|source|origem|da|de)\s+(?:a |o )?(arc|base|ethereum|arbitrum|polygon|optimism)\b/.test(p))o.destination=networks[0];
      else o.source=networks[0];
    }
    if(isRoute){
      if(o.source!==5042&&o.wallet==='choose'&&personal()&&!/back to wallets|change source wallet/.test(p)){
        o.wallet='personal';o.owner=personal();
      }
      if(prev&&!fresh&&o.destination!==prev.destination&&o.contact){delete o.to;delete o.contact;o.needsTarget=true;}
      if(targetWallet){
        const dest=nextWallet==='personal'?personal():nextWallet==='circle'&&o.destination===5042?circle():null;
        requireValue(dest,'ownership');delete o.defaultRecipient;o.to=dest;delete o.needsTarget;delete o.contact;
      }
      if(/^(?:change recipient|choose another wallet|use this address$|use este endereco$|envie para o destinatario cadastrado|use my saved recipient[.!]?$)/.test(p)){
        delete o.to;delete o.contact;o.needsTarget=true;
      }
      const name=primary.match(/^(?:use my saved recipient|usar destinat[aá]rio|use o destinat[aá]rio cadastrado)\s+(.+)$/i)?.[1]||
        primary.match(/^(?:pay|pague)\s+([^\d]+?)\s+\d/i)?.[1]||
        primary.match(/\b(?:to|para)\s+(.+?)\s+(?:on|na|em|no)\s+(?:base|ethereum|arbitrum|optimism|polygon|avalanche|arc)\b/i)?.[1];
      if(name&&!targetWallet&&!/0x/i.test(name)){
        const item=C().recipient(name,list);
        if(!item.address||item.ambiguous){delete o.to;delete o.contact;o.needsTarget=true;o.missing='contact';}
        else {
          const valid=resolve(name,list,o.destination);
          delete o.defaultRecipient;o.to=valid.address;o.contact=valid.name;delete o.needsTarget;
        }
      }
    }
    if(o.op==='batch'){
      makeBatch(o,primary,p,list);
      if(o.rows.some(r=>r.chainId!==o.source))o.missing='mixed';
    }else{
      const slip=p.match(/(?:slippage|deslizamento)\s*(?:of |de |to |para |em |a |: )?(\d+(?:[.,]\d+)?)\s*%/);
      if(slip){
        const bps=F.atomic(slip[1],2);
        requireValue(bps>0n&&bps<=5000n,'slippage');
        o.slippage=Number(bps);
      }
      if(!o.slippage){
        const app=typeof SWP!=='undefined'?SWP:w.SWP;
        const checked=w.SwapMath.validateSlippage(app?.slippage??1,50);
        requireValue(checked.ok&&checked.bps>0,'slippage');o.slippage=checked.bps;
      }
      const body=p.replace(slip?.[0]||'','').replace(/\b(?:step|etapa) [12]\b/,'');
      requireValue(!/\b(usdt|dai|btc|bnb|brl|eur|usd|wbtc|sol)\b/.test(body),'asset');
      const {names,amounts}=F.parts(body);
      // Identify which side the number describes before assigning a token.
      const requested=/\b(?:exact out(?:put)?|(?:receber|receive|para|por|for|into|to) (?:exatamente|exactly)|(?:buy|comprar) (?:(?:exactly|exatamente) )?\d+)\b/.test(body);
      const to=primary.match(addresses)||[];
      requireValue(to.length<=1&&to.length===(body.match(/0x/g)||[]).length,'target');
      requireValue(amounts.length<=1&&!/[-+]\s*\d/.test(body),'amount');
      requireValue(names.length<=2,'asset');
      if(to.length){
        requireValue(o.op==='bridge'&&w.ethers.isAddress(to[0])&&!/^0x0+$/i.test(to[0]),'target');
        delete o.defaultRecipient;o.to=to[0];delete o.contact;delete o.needsTarget;
      }
      if(/\b(?:other wallet|outra carteira|outro endereco|different recipient)\b/.test(p)&&!to.length){delete o.to;o.needsTarget=true;}
      if(/\b(?:mesma carteira|same wallet|own address)\b/.test(p)){delete o.to;delete o.needsTarget;}
      if(names.length===2){
        if(/(?:comprar|buy)\s+\w+\s+(?:com|with)\s+\d/.test(body)||requested&&/\b(?:with|using|com|usando|from|de)\s+(?:usdc|eurc|cirbtc|eth)\b/.test(body))[o.output,o.token]=names;
        else [o.token,o.output]=names;
      }else if(names.length===1){
        const target=o.op==='swap'&&(requested||!amounts.length&&(!o.output&&o.token||/\b(para|por|into|to|em|receive|output) (usdc|eurc|cirbtc|eth)/.test(body)));
        if(target)o.output=names[0];else o.token=names[0];
      }
      if(o.op==='swap'&&o.token&&o.output===o.token)throw Error('asset');
      const percent=body.match(/(\d+(?:[.,]\d+)?)\s*%/);
      if(percent||/\b(half|metade|max|maximum|maximo|todo o saldo|entire balance|full balance)\b/.test(body)){
        requireValue(!amounts.length||percent,'amount');
        o.percent=percent?F.decimal(percent[1],6):/\b(half|metade)\b/.test(body)?'50':'100';
        requireValue(F.atomic(o.percent,6)<=100000000n,'amount');delete o.amount;
      }else if(amounts.length){
        o.amount=F.decimal(amounts[0],F.units[requested?o.output:o.token]??18);delete o.percent;
      }

      if(o.exact&&(o.percent||amounts.length&&!requested))delete o.exact;
      if(requested)o.exact=true;
      if(o.exact){
        if(amounts.length){o.requestedOutput=F.decimal(amounts[0],F.units[o.output]??18);delete o.amount;}
        if(!w.LiFiAdapter?.getExactOutput||o.op!=='swap'||!o.requestedOutput)o.missing='exact';
      }else{
        delete o.requestedOutput;
        if(o.amount&&o.token)o.amount=F.decimal(o.amount,F.units[o.token]);
      }
      if(o.op==='bridge'){
        if(o.to&&is(o.to,circle())&&o.destination!==5042)throw Error('ownership');
        o.operation=o.to&&!is(o.to,personal())&&!is(o.to,circle())||o.needsTarget&&!o.to?'crosschain':'bridge';
        if(!o.to&&o.wallet==='personal'&&!o.needsTarget&&o.destination){
          o.to=o.owner;o.defaultRecipient=true;
        }
      }
      if(o.needsTarget&&!o.to&&!o.missing&&o.wallet!=='choose')o.missing='target';
    }
    return finish(o);
  }
  function finish(o){
    o.missing=o.missing||(o.groups?'mixed':!o.token?'token':!o.amount&&!o.percent&&!o.requestedOutput?'amount':
      o.op==='swap'&&!o.output?'output':o.op==='bridge'&&!o.destination?'destination':
      o.wallet==='gateway'?'gateway':o.wallet==='choose'?'wallet':!o.owner?'identity':
      o.op==='bridge'&&o.wallet==='circle'&&!o.to?'target':null);
    R.change(o,o.missing?'Collecting information':'Draft',o.missing||'');
    return o;
  }
  const prompts={
    contact:['Informe o nome exato do destinatário nessa rede ou um endereço válido.','Enter the exact saved name on this network or an address.'],
    ownership:['Não foi possível validar esta carteira no destino. Confira o destinatário.','Could not verify this wallet on the destination. Check the recipient.'],
    iris:['Tarifas da Circle indisponíveis. Atualize ou selecione uma alternativa.','Circle fees unavailable. Refresh or select an alternative.'],
    cctp:['CCTP V2 indisponível para estes dados. Confira as alternativas.','No native CCTP V2 route for these terms. Review alternatives.'],
    selection:['A rota ou o critério escolhido está indisponível. Confira as alternativas atuais.','That route or comparison is unavailable. Check current alternatives.'],
    minimum:['A cotação não garante a saída solicitada.','The requested minimum output is not guaranteed.'],
    rate:['O provedor atingiu o limite de consultas. Aguarde antes de atualizar.','The provider is rate limited. Wait before refreshing.'],
    timeout:['A consulta excedeu o prazo. Atualize a revisão.','The request timed out. Refresh the review.'],
    token:['Qual ativo deseja usar?','Which input asset?'],output:['Para qual ativo deseja converter?','Which asset should you receive?'],
    destination:['Qual é a rede de destino?','Which destination network?'],amount:['Informe o valor exato a gastar.','Enter the exact amount to spend.'],
    wallet:['Escolha a carteira Circle ou a carteira conectada.','Choose your Circle or connected wallet.'],
    target:['Informe o endereço na rede de destino.','Enter the address on the destination network.'],
    session:['Entre novamente para verificar a carteira individual.','Sign in again to verify your individual wallet.'],
    gateway:['O saldo do Gateway usa a autorização própria do Capital Hub.','Gateway funds require the existing Capital Hub authorization.'],
    permission:['Revise a permissão, os destinatários e o saldo autorizado na AI Smart Wallet.','Review permission, recipients and remaining allowance in AI Smart Wallet.'],
    funds:['Saldo insuficiente após as reservas e o gás.','Insufficient balance after reserves and gas.'],
    receiver:['Não foi possível verificar o destino da taxa. Revise o lote na aba original.','The fee destination could not be verified. Review the batch in its original module.'],
    mixed:['Confira cada grupo de rede e ativo separadamente.','Review each network and asset separately.'],
    rows:['Confira cada nome, endereço, valor, ativo e rede.','Check each name, address, amount, asset and network.'],
    participants:['Informe os destinatários ou anexe a lista de pagamentos.','Enter recipients or attach the payment list.'],
    exact:['A rota usa entrada exata. Qual valor deseja gastar?','The route uses exact input. How much do you want to spend?'],
    asset:['Confira o ativo e a precisão na rede selecionada.','Verify the asset and decimals on the selected network.'],
    network:['Confira as redes de origem e destino.','Check the source and destination networks.'],
    identity:['Confira sua conta, carteira e rede selecionada.','Check your account, wallet and network.'],
    rpc:['Não consegui confirmar os dados da rede. Atualize a revisão.','Network data could not be verified. Refresh the review.']
  };
  const translate=(k,t)=>prompts[k]?t(...prompts[k]):t('Confira os detalhes da revisão. Nenhuma operação foi enviada.',reasons[k]||'Check the review details. Nothing was submitted.');
  function explain(o,s,t){
    if(o.state==='Cancelled')return t('Rascunho cancelado.','Draft cancelled.');
    if(o.submitted||R.terminal(o.state))return o.state==='Completed'?t('Recibo verificado.','Receipt verified.'):
      t('Consulte o andamento no cartão da operação.','Check progress on the operation card.');
    if(/duplic/.test(s))return o.duplicates?.length?t('Linhas repetidas ','Repeated rows ')+o.duplicates.join(', '):t('Não identifiquei duplicidades nas linhas válidas.','No duplicates found among validated rows.');
    if(o.op==='batch'&&o.fee!=null&&/\b(taxa[s]?|fees?)\b/.test(s))
      return t('Taxa da plataforma','Platform fee')+' · '+o.fee+' '+o.token+' · '+t('Total antes do gás','Total before gas')+' '+o.debit+' '+o.token;
    if(o.rows?.length&&/quanto ficara|each person/.test(s))
      return [...new Set(o.rows.map(r=>r.amount+' '+r.token))].join(' · ')+t(' por pagamento. Confira cada linha.',' per payment. Check each row.');
    if(o.review?.remaining&&/saldo depois|saldo restante|remaining balance/.test(s)&&o.review.phase==='transfer')
      return t('Saldo estimado','Estimated remaining')+' · '+o.review.remaining+' '+o.token;
    if(across(o)&&/safest|mais segur/.test(s))return t('Não tenho uma comparação de segurança verificada. Confira a finalidade e a entrega de cada rota.','No verified safety ranking. Review finality and delivery for each route.');
    if(across(o)&&/which route gives me more|maior retorno/.test(s)&&o.routes?.length){
      const top=R.ranked(o.routes.filter(x=>x.expires>Date.now()),'return',F.units[o.output||o.token])[0];
      if(top)return t('Maior estimativa de recebimento','Highest estimated return')+' · '+top.provider+' · '+top.estimate+' '+(o.output||o.token);
    }
    if(across(o)&&o.routes?.length&&/compare as taxas|compare (?:the )?fees/.test(s)){
      const rows=o.routes.filter(x=>x.expires>Date.now());
      if(!rows.length)return t('Atualize as rotas.','Refresh the routes.');
      return rows.map(x=>x.provider+' · '+(x.fees?.join(' · ')||t('Taxas não detalhadas','Fees not itemized'))).join('\n')+
        t('\nO gás depende da etapa e da rede.','\nGas depends on the step and network.');
    }
    if(across(o)&&o.review?.expires<=Date.now()&&!o.submitted)
      return t('Cotação expirada. Atualize antes de comparar.','Quote expired. Refresh before comparing.');
    if(o.review?.minimum&&/quanto chega|quanto vou receber|net output|how much will i receive/.test(s))
      return t('Mínimo estimado','Estimated minimum')+' · '+o.review.minimum+' '+(o.output||o.token);
    if(o.routes?.length&&/\b(rotas?|routes?|rapida|barata|cheapest|fastest|best|melhor|custa menos|lowest cost|cotacoes|economica)\b/.test(s)){
      if(o.review?.expires<=Date.now())return t('Cotação expirada. Atualize antes de comparar.','Quote expired. Refresh before comparing.');
      const fresh=o.routes.filter(x=>x.expires>Date.now());
      if(!fresh.length)return t('Atualize as rotas.','Refresh the routes.');
      if(/cheapest|barata|lowest cost|custa menos|economica/.test(s)){
        const priced=R.ranked(fresh,'cost',F.units[o.output||o.token]);
        return priced.length?t('Menor custo informado entre as rotas com dados completos','Lowest reported cost among priced routes')+
          ' · '+priced[0].provider+' · '+priced[0].cost+' USD ('+priced.length+'/'+fresh.length+')':
          t('Faltam dados de taxas ou gás para comparar custos.','Fee or gas data is missing for cost comparison.');
      }
      if(/fastest|rapida/.test(s)){
        const r=fresh.filter(x=>Number.isFinite(x.seconds)&&x.seconds>0).sort((a,b)=>a.seconds-b.seconds)[0];
        return r?t('Menor tempo informado','Shortest reported time')+' · '+r.provider+' · '+r.seconds+' s':t('Sem tempo verificado.','No verified timing.');
      }
      const r=fresh[0];
      return t('Maior mínimo informado','Highest reported minimum')+' · '+r.provider+' · '+r.minimum+' '+(o.output||o.token)+
        t('. A comparação de custo total exige todas as taxas e gás.','. Comparing total cost requires complete gas and fee data.');
    }
    if(/gas|taxas?|fees?/.test(s)&&o.review)return t('Gás estimado da etapa atual','Estimated gas for this step')+
      ' · '+(o.review.gas?o.review.gas+' '+o.review.native:t('indisponível','unavailable'));
    if(o.reason)return translate(o.reason,t);
    return o.simulation?t('Simulação. Nenhuma permissão consumida.','Simulation. No permission consumed.'):
      t('Confira os dados antes de confirmar.','Review the details before confirming.');
  }
  function message(o,ctx,s){
    ctx.chat.flowReply=o.id;
    return ctx.intro(explain(o,s,ctx.t));
  }
  async function quote(o,ctx){
    if(o.missing)return;
    const candidate=JSON.parse(JSON.stringify(o));
    // Only the live draft gets a signing ticket. A timed-out promise stays detached.
    let active=true;
    const controller=typeof AbortController==='function'?new AbortController():null;
    try{
      await ctx.bounded(R.prepare(candidate,()=>active&&ctx.current(),ctx.mark,null,controller?.signal));
      requireValue(ctx.current(),'identity');
    }catch(e){
      active=false;controller?.abort();R.revoke(candidate);
      const key=Object.hasOwn(reasons,e.message)?e.message:'rpc';
      R.change(candidate,candidate.review?'Quote ready':'Draft',key);
    }
    return candidate;
  }
  // The model can select a read, but never supply the missing terms of an order.
  // A lookup issues no execution ticket and never modifies an active draft.
  async function modelQuote(text,args,current,mark){
    const s=fold(text),scope=F.scope(),networks=C().networkList(s);
    if(!current()||info.test(s)||C().quotedDiscussion(text)||!/\b(routes?|rotas?|quot[es]+|cotacao|cote|price|preco)\b/.test(s)||
       /0x|%/.test(s)||networks.length>2||!args||Object.keys(args).some(k=>
       !['fromToken','toToken','amount','fromChain','toChain'].includes(k)||typeof args[k]!=='string'))return null;
    const {names,amounts}=F.parts(text);
    if(names.length!==2||amounts.length!==1||names[0]!==F.token(args.fromToken)||names[1]!==F.token(args.toToken))return null;
    const source=networks[0]||F.chain(),destination=networks[1]||source;
    const matches=(label,id)=>label==null||String(id)===label||C().networkList(fold(label)).length===1&&C().networkList(fold(label))[0]===id;
    if(!matches(args.fromChain,source)||!matches(args.toChain,destination)||source!==F.chain())return null;
    const amount=F.decimal(amounts[0],F.units[names[0]]);
    if(amount!==F.decimal(args.amount,F.units[names[0]]))return null;
    const selected=wallet(s)||(circle()&&personal()?null:circle()?'circle':personal()?'personal':null);
    if(!['circle','personal'].includes(selected))return null;
    const op=source===destination?'swap':'bridge';
    if(op==='bridge'&&names[0]!==names[1])return null;
    const read={op,source,destination,token:names[0],output:names[1],amount,wallet:selected};
    R.metadata(read);
    mark('routes','tool called');
    const result=await C().quote(read);
    if(!current()||scope!==F.scope()||!result||result.expiresAt<=Date.now())return null;
    mark('routes','provider response');
    return result;
  }

  async function respond(text,s,ctx){
    const {chat,scope,intro,t,current}=ctx,prev=chat.operations?.find(x=>x.id===chat.operationId&&x.scope===scope);
    delete chat.flowReply;
    const kind=classify(text,prev);
    if(kind==='discussion'){
      if(info.test(s)&&(tools.test(s)||cross.test(s)||multiple.test(s)||/\b(eoa|smart wallet)\b/.test(s)&&/\b(difference|diferenca)\b/.test(s))){
        ctx.discuss?.();return null;
      }
      return;
    }
    if(kind==='topic'||!kind){
      if(prev&&!prev.submitted&&(kind==='topic'||send.test(s))){
        R.revoke(prev);prev.paused=true;delete chat.operationId;
      }
      return;
    }
    if(ctx.prior?.op==='payment'&&/^troque para\b/.test(s)&&!prev)return;
    if(kind==='batch'&&!prev&&!text.match(addresses)&&/\b(divid[air]|split|divide)\b/.test(s)&&
       /\b(people|persons|pessoas|recipients|destinatarios)\b/.test(s))return; // compound budget planner
    if(kind==='cancel'){
      if(prev.submitted||R.terminal(prev.state))return intro(t('Confira o andamento da solicitação anterior.','Check the previous operation status.'));
      R.revoke(prev);R.change(prev,'Cancelled','cancelled');delete chat.operationId;
      return message(prev,ctx,s);
    }
    if(kind==='wallets'){
      if(!prev.token||prev.groups)return intro(t('Escolha um ativo para comparar.','Choose an asset to compare.'));
      const rows=await ctx.bounded(R.compareWallets(prev,current,/simul/.test(s)));
      if(!current())return;
      ctx.mark?.('balance','wallet comparison');
      return intro(...rows.map(r=>(r.wallet==='circle'?'Circle':t('Carteira conectada','Connected wallet'))+
        ' · '+(r.available==null?'':r.available+' '+prev.token+' · '+(r.gas!=null?t('Saldo de gás','Gas balance')+' '+r.gas+' '+R.net(prev.source).nativeCurrency.symbol+' · ':''))+
        t(({'Not connected':'Não conectada','Insufficient funds':'Saldo insuficiente','No gas':'Sem gás','Unavailable':'Indisponível',
          'Select Arc for Circle':'Escolha Arc para Circle','Check quote and gas':'Confira cotação e gás','Covers input · check gas and permission':'Cobre o valor inicial · confira gás e permissão'})[r.status],r.status)+(r.estimate?' · '+t('Simulação','Simulation')+' '+r.estimate:'')));
    }
    if(kind==='track'||kind==='inspect'){
      if(kind==='track'&&prev.submitted&&ctx.track)await ctx.track(prev);
      ctx.mark?.(prev.op,'review details');return message(prev,ctx,s);
    }
    let o;
    try{
      o=draft(text,kind,prev,scope,chat.lang,book());
      if(o.operation)o.op=o.operation;
      if(prev&&!prev.submitted)R.revoke(prev);
    }catch(e){
      if(prev&&!prev.submitted)R.revoke(prev);
      return intro(translate(Object.hasOwn(reasons,e.message)?e.message:'amount',t));
    }
    const result=await quote(o,ctx);
    if(!current())return intro(translate('identity',t));
    if(result)o=result;
    if(prev&&!prev.submitted)R.revoke(prev);
    chat.operations||=[];
    const idx=chat.operations.findIndex(x=>x.id===o.id);
    if(idx<0)chat.operations.push(o);else chat.operations[idx]=o;
    chat.operationId=o.id;
    if(chat.draft&&!chat.draft.submitted)chat.paused=true;
    delete chat.plan;
    ctx.mark?.(o.op,o.simulation?'simulation':o.state.toLowerCase());
    return message(o,ctx,s);
  }

  function source(o){
    return [o.simulation?'Simulation':o.review?.stepHash?'Prepared operation':'Local draft',o.review?.provider?'Provider response · '+o.review.provider:null,
      ...(o.providers?['Circle CCTP V2 · '+o.providers.circle,'LI.FI · '+o.providers.lifi]:[]),
      o.bridgeStatus?'Delivery · '+o.bridgeStatus:null,
      o.review?.permission?'Permission checked · not a signature':null,
      o.submitted?.hash?'Submitted transaction · '+o.submitted.hash:null,
      o.state==='Completed'?'Confirmed execution · '+(o.destinationHash||o.submitted?.hash):o.state].filter(Boolean);
  }
  function followup(o){
    if(!o.plan||o.state!=='Completed'||!o.sourceConfirmed||!o.received||!o.submitted?.hash||
       (o.destination&&!o.destinationHash)||o.scope!==F.scope())return null;
    const target=o.output||o.token;
    const amount=F.decimal(o.received,F.units[target]);
    const m=o.plan.next.match(/^(send|envie|transfer|transfira|divida|split|divide|distribua) (?:o resultado |the result )?(para|between|among|entre|to) (.+)$/i);
    // Free text never becomes a second transaction. The user can edit the
    // recipient and must submit and review this new request independently.
    if(!m)return o.plan.next;
    const network=C().chainName(o.destination||o.source);
    return m[1]+' '+amount+' '+target+' '+m[2]+' '+m[3]+(o.op==='bridge'?' on '+network:'');
  }
  function exportRows(o){
    const a=document.createElement('a');
    const blob=new Blob([JSON.stringify({operationId:o.id,network:o.source,state:o.state,rows:o.rows,
      fee:o.fee,total:o.debit,transaction:o.submitted?.hash},null,2)],{type:'application/json'});
    a.href=URL.createObjectURL(blob);a.download='batch-'+o.id+'.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  function node(parent,tag,text,cls){
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    parent.append(el);return el;
  }
  const renders=new WeakMap();
  function render(el,o,ui){
    const open=el.querySelector('details')?.open;
    const title=titles[o.op],r=o.review,done=o.state==='Completed',final=R.terminal(o.state);
    const canEdit=!o.submitted&&!final&&ui.current(o),canConfirm=canEdit&&R.valid(o);
    const asset=' '+(o.token||''), to=o.to||o.owner;
    const live=el;
    const stateKey=JSON.stringify([o,canEdit,canConfirm,ui.current(o),o.routes?.map(x=>x.expires>Date.now())],
      (_,v)=>typeof v==='bigint'?String(v):v);
    const last=renders.get(live);
    if(last?.operation===o&&last.stateKey===stateKey)return;
    const restore=w.AgentChatView.hold(live.closest('#aut-messages'));
    live.className='aut-route';live.setAttribute('aria-label',title+' review');
    el=document.createElement('section');
    const field=(parent,label,value)=>{
      if(value==null||value==='')return;
      const tr=node(parent,'div',null,'aut-route-row');
      node(tr,'span',label);node(tr,'strong',value);
    };
    const head=node(el,'div',null,'aut-route-row');
    node(head,'b',title.toUpperCase()+(done?' RECEIPT':' REVIEW'));
    const state=node(head,'strong',!final&&!o.submitted&&o.state==='Ready for review'&&!canConfirm?'Refresh required':o.state);
    state.setAttribute('role','status');
    if(o.requestedOutput)field(el,'Requested minimum',o.requestedOutput+' '+(o.output||''));
    if(across(o)&&o.providers&&!o.submitted&&!final)field(el,'Route availability','CCTP V2 · '+o.providers.circle+' / LI.FI · '+o.providers.lifi);
    if(o.quoteLimited&&!o.submitted&&!final)node(el,'small',r?'Single quote rate limited · Advanced route':'Single quote rate limited');
    if(o.simulation)node(el,'small','Simulation only · No payment or permission used');
    field(el,'From',o.amount?o.amount+asset:(o.percent?o.percent+'%':'Amount required'));
    field(el,'Network',C().chainName(o.source)+(o.destination?' → '+C().chainName(o.destination):''));
    field(el,'Wallet',({circle:'Circle AI Smart Wallet',personal:'Connected wallet',gateway:'Gateway',choose:'Choose a source'})[o.wallet]);
    if(o.op==='batch'){
      field(el,'Recipients',o.rows.length);
      if(o.excluded?.length)field(el,'Excluded from payment',o.excluded.length);
      for(const g of o.groups||[])field(el,g.key,g.total);
      field(el,'Platform fee',o.fee!=null?o.fee+asset:null);
      if(o.feeAddress&&!done){
        field(el,'Configured fee recipient',o.feeAddress);
        node(el,'small','ERC-20 transfer · Address ownership not independently verified');
      }
      field(el,'Total required',o.debit?o.debit+asset+' + gas':null);
      if(o.remainder&&o.remainder!=='0')field(el,'Remainder',o.remainder+asset);
      if(o.duplicates?.length)field(el,'Repeated rows',o.duplicates.join(', ')+' · Each row pays separately');
      if(o.groups)node(el,'small','Assets and networks settle separately. Review each group before sending.');
    }else{
      field(el,done?'Received':'Estimated output',o.received||r?.estimate?(o.received||r.estimate)+' '+(o.output||o.token):o.output);
      field(el,'Minimum received',r?.minimum?r.minimum+' '+(o.output||o.token):null);
      if(across(o)){
        field(el,'Recipient',o.to?(o.contact?o.contact+' · ':'')+o.to:'Choose a destination wallet');
        if(r){
          field(el,'Platform fee',r.cctp?'No separate charge':'Included in provider terms');
          field(el,'Protocol fee',r.cctp?F.format(BigInt(r.cctp.protocol),6)+' USDC':r.fees?.join(' · ')||'Not itemized');
          field(el,'Total required',r.required+asset+' + source gas');
          if(r.cctp){
            const c=r.cctp;
            if(c.delivery==='forward')field(el,'Circle forwarding',F.format(BigInt(c.forward),6)+' USDC · included');
            field(el,'Delivery',c.delivery==='forward'?'Circle forwarding · claim if forwarding fails':
              'Manual claim · connected wallet needs '+R.net(o.destination).nativeCurrency.symbol+' gas on '+C().chainName(o.destination));
            field(el,'Source finality',c.finality+' · '+(c.threshold===1000?'Fast requested · Standard possible':'Standard'));
            field(el,'Estimated arrival','Depends on attestation and destination execution');
            if(c.capacity)field(el,'Fast capacity at review',c.capacity+' USDC');
            if(o.feeExecuted!=null)field(el,'Actual Circle fee',o.feeExecuted+' USDC');
            if(o.finalityExecuted)field(el,'Attested finality',o.finalityExecuted===2000?'Standard':'Fast');
          }
        }
      }
      if(r)field(el,'Route',r.provider);
      if(r?.seconds)field(el,'Estimated arrival',r.seconds+' s');
    }
    if(o.updatedBalance!==undefined)field(el,'Available after refresh',o.updatedBalance==null?'Unavailable':o.updatedBalance+asset);
    if(o.balance!=null)field(el,'Available at review',o.balance+asset);
    if(r?.gas)field(el,o.actualGas?'Source gas paid':r.phase==='approval'?'Estimated approval gas':'Estimated source gas',(o.actualGas||r.gas)+' '+r.native);
    if(o.submitted&&across(o)){
      const progress=node(el,'progress');progress.max=4;progress.value=done?4:o.sourceConfirmed?2:o.submitted.hash?1:0;
      progress.setAttribute('aria-label','Bridge progress');
      node(el,'small',done?'Destination confirmed':o.sourceConfirmed?'Source confirmed · Waiting for destination':'Awaiting source confirmation');
    }
    if(across(o)&&o.submitted&&!done&&o.bridgeStatus)field(el,'Provider status',o.bridgeStatus);
    if(o.reason&&reasons[o.reason])node(el,'div',reasons[o.reason],'aut-route-note');
    if(o.plan){
      node(el,'div','Step 2 of 2 · '+o.plan.next,'aut-route-note');
      node(el,'small',done?'Use the confirmed output for a separate review. Check fees, gas and spending permission.':
        'Step 1 can settle independently. Output may change. New fees, gas and permission checks apply after settlement.');
    }
    if(r?.phase==='approval'&&!final&&!o.approved)node(el,'small','Approval only · '+r.required+asset+'. A new simulation and confirmation are required before sending.');
    let details=node(el,'details');
    const caption=o.rows?'View recipients & details':o.routes?.length?'Compare routes & details':'View details';
    node(details,'summary',caption);details.open=!!open;
    field(details,'Operation ID',o.id);
    field(details,'Revision',o.rev);
    field(details,'Source address',o.owner);
    field(details,'Recipient',!o.rows&&o.missing!=='target'?to:null);
    if(r?.cctp){
      field(details,'CCTP domains',r.cctp.src.domain+' → '+r.cctp.dst.domain);
      field(details,'Maximum Circle fee',F.format(BigInt(r.cctp.maxFee),6)+' USDC');
      field(details,'Steps',(r.phase==='approval'?'Approve USDC → ':'')+'Burn → Attestation → '+(r.cctp.delivery==='manual'?'Claim':'Forward')+' → Verify receipt');
      field(details,'Message nonce',o.nonce);
    }
    if(o.rows){
      const list=node(details,'ol',null,'aut-route-list');
      o.rows.forEach(row=>node(list,'li',(row.name?row.name+' · ':'')+row.addr+' · '+row.amount+' '+row.token+' · '+
        C().chainName(row.chainId)+' · '+(done?'Confirmed':o.state==='Failed'?'Failed':o.submitted?.phase==='transfer'?o.state:'Not started')));
    }
    if(o.routes?.length){
      node(details,'small',o.submitted||final?'Estimates at review':across(o)?'Compare amounts in the same asset. Source gas is estimated for the selected step. Manual delivery needs separate destination gas.':'Recommended by highest minimum among compatible routes. Cost includes reported fees and gas.');
      o.routes.forEach((route,i)=>field(details,(i+1)+'. '+route.provider,route.estimate+' · min '+route.minimum+' '+(o.output||o.token)+
        (route.seconds?' · '+route.seconds+' s':'')+(route.cost!=null?' · $'+route.cost:' · Cost incomplete')+
        (route.finality?' · Finality '+route.finality+' · '+route.fees.join(' · '):'')+(route.key?'':' · Original module')));
    }
    if(r){
      if(o.op!=='batch'&&r.estimate&&o.amount){
        const num=F.atomic(r.estimate,F.units[o.output||o.token])*10n**BigInt(F.units[o.token]+12);
        const den=F.atomic(o.amount,F.units[o.token])*10n**BigInt(F.units[o.output||o.token]);
        if(den>0n)field(details,'Estimated rate',num/den?F.format(num/den,12)+' '+(o.output||o.token)+' / '+o.token:'< 0.000000000001');
        field(details,'Fee treatment','Provider costs shown below · Included costs are counted once');
      }
      if(o.feeAddress)field(details,'Fee recipient',o.feeAddress);
      field(details,'Quote ID',r.quoteId);field(details,'Target contract',r.contract);
      field(details,'Spender',r.spender);field(details,'Calldata hash',r.calldataHash);
      if(r.allowance!=null)field(details,'Token allowance',r.allowance+asset);
      if(r.remaining!=null)field(details,'Estimated remaining',r.remaining+asset);
      if(o.op!=='batch'){
        field(details,'Price impact',r.impact==null?'Not reported':F.format(BigInt(r.impact),2)+'%');
        field(details,'Slippage',F.format(BigInt(o.slippage),2)+'%');
        field(details,'Provider costs',r.fees?.join(' · ')||'Not itemized');
        if(across(o)&&!r.cctp)field(details,'Destination gas','Check route and claim requirements');
      }
      if(r.permission){
        field(details,'Permission',o.op+' · '+r.permission.authId);
        field(details,'Used',r.permission.used+asset);
        if(r.permission.remaining!=null)field(details,'Remaining allowance',r.permission.remaining+asset);
        field(details,'Permission expires',new Date(r.permission.expiresAt).toLocaleString());
      }
    }
    for(const e of o.events)field(details,e.state,new Date(e.at).toLocaleString());
    const explorer=(chain,hash,label)=>{
      const base=R.net(chain)?.explorer;
      if(!/^https:\/\//.test(base)||!/^0x[a-f0-9]{64}$/i.test(hash))return;
      const a=node(el,'a',label+' ↗ '+hash);
      a.href=base.replace(/\/$/,'')+'/tx/'+hash;a.target='_blank';a.rel='noopener noreferrer';
    };
    explorer(o.source,o.approved,'Approval');
    explorer(o.source,o.submitted?.hash,'Source');
    explorer(o.destination,o.destinationHash||o.claimHash,'Destination');
    if(r&&!o.submitted&&!final&&o.state!=='Expired'){
      const ttl=node(el,'small');ttl.renew=true;
      const tick=()=>{
        if(!ttl.isConnected)return;
        const seconds=Math.max(0,Math.ceil((r.expires-Date.now())/1000));
        ttl.textContent=seconds?'Review expires in '+seconds+' s':'Review expired · Refresh required';
        if(seconds)setTimeout(tick,1000);
        else if(o.state==='Ready for review'){R.revoke(o);R.change(o,'Expired','expired');render(el,o,ui);}
      };
      queueMicrotask(tick);
    }
    // Any change in actionable terms invalidates the previous closures and
    // confirmation. Passive rows, the route card and details keep their DOM.
    const actions=node(el,'div',null,'aut-route-actions');actions.renew=true;
    const button=(name,run,main=false)=>{
      const btn=node(actions,'button',name,'das-btn '+(main?'confirm':'review'));
      btn.type='button';
      btn.onclick=async event=>{
        if(!event.isTrusted||!el.isConnected||btn.disabled)return;
        btn.disabled=true;
        try{await run();}catch{node(el,'div','Verify the account and original operation before continuing.');}
        finally{if(btn.isConnected)btn.disabled=false;}
      };
      return btn;
    };
    const request=msg=>ui.command(o,msg);
    if(canEdit){
      const options=o.routes?.filter(x=>x.key&&x.expires>Date.now())||[];
      if(options.length&&(options.length>1||across(o))&&!o.exact){
        if(across(o))button('Review routes',()=>{details.open=true;details.scrollIntoView({block:'nearest'});});
        const selection=node(details,'div',null,'aut-route-actions');selection.renew=true;
        const choose=(label,command)=>{
          const action=button(label,()=>request(command));
          selection.appendChild(action);
        };
        choose('Recommended','Choose recommended');
        choose('Best Return','Choose best return');
        if(options.some(x=>x.cost!=null))choose('Lowest Cost','Choose lowest cost');
        if(options.some(x=>x.seconds>0))choose('Fastest Route','Choose fastest');
        o.routes.forEach((item,i)=>{
          if(options.includes(item))choose('Route '+(i+1)+' · '+item.provider,'Choose route '+(i+1));
        });
      }
      if(across(o)&&o.destination&&o.wallet!=='choose'){
        if(!o.to||o.missing==='contact'){
          const option=(name,address,command)=>{
            if(!address)return;
            const target=button(name,()=>request(command));target.disabled=true;
            R.ownDestination(address,o.destination).then(ok=>{
              if(ok&&ui.current(o))target.disabled=false;
              else target.remove();
            }).catch(()=>target.remove());
          };
          if(o.destination===5042)option('My Circle Wallet',circle(),'Receive in my Circle wallet');
          option('My Connected Wallet',personal(),'Receive in my connected wallet');
          button('Another Wallet',()=>ui.compose(o,'Use this address '));
          button('Saved Recipient',()=>ui.compose(o,'Use my saved recipient '));
          button('Back',()=>request('Back to wallets'));
        }else{
          button('Edit recipient',()=>request('Change recipient'));
          button('Change network',()=>ui.compose(o,'Change destination to '));
          button('Change wallet',()=>request('Change source wallet'));
        }
      }
      if(o.wallet==='choose'){
        if(!across(o)||o.source===5042)button('Circle wallet',()=>request('Use my Circle wallet'));
        button('Connected wallet',()=>request('Use my connected wallet'));
      }
      if(canConfirm){
        const phase=r.phase==='approval'?'approval':o.op;
        const consent=node(el,'div');consent.renew=true;
        button(phase==='approval'?'Review allowance':'Review '+(o.rows?'batch':title),()=>{
          if(!ui.current(o)||!R.valid(o))return;
          details.open=true;consent.replaceChildren();
          node(consent,'div',phase==='approval'?'Authorize only the displayed token allowance.':'Check the recipient, network, amount and costs before confirming.','aut-route-note');
          const confirm=node(consent,'button',phase==='approval'?'Confirm approval':o.rows?'Confirm payments':'Confirm '+title,'das-btn confirm');
          confirm.type='button';
          confirm.onclick=async e=>{
            if(!e.isTrusted||!confirm.isConnected||confirm.disabled||!ui.current(o)||!R.valid(o))return;
            confirm.disabled=true;
            try{await R.commit(o,()=>ui.current(o),()=>ui.save(o));if(o.submitted)ui.track(o);}
            catch{node(consent,'div','Check operation status before retrying.');}
          };
        },true);
      }
      if(o.groups)for(const g of o.groups)button('Review '+g.key,()=>request('Select rows '+o.rows.flatMap((row,i)=>row.chainId+'/'+row.token===g.key?[i+1]:[]).join(', ')));
      button(o.rows?'Edit payments':across(o)?'Edit amount':'Edit',()=>ui.input(o,false));
      if(o.rows)button('Add recipient',()=>ui.input(o,true));
      if(!o.missing)button(o.rows?'Recalculate':'Refresh quote',()=>request('Refresh quote'));
      if(o.simulation)button('Prepare for review',()=>request('Prepare for review'));
      button('Cancel',()=>request('Cancel'));
    }
    if(o.plan&&canEdit)button('Edit step 2',()=>ui.compose(o,'Change step 2 to '+o.plan.next));
    if(done&&o.plan&&o.received&&!o.nextOpened&&o.scope===F.scope()){
      button('Compose next step',()=>{
        const text=followup(o);
        if(text&&ui.compose(o,text)){o.nextOpened=true;return ui.save(o);}
      });
    }
    if(o.submitted&&!final){
      button('Check status',()=>ui.track(o));
      if(o.claimable&&o.review?.cctp&&ui.current(o)){
        button('Review claim',async()=>{
          const preview=await R.reviewClaim(o,()=>ui.current(o));
          if(!ui.current(o)||!el.isConnected)return;
          field(el,'Claim gas payer',preview.from);
          field(el,'Estimated claim gas',preview.cost);
          node(el,'small','Switch to '+C().chainName(o.destination)+' and claim to the reviewed address. Return to '+
            C().chainName(o.source)+' to refresh this receipt.');
          button('Confirm claim',()=>R.claim(o,()=>ui.current(o),()=>ui.save(o)),true);
        });
      }
    }
    if(o.rows)button('Export',()=>exportRows(o));
    if(across(o)&&o.wallet==='circle'&&canEdit&&r&&o.to&&o.amount){
      button('Review permissions',()=>w.AgentPayment.open('chat','',{kind:'route',route:o,anchor:el,
        current:()=>ui.current(o),resume:()=>request('Refresh quote')}));
    }else if(o.reason==='permission'||o.reason==='policy')button('Permissions',()=>w.AgentPayment.open('chat','',{kind:o.op,anchor:el,current:()=>ui.current(o)}));
    button('Open '+(o.wallet==='gateway'?'Capital Hub':o.op==='batch'?'Batch Payments':title),()=>w.showPage(o.wallet==='gateway'?'capital-hub':modules[o.op]));
    w.AgentChatView.patch(live,el);
    el=live;
    details=el.querySelector('details');
    renders.set(live,{operation:o,stateKey});
    restore();
  }
  w.AgentOrchestration=Object.freeze({classify,draft,respond,modelQuote,followup,group,distribute,allocateRows,duplicates,summarize,render,source,finish});
})(window);
