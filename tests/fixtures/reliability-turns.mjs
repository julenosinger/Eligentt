// Expected state changes, not generated model responses. Each row has a
// concrete starting draft and an independent, testable postcondition.
import {addr} from './financial-turns.mjs';
export const start={
  swap:'Swap 10 USDC to EURC using Circle',
  bridge:'Bridge 10 USDC from Arc to Base using my connected wallet',
  batch:'Split 10 USDC between '+[1,2,3,4,5].map(addr).join(' and '),
  pair:'Quero trocar 10 USDC',
  emptyBridge:'Quero fazer uma Bridge da Arc para a Base',
};
export const examples=[];
function add(scope,lang,text,expected,action='edit'){
  examples.push({scope,lang,text,action,expected});
}
function both(scope,pt,en,expected,action){
  add(scope,'pt',pt,expected,action);
  add(scope,'en',en,expected,action);
}

for(const [pt,en,expected] of [
  ['Por EURC.','Into EURC.',{output:'EURC',token:'USDC'}],
  ['Por cirBTC','Into cirBTC',{output:'cirBTC',token:'USDC'}],
  ['Para EURC','To EURC',{output:'EURC'}],
])both('pair',pt,en,expected);

for(const [pt,en,expected] of [
  ['Troque o valor para 5.','Change the amount to 5.',{amount:'5'}],
  ['Altere para 0,01 USDC','Make it 0.01 USDC',{amount:'0.01'}],
  ['Mude para 0,02','Change to 0.02',{amount:'0.02'}],
  ['Corrija para 0,000001 USDC.','Change it to 0.000001 USDC.',{amount:'0.000001'}],
  ['Altere para 0,05 USDC','Set 0.05 USDC',{amount:'0.05'}],
  ['Agora use metade do saldo','Now use half the balance',{percent:'50'}],
  ['Use 25% da Circle Wallet','Use 25% of my Circle wallet',{percent:'25',wallet:'circle'}],
  ['Use todo o saldo','Use my full balance',{percent:'100'}],
  ['Inverta os tokens.','Reverse the pair.',{token:'EURC',output:'USDC',missing:'amount'}],
  ['Inverta o par','Reverse the tokens',{token:'EURC',output:'USDC',missing:'amount'}],
  ['Mude o slippage para 0,25%','Set slippage to 0.25%',{slippage:25,amount:'10'}],
  ['Slippage de 0,01%','Slippage of 0.01%',{slippage:1,amount:'10'}],
  ['Não execute ainda.','Do not execute yet.',{simulation:true}],
  ['Não envie.','Do not send.',{simulation:true}],
  ['Agora quero apenas uma simulação.','Now I want only a simulation.',{simulation:true}],
  ['Simulação apenas','Simulation only',{simulation:true}],
  ['Quero usar minha carteira conectada.','I want to use my connected wallet.',{wallet:'personal'}],
  ['Use minha MetaMask','Use my MetaMask',{wallet:'personal'}],
  ['Não quero conectar minha MetaMask.','I don’t want to connect MetaMask.',{wallet:'choose'}],
  ['Quanto recebo por 0,10 USDC?','How much will I get for 0.10 USDC?',{amount:'0.1',output:'EURC'}],
])both('swap',pt,en,expected);
for(const [pt,en,expected] of [
  ['Use minha Circle Wallet.','Use my Circle wallet.',{wallet:'circle',missing:'target'}],
  ['Use minha carteira Circle.','Use the Circle agent wallet.',{wallet:'circle',missing:'target'}],
  ['Use o saldo disponível no Gateway.','Use my available Gateway balance.',{wallet:'gateway',missing:'gateway'}],
  ['Quero utilizar o Gateway.','I want to use Gateway.',{wallet:'gateway',missing:'gateway'}],
  ['Use o Capital Hub','Use Capital Hub',{wallet:'gateway',missing:'gateway'}],
  ['Use outro endereço','Use a different recipient',{missing:'target'}],
  ['Use a mesma carteira','Use my own address',{wallet:'personal'}],
  ['Altere o destinatário para '+addr(3),'Change recipient to '+addr(3),{to:addr(3)}],
  ['Mude para Arbitrum','Change to Arbitrum',{destination:42161}],
  ['Mude para Optimism','Switch to Optimism',{destination:10}],
  ['Altere para Ethereum','Switch to Ethereum',{destination:1}],
  ['Altere para Polygon','Change to Polygon',{destination:137}],
  ['Altere o valor para 0,000001 USDC','Set the amount to 0.000001 USDC',{amount:'0.000001'}],
  ['Use 33,33% do saldo','Use 33.33% of my balance',{percent:'33.33'}],
  ['Use metade da carteira conectada','Use half of my connected wallet',{percent:'50',wallet:'personal'}],
])both('bridge',pt,en,expected);
both('emptyBridge','Vou receber quanto se enviar 20 USDC?','How much if I send 20 USDC?',{amount:'20',token:'USDC',destination:8453});
for(const [pt,en,expected] of [
  ['Remova o primeiro destinatário.','Remove the first recipient.',{excluded:1}],
  ['Retire o segundo.','Remove the second.',{excluded:2}],
  ['Exclua a terceira pessoa.','Delete the third person.',{excluded:3}],
  ['Retire a quarta linha.','Remove the fourth row.',{excluded:4}],
  ['Remova o quinto destinatário','Remove the fifth recipient',{excluded:5}],
  ['Selecione as linhas 1 e 3','Select rows 1 and 3',{keep:[1,3]}],
  ['Selecione apenas 2 e 5','Select only 2 and 5',{keep:[2,5]}],
  ['Altere a linha 1 para 0,01 USDC','Change row 1 to 0.01 USDC',{amountAt:[1,'0.01']}],
  ['Altere a linha 2 para 12,5','Change row 2 to 12.5',{amountAt:[2,'12.5']}],
  ['Troque o valor do terceiro pagamento para 5 USDC','Change the third payment to 5 USDC',{amountAt:[3,'5']}],
  ['Altere o valor do quarto pagamento para 0,02 USDC','Change the fourth payment to 0.02 USDC',{amountAt:[4,'0.02']}],
  ['Altere o valor do quinto pagamento para 0,000001','Change the fifth payment to 0.000001',{amountAt:[5,'0.000001']}],
  ['Divida metade do saldo entre todos.','Split half of my balance among everyone.',{split:{total:'50',percent:true}}],
  ['Adicione '+addr(6),'Add '+addr(6),{last:6,remainder:'0.000004'}],
  ['Inclua '+addr(3),'Include '+addr(3),{last:3,repeated:true}],
])both('batch',pt,en,expected);
for(const [pt,en,mode] of [
  ['Escolha maior retorno','Choose best return','return'],['Use a mais rápida','Use the fastest route','fastest'],
  ['Selecione menor custo','Select lowest cost','cost'],['Prefiro a recomendada','Choose recommended','recommended'],
])both('swap',pt,en,{choice:{mode},amount:'10'});
for(const [scope,pt,en] of [
  ['swap','Qual é a rota mais barata?','Which route is cheapest?'],
  ['swap','Compare as cotações disponíveis.','Compare available routes.'],
  ['swap','Qual a melhor opção?','Which is the best option?'],
  ['swap','Quanto vou gastar de gás?','What is the gas cost?'],
  ['swap','Quanto vou receber depois das taxas?','What is the net output after fees?'],
  ['bridge','Qual rota custa menos?','Which route has the lowest cost?'],
  ['bridge','Qual é a mais rápida?','Which is fastest?'],
  ['bridge','Quanto chega na carteira de destino?','What is my net output?'],
  ['bridge','Existe uma opção mais barata?','Is there a cheaper route?'],
  ['batch','Quanto vou gastar de taxas?','How much are the fees?'],
  ['batch','Quanto ficará para cada um?','How much for each person?'],
  ['batch','Qual será meu saldo depois desses pagamentos?','What is my remaining balance?'],
  ['batch','Mostre os pagamentos duplicados.','Show duplicate payments.'],
])both(scope,pt,en,{},'inspect');
for(const [pt,en] of [
  ['Qual das minhas carteiras pode fazer esse swap?','Which of my wallets can do this swap?'],
  ['Consigo fazer isso pela Circle Wallet?','Can I use my Circle wallet?'],
  ['Qual carteira tem saldo suficiente?','Which wallet has sufficient funds?'],
  ['Faça uma simulação usando cada carteira.','Simulate with each wallet.'],
])both('swap',pt,en,{},'wallets');
for(const [pt,en] of [
  ['Mostre o andamento da minha Bridge.','Track my bridge.'],
  ['Minha transferência já chegou?','Has my transfer arrived?'],
  ['Recupere minha operação anterior.','Recover the previous operation.'],
])both('bridge',pt,en,{},'track');
for(const [pt,en] of [
  ['Como funciona uma Bridge?','How does a bridge work?'],
  ['O que é slippage?','What is slippage?'],
  ['Qual é a diferença entre uma EOA e uma Smart Wallet?','What is the difference between an EOA and a smart wallet?'],
  ['Como funciona o Permit2?','How does Permit2 work?'],
  ['O que significa uma aprovação ERC-20?','What is an ERC-20 approval?'],
  ['Explique a finalidade de bloco.','Explain block finality.'],
  ['Por que a liquidação demora?','Why does settlement take time?'],
  ['Como funciona o limite da LI.FI?','How does LI.FI rate limiting work?'],
])both('swap',pt,en,{},'discussion');
both('swap','Atualize o preço.','Refresh the price.',{},'refresh');
both('bridge','Recalcule as rotas','Update the quote',{},'refresh');
both('swap','Cancelar swap.','Cancel the swap.',{},'cancel');
both('batch','Descarte o lote.','Discard the batch.',{},'cancel');
