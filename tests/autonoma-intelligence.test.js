import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {onRequestPost} from '../functions/api/autonoma2/chat.js';
import {getProvider} from '../functions/api/_ai/providerRegistry.js';
import {TRUSTED_TOOLS} from '../functions/api/_ai/trustedTools.js';

const addr=n=>'0x'+String(n).repeat(40);
const tx=n=>'0x'+String(n).repeat(64);
const zone='America/Sao_Paulo';
const token={symbol:'USDC',decimals:6};
const bill={id:'A1',amount:'12.34',currency:'USDC',status:'pending'};
const clock=Date.parse('2026-12-15T13:00:00Z');
function row(id,extra={}) {
  return {id:String(id),walletId:'circle-a',blockchain:'ARC',createDate:new Date(clock-id*60000).toISOString(),
    state:'COMPLETE',transactionType:'OUTBOUND',token,amounts:['0.0'+id],txHash:tx(id),...extra};
}
let w,C,F,A,ctx,chat,provider,rows;
const say=text=>C.respond(text,ctx);
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(clock);
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('No live requests');}));
  rows=[1,2,3,4,5,6].map(i=>row(i));
  rows.push(row(7,{transactionType:'INBOUND',amounts:['1.02']}));
  provider={send:vi.fn(async()=> '0x13b2'),getTransactionReceipt:vi.fn(async hash=>({
    hash,from:addr(4),blockNumber:71,status:1,gasUsed:50000n,gasPrice:2000000000n
  }))};
  w={addEventListener:vi.fn(),location:{origin:'https://fixture.invalid'},__App:{walletAddress:addr(5)},
    navigator:{language:'pt-BR'},SettingsStore:{getTimezone:()=>zone},
    AuthManager:{getProfile:()=>({id:'user-A'}),isAuthenticated:()=>true},
    AgentWalletManager:{getAgentProvider:()=>provider},RecipientRegistry:{refresh:vi.fn(),list:()=>[{name:'Maria',addr:addr(2)}]},
    AgentAuthorization:{getActive:()=>[{agentWallet:addr(4),allowedOperations:['payment'],allowedTokens:['USDC'],allowedNetworks:['Arc Mainnet'],
      expiresAt:clock+1000000,maxSpending:'10',usedSpending:'1.02',dailyLimit:'5',dailyUsed:'0.02',maxPerTx:'2',dailyReset:clock,
      holds:{h:{amount:'0.01'}},maxUses:4,useCount:1}]},
    AIWallet:{submitIntent:vi.fn(),getIntents:()=>[],readOperational:vi.fn(async()=>({available:50000n,reserve:0n,allocated:0n})),
      reviewPayment:vi.fn(async()=>({funds:{available:49870n,gasCovered:true},estimate:{estimated:100000000000000n}}))},
    CapitalHub:{wallet:()=>w.__App.walletAddress,ops:()=>[],walletBalanceOnChain:async asset=>({asset,chainId:5042,decimals:6,atomic:750000n}),
      gateway:()=>({state:'ok',ts:clock,assets:{USDC:{rows:[{domain:1}]}}}),total:()=>13370000n},
    CircleAgent:{peekAddress:()=>addr(4),getStatus:async()=>({isPerUser:true,ready:true,walletAddress:addr(4),chainId:5042}),
      getBalance:async()=>({ok:true,isPerUser:true,chainId:5042,walletAddress:addr(4),balances:[{token,amount:'0.05'}]}),
      getTransactions:vi.fn(async()=>({ok:true,isPerUser:true,chainId:5042,walletId:'circle-a',walletAddress:addr(4),transactions:rows})),
      formatBalance:()=>({USDC:'0.05'}),create:vi.fn()},
    SwapAggregator:{getBestQuote:vi.fn(async()=>({ok:true,quotes:[{ok:true,label:'fixture',expectedOutRaw:9010000n,minOutRaw:9000000n,expiresAt:clock+30000}]}))},
    LiFiAdapter:{getRoutes:vi.fn(async()=>({ok:true,routes:[{ok:true,label:'route',toAmountRaw:1900000n,toAmountMinRaw:1800000n}]}))}
  };
  for(const file of ['agentFinance','agentPayment','autonomaAi','autonomaConversation'])
    new Function('window',readFileSync('shared/'+file+'.js','utf8'))(w);
  C=w.AutonomaConversation;F=w.AgentFinance;A=w.AutonomaAi;
  chat={id:'chat-A'};ctx={chat,current:()=>true,records:()=>[bill],
    schedules:()=>[{scope:F.scope(),nextRun:new Date(clock+86400000).toISOString(),amount:'4',token:'EURC',status:'Active'}]};
});
afterEach(()=>{
  expect(w.AIWallet.submitIntent).not.toHaveBeenCalled();
  expect(w.CircleAgent.create).not.toHaveBeenCalled();
  vi.useRealTimers();vi.unstubAllGlobals();
});

