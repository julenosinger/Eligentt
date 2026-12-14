import { RELAYER_CONFIG } from '../shared-config.mjs';

// cirBTC has no verified direct feed in the app. BTC is an explicit proxy.
// Keep numeric price literals as decimals across the JSON boundary.
const ids={usdc:'usd-coin',eurc:'euro-coin',cirbtc:'bitcoin'};
const providers=[
  ['CoinGecko','https://api.coingecko.com/api/v3/simple/price?ids=usd-coin,euro-coin,bitcoin&vs_currencies=usd&include_last_updated_at=true&precision=full'],
  ['DefiLlama','https://coins.llama.fi/prices/current/coingecko:usd-coin,coingecko:euro-coin,coingecko:bitcoin']
];
// Per-isolate health and in-flight state. Stop before the UI's 4.5s budget.
// Prefer one request, hedge slow feeds, never retry a 429 in the same read.
export function marketFeed(request,clock=Date.now,timeout=3400,hedge=650){
  const health=new Map();
  let active,cached;
  async function read([source,url]){
    const prior=health.get(source);
    if(prior?.until>clock())return [];
    const controller=new AbortController();
    let timer;
    try{
      const response=await Promise.race([
        (async()=>{
          const r=await request(url,{signal:controller.signal,headers:{accept:'application/json'}});
          if(!r.ok){
            const retry=Number(r.headers.get('Retry-After'));
            throw Object.assign(Error('Provider HTTP'),{status:r.status,retry});
          }
          return r.text();
        })(),
        new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Timeout'));},timeout);})
      ]);
      const body=JSON.parse(response.replace(/("(?:price|usd)"\s*:\s*)(\d+(?:\.\d+)?)(?=\s*[,}])/g,'$1"$2"'));
      const rows=[];
      for(const [asset,id] of Object.entries(ids)){
        const row=source==='CoinGecko'?body[id]:body.coins?.['coingecko:'+id];
        const price=source==='CoinGecko'?row?.usd:row?.price;
        const time=source==='CoinGecko'?row?.last_updated_at:row?.timestamp;
        if(row?.symbol!=null && row.symbol!==({usdc:'USDC',eurc:'EURC',cirbtc:'BTC'})[asset])continue;
        if(typeof price!=='string'||!/^(0|[1-9]\d{0,35})(\.\d{1,18})?$/.test(price)||!/[1-9]/.test(price))continue;
        const timestamp=time*1000;
        if(!Number.isSafeInteger(time)||!Number.isSafeInteger(timestamp)||timestamp>clock()||clock()-timestamp>=120000)continue;
        if(row.confidence!=null && !(Number.isFinite(row.confidence)&&row.confidence>0&&row.confidence<=1))continue;
        rows.push({asset,id,token:RELAYER_CONFIG.ASSETS[asset],chainId:5042,source,timestamp,
          price,currency:'USD',proxy:asset==='cirbtc',confidence:row.confidence??null});
      }
      if(!rows.length)throw Error('No valid price');
      health.delete(source);
      return rows;
    }catch(error){
      const failures=Math.min(6,(prior?.failures??0)+1);
      const delay=error.status===429?Math.max(30,error.retry||0):2**failures;
      health.set(source,{failures,until:clock()+Math.min(300,delay)*1000});
      console.warn('Treasury feed unavailable',source,error.status||error.name);
      return [];
    }finally{clearTimeout(timer);}
  }
  const fixed=p=>{const [w,d='']=p.split('.');return BigInt(w+d.padEnd(18,'0'));};
  async function collect(){
    let timer;
    const primary=read(providers[0]);
    const first=await Promise.race([primary,new Promise(resolve=>{timer=setTimeout(()=>resolve([]),hedge);})]);
    clearTimeout(timer);
    const rows=first.length===3?first:(await Promise.all([primary,read(providers[1])])).flat();
    const conflicts=[],quotes=[];
    for(const asset of Object.keys(ids)){
      const [a,b]=rows.filter(q=>q.asset===asset&&clock()-q.timestamp<120000);
      if(!a)continue;
      if(b){
        const x=fixed(a.price),y=fixed(b.price);
        // Display only. Quarantine differences above 2% of the lower quote.
        if((x>y?x-y:y-x)*100n>2n*(x<y?x:y)){conflicts.push(asset);continue;}
      }
      quotes.push(a);
    }
    const ttl=Math.max(0,Math.min(15000,...quotes.map(q=>q.timestamp+120000-clock())));
    const value={quotes,partial:quotes.length!==3,conflicts};
    if(!value.partial)cached={value,until:clock()+ttl};
    return value;
  }
  return async()=>{
    if(cached&&clock()<cached.until)return cached.value;
    active??=collect().finally(()=>{active=null;});
    return active;
  };
}
const feed=marketFeed((...args)=>fetch(...args));
export async function onRequestGet(){
  const result=await feed();
  const ttl=Math.max(0,Math.floor(Math.min(15000,...result.quotes.map(q=>q.timestamp+120000-Date.now()))/1000));
  return Response.json(result,{status:result.quotes.length?200:503,
    headers:{'Cache-Control':result.partial?'no-store':'public, max-age='+ttl}});
}
