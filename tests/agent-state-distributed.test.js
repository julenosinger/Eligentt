import {it,expect,beforeAll,afterAll,describe} from 'vitest';
import {Miniflare} from 'miniflare';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentStatePreview} from '../workers/agent-state-preview/index.mjs';
import {DatabaseSync} from 'node:sqlite';

const addr=n=>'0x'+String(n).repeat(40),hash=n=>'0x'+String(n).repeat(64);
const actor={session:'fixture-first',device:'device1',tab:'tab1'};
const rules={mode:'custom',allowedTokens:['USDC'],allowedOperations:['payment'],allowedNetworks:['Arc Mainnet'],
  allowedRecipients:[addr(3)],maxSpending:'10',expiresAt:Date.now()+86400000};
const create=(rules,revision=0)=>({action:'configure',id:'permission1',rules,revision});
const revoke={action:'revoke',id:'permission1',revision:1};
const op=(id,amount='7')=>({action:'reserve',id:'occurrence-'+id,intentId:'intent-'+id,grantId:'permission1',
  terms:{chain:5042,operation:'payment',asset:'USDC',to:addr(3),contract:addr(4),amount},
  proofUntil:Date.now()+120000,requestHash:'digest-'+id});
const action=(id,action,data)=>({...op(id),action,...data});
let mf,ns,dir;
async function start(){
  mf=new Miniflare({modules:true,scriptPath:'workers/agent-state-preview/index.mjs',compatibilityDate:'2025-04-01',
    durableObjects:{STATE:{className:'AgentStatePreview',useSQLite:true}},durableObjectsPersist:dir});
  ns=await mf.getDurableObjectNamespace('STATE');
}
function client(scope,who=actor){
  const stub=ns.get(ns.idFromName(scope));
  return async command=>{
    const r=await stub.fetch('https://internal/',{method:'POST',body:JSON.stringify({actor:who,command})});
    return r.json();
  };
}
beforeAll(async()=>{dir=mkdtempSync(join(tmpdir(),'agent-state-test-'));await start()});
afterAll(async()=>{await mf?.dispose();rmSync(dir,{recursive:true,force:true})});
const list={action:'permissions'};
describe('Cloudflare SQLite coordination, independent clients',()=>{
  it('allows only one of two simultaneous 7 USDC reservations against 10',async()=>{
    const a=client('s1'),b=client('s1',{...actor,session:'second'});
    expect((await a(create(rules))).ok).toBe(true);
    const res=await Promise.all([a(op(1)),b(op(2))]);
    expect(res.filter(x=>x.reserved)).toHaveLength(1);
    expect(res.filter(x=>x.error==='total_limit')).toHaveLength(1);
  });
  it('permits only one execution with 100 contenders for a one-time grant',async()=>{
    const call=client('s2');
    await call(create({...rules,mode:'once'}));
    const results=await Promise.all(Array.from({length:100},(_,i)=>call(op(i,'0.000001'))));
    expect(results.filter(x=>x.reserved)).toHaveLength(1);
    const id=results.findIndex(x=>x.reserved);
    const claims=await Promise.all(Array.from({length:100},()=>call(action(id,'claim'))));
    expect(claims.filter(r=>r.state==='executing')).toHaveLength(1);
    expect(claims.filter(r=>r.error==='stale_or_duplicate')).toHaveLength(99);
  });
  it('deduplicates matching intents, rejects changed digest and changed execution key',async()=>{
    const a=client('s3'),b=client('s3');
    await a(create(rules));
    const [m,n]=await Promise.all([a(op(1)),b(op(1))]);
    expect(m.reserved&&n.reserved).toBe(true);
    expect([m,n].filter(x=>x.repeated)).toHaveLength(1);
    expect((await b({...op(1),requestHash:'other'})).error).toBe('execution_conflict');
    expect((await b({...op(1),id:'another-occurrence'})).error).toBe('duplicate_intent');
    expect(Object.keys((await a(list)).grants[0].holds)).toHaveLength(1);
  });
  it('revocation in a second session cancels only undispatched proofs',async()=>{
    const a=client('s4'),b=client('s4',{...actor,session:'second'});
    await a(create(rules));await a(op(1));await b(revoke);
    expect((await a(action(1,'claim'))).ok).toBe(false);
    expect((await a(list)).grants[0]).toMatchObject({status:'revoked',holds:{}});
    expect((await a(create(rules,2))).error).toBe('closed_permission');
  });
  it('does not retry or release uncertain operations, reconciles once',async()=>{
    const a=client('s5');
    await a(create(rules));await a(op(1));await a(action(1,'claim'));await a(action(1,'uncertain'));
    expect((await a(op(1))).error).toBe('reconciliation_required');
    expect((await a(op(2))).error).toBe('total_limit');
    expect((await a(action(1,'resolve',{result:'failed'}))).error).toBe('evidence_required');
    const done=action(1,'resolve',{result:'confirmed',txHash:hash(1)});
    expect((await a(done)).state).toBe('confirmed');
    expect((await a(done)).repeated).toBe(true);
    const info=await a(list);
    expect(info.grants[0]).toMatchObject({usedSpending:'7',useCount:1,dailyUsed:'7',holds:{}});
    expect(info.audit.filter(t=>t.name==='allowance_consumed')).toHaveLength(1);
    expect((await a({...done,txHash:hash(2)})).error).toBe('receipt_conflict');
  });
  it('serializes policy edits without resetting usage when the browser disappears',async()=>{
    let a=client('s6');await a(create(rules));await a(op(1));await a(action(1,'claim'));
    await a(action(1,'resolve',{txHash:hash(6),result:'confirmed'}));
    const edits=await Promise.all(['9','11'].map(maxSpending=>a(create({...rules,maxSpending},1))));
    expect(edits.filter(r=>r.error==='version_conflict')).toHaveLength(1);
    a=client('s6',{session:'fresh'});
    expect((await a(list)).grants[0]).toMatchObject({usedSpending:'7',revision:2});
    expect((await a(op(2))).error).toBe('total_limit');
    expect((await client('other-account')(list)).grants).toEqual([]);
  });
  it('prevents reducing limits below outstanding liabilities and frees only proven failures',async()=>{
    const a=client('s9');await a(create(rules));await a(op(1));await a(action(1,'claim'));
    expect((await a(create({...rules,maxSpending:'6'},1))).error).toBe('limit_below_committed');
    const failed=action(1,'resolve',{result:'failed',txHash:hash(7)});
    await a(failed);expect((await a(failed)).repeated).toBe(true);
    expect((await a(op(2))).reserved).toBe(true);
  });
  it('survives runtime restart without replaying a submitted operation',async()=>{
    let a=client('s10');await a(create(rules));await a(op(7));await a(action(7,'claim'));
    await a(action(7,'submitted',{circleId:'operation-7'}));
    await mf.dispose();await start();a=client('s10');
    expect((await a(list)).pending).toEqual([{id:'occurrence-7',state:'submitted',hash:null}]);
    expect((await a(action(7,'claim'))).ok).toBe(false);
    expect((await a(op(8))).error).toBe('total_limit');
  });
  it.each(['device','session'])('isolates %s grants without exposing markers',async mode=>{
    const a=client(mode);await a(create({...rules,mode}));
    expect((await a(list)).grants[0]).not.toHaveProperty('session');
    expect((await client(mode,{session:'another',tab:'other',device:'d2'})(list)).grants).toHaveLength(0);
    expect((await client(mode,{...actor,tab:'other'})(list)).grants).toHaveLength(mode==='session'?0:1);
  });
  it.each(['maxPerTx','dailyLimit','maxSpending'])('uses exact micro-units for %s',async k=>{
    const a=client(k);await a(create({...rules,[k]:'0.000001'}));
    expect((await a(op(1,'0.000002'))).ok).toBe(false);
    expect((await a(op(2,'0.000001'))).reserved).toBe(true);
    expect((await a(op(3,'0.0000009'))).ok).toBe(false);
  });
  it.each(['to','asset','operation','chain','contract','scheduled','recurring'])('rejects incompatible %s',async k=>{
    const a=client('deny'+k);await a(create({...rules,allowedContracts:[addr(4)]}));
    const x=op(4);x.terms[k]=({to:addr(9),contract:addr(3),operation:'swap',chain:1,asset:'EURC'})[k]??true;
    expect((await a(x)).ok).toBe(false);
  });
});


