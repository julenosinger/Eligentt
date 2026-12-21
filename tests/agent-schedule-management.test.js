import {describe,it,expect,vi,afterEach,beforeEach} from 'vitest';
import {readFileSync} from 'node:fs';
const now=Date.parse('2026-12-20T12:53:00Z'),zone='America/Sao_Paulo';
const address=n=>'0x'+String(n).repeat(40);
const people=['Juleno','Maria','João','John','Fornecedor Alfa'].map((name,i)=>({name,id:'c'+i,addr:address(i+1),chainId:5042}));
let w,F,C,M,chat,one,all,engine,ctx;
const say=text=>C.respond(text,ctx);
function reset(row=one){
  chat=ctx.chat={draft:{scope:F.scope(),op:'payment',submitted:row.intentId,calendar:row.calendar}};
  all=[structuredClone(row)];
}
beforeEach(()=>{
  vi.useFakeTimers();vi.setSystemTime(now);
  w={addEventListener(){},location:{origin:'https://fixture.invalid'},__App:{walletAddress:address(7)},
    SettingsStore:{getTimezone:()=>zone},AuthManager:{getProfile:()=>({id:'fixture'}),isAuthenticated:()=>true},
    CircleAgent:{peekAddress:()=>address(8)},RecipientRegistry:{list:()=>people,refresh(){}},
    AgentScheduleExecutor:{scheduleProgress:r=>r.log}};
  engine={getAll:()=>all,reload(){},individual:r=>!r.documentPayment,update:vi.fn(),create:vi.fn()};
  for(const name of ['agentFinance','autonomaConversation','agentScheduleManagement'])
    new Function('window','ScheduleEngine',readFileSync('shared/'+name+'.js','utf8'))(w,engine);
  F=w.AgentFinance;C=w.AutonomaConversation;M=w.AgentScheduleManagement;
  const nextRun='2026-12-21T18:30:00.000Z';
  one={scope:F.scope(),id:'SCH-AIW-original',intentId:'AIW-original',type:'payment',createdBy:'aiwallet',agentAddress:address(8),
    amount:'0.02',token:'USDC',address:address(1),nextRun,created:new Date(now).toISOString(),status:'Active',name:'payment',
    calendar:{zone,startAt:nextRun,freq:'once',date:Date.UTC(2026,11,21),minute:930}};
  ctx={current:()=>true,mark:vi.fn(),schedules:()=>all};
  reset();
});
afterEach(()=>{vi.useRealTimers();expect(engine.update).not.toHaveBeenCalled();expect(engine.create).not.toHaveBeenCalled();});

