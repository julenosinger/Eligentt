import '../../../shared/treasuryIntegrity.js';
import { RELAYER_CONFIG } from '../shared-config.mjs';

function getCorsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGINS || 'https://elligente.pages.dev,https://elligentttest.pages.dev').split(',').map(s => s.trim());
  const origin = request.headers.get('Origin') || '';
  const corsOrigin = allowed.includes(origin) ? origin : allowed[0];
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json',
  };
}

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: getCorsHeaders(context.request, context.env) });
}

export async function onRequestGet(context) {
  const headers = getCorsHeaders(context.request, context.env);
  try {
    const KV = context.env.PAYMENT_LINKS;
    const result = {
      totalFees: 0,
      byModule: {
        paymentLinks: 0,
        invoices: 0,
        sendAssets: 0,
        multisend: 0,
        crosschain: 0
      },
      feeConfig: {
        paylink: RELAYER_CONFIG.PAYLINK_FEE_BPS || 200,
        invoice: RELAYER_CONFIG.INVOICE_FEE_BPS || 200,
        sendAssets: RELAYER_CONFIG.SEND_ASSETS_FEE_BPS || 20,
        multisend: RELAYER_CONFIG.MULTISEND_FEE_BPS || 20
      },
      treasury: RELAYER_CONFIG.TREASURY_VAULT
    };

    // KV billing records are accruals, not proof of treasury collection.
    const T=globalThis.TreasuryIntegrity;
    const sums={usdc:0n,eurc:0n,cirbtc:0n};
    const seen=new Map();
    let cursor,unresolved=0;
    if(KV)do{
      const list=await KV.list({limit:1000,cursor});
      for(const key of list.keys){
        const raw=await KV.get(key.name);
        if(!raw)continue;
        try{
          const row=JSON.parse(raw);
          if(row?.status!=='Paid'||row.feeAmount==null)continue;
          const asset=String(row.asset??row.token??'').toLowerCase();
          const tx=row.feeTxHash||row.txHash;
          if(!T.assets.includes(asset)||Number(row.chainId)!==RELAYER_CONFIG.ARC_CHAIN_ID||!/^0x[0-9a-f]{64}$/i.test(tx))throw Error('Legacy record');
          const id=tx.toLowerCase()+':'+(row.logIndex??'');
          const atomic=T.parse(row.feeAmount,T.decimals[asset]);
          if(seen.has(id)){
            if(seen.get(id)!==asset+':'+atomic)unresolved++;
            continue;
          }
          seen.set(id,asset+':'+atomic);
          sums[asset]+=atomic;
        }catch{unresolved++;}
      }
      if(!list.list_complete && list.cursor && list.cursor===cursor)throw Error('KV pagination stalled');
      cursor=list.list_complete?null:list.cursor;
    }while(cursor);
    result.version=3;
    result.status=KV?'pending_receipt_validation':'unavailable';
    result.unreconciled=unresolved;
    result.pendingAtomic=Object.fromEntries(T.assets.map(a=>[a,String(sums[a])]));
    result.currency='USDC';
    result.totalFees=result.byModule.paymentLinks=KV&&!unresolved&&!sums.eurc&&!sums.cirbtc?T.format(sums.usdc,6):null;
    return new Response(JSON.stringify({ ok: true, ...result }), { status: 200, headers });
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Server error: ' + (e.message || '') }), { status: 500, headers });
  }
}