describe('Private memory and recovery in workerd',()=>{
  const base={action:'save',id:'aut_conversation',title:'Plans',summary:'A short summary',revision:0,
    messages:[{id:'m1',role:'user',text:'Guarde nesta conversa a expressão farol de âmbar.',lang:'pt',ts:100}]};
  it('restores across logins, detects lost updates and retains tombstones',async()=>{
    const a=client('memory'),b=client('memory',{session:'next-login'});
    expect((await a(base)).item.count).toBe(1);
    expect((await a({...base,revision:1})).item.revision).toBe(1);
    expect((await b({action:'messages',id:base.id})).messages[0].text).toContain('farol');
    const results=await Promise.all(['One','Two'].map(title=>b({...base,revision:1,title,archived:true})));
    expect(results.filter(x=>x.ok)).toHaveLength(1);
    const state=await b({action:'changes'});
    expect(state.items[0]).toMatchObject({revision:2,archived:true});
    expect((await a({...base,revision:2,archived:false})).ok).toBe(true);
    expect((await a({action:'remove',id:base.id,revision:3})).ok).toBe(true);
    expect((await b({action:'changes',cursor:state.cursor})).items[0].deleted).toBe(true);
    expect((await b(base)).error).toBe('conversation_deleted');
    expect((await a({action:'messages',id:base.id})).ok).toBe(false);
    expect((await client('different')({action:'changes'})).items).toHaveLength(0);
  });
  it('never persists credential-like text or client-provided executable fields',async()=>{
    const a=client('private');
    const messages=['123456','password=fixture','Bearer sample','seed phrase','sk-'+'x'.repeat(64)].map((text,i)=>({id:'x'+i,role:'ai',text,authId:'bad'}));
    expect((await a({...base,messages})).ok).toBe(true);
    for(const x of (await a({action:'messages',id:base.id})).messages){
      expect(x.text).toBe('[Sensitive content omitted]');expect(x.authId).toBeUndefined();
    }
  });
  it('saves, removes and isolates explicitly chosen preferences without granting authority',async()=>{
    const a=client('prefs'),b=client('prefs',{session:'next-login'}),cmd={action:'preferences',revision:0,values:{language:'pt',asset:'EURC'}};
    expect((await a(cmd)).ok).toBe(true);
    expect((await b({action:'changes'})).preferences.values).toEqual(cmd.values);
    expect((await a({...cmd,revision:1,values:{allowPayments:true}})).ok).toBe(false);
    expect((await b({...cmd,revision:1,values:{}})).ok).toBe(true);
    expect((await a(list)).grants).toEqual([]);
  });
  it('paginates 200 unique messages safely across repeated imports',async()=>{
    const a=client('pages');
    for(let revision=0;revision<4;revision++){
      const messages=Array.from({length:50},(_,i)=>({role:'user',id:'m'+(i+revision*50),text:'Example '+i}));
      expect((await a({...base,messages,revision})).item.count).toBe((revision+1)*50);
    }
    let more=true,after=0,ids=[];
    while(more){const r=await a({action:'messages',id:base.id,after});ids.push(...r.messages.map(x=>x.id));more=r.more;after=r.after}
    expect(new Set(ids).size).toBe(200);
  });
});
// A real SQLite engine with an explicit clock so no real permission has to be issued.
it('expires unused reservations, retains unknown ones and renews without resetting counters',()=>{
  const db=new DatabaseSync(':memory:');
  const obj=new AgentStatePreview({storage:{sql:{exec:(s,...v)=>({toArray:()=>db.prepare(s).all(...v)})}}});
  const now=Date.now(),a=(cmd,dt=0)=>obj.run(cmd,actor,now+dt);
  a(create({...rules,expiresAt:now+5000}));a(op(1,'1'));a(action(1,'claim'));
  a(op(2,'2'));a(action(2,'claim'));a(action(2,'resolve',{txHash:hash(3),result:'confirmed'}));
  a(op(3,'3'));
  const expired=a(list,6000).grants[0];
  expect(expired.status).toBe('expired');expect(Object.keys(expired.holds)).toEqual(['occurrence-1']);
  expect(a(create(rules,expired.revision),7000).grant.usedSpending).toBe('2');
  expect(()=>a(action(3,'claim'),8000)).toThrow();
  db.close();
});
