import assert from 'node:assert/strict';

// Each case boots the built application on a fresh origin store. Only the
// external wallet, RPC and identity use the document suite's offline fixtures.
export async function scheduleManagement({browser,setup,talk,at,records,addresses,init,capture}){
  const created='2026-12-20T12:53Z',original='2026-12-21T18:30:00.000Z',updated='2026-12-21T20:00:00.000Z';
  const change='na verdade muda para as 17 horas e coloca 0,05';
  const button=(p,key)=>p.locator('#aut-payment [data-action="'+key+'"]');
  const click=(p,key)=>button(p,key).click();
  const ask=(p,s)=>talk(p,s,/./);
  const stats=p=>p.evaluate(()=>[sends.length,AgentAuthorization.getAll()[0].useCount]);
  const tick=p=>p.evaluate(()=>AgentScheduleExecutor.tickNow());
  const boot=async context=>{
    const p=await setup(390,context);
    await at(p,created);
    await p.evaluate(addresses=>{
      contacts=['Juleno','Maria'].map((name,i)=>({name,id:'test'+i,addr:addresses[i],chainId:5042}));
      RecipientRegistry.refresh();
      AgentScheduleExecutor.stop();
    },addresses);
    return p;
  };
  async function create(p){
    await ask(p,'quero que vc faça um pagamnto de 0,02 usdc para Juleno amanhã às 15h30');
    await click(p,'confirm');
    await button(p,'pause').waitFor();
    const [s,...rest]=await records(p);
    assert.equal(rest.length,0);
    assert.equal(s.nextRun,original);
    assert.equal(s.address,addresses[0]);
    assert.equal(s.amount,'0.02');
    return s;
  }
  const read=async(p,prior)=>{
    const [s,...rest]=await records(p);
    assert.equal(rest.length,0);
    assert.equal(s.id,prior.id);
    assert.equal(s.intentId,prior.intentId);
    return s;
  };
  {
    const p=await boot();
    try{
      const before=await create(p);
      await click(p,'view');
      await p.locator('#page-schedule.active #sch-tbody tr').first().waitFor();
      await p.evaluate(()=>showPage('autonoma'));
      await ask(p,change);
      await button(p,'confirm').waitFor();
      assert.match(await p.locator('.sch-compare').innerText(),/Current[\s\S]*Updated[\s\S]*0\.02[\s\S]*0\.05[\s\S]*15:30[\s\S]*17:00/);
      await capture(p,'schedule-edit');
      await click(p,'dismiss');
      assert.deepEqual(await read(p,before),before);
      await ask(p,change);await ask(p,change);
      await button(p,'confirm').waitFor();
      await p.reload();await init(p);
      await button(p,'confirm').evaluate(el=>{el.click();el.click();});
      await button(p,'pause').waitFor();
      const s=await read(p,before);
      assert.equal(s.amount,'0.05');assert.equal(s.nextRun,updated);
      assert.equal(s.scheduleHistory.length,1);assert.equal(s.scheduleHistory[0].before.startAt,original);
      assert.equal(s.authId,before.authId);
      await ask(p,'Quanto tenho agendado para amanhã?');
      assert.match(await p.locator('#aut-payment').innerText(),/Total scheduled · 0.05 USDC/);
      await click(p,'pick0');
      for(const [msg,key] of [['Pausa esse pagamento','resume'],['Resume this payment','pause']]){
        await ask(p,msg);await click(p,'confirm');await button(p,key).waitFor();
      }
      assert.deepEqual((await read(p,s)).scheduleHistory.map(e=>e.kind),['edit','pause','resume']);
      await at(p,original);await tick(p);assert.deepEqual(await stats(p),[0,0]);
      await at(p,updated);await tick(p);await tick(p);
      assert.deepEqual(await stats(p),[1,1]);
      assert.equal(await p.evaluate(()=>sends[0].amount),'50000');
      assert.equal((await read(p,s)).status,'Completed');
      await ask(p,'Mude o valor para 1 USDC');
      assert.equal(await button(p,'confirm').count(),0);
      assert.match(await p.locator('#aut-payment').innerText(),/View Receipt/);
      console.log('Scheduled edit · reload, double click, pause, resume, no old send, one confirmed 0.05');
    }finally{await p.close();}
  }
  for(const kind of ['edit','cancel','now','due']){
    const p=await boot();
    try{
      const initial=await create(p);
      await p.evaluate(async kind=>{
        const r=ScheduleEngine.getAll()[0];
        const proposal={id:r.id,scope:r.scope,version:r.scheduleVersion||1,kind:kind==='due'?'edit':kind,
          request:crypto.randomUUID(),terms:{calendar:r.calendar,amount:'0.05',name:r.name,address:r.address}};
        const check=kind==='cancel'?null:await AgentScheduleManagement.preflight(proposal,r,()=>true);
        const accepted=check?{authId:check.permission.auth.id,budget:String(check.estimate.cost)}:null;
        window.submitRevision=()=>AgentScheduleExecutor.revisePayment(proposal,accepted,()=>true);
      },kind);
      if(kind==='due')await at(p,original);
      const result=await p.evaluate(async kind=>{
        const jobs=Array.from({length:100},(_,i)=>kind==='due'&&i%2?AgentScheduleExecutor.tickNow():submitRevision());
        const all=await Promise.allSettled(jobs);
        return {saved:all.filter(x=>x.status==='fulfilled'&&x.value?.scheduleHistory).length,
          rejected:all.filter(x=>x.status==='rejected').length,executed:all.filter(x=>x.value?.executed===1).length};
      },kind);
      assert.equal(result.saved,kind==='due'?0:1);
      assert.equal(result.rejected,kind==='due'?50:99);
      assert.equal(result.executed,kind==='due'?1:0);
      const row=await read(p,initial);
      assert.equal(row.scheduleHistory?.length||0,result.saved);
      if(kind==='edit')assert.equal(row.amount,'0.05');
      if(kind==='cancel')assert.equal(row.status,'Cancelled');
      if(kind==='due')assert.equal(row.amount,'0.02');
      assert.deepEqual(await stats(p),['now','due'].includes(kind)?[1,1]:[0,0]);
      await at(p,original);await tick(p);await tick(p);
      assert.deepEqual(await stats(p),kind==='cancel'?[0,0]:[1,1]);
      assert.equal((await read(p,initial)).status,kind==='cancel'?'Cancelled':'Completed');
      console.log('100 concurrent requests',kind,JSON.stringify(result),'after due',await stats(p));
    }finally{await p.close();}
  }

  {
    const p=await boot();
    try{
      const initial=await create(p);
      await click(p,'pause');await click(p,'confirm');await button(p,'resume').waitFor();
      await ask(p,'Muda o destinatário para Maria');
      await click(p,'confirm');await button(p,'resume').waitFor();
      const paused=await read(p,initial);
      assert.equal(paused.status,'Paused');assert.equal(paused.address,addresses[1]);
      assert.equal(paused.recipients[0].addr,addresses[1]);
      assert.equal(paused.nextRun,original);
      for(const msg of ['Mude para 9 USDC','Mude o destinatário para 0x'+'9'.repeat(40),'Mude para 2027-03-01']){
        await ask(p,msg);await button(p,'authorize').waitFor();
        assert.equal(await button(p,'confirm').count(),0);
        await click(p,'dismiss');
        assert.deepEqual(await read(p,initial),paused);
      }
      await at(p,updated);await ask(p,'Retome esse pagamento');
      assert.equal(await button(p,'confirm').count(),0);
      await button(p,'now').waitFor();
      await tick(p);assert.deepEqual(await stats(p),[0,0]);
      console.log('Paused edit, payee, limit, expiry, overdue resume without dispatch');
    }finally{await p.close();}
  }
  {
    // Circle recorded the transfer but the browser lost the acknowledgement.
    // The clock and the status button may only reconcile that occurrence.
    const p=await boot();
    try{
      const initial=await create(p);
      await ask(p,change);await click(p,'confirm');await button(p,'pause').waitFor();
      await p.evaluate(()=>{
        const send=SecureSignerProvider.broadcast;
        SecureSignerProvider.broadcast=async(...args)=>{await send(...args);throw Error('Dropped response');};
        const status=SecureSignerProvider.getOperationStatus;
        SecureSignerProvider.getOperationStatus=key=>window.receiptReady?status(key):Promise.resolve({ok:true,status:'unknown'});
      });
      await at(p,updated);await tick(p);
      await ask(p,'Change the amount to 0.01 USDC');
      await button(p,'refresh').waitFor();
      assert.equal(await button(p,'confirm').count(),0);
      assert.equal(await p.locator('#aut-payment details').count(),0);
      assert.equal((await read(p,initial)).amount,'0.05');
      assert.deepEqual(await stats(p),[1,0]);
      assert.equal(await p.evaluate(()=>Object.keys(AgentAuthorization.getAll()[0].holds).length),1);
      await p.evaluate(()=>{window.receiptReady=true;});
      await click(p,'refresh');
      await p.locator('#aut-payment details summary').waitFor();
      await tick(p);
      assert.deepEqual(await stats(p),[1,1]);
      assert.equal(await p.evaluate(()=>Object.keys(AgentAuthorization.getAll()[0].holds).length),0);
      assert.equal((await read(p,initial)).executionHistory.length,1);
      console.log('Lost submission response · read-only status, one held allowance, one verified receipt');
    }finally{await p.close();}
  }
  for(const mode of ['quota','lost','revoked','identity']){
    const p=await boot();
    try{
      const initial=await create(p);
      await ask(p,change);await button(p,'confirm').waitFor();
      await p.evaluate(mode=>{
        if(mode==='identity'){AuthManager.getProfile=()=>({id:'fixture-B'});return;}
        if(mode==='revoked'){AgentAuthorization.revokeAuthorization(ScheduleEngine.getAll()[0].authId);return;}
        const write=Store.save;
        Store.save=function(key,value){
          if(key!=='schedules')return write.call(this,key,value);
          Store.save=write;
          if(mode==='lost')write.call(this,key,value);
          else return; // dropped write, e.g. a quota error swallowed by a storage wrapper
          throw new DOMException('Response lost','TimeoutError');
        };
      },mode);
      await click(p,'confirm');
      if(mode==='identity')await p.evaluate(()=>{AuthManager.getProfile=()=>({id:'fixture-A'});});
      else await button(p,mode==='lost'?'pause':'retry').waitFor().catch(async e=>{console.error(mode,await p.locator('#aut-payment').innerText(),(await records(p))[0]?.scheduleVersion);throw e;});
      const row=await read(p,initial);
      if(mode==='lost'){
        assert.equal(row.scheduleHistory.length,1);assert.equal(row.nextRun,updated);
      }else assert.deepEqual(row,initial);
      assert.equal(await p.evaluate(()=>sends.length),0);
      console.log('Confirm with',mode,'revision',row.scheduleVersion||1);
    }finally{await p.close();}
  }
  {
    const context=await browser.newContext({timezoneId:'America/Sao_Paulo',serviceWorkers:'block'});
    try{
      const p=await boot(context),initial=await create(p),q=await boot(context);
      await ask(p,change);await button(p,'confirm').waitFor();
      const stale=await button(p,'confirm').elementHandle();
      await q.evaluate(()=>showPage('schedule'));
      await q.locator('[onclick^="scheduleRun("]').first().click();
      await button(q,'confirm').waitFor();
      await Promise.all([p,q].map(x=>button(x,'confirm').evaluate(el=>el.click())));
      await p.waitForFunction(()=>ScheduleEngine.getAll()[0]?.scheduleVersion>=2);
      await q.waitForFunction(()=>ScheduleEngine.getAll()[0]?.scheduleVersion>=2);
      await stale.evaluate(el=>el.click());
      const row=await read(p,initial);
      assert.equal(row.scheduleHistory.length,1);
      if(row.advancedAt)await q.waitForFunction(()=>ScheduleEngine.getAll()[0]?.status==='Completed');
      for(const due of [original,updated]){
        await Promise.all([p,q].map(x=>at(x,due)));
        await Promise.all([p,q].map(tick));
      }
      const sends=(await Promise.all([p,q].map(x=>x.evaluate(()=>window.sends)))).flat();
      assert.equal(sends.length,1);
      assert.equal(sends[0].key,initial.id+'|once');
      assert.equal(sends[0].amount,row.advancedAt?'20000':'50000');
      console.log('Chat vs Schedule Play in two tabs · one revision and one send');
    }finally{await context.close();}
  }
}
