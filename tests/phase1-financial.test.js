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

describe('Treasury characterization for Phase 1.1', () => {
  function accounting() {
    const state = {
      chainBalances:{usdc:100, eurc:1, cirbtc:0.01}, lastChainFetch:1,
      lockedAmounts:{usdc:17}, pendingSettlementAmounts:{usdc:3},
      pendingRepaymentAmounts:{usdc:5}, fees:{standard:1, turbo:2, settlement:0.25},
      turboFeeCollected:{usdc:0, eurc:2, cirbtc:0.01}
    };
    const start = html.indexOf('const VaultAccounting =');
    const code = html.slice(start,html.indexOf('})();',start)+5);
    const rates = html.match(/^const (?:EURC_USD_RATE|BTC_USD_PRICE)\s*=.*$/gm);
    const vault = vm.runInNewContext(rates.join('\n') + '\n' + code + '\nVaultAccounting', {VaultStore:{get:()=>state}});
    return {vault,state};
  }
  it('subtracts all commitments, even for old cached balance data (no TTL yet)', () => {
    const {vault,state} = accounting();
    expect(vault.getAssetMetrics('usdc')).toMatchObject({available:75,hasChainData:true});
    state.chainBalances.usdc=2;
    expect(vault.getTotalAvailable('usdc')).toBe(0);
    delete state.chainBalances.usdc;
    expect(vault.getAssetMetrics('usdc')).toMatchObject({available:0,hasChainData:false});
  });
  it('uses fixed EURC and BTC prices today', () => {
    expect(accounting().vault.getTVL()).toBeCloseTo(100 + 1.08 + 670,8);
  });
  it('fee summary aggregates categories independently of per-token collections', () => {
    const {vault,state} = accounting();
    expect(vault.getTotalFees()).toBe(3.25);
    state.turboFeeCollected.eurc=0;
    expect(vault.getTotalFees()).toBe(3.25);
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
