// The UI, compatibility API and financial preflight share one observation
// per asset. Vault initialization owns the only background refresh timer.
(function(){
  'use strict';
  const TREASURY_VAULT='0xbfC9E8F79bd30b912081ae88F9ad0A515F08c2F1';
  const TOKENS={
    USDC:{address:'0x3600000000000000000000000000000000000000',decimals:6,symbol:'USDC'},
    EURC:{address:'0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1',decimals:6,symbol:'EURC'},
    cirBTC:{address:'0x171A4217b86A807A64eB94757Db6849fb4bDbAA0',decimals:8,symbol:'cirBTC'}
  };

  // Batch the chain probe with the block header so the proxy cannot serve
  // its single-request chainId shortcut. Pin all reads to the same height.
  // Only concurrent probes share a header. Each read still verifies its own
  // pinned block and network. Cancelling one asset must not abort the others.
  const probes=new Map();
  async function read(config,asset,provider,signal) {
    const url=provider==='proxy'?'/api/rpc/arc':'https://rpc.mainnet.arc.io';
    async function batch(calls,abort=signal){
      const response=await fetch(url,{method:'POST',cache:'no-store',signal:abort,
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(calls.map(([method,params],id)=>({id:id+1,jsonrpc:'2.0',method,params})))});
      if(!response.ok)throw Error('Treasury RPC HTTP '+response.status);
      const rows=await response.json();
      if(!Array.isArray(rows)||rows.length!==calls.length||new Set(rows.map(r=>r.id)).size!==calls.length)throw Error('Invalid RPC batch');
      return calls.map((_,i)=>{
        const r=rows.find(x=>x.id===i+1);
        if(!r || r.jsonrpc!=='2.0'||r.error||r.result==null)throw Error('Missing RPC result '+(i+1));
        return r.result;
      });
    }
    let probe=probes.get(url);
    if(!probe){
      probe=batch([['eth_chainId',[]],['eth_getBlockByNumber',['latest',false]]],AbortSignal.timeout(4000))
        .finally(()=>probes.delete(url));
      probes.set(url,probe);
    }
    const [chain,b]=await probe;
    signal?.throwIfAborted();
    if(Number(chain)!==config.chainId||!/^0x[0-9a-f]+$/i.test(b.number))throw Error('Wrong network');
    const token=config.tokens[asset],vault=config.vault;
    const call=(to,fn,arg)=>['eth_call',[{to,data:ethers.id(fn+'(address)').slice(0,10)+arg.slice(2).toLowerCase().padStart(64,'0')},b.number]];
    const [bal,free,data,header,network]=await batch([call(token,'balanceOf',vault),call(vault,'getAvailableLiquidity',token),
      call(vault,'getAssetData',token),['eth_getBlockByNumber',[b.number,false]],['eth_chainId',[]]]);
    if(header.hash!==b.hash || header.number!==b.number || network!==chain ||
      ![bal,free].every(x=>/^0x[\da-f]{64}$/i.test(x))||!/^0x[\da-f]{320}$/i.test(data))throw Error('Inconsistent Treasury block');
    const [deposited,available,locked,pending,fees]=data.slice(2).match(/.{64}/g).map(x=>BigInt('0x'+x).toString());
    return {atomic:BigInt(bal).toString(),reported:BigInt(free).toString(),token,vault,chainId:Number(chain),
      block:Number(b.number),blockHash:b.hash,blockTime:Number(b.timestamp)*1000,breakdown:{deposited,available,locked,pending,fees}};
  }
  async function prices(signal){
    const response=await fetch('/api/treasury/quotes',{signal});
    const body=await response.json();
    if(!response.ok&&!body.conflicts?.length)throw Error('Price service HTTP '+response.status);
    if(!Array.isArray(body.quotes))throw Error('Missing price quotes');
    return body.quotes.concat((body.conflicts||[]).map(asset=>({asset,conflict:true})));
  }
  async function getVaultBalance(symbol){
    if(!Object.hasOwn(TOKENS,symbol))return null;
    const a=symbol.toLowerCase();
    if(!VaultAccounting.getAssetMetrics(a).hasChainData)await VaultChain.engine.refresh(a);
    const m=VaultAccounting.getAssetMetrics(a);
    return m.hasChainData?m.total:null;
  }
  async function getVaultBalances(){
    return Object.fromEntries(await Promise.all(Object.keys(TOKENS).map(async s=>[s,await getVaultBalance(s)])));
  }
  async function getTreasurySnapshot(){
    const [balances]=await Promise.all([getVaultBalances(),VaultChain.engine.updatePrices()]);
    const valuation=VaultAccounting.valuation('total');
    return {vaultAddress:TREASURY_VAULT,balances,valuation,totalUsd:valuation.complete?Number(valuation.value):null,
      deployed:Object.values(balances).some(x=>x!=null),syncedAt:VaultStore.get().lastChainFetch||null,source:'Arc RPC'};
  }
  async function syncUI(){
    const s=await getTreasurySnapshot();
    const set=(id,v)=>{const node=document.getElementById(id);if(node)node.textContent=v;};
    for(const [a,n] of Object.entries(s.balances))set('tv-'+a.toLowerCase()+'-bal',n??'—');
    set('tv-total-usd',s.totalUsd==null?'—':'$'+s.valuation.value);
    set('tv-status',s.valuation.complete?'Updated':'Partial / unavailable');
    set('tv-status-detail',s.syncedAt?new Date(s.syncedAt).toLocaleTimeString():'—');
    return s;
  }
  let listening=false;
  function render(){syncUI().catch(e=>console.warn('Treasury sync',e.message));}
  function startSync(){if(!listening){listening=true;window.addEventListener('vault:refreshed',render);render();}}
  function stopSync(){window.removeEventListener('vault:refreshed',render);listening=false;}
  async function reconcileGuard(){
    const checks=Object.keys(TOKENS).map(token=>{
      const m=VaultAccounting.getAssetMetrics(token.toLowerCase());
      return {token,status:m.spendable?'ok':'error',treasuryBalance:m.hasChainData?m.total:null,error:m.reconciliation||m.error};
    });
    const alerts=checks.filter(c=>c.status!=='ok');
    return {timestamp:Date.now(),checks,alerts,status:alerts.length?'alert':'ok'};
  }
  window.TreasurySync={read,prices,getVaultBalance,getVaultBalances,getTreasurySnapshot,syncUI,startSync,stopSync,reconcileGuard,TREASURY_VAULT,TOKENS};
})();