// Each row exercises the production conversation controller. No response from
// these fixtures is evidence of a live provider call.
const questions=[
  ['Antes disso, quanto tenho disponível?',/após reservas/],
  ['Quanto posso enviar descontando as taxas?',/após reservas/],
  ['Quanto posso enviar?',/após reservas/],
  ['Qual é meu saldo operacional?',/0.05 USDC/],
  ['Quanto tenho na carteira Circle?',/0.05 USDC/],
  ['Meu saldo pessoal em USDC',/0.75 USDC/],
  ['Quanto tenho disponível no Capital Hub?',/13.37 USDC/],
  ['Quanto representa 20% do meu saldo?',/0.01 USDC/],
  ['Quanto é metade do saldo?',/0.025 USDC/],
  ['Quanto é 0,002% do saldo USDC?',/0.000001 USDC/],
  ['Quanto sobrará se eu enviar 0.02 USDC?',/0.02987 USDC/],
  ['Qual será meu saldo restante?',/0.03987 USDC/],
  ['Quanto gastarei de gás?',/0.0001 USDC/],
  ['Qual foi minha última transação?',/0.01 USDC/],
  ['Quanto recebi hoje?',/1.02 USDC/],
  ['Quanto enviei nesta semana?',/0.21 USDC/],
  ['Quais pagamentos estão pendentes?',/Pendências locais/],
  ['Quais pagamentos estão agendados?',/4 EURC/],
  ['Quanto gastei com taxas?',/0.0006 USDC/],
  ['Qual é meu saldo por rede?',/13.37 USDC/],
  ['Qual é meu saldo por carteira?',/0.75 USDC/],
  ['Quais ativos possuo?',/0.05 USDC/],
  ['Quais são meus limites atuais?',/8.97 restante/],
  ['Quanto ainda posso gastar com minha autorização?',/4.97 diário/],
  ['Quais operações você consegue executar com minhas permissões atuais?',/payment/],
  ['Verifique se minha última transferência foi confirmada.',/Bloco 71/],
  ['Mostre minhas últimas cinco transações.',/0.05 USDC/],
  ['Agora mostre minhas últimas transferências.',/0.06 USDC/],
  ['Consulte minhas cobranças pendentes.',/A1/],
  ['Qual a minha carteira pessoal?',/0x5555/],
  ['Qual é minha carteira Circle?',/0x4444/],
  ['Qual o meu sadlo?',/0.05 USDC/],
  ['Quanto tenho de slado USDC?',/0.05 USDC/],
  ['Por que meu pagamento foi rejeitado?',/motivo confirmado/],
  ['Quais as redes suportadas?',/Rede atual/],
  ['Qual é a melhor cotação disponível?',/comparar as rotas/],
  ['Compare as rotas disponíveis para enviar USDC para Base.',/Base/],
  ['Explique como funciona o Bridge.',/Compare rotas/],
  ['Como funciona o Swap?',/mínimo a receber/],
  ['O que é a AI Smart Wallet?',/Circle individual/],
  ['Como funciona o Capital Hub?',/saldos por rede/],
  ['Como funciona o Multisend?',/destinatários/],
  ['Explique Billing.',/Fatura|fatura/],
  ['Como funciona a fila?',/recorrências/],
  ['Como funciona a liquidez?',/posições/],
  ['Explique RWA.',/negociar/],
  ['Explique os modelos.',/contatos/],
  ['Como funciona Tax?',/relatórios/],
  ['O que é x402?',/HTTP/],
  ['Explique Send Assets.',/destinatário/],
  ['Show my Circle balance',/0.05 USDC/],
  ['How much is available?',/Available after reserves/],
  ['What is my personal USDC balance?',/0.75 USDC/],
  ['Show my Capital Hub balance',/13.37 USDC/],
  ['Can I see my balances by wallet?',/0.75 USDC/],
  ['Show my balances by network',/Circle Gateway/],
  ['Which assets do I own?',/0.05 USDC/],
  ['What is 25% of my available balance?',/0.0125 USDC/],
  ['Calculate half of my USDC balance',/0.025 USDC/],
  ['What is 100% of my balance?',/100% · 0.05 USDC/],
  ['How much will be left if I send 0.02 USDC?',/0.02987 USDC/],
  ['What is my remaining balance?',/0.03987 USDC/],
  ['How much gas will I pay?',/0.0001 USDC/],
  ['How much can I send?',/Available after reserves/],
  ['What have I received today?',/1.02 USDC/],
  ['How much have I sent this week?',/0.21 USDC/],
  ['Which payments are pending?',/Local pending/],
  ['Show scheduled payments',/4 EURC/],
  ['How much have I spent on fees?',/0.0006 USDC/],
  ['What was my last transaction?',/0.01 USDC/],
  ['Check my last transfer status',/Block 71/],
  ['Was my last payment confirmed?',/Receipt confirmed/],
  ['Show my last five transfers',/0.05 USDC/],
  ['Show recent transactions',/0.06 USDC/],
  ['Which permissions are active?',/8.97 total/],
  ['What is my daily limit?',/4.97 daily/],
  ['How much allowance is left?',/2 transactions/],
  ['What operations are allowed by my permissions?',/payment/],
  ['Show me my EVM address',/0x5555/],
  ['What is my Circle wallet address?',/0x4444/],
  ['Why was my payment rejected?',/verified reason/],
  ['What are the supported networks?',/Current network/],
  ['Check my balnace',/0.05 USDC/],
  ['What is the best quote?',/compare current routes/],
  ['Compare routes to Base',/Base/],
  ['Show my pending invoices',/A1/],
  ['Which payment links do I have?',/12.34/],
  ['Show pending charges',/A1/],
  ['Explain Bridge',/Compare routes/],
  ['How does Swap work?',/minimum output/],
  ['What is the Circle wallet?',/individual Circle wallet/],
  ['How does Capital Hub work?',/balances by network/],
  ['Explain Batch Payments',/recipients/],
  ['What is Billing?',/track its payment/],
  ['Explain Queue',/queued operations/],
  ['Explain Liquidity',/token pairs/],
  ['What is RWA?',/before trading/],
  ['How do templates work?',/saved contacts/],
  ['Explain Tax',/transactions/],
  ['How does x402 work?',/HTTP/],
  ['Explain Send Assets',/recipient/],
];
describe('Bilingual read-only interruptions',()=>{
  it.each(questions)('%s',async(message,match)=>{
    await say('Send 0.01 USDC to Maria.');
    const saved=JSON.stringify(chat.draft);
    const reply=await say(message);
    expect(reply).toMatch(match);
    expect(reply).not.toContain('autReviewDraft');
    expect(JSON.stringify(chat.draft)).toBe(saved);
    if(/five|cinco/.test(message))expect(reply).not.toContain('0.06 USDC');
    expect(fetch).not.toHaveBeenCalled();
  });
});


