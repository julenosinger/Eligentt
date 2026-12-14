import { T,config,event,fixture } from './treasury-fixtures.js';
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync('index.html','utf8');

it('Arc 5042 native gas and ERC-20 quantities retain distinct scales', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync('config/chains.js','utf8'),{window});
  const config = window.ElligenteChains;
  expect(config.ACTIVE_CHAIN_ID).toBe(5042);
  const arc = config.CHAIN_REGISTRY[5042];
  expect(arc.nativeCurrency).toMatchObject({symbol:'USDC',decimals:18});
  expect(arc.tokens.USDC.decimals).toBe(6);
  expect(arc.tokens.EURC.decimals).toBe(6);
  expect(arc.tokens.cirBTC.decimals).toBe(8);
});

describe('Treasury financial regressions for Phase 1.1', () => {
  function accounting(f, deployment={state:()=>({status:'VERIFIED',paused:false})}) {
    const start=html.indexOf('const VaultAccounting =');
    const code=html.slice(start,html.indexOf('})();',start)+5);
    return vm.runInNewContext(code+'\nVaultAccounting',{TreasuryIntegrity:T,TreasurySync:{deployment},VaultChain:{engine:f.engine},VaultStore:{get:()=>f.s}});
  }
  it('keeps raw holdings visible while unverified funds are not spendable',async()=>{
    const f=fixture();
    await f.all();
    const vault=accounting(f,{state:()=>({status:'NO_CONTRACT_CODE'})});
    expect(vault.getAssetMetrics('usdc')).toMatchObject({total:100,available:null,availableAtomic:null,spendable:false});
    expect(vault.getTotalAvailable('usdc')).toBeNull();
  });
  it('deducts distinct commitments exactly once and never spends historical observations', async () => {
    const f=fixture({chainBalances:{usdc:100},lastChainFetch:1});
    const vault=accounting(f);
    expect(vault.getAssetMetrics('usdc')).toMatchObject({available:null,hasChainData:false});
    expect(T.available({total:'100000000',locked:'10000000',settlement:'10000000',repayment:'5000000'})).toEqual({available:'75000000',reconcile:false});
    f.read=async a=>({...f.response(a),reported:'75000000'});
    await f.all();
    expect(vault.getTotalAvailable('usdc')).toBe(75);
    f.time+=30000;
    expect(vault.getAssetMetrics('usdc')).toMatchObject({available:null,total:100,hasChainData:false});
  });
  it('requires fresh asset quotes and distinguishes the BTC proxy',async()=>{
    expect(html).not.toMatch(/^const (EURC_USD_RATE|BTC_USD_PRICE)\s*=/m);
    const f=fixture(),vault=accounting(f);
    await f.all();
    expect(vault.getTVL()).toBeNull();
    await f.engine.updatePrices();
    expect(vault.getTVL()).toBe(211);
    expect(vault.valuation('total').proxies).toEqual(['cirbtc']);
    f.time+=120000;await f.all();
    expect(vault.getTVL()).toBeNull();
  });
  it('separates legacy totals and values each confirmed fee in its own units',async()=>{
    const old=fixture({fees:{standard:1,turbo:2,settlement:0.25},turboFeeCollected:{eurc:2}});
    expect(accounting(old).getTotalFees()).toBeNull();
    expect(old.s.legacy.byAsset.eurc).toBe(2);
    const f=fixture();
    for(const [i,asset] of T.assets.entries())T.addEvent(f.s,config,{...event,asset,index:i,
      category:['standard','turbo','settlement'][i],atomic:['1000000','2000000','100000'][i]});
    expect(accounting(f).getTotalFees()).toBeNull();
    await f.engine.updatePrices();
    expect(accounting(f).valuation('fees').value).toBe('103.20');
    expect(accounting(f).getTotalFees()).toBe(103.2);
  });
});

it('RWA approval fallback preserves the last atomic digit above Number precision', () => {
  const start = html.indexOf('var amtEl2 =',html.indexOf('async function rwaExecuteTrade()'));
  const block = html.slice(start,html.indexOf('if (_aprvAmtRaw > 0n)',start)).trim();
  const code = 'let _aprvAmtRaw; ' + block.slice(0,block.lastIndexOf('}')) + '\n_aprvAmtRaw';
  const amount = '9007199254740993.00000001';
  const result = vm.runInNewContext(code,{
    document:{getElementById:()=>({value:amount})},stepWithTx:{action:{fromToken:{decimals:8}}}
  });
  expect(result).toBe(900719925474099300000001n);
});