// Human-authored utterances grouped by the expected semantic result. Each
// phrase is passed through the application's real conversation entry point.
const corpus={
 '17:00/0.05':[
  'na verdade muda para as 17 horas e coloca 0,05','Muda para as 17 e coloca 0,05.',
  'Troque o valor para 0.05 USDC e deixe às 17h','Make it 0.05 USDC at 5 PM',
  'Change this payment to 0.05 at 17:00','Coloca 0,05 às 17h','Ajusta esse pagamento para as 17h, valor 0,05',
  'Na verdade, mude pra 17:00 e coloque 0.05','Set amount to 0.05 and time to 17:00',
  'Reagenda para amanhã 17h com 0,05 USDC','Please move this to 5 pm and change the amount to 0.05',
  'Muda pra 5 pm e coloca 0.05','Edit the amount to 0.05, 17h','Corrija para 0,05 USDC às 17',
  'Troca para 0,05 e muda o horário para 17h','Para amanhã, ajusta o valor para 0,05 às 17h'],
 '17:00':[
  'Muda para as 17 horas.','troca o horairo pra 17h','Change the scheduled payment to 5 PM.',
  'Pode mudar esse pagamento para as 17?','Altere o horário para 17:00','Muda esse agendamento às 17h',
  'Ajusta a hora para 17','Deixa pra amanhã às 5 da tarde','Reagende para as 17 horas','Quero remarcar para 17h',
  'Change it to tomorrow at 5 PM.','Move this transfer to 17:00 please','Could you set the time to 5 pm?',
  'Make it 5pm','Switch to 5 PM tomorrow','Update the scheduled payment time to 17:00',
  'Can you reschedule this for tomorrow at 5 PM','Shift the payment to 5 pm','Na verdade, change it to 17h',
  'Passa pra 17h de amanhã','Reagenda o pagamnto do Juleno para 17h','Edit SCH-AIW-original to 5 pm',
  'TROQUE O HORÁRIO PARA 17:00','Mude esse para amanhã 17h','Eu preciso mudar pra 17 horas',
  'Remarque a operação para 17:00','Troca apenas a hora para 17h','em vez disso coloca às 17'],
 '0.05':[
  'colca 0,05','Change the amount to 0.05 USDC.','troca o valor dele pra 0,05','Update the amount to 0.05',
  'Mude somente o valor para 0,05','Pode alterar para 0,05 USDC?','Coloque o valor de 0.05',
  'Ajuste o pagamento para 0,05 usdc','Na verdade troca pra 0.05','Set it to 0.05 USDC',
  'Please edit the payment amount to 0.05','Make it 0.05','Can you correct the amount to 0.05?',
  'Quero mudar o pagamnto do Juleno para 0,05 USDC','Deixa em 0,05 USDC','Muda o valor, coloca 0,05',
  'Replace the amount with 0.05','Corrija o valor para 0.05','Muda o amount pra 0,05',
  'Altere SCH-AIW-original para 0.05 USDC','Muda o pgto pra 0,05','Can you change it to 0.05?',
  'Por favor, ajuste esse valor para 0,05','Agora coloca 0.050000','Change the transfer to 0,05 usdc',
  'Modify the value to 0.05','Reajuste o valor para 0,05','Só muda o valor para 0.05 USDC'],
 '10': ['Troca o valor para 10 USDC.','Set amount to 10','Muda para 10 USDC','Change it to 10.00 USDC'],
 '1':['troca o valor dele pra 1','Coloca um valor de 1','Make it 1 USDC','Ajuste o valor para 1,00'],
 friday:[
  'passa pra sexta','Muda para sexta-feira','Move this payment to Friday','Reschedule this payment for next Friday.',
  'Coloca para o dia 25','Muda esse agendamento para o dia 25.','Deixe para 25 de dezembro',
  'Please shift to December 25, 2026','Reagende para 2026-12-25','Remarcar para 25/12/2026',
  'Mude a data para sexta feira','Poderia trocar para a próxima sexta?','Can you move it to friday please',
  'Change date to 25 December 2026','Troque a data para dia 25','Mude o dia para 25 de dezembro de 2026',
  'Reagenda o pagamento de Juleno para sexta','Passa o pagamento pra próxima sexta-feira'],
 'fri16':['Coloca para sexta-feira às 16h.','Muda para sexta às 16h','Reschedule to Friday at 4 PM',
  'Move to DecEMBER 25 at 16:00','Troca para 25/12/2026 às 16 horas','Altere para a próxima sexta 16h00',
  'Ajuste para dia 25, às 16','Reagende para o dia 25 às 4 da tarde'],
 'late':['Adia esse pagamento por duas horas.','adia ele em 2h','Postpone the payment by two hours.',
  'Adie por duas horas','Adiar em 2 horas','Could you delay this transfer by 2 hours?',
  'Push back the payment two hours','Atrase em duas horas','Adie o pagamento do Juleno em 2h','Move it 2 hours later'],
 'early':['Antecipa o pagamento em 30 minutos.','Antecipa 30 minutos.','Bring forward by 30 minutes',
  'Antecipe esse pagamento por 30 min','Move it 30 minutes earlier','Antecipar em 30 minutos'],
 'plus2d':['Postpone it by two days.','Adie o pagamento por dois dias','Atrasar por 2 dias','Delay this two days'],
 'in2':['Execute daqui a duas horas','Deixa para daqui a 2 horas','Run in 2 hours','Reagenda pra daqui a duas horas'],
 'nextMonth':['Passa para o próximo mês','Move to next month','Reagende para o próximo mês','Mude a data para o mês que vem'],
 'end':['Troca para o último dia do mês','Move to the last day of the month','Reagende para o último dia deste mês'],
 'maria':['Muda o destinatário para Maria.','Change the recipient to Maria','Troca o endereço para Maria',
  'Update the destination to Maria','Altera o beneficiário para Maria','Switch the recipient to Maria',
  'Troca para esse endereço '+address(2),'Change the address to '+address(2),'Coloque o destinatário como Maria',
  'Replace recipient with Maria','Altere o recebedor para Maria','Muda para '+address(2)],
 pause:[
  'Pausa esse pagamento.','Pause this scheduled payment.','Pause o pagamento do Juleno.',
  'Pausar meu pagamento de amanhã','Suspende esse agendamento','Coloca o pagamento em pausa',
  'Pode pausar o de 0,02?','Coloque em pausa','Pause the transfer','Place it on hold',
  'Suspend the payment for Juleno','Pause my schedule','Suspend this one please','Could you pause it?',
  'Pausa ele aí','Quero suspender o pagamento','Pause SCH-AIW-original','Pausa o agendmento',
  'Pausar as transferências de amanhã','Freeze this payment','Pausa o das 15h30','Pause Juleno’s payment',
  'Por favor, pause esse pgto','Pausa o último que agendei','Pause my next payment','Hold this payment for me'],
 resume:[
  'Reativa o pagamento do Juleno.','Resume this scheduled payment','Retome esse pagamento','Reativar o agendamento',
  'Despausa ele','Quero reativar o de amanhã','Resume my transfer','Reactivate this payment',
  'Unpause it please','Retoma o das 15h30','Reative o pagamento de amanhã','Resume SCH-AIW-original',
  'Restart that scheduled payment','Despause o agendamento','Resume the 0.02 USDC payment',
  'Pode retomar esse?','Por favor, retome o pagamento','Reactivate Juleno’s scheduled payment',
  'Retomar pagamento pausado','Reative meu pgto','Unpause this schedule','Resume my paused payment'],
 cancel:[
  'Cancela o pagamento de amanhã.','Cancel tomorrow’s payment.','cancela o agendmento','Cancele o pagamento do Juleno',
  'Quero cancelar o agendamento','Desmarcar o pagamento','Cancele esse aqui','Cancel the upcoming payment',
  'Cancel Juleno’s transfer','Cancel SCH-AIW-original','Delete my scheduled payment','Cancel that scheduled transfer',
  'Please cancel the 0.02 USDC payment','Quero desmarcar o de amanhã','Exclua o agendamento','Cancel my next payment',
  'Por favor cancele o das 15:30','Cancel this one','Cancela o pagamento que agendei por último',
  'Pode cancelar o pagamento de 0,02 usdc?','Desmarque essa transferência agendada','Remove this scheduled payment',
  'Cancel the payment to Juleno','Cancel the scheduled payment at 15:30','Delete that schedule'],
 now:[
  'Execute esse pagamento agora.','Execute this scheduled payment now.','Antecipe esse pagamento para agora.',
  'Execute agora','Run this payment right away','Execute my schedule immediately','Execute it now',
  'Pague o Juleno agora em vez de amanhã.','Pay Juleno now instead of tomorrow','Paga esse pagamento agora',
  'Quero executar o pagamento de amanhã agora','Run the scheduled transfer now','Executar agora o de 0,02 USDC',
  'Can you execute that payment now?','Antecipar para agora','Execute SCH-AIW-original now',
  'Please bring forward this payment to now','Process this scheduled payment now','Faça esse pagamento agora'],
 list:[
  'Quais pagamentos estão agendados para hoje?','Quanto tenho agendado para amanhã?','Mostre meus próximos pagamentos.',
  'Quais pagamentos estão pausados?','Mostre os pagamentos que falharam.','Show my upcoming payments.',
  'How much am I scheduled to pay this month?','Quais pagamentos tenho hoje?','Quais pagamentos tenho amanhã?',
  'Mostre a agenda da próxima semana.','Quanto tenho agendado para dezembro?','Quanto vou enviar para Juleno este mês?',
  'Quais pagamentos falharam?','Mostre as próximas cinco transações.','Show me my next five payments',
  'List scheduled payments','Which payments are paused?','How much will I pay tomorrow?',
  'Me mostre a agenda de hoje','What payments are coming up?','Mostra os agendamentos cancelados',
  'Mostre os pagamentos concluídos','Show processing payments','Give me this month’s scheduled payments',
  'Quero ver minha agenda','List my future transfers','Quais agendamentos para segunda?',
  'Quanto tenho programado para amanhã?','Show payments due this week','Show schedules for next week',
  'Show my agenda','List scheduled transfers to Juleno','Qual o total agendado para amanhã?',
  'Quanto tenho agendado este mês?','Show paused schedules','Mostre os pagamentos em processamento',
  'Quais são as próximas transações?','Me mostra os pagamentos de dezembro','List payments scheduled for Monday',
  'Quanto vou pagar para Juleno amanhã?','Mostre agendamentos de 21/12/2026','Which payments failed?',
  'Mostre o pgto agendado para 15h30','Lista os pagamentos para amanhã','What am I scheduled to pay today?',
  'Check my upcoming payments','Which transfers are scheduled this month?','What is scheduled for tomorrow?'],
 details:[
  'Qual foi o último pagamento que agendei?','Quando é esse pagamento?','Mostra os detalhes desse pagamento',
  'What is the status of this payment?','Check scheduled payment status','Status do agendamento',
  'Show my last scheduled payment','Details for SCH-AIW-original','Qual o status do pagamento do Juleno?',
  'Show the latest scheduled payment','When is my next payment?','Detalhes do pagamento agendado','SCH-AIW-original'],
 history:[
  'Por que esse pagamento falhou?','Why did this payment fail?','Show schedule history','History of this scheduled payment',
  'Histórico desse agendamento','Mostre o histórico do pagamento','Qual o motivo da falha desse pagamento?',
  'Show the history of SCH-AIW-original','Why has my scheduled payment failed?','Porque esse pagamento falhou?'],
 prompt:['Muda o pagamnto do juleno','Muda esse pagamento para amanhã.','muda pra amanha','Altere esse agendamento',
   'Edit this scheduled payment','Move it to tomorrow','Muda o agendamento','Change this payment'],
};
const expected={
  '17:00/0.05':['2026-12-21T20:00:00.000Z','0.05'],'17:00':['2026-12-21T20:00:00.000Z'],
  friday:['2026-12-25T18:30:00.000Z'],fri16:['2026-12-25T19:00:00.000Z'],
  late:['2026-12-21T20:30:00.000Z'],early:['2026-12-21T18:00:00.000Z'],plus2d:['2026-12-23T18:30:00.000Z'],
  in2:['2026-12-20T14:53:00.000Z'],nextMonth:['2027-01-21T18:30:00.000Z'],end:['2026-12-31T18:30:00.000Z']
};
describe('Existing scheduled payment · bilingual requests',()=>{
  it('resolves the intended action against a persisted record and preserves all untouched terms',async()=>{
    const failures=[];
    const phrases=Object.values(corpus).flat();
    expect(new Set(phrases).size).toBe(phrases.length);
    for(const [kind,group] of Object.entries(corpus))for(const text of group){
      reset();
      if(['resume','history'].includes(kind))all[0].status=kind==='history'?'Failed':'Paused';
      const before=JSON.stringify(all);
      const msg=await say(text),p=chat.scheduleReview;
      const op=['pause','resume','cancel','now','list','details','history'].includes(kind)?kind:'edit';
      if(kind==='list'){
        if(M.classify(text,true)!=='list'||!ctx.mark.mock.lastCall?.includes('schedules')||p&&p.kind!=='list')failures.push([text,p?.kind,msg]);
      }else if(p?.kind!==op||p.id!==one.id)failures.push([text,p?.kind,msg]);
      else if(op==='edit'){
        const [time=one.nextRun,amount=Number(kind)?kind:one.amount]=expected[kind]||[];
        if(p.terms.amount!==amount||p.terms.calendar.startAt!==time||p.terms.address!==address(kind==='maria'?2:1)||
           p.terms.calendar.zone!==zone||!!p.prompt!==(kind==='prompt'))failures.push([text,p.terms,p.prompt]);
      }
      expect(JSON.stringify(all)).toBe(before);
      ctx.mark.mockClear();
    }
    console.log('Unique utterances',phrases.length);
    for(const [s,p] of failures)console.log('Mismatch',s,JSON.stringify(p));
    expect(failures).toEqual([]);
    expect(phrases.length).toBeGreaterThanOrEqual(300);
  },20000);
});