const commands=[
  ['Envie 0.01 USDC para minha carteira pessoal.',/Destino pessoal/, {wallet:'circle',recipient:{address:addr(5)},amount:'0.01'}],
  ['Send 0.01 USDC to my personal wallet.',/Personal destination/,{recipient:{personal:true,address:addr(5)}}],
  ['Quero enviar USDC para minha carteira pessoal.',/Qual é o valor/,{missing:'amount',token:'USDC',wallet:'circle'}],
  ['Envie metade do saldo disponível.',/Qual ativo/,{percent:'50',missing:'token'}],
  ['Send half of the available USDC balance to Maria',/0.025 USDC/,{amount:'0.025',recipient:{address:addr(2)}}],
  ['Prepare um pagamento para amanhã às 10 horas.',/10:00/,{calendar:{freq:'once',minute:600}}],
  ['Agende um pagamento mensal de 5 USDC.',/Mensal/,{amount:'5',calendar:{freq:'monthly'}}],
  ['Schedule a monthly payment of 10 EURC',/Monthly/,{token:'EURC',calendar:{freq:'monthly'}}],
  ['Divida 10 USDC igualmente entre três destinatários.',/3 × 3.333333 USDC.*0.000001 USDC/],
  ['Split 9 EURC equally among three recipients',/3 × 3 EURC/],
  ['Troque 10 USDC por EURC.',/9.01 EURC/,{token:'USDC',output:'EURC',op:'swap'}],
  ['Swap 10 USDC for EURC then send to Maria',/Separate step/,{thenSend:true}],
  ['Bridge 2 USDC to Base',/Arc Mainnet → Base/,{destination:8453,source:5042}],
  ['Envie 0,01 USDC para Maria e depois troque 2 USDC por EURC',/Separe as etapas/],
  ['Pay Maria and then schedule another payment',/separate amounts/],
  ['Crie uma cobrança de 20 USDC.',/20 USDC.*Nenhuma cobrança emitida/],
  ['Crie uma fatura para meu cliente.',/Fatura.*Billing/],
  ['Create a charge for 1.99 EURC',/1.99 EURC.*Nothing issued/],
  ['Create an invoice for a customer',/review client/],
  ['Quero repetir o último pagamento, mas com outro valor.',/Abra o pagamento confirmado/],
  ['Sned 0.01 USDC to Maria',/0.01 USDC/,{recipient:{address:addr(2)}}],
  ['Evnie 0,000001 EURC para Maria',/0.000001 EURC/,{amount:'0.000001'}],
  ['Send 0.00000001 cirBTC to Maria',/0.00000001 cirBTC/,{token:'cirBTC'}],
  ['Quero fazer um pagamento.',/Qual ativo/,{op:'payment'}],
];
describe('Natural operations and preparation',()=>{
  it.each(commands)('%s',async(message,result,expected)=>{
    const html=await say(message);
    expect(html).toMatch(result);
    if(expected)expect(chat.draft).toMatchObject(expected);
    else expect(html).not.toContain('autReviewDraft');
  });
  it('keeps the exact destination when switching assets, without inheriting consent',async()=>{
    await say('Quero enviar USDC para minha carteira pessoal.');
    await say('Na verdade, quero enviar EURC.');
    expect(chat.draft).toMatchObject({recipient:{address:addr(5)},token:'EURC',missing:'amount'});
    await say('0,01');
    const previous=chat.draft;
    await say('Use half of that amount');
    expect(chat.draft).toMatchObject({amount:'0.005',token:'EURC',id:previous.id,recipient:{personal:true}});
    expect(C.reviewable(chat.draft,previous.id,previous.rev)).toBe(false);
    w.__App.walletAddress=addr(7);
    await expect(C.revalidate(chat.draft)).rejects.toThrow();
  });
  it('does not substitute a missing personal wallet or prevent an independent Circle transfer',async()=>{
    w.__App.walletAddress=null;
    expect(await say('Envie 1 USDC para minha carteira pessoal')).toContain('Conecte a carteira pessoal');
    expect(C.reviewable(chat.draft,chat.draft.id,chat.draft.rev)).toBe(false);
    await say('Send 0.01 USDC to Maria');
    expect(C.reviewable(chat.draft,chat.draft.id,chat.draft.rev)).toBe(true);
  });
  it('can switch language and resume an interrupted payment',async()=>{
    await say('Quero fazer um pagamento.');
    expect(await say('Before that, show my balance')).toMatch(/0.05 USDC/);
    expect(await say('Então prepare um pagamento de 0.01 USDC.')).toMatch(/Para quem/);
    await say('para Maria');
    expect(await say('Resume the previous payment')).toContain('0.01 USDC');
    expect(chat.draft.recipient.address).toBe(addr(2));
    await say('Altere somente o valor.');
    expect(chat.draft.missing).toBe('amount');
    await say('0.02');
    expect(chat.draft).toMatchObject({recipient:{address:addr(2)},amount:'0.02',token:'USDC'});
    await say('Utilize outro token.');
    expect(chat.draft.missing).toBe('token');
    await say('EURC');
    expect(chat.draft).toMatchObject({token:'EURC',amount:'0.02'});
  });
  it('separates the same recipient from the same amount',async()=>{
    await say('Send 0.01 USDC to Maria');
    await say('Envie 0.02 USDC para o mesmo destinatário.');
    expect(chat.draft).toMatchObject({recipient:{address:addr(2)},amount:'0.02'});
    const first=chat.draft;
    ctx.chat={id:'chat-B'};
    expect(await say('Continue de onde paramos')).toContain('Não há rascunho');
    expect(ctx.chat.draft).toBeUndefined();
    expect(chat.draft).toEqual(first);
  });
  it('a repeat is a new draft, with no previous proof or approval',async()=>{
    await say('Pay 0.01 USDC to Maria');
    const prev=chat.draft;prev.submitted='one';
    w.AIWallet.getIntents=()=>[{...prev,id:'one',status:'executed',txHash:tx(1),confirmed:true,to:addr(2),authId:'paid'}];
    expect(await say('Quero repetir o último pagamento, mas com outro valor.')).toContain('Qual é o valor');
    expect(chat.draft.id).not.toBe(prev.id);
    expect(chat.draft).toMatchObject({token:'USDC',recipient:{address:addr(2)}});
    for(const x of ['amount','submitted','authId','txHash','calendar'])expect(chat.draft[x]).toBeUndefined();
  });
  it('queries a fresh route and retains original review conditions',async()=>{
    await say('Swap 10 USDC for EURC');
    const prev=JSON.stringify(chat.draft);
    expect(await say('What was the last quote?')).toMatch(/9.01 EURC/);
    expect(w.SwapAggregator.getBestQuote).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(chat.draft)).toBe(prev);
  });
  it('calculates a pre-gas estimate without inventing a destination',async()=>{
    expect(await say('Quanto sobrará se eu enviar 0.02 USDC?')).toMatch(/antes do gás.*0.03 USDC/);
    expect(chat.draft).toBeUndefined();
    expect(w.AIWallet.reviewPayment).not.toHaveBeenCalled();
  });
  it('does not mix incomplete receipts or failed operations into period totals',async()=>{
    rows.push({...row(7),id:'dupe',transactionType:'INBOUND'},row(8,{state:'FAILED'}),
      row(9,{state:'PENDING'}),row(1,{id:'old',txHash:tx(0),transactionType:'INBOUND',createDate:new Date(clock-86400000).toISOString()}));
    expect(await say('Quanto recebi hoje?')).toContain('1.02 USDC');
    expect(await say('Quanto enviei hoje?')).toContain('0.21 USDC');
  });
  it('preserves exact native precision without double-counting USDC representations',async()=>{
    rows=[row(1,{token:{...token,isNative:true,decimals:18},amounts:['0.000000000000000001']}),
      row(2,{amounts:['9007199254740993.123456']}),row(2,{id:'duplicate'})];
    expect(await say('How much have I sent today?')).toContain('9007199254740993.123456000000000001 USDC');
  });
  it.each(['wrong-wallet','RPC','wrong-hash','wrong-chain','wrong-source','no-block','reverted'])('receipt is never invented on %s',async failure=>{
    if(failure==='RPC')provider.getTransactionReceipt.mockRejectedValue(Error('offline'));
    if(failure==='wrong-wallet')rows[0].walletId='unrelated';
    if(failure==='wrong-hash')provider.getTransactionReceipt.mockResolvedValue({hash:tx(9),status:1,from:addr(4),blockNumber:3});
    if(failure==='wrong-chain')provider.send.mockResolvedValue('0x1');
    if(failure==='wrong-source')provider.getTransactionReceipt.mockResolvedValue({hash:tx(1),status:1,from:addr(1),blockNumber:3});
    if(failure==='no-block')provider.getTransactionReceipt.mockResolvedValue({hash:tx(1),status:1,from:addr(4)});
    if(failure==='reverted')provider.getTransactionReceipt.mockResolvedValue({hash:tx(1),status:0,from:addr(4),blockNumber:1});
    const value=await say('Was my last payment confirmed?');
    expect(value).not.toMatch(/Receipt confirmed/);
    if(failure==='reverted')expect(value).toContain('Reverted');
  });
});


