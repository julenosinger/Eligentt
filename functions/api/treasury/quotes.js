import { RELAYER_CONFIG } from '../shared-config.mjs';

// cirBTC has no verified direct feed in the app. BTC is an explicit proxy.
// Keep numeric price literals as decimals across the JSON boundary.
const ids={usdc:'usd-coin',eurc:'euro-coin',cirbtc:'bitcoin'};
const providers=[
  ['CoinGecko','https://api.coingecko.com/api/v3/simple/price?ids=usd-coin,euro-coin,bitcoin&vs_currencies=usd&include_last_updated_at=true&precision=full'],
  ['DefiLlama','https://coins.llama.fi/prices/current/coingecko:usd-coin,coingecko:euro-coin,coingecko:bitcoin']
];
export async function onRequestGet() {
  const quotes=[];
  for (const [source,url] of providers){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),1900);
    try{
      const response=await fetch(url,{signal:controller.signal,headers:{accept:'application/json'}});
      if(!response.ok)continue;
      const body=JSON.parse((await response.text()).replace(/("(?:price|usd)"\s*:\s*)(\d+(?:\.\d+)?)(?=\s*[,}])/g,'$1"$2"'));
      for(const [asset,id] of Object.entries(ids)){
        if(quotes.some(q=>q.asset===asset))continue;
        const row=source==='CoinGecko'?body[id]:body.coins?.['coingecko:'+id];
        const price=source==='CoinGecko'?row?.usd:row?.price;
        const timestamp=(source==='CoinGecko'?row?.last_updated_at:row?.timestamp)*1000;
        if(typeof price!=='string'||!/^\d{1,36}(\.\d{1,18})?$/.test(price)||!/[1-9]/.test(price))continue;
        if(!Number.isSafeInteger(timestamp)||timestamp>Date.now()||Date.now()-timestamp>=120000)continue;
        if(row.confidence!=null && !(row.confidence>0 && row.confidence<=1))continue;
        quotes.push({asset,id,token:RELAYER_CONFIG.ASSETS[asset],chainId:5042,source,timestamp,
          price,currency:'USD',proxy:asset==='cirbtc'});
      }
      if(quotes.length===3)break;
    }catch(error){console.warn('Treasury quote provider unavailable',source,error.name);}
    finally{clearTimeout(timer);}
  }
  return Response.json({quotes,partial:quotes.length<3},{status:quotes.length?200:503,
    headers:{'Cache-Control':quotes.length?'public, max-age=15':'no-store'}});
}
