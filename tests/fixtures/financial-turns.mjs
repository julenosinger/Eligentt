// Prompt, expected interpretation and independent financial invariants.
export const addr=n=>'0x'+Number(n).toString(16).padStart(40,'0');
export const turns=[];
function add(category,lang,text,expect){
  turns.push({id:turns.length+1,category,lang,text,expect});
}
const cases=[['0.000001','USDC','EURC'],['0.01','USDC','EURC'],['0.02','EURC','USDC'],['0.05','USDC','cirBTC'],
 ['1','EURC','cirBTC'],['0.00000001','cirBTC','USDC'],['9007199254740993.45','USDC','EURC'],
 ['10.000001','USDC','EURC'],['7.500001','EURC','USDC'],['1.12345678','cirBTC','EURC']];
for(const [amount,token,output] of cases){
  const expected={op:'swap',amount,token,output,source:5042};
  const pt=amount.replace('.',',');
  add('swap','pt','Troque '+pt+' '+token+' por '+output+'.',expected);
  add('swap','en','Swap '+amount+' '+token+' to '+output+' using my connected wallet',{...expected,wallet:'personal'});
  add('swap','pt','Quero converter '+pt+' '+token+' em '+output+' com a Circle',{...expected,wallet:'circle'});
  add('swap','en','Simulate a swap of '+amount+' '+token+' into '+output,{...expected,simulation:true});
  add('swap','pt','Simule a troca de '+pt+' '+token+' para '+output+' na Arc',{...expected,simulation:true});
  add('swap','en','Exchange '+amount+' '+token+' for '+output+' with slippage 0.75%',{...expected,slippage:75});
  add('swap','en','Convert '+amount+' '+token+' on Arc',{op:'swap',token,amount,missing:'output'});
}
const chains=[['Base',8453],['Arbitrum',42161],['Optimism',10],['Polygon',137],['Ethereum',1]];
for(const [chain,destination] of chains)for(const token of ['USDC','EURC']){
  const e={op:'bridge',token,source:5042,destination};
  add('bridge','pt','Envie 20 '+token+' da Arc para a '+chain,{...e,amount:'20'});
  add('bridge','en','Bridge 10 '+token+' from Arc to '+chain+' with my connected wallet',{...e,amount:'10',wallet:'personal'});
  add('bridge','pt','Simule uma ponte de 0,02 '+token+' para '+chain,{...e,amount:'0.02',simulation:true});
  add('bridge','en','Bridge 100 '+token+' from '+chain+' to Arc',{...e,amount:'100',source:destination,destination:5042});
  add('bridge','pt','Bridge de 0,01 '+token+' para '+chain+' usando Circle',{...e,amount:'0.01',wallet:'circle'});
  add('bridge','en','Send 11 '+token+' to '+chain+' via Gateway',{...e,amount:'11',wallet:'gateway',missing:'gateway'});
  add('bridge','pt','Transfira 1 '+token+' para '+chain+' no endereço '+addr(51),{...e,to:addr(51),amount:'1'});
}
for(const [amount,token] of cases){
  const x=addr(12),y=addr(21),rows=[x,y],pt=amount.replace('.',',');
  const e={token,rows,first:amount,op:'batch'};
  add('batch','pt','Envie '+pt+' '+token+' para cada endereço '+x+' e '+y,e);
  add('batch','en','Pay '+amount+' '+token+' each to '+x+' and '+y,e);
  add('batch','pt','Pague '+pt+' '+token+' para João, 2 para Maria e 1 para Pedro',{...e,rows:[x,y,addr(30)]});
  add('batch','en','Multisend '+amount+' '+token+' to '+x+'; 1 '+token+' to '+y,e);
  add('batch','pt','Multisend '+pt+' '+token+' para '+x+'; 2 '+token+' para '+x,{...e,rows:[x,x],duplicates:[1,2]});
  add('batch','en','Batch '+amount+' '+token+' to '+x+'; 3 '+(token==='EURC'?'USDC':'EURC')+' to '+y,{rows,op:'batch',missing:'mixed'});
  add('batch','en','Split '+amount+' '+token+' between '+x+' and '+y,amount==='0.000001'||amount==='0.00000001'?{error:'amount'}:{rows,op:'batch',token,total:amount});
}
for(const [amount,token,output] of cases){
  add('compound','pt','Troque '+amount+' '+token+' por '+output+' e depois envie para João',{op:'swap',amount,token,output,next:'envie para João'});
  add('compound','en','Swap '+amount+' '+token+' to '+output+' then split between Maria and João',{op:'swap',amount,token,output,next:'split between Maria and João'});
  add('compound','pt','Simule uma bridge de '+amount+' '+token+' para Base e depois divida entre cinco pessoas',{op:'bridge',amount,token,simulation:true,next:'divida entre cinco pessoas'});
}
for(const op of ['swap','bridge','batch']){
  for(const [lang,phrase,action] of [['en','Track my','track'],['pt','Acompanhe minha','track'],['pt','Cancele','cancel'],
    ['en','Cancel','cancel'],['pt','Recupere a','track'],['en','Check status for','track'],['pt','Verifique o status da','track'],
    ['en','Show the receipt for','track'],['pt','Mostre o recibo do','track'],['en','Recover pending','track']])
    add('recovery',lang,phrase+' '+op,{previous:op,action});
}
for(const term of ['swap','bridge','multisend','slippage','USDC','EURC','Circle','Gateway','Capital Hub','CCTP']){
  add('language','pt','Como funciona '+term+'?',{action:'discussion'});
  add('language','en','What is '+term+'?',{action:'discussion'});
  add('language','pt','Outro assunto, vamos falar sobre '+term+'.',{previous:'swap',action:'topic'});
}
