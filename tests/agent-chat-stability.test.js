import {it, expect, describe, vi, afterEach} from 'vitest';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const source=file=>readFileSync('shared/'+file+'.js','utf8');
const context=()=>{
  const location=new URL('http://localhost/');
  const identity=()=>JSON.stringify([location.origin,'owner','0xpersonal',5042]);
  const w={
    addEventListener:vi.fn(),
    AuthManager:{isAuthenticated:()=>true,getSessionToken:()=> 'synthetic',getProfile:()=>({id:'owner'})},
    AgentFinance:{identity,scope:()=>identity()+':0xcircle'},
    AgentMemory:{safe:()=>true,facts:()=>[]}
  };
  new Function('window',source('agentChatView'))(w);
  return {w,view:w.AgentChatView,location};
};
const message={role:'ai',mid:'file',ts:12,content:'Financial document · Local review'};
const document={...message,document:{requestId:'csv',rows:[{_amount:'0.02'}]},editedAt:10};
const chat=(...messages)=>({id:'aut_example',syncV:1,messages,ts:1,title:'Stability'});
const remote=(key='a',at=12)=>({key,at,id:'aut_example',title:'Stability',createdAt:1,messages:[
  {id:'file',text:message.content,ts:12,role:'ai'}
]});

describe('v3 local conversation snapshots',()=>{
  const {view}=context();
  const merge=(a,b,c)=>view.merge([a],[b],[c],new Set())[0];
  it('retains a new edit and an independent message from a second tab',()=>{
    const initial=chat(document);
    const edited=chat({...document,edits:{amount:'0.01'},editedAt:11});
    const other=chat(document,{role:'user',content:'Question',mid:'q',ts:13});
    for(const [a,b] of [[edited,other],[other,edited]]){
      const result=merge(initial,a,b);
      expect(result.messages.map(m=>m.mid)).toEqual(['file','q']);
      expect(result.messages[0].edits.amount).toBe('0.01');
      expect(merge(initial,a,result)).toEqual(result);
    }
  });
  it.each(['document','localFile','receipt','scheduleResult','batchId'])('never replaces local %s evidence with a remote marker',key=>{
    const stored={...message,[key]:key==='receipt'?{confirmed:true}:{state:'pdf'}};
    const result=view.merge([],[chat(message)],[chat(stored)],new Set());
    expect(result[0].messages).toEqual([stored]);
  });
  it('keeps different files with equal timestamps and the same public marker',()=>{
    const second={...document,mid:'two',document:{requestId:'another'}};
    expect(merge(chat(),chat(document),chat(second)).messages).toEqual([document,second]);
  });
  it('does not resurrect a confirmed deletion or delete a newly received chat',()=>{
    const old=chat(document),next={...chat(message),id:'aut_second'};
    expect(view.merge([old],[old],[next],new Set())).toEqual([next]);
    expect(view.merge([old],[],[old,next],new Set([old.id]))).toEqual([next]);
  });
  it.each(['draft','operations'])('refuses incompatible concurrent financial changes to %s',key=>{
    expect(()=>merge(chat(),{...chat(),[key]:{rev:2}},{...chat(),[key]:{rev:3}})).toThrow(/Concurrent/);
  });
  it('stabilizes unimported IDs by object without inventing an import ID',()=>{
    const row={ts:1};
    expect(view.id(row)).toBe(view.id(row));
    expect(view.id({...row})).not.toBe(view.id(row));
    expect(row.mid).toBeUndefined();
    expect(view.id(message)).toBe('file');
  });
  it('only treats an unresolved Circle address in the same authenticated scope as temporary',()=>{
    const {w,view}=context(),s=w.AgentFinance.scope();
    w.AgentFinance.scope=()=>w.AgentFinance.identity()+':';
    expect(view.temporary(s)).toBe(true);
    for(const text of ['owner','0xpersonal','5042'])expect(view.temporary(s.replace(text,'other'))).toBe(false);
    w.AuthManager.isAuthenticated=()=>false;
    expect(view.temporary(s)).toBe(false);
  });
});

