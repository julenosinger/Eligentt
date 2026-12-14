import { it, expect, describe } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { verify } from '../scripts/verify-shared-sync.cjs';
import transform from '../scripts/loader-transform.cjs';

const loader = fs.readFileSync('shared/moduleLoader.js','utf8');
describe('Source and built tree integrity', () => {
  it('verifies all three generated trees in the current build', () => {
    for (const group of ['shared','remediation','config']) expect(verify(process.cwd(), group)).toBeGreaterThan(0);
  });
  it.each(['empty','missing','orphan','changed','unpatched','altered loader'])('rejects %s output', scenario => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'elligentt-integrity-'));
    try {
      for (const prefix of ['shared','public/shared']) {
        const dir = path.join(tmp,prefix);
        fs.mkdirSync(dir,{recursive:true});
        fs.writeFileSync(path.join(dir,'moduleLoader.js'),prefix === 'shared' ? loader : transform(loader));
        fs.writeFileSync(path.join(dir,'one.js'),'one');
      }
      expect(verify(tmp)).toBe(2);
      const dest = path.join(tmp,'public/shared');
      if (scenario === 'empty' || scenario === 'missing') fs.unlinkSync(path.join(dest,'one.js'));
      if (scenario === 'empty') fs.unlinkSync(path.join(dest,'moduleLoader.js'));
      if (scenario === 'orphan') fs.writeFileSync(path.join(dest,'extra.js'),'unexpected');
      if (scenario === 'changed') fs.appendFileSync(path.join(dest,'one.js'),'drift');
      if (scenario === 'unpatched') fs.writeFileSync(path.join(dest,'moduleLoader.js'),loader);
      if (scenario === 'altered loader') fs.appendFileSync(path.join(dest,'moduleLoader.js'),'/* drift */');
      expect(() => verify(tmp)).toThrow(/Empty|Missing|Orphan|Drift/);
    } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  });
  it('resolves bundled relative and absolute names and coalesces lazy requests', async () => {
    const window = { __ELLIGENTT_BUNDLE:{ files:['/config/chains.js','/shared/agentAuthorization.js'] } };
    const requests = [];
    const document = {createElement:()=>({}),head:{appendChild:s=>requests.push(s)}};
    vm.runInNewContext(fs.readFileSync('public/shared/moduleLoader.js','utf8'),{window,document});
    const api = window.ModuleLoader;
    expect(api.isLoaded('/config/chains.js')).toBe(true);
    expect(api.isLoaded('config/chains.js')).toBe(true);
    await api.loadList(['config/chains.js','/config/chains.js','shared/agentAuthorization.js']);
    expect(requests).toHaveLength(0);
    const lazy = api.loadScript('shared/example.js');
    expect(api.loadScript('/shared/example.js')).toBe(lazy);
    expect(requests).toHaveLength(1);
    requests[0].onload();
    await lazy;
    await api.loadScript('/shared/example.js');
    expect(requests).toHaveLength(1);
    expect(api.isLoaded('shared/example.js')).toBe(true);
  });
  it('refuses unknown loader signatures', () => {
    expect(() => transform('function loadScript() {}')).toThrow(/signature/);
  });
});
