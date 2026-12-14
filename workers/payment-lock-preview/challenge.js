// One instance per hashed, normalized email. No address, password, bearer
// token or plaintext OTP is stored here. Only Pages can invoke this binding.
export class AuthChallenge {
  constructor(state,env) { this.db=state.storage; this.env=env; }

  async fetch(request) {
    if (request.method !== 'POST' || this.env.LOCK_ENV !== 'preview')
      return new Response(null,{status:403});
    const {action,salt,valid,session} = await request.json();
    const result = await this.db.transaction(async db => {
      const now=Date.now();
      if (action === 'health') { await db.get('current'); return 200; }
      const current=await db.get('current');
      if (action === 'start') {
        if (current && now < current.retryAt) return 429;
        await db.put('current',{salt,retryAt:now+60000,end:now+600000,attempts:0});
        await db.setAlarm(now+600000);
        return 200;
      }
      if (!current || current.end <= now) return 401;
      if (action === 'password') {
        if (!session || current.setup !== session) return 403;
        delete current.setup;
      } else {
        if (!salt || current.salt !== salt || current.consumed) return 401;
        if (action === 'accepted') current.ready=true;
        else if (action === 'attempt' && current.ready) {
          if (current.attempts >= 5) return 429;
          current.attempts++;
          if (valid === true) {
            current.consumed=true;
            current.setup=session;
          }
        } else return 401;
      }
      await db.put('current',current);
      return action === 'attempt' && !valid ? 401 : 200;
    });
    return Response.json({environment:'preview',ok:result===200},{status:result});
  }

  async alarm() {
    await this.db.transaction(async db=>{
      const item=await db.get('current');
      if (item && item.end <= Date.now()) await db.delete('current');
    });
  }
}