it('retains expanded route details across removal of several fields and a status update',()=>{
  const {window:w}=new JSDOM('<section><p>A</p><p>B</p><details open><summary>View</summary>Pending</details></section>');
  try{
    new Function('window','Node',source('agentChatView'))(w,w.Node);
    const card=w.document.querySelector('section'),details=card.lastElementChild;
    const template=w.document.createElement('template');
    template.innerHTML='<details open><summary>View</summary>Checking</details>';
    w.AgentChatView.patch(card,template.content);
    expect(card.children.length).toBe(1);
    expect(card.firstChild).toBe(details);
    expect(details.open).toBe(true);
    expect(details.textContent).toBe('ViewChecking');
  }finally{w.close();}
});

describe('incremental memory delivery',()=>{
  afterEach(()=>vi.useRealTimers());
  function setup(initial=[]){
    vi.useFakeTimers();
    const {w,location}=context();
    const incoming=[],outgoing=[];
    const fetch=async(_,options)=>{
      const p=JSON.parse(options.body);
      outgoing.push(p);
      const value=p.action==='capabilities'?{memory:true}:incoming.shift()||{items:[]};
      if(value instanceof Error)throw value;
      return {ok:true,json:async()=>value};
    };
    new Function('window','location','fetch',source('agentSync'))(w,location,fetch);
    const v={current:()=>true,chats:()=>initial,strip:s=>s,commit:vi.fn(),status:vi.fn(),deleted:vi.fn()};
    w.AgentSync.attach(v);
    const flush=async()=>{w.AgentSync.queue(true,0);await vi.advanceTimersByTimeAsync(1);await v.tail;};
    return {v,flush,incoming,outgoing,initial};
  }
  it('does not write or render on empty responses or duplicate pages',async()=>{
    const {v,flush,incoming}=setup();
    await flush();
    expect(v.commit).not.toHaveBeenCalled();
    incoming.push({items:[remote(),remote()]});
    await flush();
    expect(v.commit.mock.calls).toEqual([[true]]);
    incoming.push({items:[remote()]},{items:[remote('older',5)]});
    await flush();await flush();
    expect(v.commit.mock.calls).toEqual([[true]]);
  });
  it('retains a delivered page if the next one fails and accepts only missing IDs after recovery',async()=>{
    const {incoming,flush,v,initial}=setup();
    incoming.push({items:[remote()],cursor:'p2',more:true},Error('offline'));
    await flush();expect(v.commit.mock.calls).toEqual([[true]]);
    expect(v.status).toHaveBeenLastCalledWith('Sync pending · Retry');
    const earlier={...remote('b',5),messages:[{id:'old',ts:2,text:'<button>Submit</button>',role:'ai'}]};
    incoming.push({items:[earlier,remote()]});await flush();
    expect(initial[0].messages.map(m=>m.mid)).toEqual(['old','file']);
    expect(initial[0].messages[0].content).toBe('&lt;button&gt;Submit&lt;/button&gt;');
    expect(v.status).toHaveBeenLastCalledWith('Synced');
  });
  it('uses a fixed inert marker for PDFs, errors and rows and never uploads local filenames',async()=>{
    const secret='synthetic-recipient-99';
    const {incoming,flush,outgoing}=setup([chat({...document,content:secret,localFile:{name:secret},edits:{rows:[secret]}})]);
    incoming.push({at:42,key:'saved'});await flush();
    const sent=outgoing.find(p=>p.action==='save');
    expect(sent.messages[0].text).toBe(message.content);
    expect(JSON.stringify(sent)).not.toContain(secret);
  });
  it('keeps new messages out of an unacknowledged retry and sends them separately',async()=>{
    const c=chat(document);
    const {incoming,flush,outgoing}=setup([c]);
    incoming.push(Error('response lost'));await flush();
    c.messages.push({mid:'second',ts:50,content:'Follow up',role:'user'});
    incoming.push({at:42,key:'saved'},{at:58,key:'more'});await flush();
    const sends=outgoing.filter(p=>p.action==='save');
    expect(sends.map(p=>p.messages.map(m=>m.id))).toEqual([['file'],['file'],['second']]);
    expect(sends[0].changeId).toBe(sends[1].changeId);
    expect(sends[2].changeId).not.toBe(sends[1].changeId);
    expect(c.messages.every(m=>m.synced)).toBe(true);
  });
  it('applies a remote deletion once and ignores late copies',async()=>{
    const {incoming,flush,v,initial}=setup();
    incoming.push({items:[remote(),{...remote('delete',20),deleted:true},remote('copy',5)]});
    await flush();expect(initial).toEqual([]);
    expect(v.deleted.mock.calls).toEqual([['aut_example']]);
  });
});
