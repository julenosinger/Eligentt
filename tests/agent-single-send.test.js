import {it,expect} from 'vitest';
import {setup,contacts} from './fixtures/agent-route-context.mjs';

const target='0x01dE545e8Fea5EcAAb78eC2C09E6D98117f7687d';
const command=(value,token='usdc')=>'send '+value+' '+token+' to '+target;

async function single(env,text,amount,token='USDC',address=target){
  const {A,F,w,chat,submit,external,say}=env;
  const html=await say(text);
  const d=chat.draft;
  expect(A.classify(text,null)).toBeNull();
  expect(d).toMatchObject({op:'payment',amount,token,recipient:{address},source:5042});
  expect(d.calendar).toBeUndefined();
  expect(d.submitted).toBeUndefined();
  expect(d.wallet).not.toBe('personal');
  expect(chat.operationId).toBeUndefined();
  expect(w.AutonomaConversation.reviewable(d,d.id,d.rev)).toBe(true);
  expect(html).toContain('Authorize via AI Smart Wallet');
  expect(html).not.toMatch(/batch|multisend|schedule|add recipient|edit payments|choose.*wallet/i);
  expect(submit).not.toHaveBeenCalled();
  expect(external).not.toHaveBeenCalled();
  expect(w.AgentAuthorization.reserve).not.toHaveBeenCalled();
  return F.atomic(d.amount,F.units[token]);
}
for(const [comma,decimal,atoms] of [
  ['0,02','0.02',20000n],['0,01','0.01',10000n],['0,10','0.1',100000n],['1,50','1.5',1500000n],
  ['10,25','10.25',10250000n],['0,000001','0.000001',1n],['10,50','10.5',10500000n],
  ['9007199254740993,000001','9007199254740993.000001',9007199254740993000001n]
]){
  for(const input of [comma,comma.replace(',','.')])it('reviews a single payment for '+input+' USDC',async()=>{
    expect(await single(setup(),command(input),decimal)).toBe(atoms);
  });
}
it('keeps whole units in the same review',async()=>{
  expect(await single(setup(),command('1'),'1')).toBe(1000000n);
});
for(const verb of ['envie','mande','transfira','pague'])it(verb+' keeps one destination and the exact amount',async()=>{
  expect(await single(setup(),verb+' 0,02 usdc para '+target,'0.02')).toBe(20000n);
});
for(const [token,value] of [['EURC','0.000001'],['cirBTC','0.00000001']]){
  it('accepts one atom of '+token+' with either separator',async()=>{
    for(const text of [value,value.replace('.',',')])expect(await single(setup(),command(text,token),value,token)).toBe(1n);
  });
}
it('resolves an existing named recipient without turning a decimal into a list',async()=>{
  expect(await single(setup(),'pague 0,02 EURC para João','0.02','EURC',contacts[0].addr)).toBe(20000n);
});
it('keeps the named row parser and the classifier aligned on real separators',()=>{
  const {parse}=setup();
  for(const delimiter of [', ', ',', ' e ',' and ',' e pague ',' and send ','; ','\n']){
    const o=parse('Pague 0,02 USDC para João'+delimiter+'0,01 USDC para Maria');
    expect(o.op).toBe('batch');
    expect(o.rows.map(r=>[r.addr,r.amount])).toEqual([[contacts[0].addr,'0.02'],[contacts[1].addr,'0.01']]);
  }
});
it('routes true recipient lists, explicit batches and distributions independently',()=>{
  const {A}=setup();
  for(const msg of ['Multisend 0,02 USDC to '+target,command('0,02')+', 1 USDC to '+contacts[0].addr,
    'send 0,02 USDC each to João and Maria','Split 0.04 USDC between João and Maria']){
    expect(A.classify(msg)).toBe('batch');
  }
});
for(const text of ['Swap 0,02 USDC to EURC','Bridge 0.02 USDC from Arc to Base',
  'Multisend 0.02 USDC to '+contacts[0].addr+'; 1 USDC to '+contacts[1].addr]){
  it('does not edit the previous '+text.split(' ')[0]+' when given an explicit payment',async()=>{
    const env=setup();await env.say(text);
    const prev=env.chat.operations.find(o=>o.id===env.chat.operationId);
    expect(prev).toBeDefined();
    await single(env,command('0,02'),'0.02');
    expect(prev.paused).toBe(true);
    expect(env.chat.operations).toHaveLength(1);
  });
}
it('only retains the schedule when explicitly requested',async()=>{
  const env=setup();
  expect(await env.say(command('0,02')+' tomorrow at 10:30')).toContain('Authorize schedule');
  const previous=env.chat.draft;
  expect(previous.calendar.startAt).toBeTruthy();
  await single(env,command('0,02'),'0.02');
  expect(env.chat.draft.id).not.toBe(previous.id);
});
it('preserves the boundary between inquiries, simulations and a real review',async()=>{
  const env=setup();
  for(const text of ['How do I send 0,02 USDC to '+target+'?','simulate '+command('0,02'),'do not '+command('0,02')]){
    expect(String(await env.say(text))).not.toContain('Authorize via AI Smart Wallet');
  }
  expect(env.submit).not.toHaveBeenCalled();
});
it('does not round, merge or authorize invalid amounts',async()=>{
  for(const input of ['0,0000001','-0,02','0,00','0,,02','0,02.01','0,02 and 0,03']){
    const env=setup();
    const result=await env.say(command(input));
    expect(String(result)).not.toContain('Authorize via AI Smart Wallet');
    expect(env.chat.draft?.amount).toBeUndefined();
    expect(env.submit).not.toHaveBeenCalled();
  }
});

it('never drops a named payee next to an address or assumes how to divide one amount',async()=>{
  for(const list of ['João and Maria','João, '+target,target+' e Maria']){
    const env=setup(),text='send 0,02 USDC to '+list;
    expect(env.A.classify(text)).toBe('batch');
    expect(await env.say(text)).toContain('Enter recipients or attach');
    expect(env.chat.draft).toBeUndefined();
    expect(env.submit).not.toHaveBeenCalled();
  }
});
it('resolves both mixed recipients for explicit equal amounts or separate rows',()=>{
  const {parse}=setup();
  const common=parse('Send 0,02 USDC each to João and '+target);
  expect(common.rows.map(r=>[r.addr,r.amount])).toEqual([[contacts[0].addr,'0.02'],[target,'0.02']]);
  const separate=parse('Send 0,02 USDC to '+target+', 0,03 USDC to João');
  expect(separate.rows.map(r=>[r.addr,r.amount])).toEqual([[target,'0.02'],[contacts[0].addr,'0.03']]);
});
it('retains an exact registered name that contains a conjunction',async()=>{
  const env=setup();
  env.w.RecipientRegistry.list=()=>[...contacts,{name:'João e Filhos',addr:target}];
  await single(env,'pague 0,02 USDC para João e Filhos','0.02');
});
