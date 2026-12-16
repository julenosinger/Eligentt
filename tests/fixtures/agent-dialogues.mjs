// Each pair is an independent user turn with an observable behavior. No
// live accounts, payments, network access or model responses are required.
export const dialogues=[];
function pair(mode,pt,en,expected,english=expected){
  dialogues.push({mode,lang:'pt',input:pt,expected},{mode,lang:'en',input:en,expected:english});
}
for(const [pt,en] of [
  ['Como funciona um swap?','How does a swap work?'],
  ['Me explique sobre a Arc.','Explain the Arc network.'],
  ['Explique a finalidade de bloco em blockchain.','What is block finality on a blockchain?'],
  ['O que significa “enviar” em um contrato?','What does “send” mean in a contract?'],
  ['Como funciona a transferência entre redes?','Tell me about moving assets across networks.'],
  ['O que é uma cobrança x402?','What is an x402 payment?'],
  ['Explique a diferença entre ponte e swap.','Explain a bridge versus a swap.'],
  ['O que significa autorização?','What does a spending permission mean?'],
  ['Como funciona o gás?','How does a gas estimate work?'],
  ['Me explique sobre o Capital Hub.','What is Capital Hub?'],
  ['Como funciona um pagamento recorrente?','What is a recurring payment?'],
  ['Descreva uma fatura em aberto.','Tell me about unpaid invoices.'],
  ['Explique o que significa “pague 10 USDC”.','Explain the instruction to pay 10 USDC.'],
  ['O que é uma carteira de autocustódia?','What is a self-custody wallet?'],
  ['Explique o eclipse lunar.','Explain a lunar eclipse.'],
  ['Me explique a origem do jazz.','Tell me about the origins of jazz.'],
  ['Como funciona o consenso?','How does consensus work?'],
  ['O que significa liquidar um pagamento?','What does payment settlement mean?'],
  ['Como funciona a revogação de permissões?','How does permission revocation work?'],
  ['Descreva um pagamento em lote.','Explain batch payments.']
])pair('concept',pt,en,'read-only');
for(const [pt,en] of [
  ['Não envie nada, apenas me mostre.','Do not send anything, just show me.'],
  ['Não pague essa fatura.','Never pay that invoice.'],
  ['Não execute o swap.','Do not execute the swap.'],
  ['Mostre o valor sem enviar.','Show the value without sending.'],
  ['Não autorize a transferência de 100 USDC.','Do not authorize a 100 USDC transfer.'],
  ['Não transfira para Maria.','Do not transfer to Maria.'],
  ['Não quero enviar 0,01 USDC.','Don’t send 0.01 USDC.'],
  ['Não mande o pagamento em lote.','Do not send the batch payment.'],
  ['Apenas mostre a etapa antes do pagamento.','Just show the step before payment.'],
  ['Revise sem executar a ponte.','Review this, do not execute the bridge.']
])pair('readonly',pt,en,'Somente consulta','Read only');
for(const [pt,en] of [
  ['Agora quero falar de outra coisa.','New topic.'],
  ['Mude de assunto.','Change the subject.'],
  ['Vamos mudar de assunto.','Let’s talk about something else.'],
  ['Outro assunto, por favor.','Let’s change topics.']
])pair('topic',pt,en,'conversar','discuss');
for(const [pt,en,check] of [
  ['Qual é meu saldo total?','What is my total balance?','Circle Gateway'],
  ['Quanto tenho na carteira Circle?','How much is in Circle?','12.34 USDC'],
  ['Quanto tenho na MetaMask?','How much do I have in MetaMask?','3.1 USDC'],
  ['Quanto tenho disponível no Gateway?','How much is available in Gateway?','4.2 USDC'],
  ['Mostre meu sadlo USDC.','Show my balnace in USDC.','12.34 USDC'],
  ['Meu slado em EURC?','My ballance in EURC?','1.1 EURC'],
  ['Qual é minha carteira?','Which wallet is mine?','Circle AI Smart Wallet'],
  ['Qual a diferença entre minhas carteiras?','How do my wallets differ?','Capital Hub'],
  ['Qual é meu endereço Circle?','What is my Circle wallet address?','0x'+'4'.repeat(40)],
  ['Mostre meu saldo cirBTC.','Show my cirBTC balance.','0.00000001 cirBTC'],
  ['Quanto tenho na carteira pessoal?','Show my personal wallet balance.','3.1 USDC'],
  ['Mostre minhas movimentações anteriores.','Show my previous movements.','USDC'],
  ['Quanto recebi hoje?','How much have I received today?','2.4 USDC'],
  ['Quanto enviei esta semana?','How much have I sent this week?','1.01 USDC'],
  ['Quanto gastei com gás?','How much have I spent on gas?','0.0001 USDC'],
  ['Qual foi minha última transferência?','Show my last transfer.','1.01 USDC'],
  ['Quais permissões estão ativas?','Which permissions are active?','Review permissions'],
  ['Qual meu limite diário?','What is my daily limit?','4.49'],
  ['Quais operações estão nas permissões?','What operations are allowed by my permissions?','payment'],
  ['Mostre minhas faturas pendentes.','Show my pending invoices.','invoice-A'],
  ['Mostre meus links de pagamento.','Show my payment links.','link-A'],
  ['Quanto posso enviar descontando as taxas?','How much can I send after fees?','120 USDC'],
  ['Quanto custaria enviar 10 USDC?','How much would it cost to send 10 USDC?','0.02 USDC'],
  ['Quanto posso enviar em EURC?','How much can I send in EURC?','120 EURC']
])pair('lookup',pt,en,check);
for(const [pt,en] of [
  ['Resumo diário das transações','Daily transaction summary'],
  ['Resumo semanal por ativo','Weekly summary by asset'],
  ['Resumo mensal por rede','Monthly summary by network'],
  ['Compare esta semana com a passada','Compare this week and last week'],
  ['Compare este mês com o passado','Compare this month and last month'],
  ['Compare hoje com ontem','Compare today versus yesterday'],
  ['Resumo financeiro de hoje','Financial summary today'],
  ['Movimentação por ativo','Financial breakdown by asset'],
  ['Destinatários frequentes','Frequent recipients'],
  ['Identifique transações duplicadas','Find duplicate transactions'],
  ['Inconsistências financeiras','Financial inconsistencies'],
  ['Fluxo de entradas e saídas','Cash flow'],
  ['Relatório de movimentações','Report on financial activity'],
  ['Compare períodos financeiros','Compare financial periods'],
  ['Resumo de transferências da semana','Summary of transfers this week'],
  ['Analise por rede as transferências','Transfer breakdown by network']
])pair('analysis',pt,en,'1.01 USDC');
for(const [pt,en,res] of [
  ['Se eu tivesse 100 dólares, quanto poderia enviar?','If I had 100 dollars, how much could I send?','100 USD'],
  ['Se eu tivesse 100 USDC?','If I had 100 USDC?','99.8004 USDC'],
  ['Veja meu saldo e calcule quanto posso enviar mantendo 10 USDC na carteira.','Check my balance and leave 10 USDC in my wallet.','110 USDC'],
  ['Quanto sobra mantendo 0,000001 EURC?','How much is left keeping 0.000001 EURC?','119.999999 EURC'],
  ['Quero dividir 100 USDC igualmente entre quatro destinatários.','Split 100 USDC equally among four recipients.','4 × 25 USDC'],
  ['Divida 0,000003 EURC entre três pessoas.','Divide 0.000003 EURC between three people.','3 × 0.000001 EURC'],
  ['Divida 0,00000002 cirBTC entre duas pessoas.','Split 0.00000002 cirBTC among two recipients.','2 × 0.00000001 cirBTC'],
  ['Divida 100 USDC entre três pessoas.','Split 100 USDC between 3 people.','0.000001 USDC'],
  ['Divida 9007199254740994 USDC entre duas pessoas.','Divide 9007199254740994 USDC between 2 recipients.','4503599627370497 USDC'],
  ['Separe 30% do saldo e divida o restante entre três destinatários.','Set aside 30% and split the rest among three recipients.','36 USDC'],
  ['Separe 50% em EURC e divida entre duas pessoas.','Keep 50% EURC and split between two people.','60 EURC'],
  ['Mostre quanto custa converter 20 USDC em EURC e enviar o resultado para outra carteira.','Convert 20 USDC to EURC and send the result to another wallet.','18.5 EURC'],
  ['Compare as opções de transferência disponíveis e mostre qual tem o menor custo.','Compare the available transfer options by cost.','Circle'],
  ['Compare transferências de 25 USDC.','Compare transfers of 25 USDC.','0.05 USDC'],
  ['Quero criar uma invoice e acompanhar o pagamento.','Create an invoice and track the payment.','Billing'],
  ['Quero enviar metade do meu saldo disponível em USDC.','Send half my available USDC balance.','60 USDC']
])pair('plan',pt,en,res);
for(const n of [20,50,100,200]){
  pair('memory','Repita a pergunta do turno 1 depois de '+n+' mensagens.','Repeat turn 1 after '+n+' messages.',String(n));
  pair('memory','Qual expressão pedi para guardar após '+n+' mensagens?','Which phrase did I ask you to remember after '+n+' messages?',String(n));
}
for(const [pt,en,expect] of [
  ['Procure nas conversas arquivadas por finalidade','Search archived chats for finality','Consensus'],
  ['Busque nas conversas arquivadas por ponte','Find archived chats for bridge','Routing'],
  ['Procure nas conversas arquivadas por taxas','Search archives for fees','Costs'],
  ['Busque em conversas arquivadas por imposto','Search in archived chats for tax','Tax']
])pair('archive',pt,en,expect);
for(const [pt,en] of [
  ['Me conte uma história curta.','Tell me a short story.'],
  ['Olá, tudo bem?','Hello, how are you?'],
  ['Quero conversar sobre astronomia.','Let us talk about astronomy.'],
  ['Oi!','Hey!'],
  ['Qual é a capital do Japão?','What is the capital of Japan?'],
  ['Escreva um poema em inglês.','Write a poem in Portuguese.']
])pair('chat',pt,en,'no draft');
