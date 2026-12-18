import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';

// Exercise the two real scripts without advancing the clock or registering
// a test address as a privileged contract.
const payee='0x'+'7'.repeat(40);
function fixture(readyState){
  const w={}, timers=[], listeners={};
  const doc={readyState,addEventListener:(type,fn)=>{listeners[type]=fn;}};
  function load(name){
    new Function('window','document','localStorage','setTimeout',
      readFileSync('shared/'+name+'.js','utf8'))(w,doc,{getItem:()=>null},fn=>timers.push(fn));
  }
  return {w,load,timers,ready:()=>listeners.DOMContentLoaded?.()};
}

it('classifies external recipients at DOMContentLoaded in core bundle order',()=>{
  const {w,load,timers,ready}=fixture('loading');
  load('contractRegistryFix');
  load('contractRegistry');
  ready();
  expect(w.ContractRegistry.isKnown(payee)).toBe(true);
  expect(w.ContractRegistry.lookup(payee)).toBeNull();
  expect(w.ContractRegistry.getTrustLevel(payee)).toBe('unknown');
  expect(w.ContractRegistry.isKnown('0x'+'0'.repeat(40))).toBe(false);
  expect(w.ContractRegistry.isKnown('bad-address')).toBe(false);
  expect(timers).toHaveLength(0);
});

it('installs immediately on a loaded registry and never wraps it twice',()=>{
  const {w,load,timers}=fixture('complete');
  load('contractRegistry');
  load('contractRegistryFix');
  const check=w.ContractRegistry.isKnown;
  expect(check(payee)).toBe(true);
  w.ContractRegistryFix.install();
  expect(w.ContractRegistry.isKnown).toBe(check);
  expect(timers).toHaveLength(0);
});

it('recovers when the registry arrives after the document is ready',()=>{
  const {w,load,timers}=fixture('complete');
  load('contractRegistryFix');
  expect(timers).toHaveLength(1);
  load('contractRegistry');
  timers.shift()();
  expect(w.ContractRegistry.classifyAddress(payee)).toBe('recipient');
  expect(w.ContractRegistry.isKnown(payee)).toBe(true);
  expect(timers).toHaveLength(0);
});