describe('Scoped selection and corrections across turns',()=>{
  function another(i,time,amount,addr=1,token='USDC'){
    const nextRun=new Date(time).toISOString();
    all.push({...one,id:'SCH-AIW-'+i,intentId:'AIW-'+i,amount,address:address(addr),token,
      created:new Date(now+i*1000).toISOString(),nextRun,calendar:{freq:'once',startAt:nextRun,zone}});
  }
  it('retains the edit across ordinal, amount, day and clock disambiguation',async()=>{
    for(const [reply,id] of [['O primeiro.','original'],['O segundo.','2'],['The third one','3'],
      ['O de 0,02.','original'],['O de sexta-feira.','3'],['O das 15h30.','original'],['The one at 10:00','2']]){
      reset();another(2,'2026-12-22T13:00Z','1');another(3,'2026-12-25T21:00Z','5');
      await say('Reagenda o pagamento do Juleno para 17h e coloca 0,05');
      expect(chat.scheduleReview.kind).toBe('select');
      await say(reply);
      const p=chat.scheduleReview;
      expect(p?.id,reply).toBe('SCH-AIW-'+id);
      expect(p.terms.amount).toBe('0.05');
      expect(p.terms.calendar.startAt).toBe(all.find(r=>r.id===p.id).nextRun.slice(0,10)+'T20:00:00.000Z');
    }
  });
  it('does not retarget a changed option or use the first of two identical rows',async()=>{
    another(2,one.nextRun,one.amount);
    await say('Cancele o pagamento do Juleno');
    await say('O de 0,02');
    expect(chat.scheduleReview.kind).toBe('select');
    all[0].scheduleVersion=2;
    await say('O primeiro');
    expect(chat.scheduleReview).toBeUndefined();
  });
  it('keeps edits provisional, corrects one field at a time and discards only the proposal',async()=>{
    await say('Muda o valor para 0.05');
    await say('Troca a hora para 17h');
    await say('Muda o destinatário para Maria');
    expect(chat.scheduleReview.terms).toMatchObject({address:address(2),amount:'0.05',calendar:{startAt:'2026-12-21T20:00:00.000Z'}});
    await say('Cancelar a edição');
    expect(chat.scheduleReview).toBeUndefined();expect(all[0]).toEqual(one);
  });
  it('retains the requested fields when an incomplete recipient is clarified in a later turn',async()=>{
    await say('Change the amount to 0.05 USDC');
    await say('Troca para esse endereço.');
    expect(chat.scheduleReview).toMatchObject({prompt:true,awaiting:'recipient',terms:{amount:'0.05'}});
    await say(address(2));
    expect(chat.scheduleReview.terms).toMatchObject({amount:'0.05',address:address(2),calendar:one.calendar});
    reset();await say('Troca o destinatário para um contato');
    await say('Maria');
    expect(chat.scheduleReview.terms).toMatchObject({amount:'0.02',address:address(2),calendar:one.calendar});
    await say('Mude o destinatário para '+address(2)+'1');
    expect(chat.scheduleReview.prompt).toBe(true);
    expect(chat.scheduleReview.awaiting).toBe('recipient');
  });
  it('does not guess a recipient from an unrelated discussion, two IDs or two similar contacts',async()=>{
    another(2,'2026-12-25T21:00Z','4',2);
    for(const q of ['What is this?', 'Change the theme', 'Troca o idioma','What is a scheduled payment?','Pause this recurring payment']){
      expect(await M.respond(q,ctx,chat.draft,C.translate('en')),q).toBeNull();
    }
    await say('Cancel SCH-AIW-original and SCH-AIW-2');
    expect(chat.scheduleReview).toBeUndefined();
    w.RecipientRegistry.list=()=>[...people,{name:'Maria Santos',addr:address(9),chainId:5042}];
    await say('Mude o destinatário para Maria');
    expect(chat.scheduleReview).toMatchObject({awaiting:'recipient',prompt:true});
    await say('Maria Santos');
    expect(chat.scheduleReview.terms.address).toBe(address(9));
  });
  it('selects a contact explicitly across languages even with an unrelated draft in context',async()=>{
    another(2,'2026-12-24T22:00Z','3',3);
    another(3,'2026-12-25T21:00Z','4',4);
    await say('Passa o pagamento do João para segunda-feira.');
    expect(chat.scheduleReview).toMatchObject({id:'SCH-AIW-2',terms:{calendar:{startAt:'2026-12-21T22:00:00.000Z'}}});
    await say("Move John's payment to tomorrow.");
    expect(chat.scheduleReview).toMatchObject({id:'SCH-AIW-3',terms:{calendar:{startAt:'2026-12-21T21:00:00.000Z'}}});
    all[2].status='Paused';
    await say("Resume John's payment.");
    expect(chat.scheduleReview).toMatchObject({kind:'resume',id:'SCH-AIW-3'});
  });
  it('filters by period, status, amount, recipient, id and asset and deduplicates rows',async()=>{
    another(2,'2026-12-21T14:00Z','2',2,'EURC');
    another(3,'2026-12-25T20:00Z','0.00000007',1,'cirBTC');
    another(4,'2027-01-06T20:00Z','1',1);
    another(5,'2026-12-21T16:00Z','3');all.at(-1).status='Cancelled';
    another(6,'2026-12-21T17:00Z','4');all.at(-1).status='Paused';
    another(7,'2026-12-21T15:00Z','5');all.at(-1).status='Failed';
    another(8,'2026-12-21T12:00Z','7');all.at(-1).log={status:'submitted'};
    another(9,'2026-12-21T09:00Z','8');all.at(-1).status='Completed';
    all.push(structuredClone(one));
    for(const [text,ids] of [
      ['Quanto tenho agendado para amanhã?',['2','original']],['Show scheduled payments for next week',['2','original','3']],
      ['Quanto tenho agendado para dezembro?',['2','original','3']],['Quanto vou enviar para Juleno este mês?',['original','3']],
      ['List upcoming payments for January 2027',['4']],['Which payments are paused?',['6']],
      ['Show failed payments',['7']],['Show cancelled payments',['5']],['List completed payments',['9']],
      ['Show processing payments',['8']],['List upcoming payments in EURC',['2']],
      ['Mostre os pagamentos de 0,02 USDC',['original']],['Show scheduled payments for Maria',['2']]]){
      await say(text);
      expect(chat.scheduleReview?.rows?.map(r=>r.id.split('-').at(-1)),text).toEqual(ids);
    }
    await say('Qual foi o último pagamento que agendei?');expect(chat.scheduleReview.id).toBe('SCH-AIW-9');
    await say('Pause SCH-AIW-original');expect(chat.scheduleReview).toMatchObject({id:one.id,kind:'pause'});
    await say('Cancel the payment for Alice');expect(chat.scheduleReview).toBeUndefined();
  });
  it('supports explicit timezone changes, year rollover, leap dates, and relative clocks',async()=>{
    for(const [q,iso] of [
      ['Mude o fuso para America/New_York','2026-12-21T20:30:00.000Z'],
      ['Set timezone to UTC','2026-12-21T15:30:00.000Z'],['Mude para o próximo ano','2027-12-21T18:30:00.000Z'],
      ['Reagenda para 29 de fevereiro de 2028 às 10h30 da manhã','2028-02-29T13:30:00.000Z'],
      ['Deixa para daqui a 45 minutos','2026-12-20T13:38:00.000Z']]){
      reset();await say(q);expect(chat.scheduleReview?.terms?.calendar.startAt,q).toBe(iso);
    }
  });
  it('rejects missing or repeated DST hours, past dates and conflicting changes',async()=>{
    for(const q of ['Mude para 19/12/2026','Mude para ontem','Remarque para 29/02/2027','Move it to 2027-03-14 at 02:30 America/New_York',
      'Move it to 2027-11-07 at 01:30 America/New_York','Change it to 1 or 2 USDC','Change the amount to 0.0000001 USDC',
      'Muda para 0 USDC','Muda para 2 EURC','Change the recipient to Unknown','Muda para 17','Move it to 25:88']){
      reset();await say(q);expect(chat.scheduleReview?.terms,q).toBeUndefined();
    }
  });
  it('does not reuse another scope, source, network, account, stale reply or ambiguous identity',async()=>{
    for(const fn of [()=>w.__App.walletAddress=address(6),()=>w.CircleAgent.peekAddress=()=>address(6),
      ()=>w.AuthManager.getProfile=()=>({id:'other'}),()=>w.AuthManager.isAuthenticated=()=>false,()=>all[0].scope='other']){
      reset();const saved={...w.__App},auth={...w.AuthManager},circle={...w.CircleAgent};
      fn();await say('Cancel tomorrow’s scheduled payment');expect(chat.scheduleReview).toBeUndefined();
      w.__App=saved;w.AuthManager=auth;w.CircleAgent=circle;
    }
    reset();ctx.clarifyPayment=async()=>{ctx.current=()=>false;return 'now';};
    await say('another scheduled payment later');expect(chat.scheduleReview).toBeUndefined();
  });
  it('leaves documents, terminal records, processing and unknown submissions read-only',async()=>{
    for(const patch of [{documentPayment:{terms:{}}},{status:'Completed'},{status:'Cancelled'},{status:'Failed'},
      {log:{status:'executing'}},{log:{status:'submitted'}},{log:{status:'execution_unknown'}}]){
      reset();Object.assign(all[0],patch);await say('Muda para as 17 horas');
      expect(chat.scheduleReview.kind).toBe('details');
    }
    reset();all[0].status='Paused';vi.setSystemTime(Date.parse(one.nextRun)+1);
    await say('Retome esse pagamento');expect(chat.scheduleReview.kind).toBe('overdue');
  });
  it('keeps the immediate, informational, draft and document routes independent',async()=>{
    for(const text of ['send 0,02 usdc to '+address(2),'paga 0,02 usdc pro Juleno daqui a 15 minutos',
      'quro q vc envie 0,02 usdc pra essa cartera '+address(1),'Show my balance','How can I cancel a schedule?',
      'Não cancele o pagamento','Cancel the batch','Mude a linha 2 do documento','Explain how to edit a schedule',
      'Change the swap to EURC','Cancel my invoice','Agende um pagamento de 1 USDC para Maria amanhã às 15h']){
      reset();expect(await M.respond(text,ctx,chat.draft,C.translate('pt')),text).toBeNull();
    }
    reset();delete chat.draft.submitted;
    expect(await M.respond('Schedule this payment for next Friday at 10.',ctx,chat.draft,C.translate('en'))).toBeNull();
    expect(await M.respond('Muda para as 17h',ctx,chat.draft,C.translate('pt'))).toBeNull();
    reset();delete chat.draft.calendar;
    expect(await M.respond('Na verdade muda para 0.05 USDC',ctx,chat.draft,C.translate('pt'))).toBeNull();
  });
});