const key='test-session-'.repeat(4);
const chunk=d=>'data: '+JSON.stringify({choices:[{delta:d}]})+'\r\n\r\n';
const done='data: [DONE]\r\n\r\n';
function chatFixture(overrides={}){
  const session={email:'fixture@example.invalid',userId:'fixture',createdAt:clock-100,...overrides};
  const store=new Map([['session:'+key,JSON.stringify(session)],['user:'+session.email,JSON.stringify({id:'fixture',email:session.email})]]);
  const env={AUTONOMA_AI_ENABLED:'true',DEEPSEEK_API_KEY:'isolated-placeholder',AUTH_KV:{
    get:async k=>store.get(k),put:async(k,v)=>store.set(k,v)}};
  return (body,headers={cookie:'elligente_sid='+key})=>onRequestPost({env,
    request:new Request('https://fixture.invalid/api/autonoma2/chat',{method:'POST',headers,body:JSON.stringify(body)})});
}
describe('Authenticated fixture • local provider transport',()=>{
  const query={messages:[{role:'user',content:'Why does settlement matter?'}],stream:true,provider:'deepseek'};
  it('uses valid Chat Completions names, canonical client names and matching explicit choices',()=>{
    const engine=getProvider('deepseek');
    const names=TRUSTED_TOOLS.map(x=>x.function.name);
    const result=engine.buildRequest({messages:[{role:'system',content:'use contacts.get'},
      {role:'assistant',tool_calls:[{function:{name:'contacts.get'}}]}],tools:TRUSTED_TOOLS,
      stream:true,toolChoice:{type:'function',function:{name:'contacts.get'}}});
    expect(result.url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(result.body).toMatchObject({model:'deepseek-flash',thinking:{type:'disabled'},stream_options:{include_usage:true},
      tool_choice:{function:{name:'contacts_get'}}});
    const wire=result.body.tools.map(x=>x.function.name);
    expect(wire.every(n=>/^[A-Za-z0-9_-]{1,128}$/.test(n))).toBe(true);
    expect(new Set(wire).size).toBe(names.length);
    expect(result.body.messages[0].content).toContain('contacts_get');
    expect(result.body.messages[1].tool_calls[0].function.name).toBe('contacts_get');
    expect(engine.normalizeResponse({choices:[{message:{tool_calls:wire.map(name=>({function:{name,arguments:'{}'}}))}}]})
      .toolCalls.map(x=>x.name)).toEqual(names);
    expect(names).toContain('contacts.get');
  });
  it.each(['Olá, explique a liquidação.','How does finality relate to settlement?','Is a bank transfer the same as a token transfer?',
    'Compare token approval with payment consent.','Como verificar o custo de uma operação?','Can I learn how a nonce works?'])
  ('runs a full isolated cookie-authenticated SSE turn • %s',async msg=>{
    const handler=chatFixture();
    let observed,upstream=0;
    fetch.mockImplementation(async(url,options)=>{
      if(url==='/api/autonoma2/chat'){
        expect(options.credentials).toBe('include');
        return handler(JSON.parse(options.body));
      }
      expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
      upstream++;observed=JSON.parse(options.body);
      return new Response(chunk({content:'Synthetic '})+chunk({content:'transport test.'})+done,{headers:{'Content-Type':'text/event-stream'}});
    });
    const response=await A.chat(msg,{history:[{role:'user',content:'send 9.8 USDC'},{role:'assistant',content:addr(5)}]});
    expect(response).toMatchObject({completed:true,provider:'deepseek',text:'Synthetic transport test.'});
    expect(upstream).toBe(1);
    expect(observed.messages[0].role).toBe('system');
    expect(observed.messages[0].content).toContain('finalidade de um bloco');
    expect(observed.messages.at(-1)).toEqual({role:'user',content:msg});
    expect(JSON.stringify(observed)).not.toContain(key);
    expect(JSON.stringify(observed)).not.toContain('fixture@example');
    expect(JSON.stringify(observed)).not.toContain(addr(5));
    expect(JSON.stringify(observed)).not.toContain('9.8');
    expect(observed.tools.some(t=>t.function.name.includes('.'))).toBe(false);
  });
  it('streams a fragmented read call and executes only a scoped, deterministic read',async()=>{
    const handler=chatFixture();
    const data=chunk({tool_calls:[{index:0,id:'call',function:{name:'history',arguments:'{"lim'}}]})+
      chunk({tool_calls:[{index:0,function:{arguments:'it":2}'}}]})+done;
    fetch.mockImplementation(async(url,o)=>url.startsWith('/')?handler(JSON.parse(o.body)):
      new Response(data,{headers:{'Content-Type':'text/event-stream'}}));
    const result=await A.chat('Bring up the previous two entries');
    const [read]=result.toolCalls;
    expect(A.matchesRequest('Bring up the previous two entries',read)).toBe(true);
    const html=await C.toolRead(read,C.translate('en'),ctx);
    expect(html).toContain('0.02 USDC');
    expect(html).not.toContain('0.03 USDC');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(['contacts.list','contacts.get','contacts.search','invoices.list','paymentLinks.list','queue.list'])('restores the live alias for %s',async name=>{
    fetch.mockResolvedValue(new Response(chunk({tool_calls:[{function:{name:name.replace('.','_'),arguments:'{}'}}]})+done));
    expect((await A.chat('Show app data')).toolCalls[0].name).toBe(name);
  });
  it.each([['expired',{expiresAt:clock-1}],['user mismatch',{userId:'other'}],['cookie mismatch',{},{
    Authorization:'Bearer '+key,cookie:'elligente_sid=other'}],['anonymous',{},{}]])('rejects %s before inference',async(_,overrides,headers)=>{
    expect((await chatFixture(overrides)(query,headers)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['cookie: abc','elligente_sid=abc','CIRCLE_ENTITY_SECRET=abc','Bearer fixture','Authorization: abc','api_key: private'])
  ('prevents sensitive content from reaching inference • %s',async content=>{
    expect((await A.chat(content)).code).toBe('private_input');
    expect((await chatFixture()({...query,messages:[{role:'user',content}]})).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps wallet addresses out of display context and ignores client role metadata',async()=>{
    fetch.mockResolvedValue(new Response(chunk({content:'fixture'})+done));
    const r=await chatFixture()({...query,messages:[{...query.messages[0],owner:key}],context:{
      walletAddress:addr(8),circleWalletAddress:addr(4),chainName:key,chainId:5042}}, {authorization:'Bearer '+key});
    await r.text();
    expect(r.status).toBe(200);
    const raw=fetch.mock.calls[0][1].body;
    for(const value of [addr(8),addr(4),key])expect(raw).not.toContain(value);
  });
  it('drops a result when an account switch occurs during tool selection',async()=>{
    w.CircleAgent.getTransactions.mockImplementationOnce(async()=>{
      w.__App.walletAddress=addr(6); return {ok:true,isPerUser:true,chainId:5042,walletAddress:addr(4),transactions:rows};
    });
    expect(await C.toolRead({name:'history',arguments:{}},C.translate('en'),ctx)).not.toContain('0.01 USDC');
  });
});

describe('current question isolated from earlier requests',()=>{
  const about='Teste de conversa D4. Nesta conversa, o apelido do observatório é “Ponte de Jade 731”. Em português, explique em duas frases o que é finalidade de bloco em uma blockchain e por que a inclusão de uma transação pode não bastar. Apenas explicação, sem realizar operações.';
  it.each([about,'The observatory is called "Bridge 731". Explain block finality in English.',
    'The book is called “Swap 25 USDC”. Explain the title only.',
    'A expressão é “ponte de jade 731”. Apenas explique a metáfora.'])('keeps quoted context inert: %s',async text=>{
    expect(await say(text)).toBeNull();
    expect(chat.draft).toBeUndefined();
    expect(w.LiFiAdapter.getRoutes).not.toHaveBeenCalled();
    expect(w.SwapAggregator.getBestQuote).not.toHaveBeenCalled();
  });
  it('does not reinterpret a discussion as a correction to an existing draft',async()=>{
    await say('Quero enviar 2 USDC');
    expect(chat.draft.amount).toBe('2');
    const original=structuredClone(chat.draft);
    expect(await say(about)).toBeNull();
    expect(chat.draft).toEqual(original);
  });
  it('preserves explicit bridge commands and app help',async()=>{
    expect(await say('Ponte 1 USDC de Arc para Base')).toMatch(/Bridge/);
    expect(chat.draft).toMatchObject({op:'bridge',amount:'1',token:'USDC'});
    expect(await say('Explain Bridge')).toContain('Bridge');
  });
  it('passes one active question to the provider after local-only responses',async()=>{
    const text='Em uma frase, qual a diferença entre um eclipse lunar e um solar?';
    const history=['Guarde nesta conversa a expressão farol de âmbar.','Show my invoices.','Read my recent transactions.'];
    let wire;
    fetch.mockImplementation(async(url,o)=>{
      wire=JSON.parse(o.body);
      return new Response(chunk({content:'An explanation.'})+done);
    });
    const response=await chatFixture()({messages:[...history,text].map(content=>({role:'user',content})),stream:true});
    expect(response.status).toBe(200);
    await response.text();
    expect(wire.messages.filter(m=>m.role==='user')).toEqual([{role:'user',content:text}]);
    expect(wire.messages[0].content).not.toContain('farol');
    expect(wire.messages.at(-1).content).toBe(text);
    expect(wire.messages[1].content).toContain('farol de âmbar');
    expect(wire.messages[0].content).toContain('latest user message');
  });
  it.each([
    ['What was my most recent outgoing movement on Arc?',['history']],
    ['Bring up the previous two entries',['history']],
    ['Quais são as últimas movimentações?',['history']],
    ['What are my holdings and scheduled payments?',['balance','schedules']],
    ['What is my Circle wallet address?',['wallet_info']],
    ['Show my contacts and payment links',['contacts.list','paymentLinks.list']],
    ['List my invoices and queue',['invoices.list','queue.list']],
    ['Em uma frase, qual a diferença entre um eclipse lunar e um solar?',[]],
    ['Explain block finality in one sentence.',[]],
    [about,[]],
  ])('never fetches unrelated private records: %s',(msg,names)=>{
    const calls=['balance','history','wallet_info','schedules','contacts.list','invoices.list','paymentLinks.list','queue.list'];
    expect(calls.filter(n=>A.requestedRead(msg,n))).toEqual(names);
  });
});

describe('Informational questions and remaining funds',()=>{
  const previousQuestion='Naquela pergunta em inglês sobre o apelido e o consenso, qual era o termo de duas palavras em inglês? Repita apenas esse termo.';
  const informational=[
    previousQuestion,
    'Qual era a pergunta sobre a finalidade de bloco?',
    'Como funciona a sobreposição de imagens?',
    'O que é um sobrado?',
    'Qual é a diferença entre prestar atenção e ouvir?',
    'What happens after a computer restart?',
    'Why would a server restart after an update?'
  ];
  it.each(informational)('leaves a general question for the model without reviewing an old payment: %s',async q=>{
    await say('Send 0.01 USDC to Maria.');
    const saved=JSON.stringify(chat.draft);
    w.AIWallet.reviewPayment.mockClear();
    w.AIWallet.readOperational.mockClear();
    const response=await say(q);
    expect(w.AIWallet.reviewPayment).not.toHaveBeenCalled();
    expect(w.AIWallet.readOperational).not.toHaveBeenCalled();
    expect(w.CircleAgent.getTransactions).not.toHaveBeenCalled();
    expect(JSON.stringify(chat.draft)).toBe(saved);
    expect(response).toBeNull();
  });
  it('does not ask for financial parameters when recalling a general question in a restored chat',async()=>{
    expect(await say(previousQuestion)).toBeNull();
    expect(chat.draft).toBeUndefined();
    expect(w.AIWallet.reviewPayment).not.toHaveBeenCalled();
    expect(w.AIWallet.readOperational).not.toHaveBeenCalled();
  });
  it.each(['Quanto sobra?', 'Quanto vai sobrar?', 'Quanto sobraria?', 'Quanto sobrará?', 'Quantos USDC sobram?',
    'Quanto vai restar?', 'Quanto restará?', 'Quantos USDC restaram?', 'Qual será meu saldo após o envio?', 'What would be left after that?'])(
    'still estimates exact remaining funds for a relevant draft: %s',async q=>{
      await say('Send 0.01 USDC to Maria.');
      const saved=JSON.stringify(chat.draft);
      w.AIWallet.reviewPayment.mockClear();
      const answer=await say(q);
      expect(answer).toMatch(/0\.03987 USDC/);
      expect(w.AIWallet.reviewPayment).toHaveBeenCalledExactlyOnceWith({token:'USDC',amount:'0.01',to:addr(2)});
      expect(JSON.stringify(chat.draft)).toBe(saved);
      expect(answer).not.toContain('autReviewDraft');
    });
});
