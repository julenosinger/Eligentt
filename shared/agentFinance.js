/* Shared by Autonoma, the AI wallet and the existing scheduler.
 * JSON boundaries carry decimal strings. Numbers are for rendering only. */
(function (w) {
  'use strict';
  const units = { USDC: 6, EURC: 6, cirBTC: 8, ETH: 18 };
  function token(value) {
    return Object.keys(units).find(t => t.toLowerCase() === String(value).trim().toLowerCase()) || null;
  }
  function decimal(value, digits, allowZero = false) {
    if (!Number.isInteger(digits) || digits < 0 || digits > 77) throw Error('Invalid decimals');
    if (typeof value === 'number' && (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER)) throw Error('Use decimal text');
    let s = String(value).trim();
    // A legacy JSON number can be printed in exponential form. Never accept
    // exponential notation in user text, or round a value to fit a token.
    if (typeof value === 'number' && /e-/.test(s)) {
      const [v, n] = s.split('e-');
      s = '0.' + '0'.repeat(Number(n) - 1) + v.replace('.', '');
    }
    if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, '');
    else if (/^\d{1,3}(?:,\d{3})+\.\d+$/.test(s)) s = s.replace(/,/g, '');
    if (!/^\d+(?:[.,]\d+)?$/.test(s) || s.length > 160) throw Error('Specify an unambiguous amount');
    const [whole, fraction = ''] = s.replace(',', '.').split('.');
    if (fraction.length > digits) throw Error('Excess decimal places');
    const raw = BigInt(whole + fraction.padEnd(digits, '0'));
    if ((!allowZero && !raw) || raw >= 1n << 256n) throw Error('Invalid amount');
    return format(raw, digits);
  }
  function format(raw, digits) {
    const s = raw.toString().padStart(digits + 1, '0');
    return digits ? (s.slice(0, -digits) + '.' + s.slice(-digits)).replace(/\.?0+$/, '') : s;
  }
  // The scheduler also uses this text to prefill manual payments. Retain
  // sub-cent units and the existing two-place display for whole amounts.
  function scheduleAmount(value) {
    const [whole, fraction = ''] = decimal(value, 18, true).split('.');
    return whole + '.' + fraction.padEnd(2, '0');
  }
  function atomic(value, digits) {
    const [a,b = ''] = decimal(value, digits, true).split('.');
    return BigInt(a + b.padEnd(digits, '0'));
  }
  function chain() {
    try { if (typeof getActiveChain === 'function' && getActiveChain()?.chainId) return Number(getActiveChain().chainId); } catch (_) {}
    try { if (typeof activeChainId !== 'undefined' && activeChainId) return Number(activeChainId); } catch (_) {}
    return 5042;
  }
  function identity() {
    const profile = w.AuthManager?.getProfile?.();
    let addr = w.__App?.walletAddress;
    try { if (addr === undefined && typeof walletAddress !== 'undefined') addr = walletAddress; } catch (_) {}
    return JSON.stringify([w.location?.origin, profile?.id || profile?.email || '', String(addr || '').toLowerCase(), chain()]);
  }
  function scope() {
    return identity() + ':' + String(w.CircleAgent?.peekAddress?.() ?? (!w.CircleAgent?.peekAddress && w.CircleAgent?.getCachedAddress?.() || '')).toLowerCase();
  }
  function key(k) { return k + ':v2:' + scope(); }
  function normalize(row) {
    const sym = token(row.token || row.asset);
    if (!sym) throw Error('Specify the asset for each recipient');
    const addr = String(row.addr || row.address || row.to || row.recipient || '').trim();
    if (!/^0x[0-9a-f]{40}$/i.test(addr) || /^0x0+$/i.test(addr) || (w.ethers?.isAddress && !w.ethers.isAddress(addr))) throw Error('Check recipient address');
    const meta = w.CHAIN_REGISTRY?.[chain()]?.tokens?.[sym];
    if (row.chainId && Number(row.chainId) !== chain()) throw Error('Check the source network');
    if (row.tokenAddress && row.tokenAddress.toLowerCase() !== meta?.address?.toLowerCase()) throw Error('Check token contract');
    return {addr, token:sym, amount:decimal(row.amount, units[sym])};
  }
  const address = /\b0x[a-f0-9]{40}\b/gi;
  function parts(text) {
    const clean = text.replace(address,' ').replace(/(\d+)\s*(?:pagamentos?|payments?|addresses|endereços|recipients?|pessoas|people|swaps?|trocas|times|vezes)\b/gi,' ');
    const names = clean.match(/\b(?:USDC|EURC|cirBTC|ETH)\b/gi) || [];
    const amounts = clean.match(/(?<![\w.,])[-+]?\d+(?:[.,]\d+)*(?![\w]|[.,]\d)/g) || [];
    if (/\d[.,]{2,}\d|\d\s*[/]\s*\d|(?:-|\+)\s+\d|(?:\s|^)[.,]\d/.test(clean)) throw Error('Check amount');
    return {names:names.map(token), amounts};
  }
  function payments(message, params = {}) {
    const text = String(message).replace(/["“”]/g,'').replace(/(0x[a-f0-9]{40}),/gi,'$1 ').replace(/,(\s*0x[a-f0-9]{40})/gi,' $1');
    const addrs = text.match(address) || [];
    if (!addrs.length && Array.isArray(params.recipients)) return params.recipients.map(r => normalize({...r,token:r.token || r.asset || params.token}));
    if (!addrs.length) return [];
    const count = text.match(/\b(\d+)\s*(?:payments?|pagamentos?|addresses|endereços|recipients?)\b/i);
    if (count && Number(count[1]) !== addrs.length) throw Error('Check recipient count');
    if ((text.match(/0x/gi)||[]).length !== addrs.length) throw Error('Check recipient address');
    const all = parts(text);
    const common = new Set(all.names).size === 1 ? all.names[0] : null;
    const lines = text.split(/\r?\n|;/).filter(l => l.match(address));
    // In a single line associate amounts with addresses in written order.
    // Across lines never borrow a missing row from another recipient.
    const grouped = lines.length === addrs.length && lines.length > 1 && all.amounts.length > 1;
    const uniform = all.amounts.length === 1 && (!lines.length || lines.length === 1 || /\b(each|cada|per)\b/i.test(text) || !lines.some(l=>parts(l).amounts.length));
    if (!grouped && !uniform && all.amounts.length !== addrs.length) throw Error('Specify the amount for each recipient');
    if (!common && all.names.length !== addrs.length && (all.names.length || !params.token)) throw Error('Specify the asset for each recipient');
    return addrs.map((addr,i) => {
      const row = grouped ? parts(lines[i]) : all;
      if (grouped && (row.amounts.length !== 1 || row.names.length > 1)) throw Error('Check the amount and asset on each line');
      return normalize({addr, amount:row.amounts[grouped || uniform ? 0 : i], token:row.names[grouped ? 0 : i] || common || params.token});
    });
  }
  function totals(rows) {
    const sums = {};
    for (const row of rows) {
      const t = row.token;
      sums[t] = (sums[t] || 0n) + atomic(row.amount,units[t]);
    }
    return Object.fromEntries(Object.entries(sums).map(([t,n])=>[t,format(n,units[t])]));
  }
  function summarize(rows) {
    const groups = {confirmed:[],pending:[],failed:[],rejected:[]};
    for (const row of rows) {
      const confirmed = row.status === 'executed' && row.txHash && row.confirmed === true &&
        (!['bridge','crosschain'].includes(row.op) || row.destinationConfirmed === true);
      const group = confirmed ? 'confirmed' : ['failed','reverted'].includes(row.status) ? 'failed' :
        ['cancelled','expired','rejected'].includes(row.status) ? 'rejected' : 'pending';
      groups[group].push(row);
    }
    const summary = {requested:rows.length,accepted:groups.pending.length + groups.confirmed.length};
    for (const [k,v] of Object.entries(groups)) summary[k] = {count:v.length,amounts:totals(v)};
    return summary;
  }
  // Keep module-private collections in sync even when a wallet provider
  // changes the address without firing our application's identity event.
  function bind(api,reload) {
    let owner = scope();
    function refresh() {
      const next = scope();
      if (owner !== next) { owner = next; reload(); }
    }
    for (const [name,fn] of Object.entries(api)) {
      if (typeof fn === 'function') api[name] = function(...args) { refresh(); return fn.apply(this,args); };
    }
    w.addEventListener?.('autonoma:identity',refresh);
    w.addEventListener?.('agent:identity',refresh);
    return refresh;
  }
  // Same underlying balance on Arc. Fees are native 18-decimal USDC.
  // A user reserve is what must remain AFTER gas. Never add the two USDC views.
  function capacity({token,raw,native,allocation=0n,gas=0n,reserve=0n}) {
    if (!['USDC','EURC','cirBTC'].includes(token) ||
        [raw,native,allocation,gas,reserve].some(v=>typeof v!=='bigint' || v<0n)) throw Error('Balance unavailable');
    const left=native-gas-reserve;
    const liquid=token==='USDC' && left/10n**12n<raw ? left/10n**12n : raw;
    const available=left<0n || liquid<allocation ? 0n : liquid-allocation;
    return {available,allocated:allocation,reserve,raw,native,gas,gasCovered:left>=0n};
  }
  async function estimateTransfer(provider,from,tokenAddress,recipient,value) {
    if (![from,tokenAddress,recipient].every(x=>/^0x[0-9a-f]{40}$/i.test(x) && BigInt(x)!==0n) ||
        typeof value!=='bigint'||value<=0n || value>=2n**256n)throw Error('Invalid transfer details');
    const stamp=scope();
    const data='0xa9059cbb'+recipient.slice(2).toLowerCase().padStart(64,'0')+value.toString(16).padStart(64,'0');
    let timer;
    try {
      const read=async()=>{
        const net=provider.send ? await provider.send('eth_chainId',[]) : (await provider.getNetwork()).chainId;
        if(Number(net)!==5042 || chain()!==5042)throw Error('Network mismatch');
        const [units,fees]=await Promise.all([provider.estimateGas({from,to:tokenAddress,data}),provider.getFeeData()]);
        const price=fees?.maxFeePerGas ?? fees?.gasPrice;
        const tip=fees?.maxPriorityFeePerGas ?? 0n;
        if(stamp!==scope())throw Error('Wallet changed');
        if([price,units].some(x=>typeof x!=='bigint'||x<=0n) || typeof tip!=='bigint'||tip<0n||tip>price)
          throw Error('Gas estimation unavailable');
        // Keep the executor's 30% gas-unit headroom, rounded upward, never rounded to whole gwei.
        const limit=(units*130n+99n)/100n;
        return {data,units,limit,price,tip,estimated:units*price,cost:limit*price};
      };
      return await Promise.race([read(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Gas estimation unavailable')),8000);})]);
    }catch(e){
      if(['Wallet changed','Network mismatch'].includes(e.message))throw e;
      throw Error('Gas estimation unavailable');
    } finally { clearTimeout(timer); }
  }

  // Only for an explicitly reviewed immediate transfer. The margin is
  // optional headroom, not a second minimum. Cap the actual transaction
  // limit at whole units while preserving the estimated units and fee rate.
  function fitTransfer(terms,ceiling){
    const budget=BigInt(ceiling);
    if(terms.cost<=budget)return terms;
    if(terms.estimated>budget)return {...terms,overBudget:true};
    const limit=budget/terms.price;
    if(limit<terms.units)throw Error('Gas estimation unavailable');
    return {...terms,limit,cost:limit*terms.price};
  }

  w.AgentFinance = Object.freeze({capacity,estimateTransfer,fitTransfer,bind,units:Object.freeze(units),token,decimal,atomic,format,scheduleAmount,identity,scope,key,chain,normalize,parts,payments,totals,summarize});
})(window);
