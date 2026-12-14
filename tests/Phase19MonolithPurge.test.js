import { it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync, readdirSync } from 'node:fs';
import { ethers } from 'ethers';

// Run the original browser harness against its own shell, including the modules
// normally supplied by PageLoader. Never run the network bootstrap.
it('executes every Phase 19 category in a fresh modular window', () => {
  const dom = new JSDOM(readFileSync('index.v19.html','utf8'), { runScripts:'outside-only', url:'http://localhost' });
  const win = dom.window;
  win.ethers = ethers;
  try {
    const loaded = new Set();
    function load(src) {
      if (loaded.has(src)) return;
      win.eval(readFileSync(src, 'utf8'));
      loaded.add(src);
    }
    for (const el of win.document.scripts) {
      const src = el.getAttribute('src');
      if (src?.startsWith('/') && src !== '/shared/appBootstrap.js') load(src.slice(1));
    }
    for (const folder of ['domain','pages']) {
      const root = 'shared/' + folder;
      for (const name of readdirSync(root, { recursive:true }).sort()) {
        if (/(Domain|Page)\.js$/.test(name)) load(root + '/' + name);
      }
    }
    win.PureExecutionGuard.activate();
    const result = win.Phase19TestSuite.runAll();
    expect(result.total).toBeGreaterThan(100);
    expect(result.results.filter(r => r.status !== 'PASS')).toEqual([]);
  } finally { win.close(); }
});
