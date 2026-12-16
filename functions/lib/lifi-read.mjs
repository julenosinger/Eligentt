// Only fixed, non-broadcast LI.FI reads enter this transport. No cross-request
// promises in workerd and no personalized data in a shared response cache.
const FALLBACK = {quote:'QUOTE_FAILED', routes:'ROUTES_FAILED', step:'STEP_TX_FAILED', status:'STATUS_FAILED', tokens:'TOKENS_FAILED'};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function retrySeconds(headers) {
  const raw = headers?.get('Retry-After')?.trim();
  const reset = headers?.get('ratelimit-reset')?.trim();
  const wait = /^\d+$/.test(raw) ? Number(raw)
    : raw ? Math.max(0, Math.ceil((Date.parse(raw)-Date.now())/1000)) : NaN;
  if (Number.isSafeInteger(wait)) return wait;
  return /^\d+$/.test(reset) && Number.isSafeInteger(+reset) ? +reset : null;
}

export async function lifiRead(kind, url, init, signal, cors={}) {
  const fail = (code,error,status=502,wait=null) => {
    const headers = {...cors,'Access-Control-Expose-Headers':'Retry-After','Cache-Control':'private, no-store'};
    if (wait!=null) headers['Retry-After']=String(wait);
    return {failure:Response.json({ok:false,code,error,...(wait==null?{}:{retryAfter:wait})},{status,headers})};
  };
  if (!Object.hasOwn(FALLBACK,kind) || !String(url).startsWith('https://li.quest/v1/'))
    throw Error('Unexpected LI.FI endpoint');
  const controller = new AbortController();
  const cancel=()=>controller.abort();
  const timer=setTimeout(cancel,8500);
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    for (let attempt=0; ; attempt++) {
      if (signal?.aborted || controller.signal.aborted) return fail('TIMEOUT','LI.FI read interrupted',504);
      const response=await fetch(url,{...init,redirect:'manual',signal:controller.signal});
      const status=response.status;
      if(status>=300&&status<400) return fail('UPSTREAM_REDIRECT','Unexpected LI.FI redirect');
      const wait=retrySeconds(response.headers);
      if(status===429) return fail('RATE_LIMIT','LI.FI request limit reached',429,wait);
      if(status===401||status===403) return fail('AUTH','LI.FI authorization rejected');
      if(status===404&&(kind==='quote'||kind==='routes')) return fail('NO_ROUTE','No LI.FI route for this transfer',404);
      if(!attempt && [502,503,504].includes(status) && wait==null && kind!=='step') {
        await response.body?.cancel();
        await delay(180 + Math.floor(Math.random()*140));
        continue;
      }
      if(status!==200) return fail(FALLBACK[kind],'LI.FI '+kind+' failed',status===503?503:502,wait);
      let data;
      try {data=await response.json();}
      catch {return controller.signal.aborted?fail('TIMEOUT','LI.FI read timed out',504):fail('BAD_RESPONSE','Invalid LI.FI response');}
      if(!data||typeof data!=='object'||Array.isArray(data))return fail('BAD_RESPONSE','Invalid LI.FI response');
      return {data};
    }
  } catch {
    return controller.signal.aborted ? fail('TIMEOUT','LI.FI read timed out',504) : fail('UPSTREAM_UNAVAILABLE','LI.FI upstream unreachable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
  }
}
