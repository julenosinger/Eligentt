/**
 * PageHeaderRegistry - behavioural tests (UI-1.0.1).
 * Runs the REAL shared/pageHeader.js against a small fake DOM that implements exactly the
 * operations the registry uses (move semantics, classList, :scope selectors, delegated events).
 * No network, no wallet, no funds.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const SRC = fs.readFileSync(path.resolve(__dirname, '../shared/pageHeader.js'), 'utf8');

// ── fake DOM ────────────────────────────────────────────────────────────────
class Cls {
  constructor() { this.s = new Set(); }
  add(c) { this.s.add(c); } remove(c) { this.s.delete(c); } contains(c) { return this.s.has(c); }
  toggle(c, f) { const on = f === undefined ? !this.s.has(c) : !!f; on ? this.s.add(c) : this.s.delete(c); return on; }
}
class El {
  constructor(id, cls, attrs) {
    this.id = id || ''; this.children = []; this.parentNode = null; this.classList = new Cls(); this.attrs = Object.assign({}, attrs || {});
    (cls || '').split(' ').filter(Boolean).forEach((c) => this.classList.add(c));
    this.moves = 0; this.handler = () => 'orig:' + this.id;      // stands for an inline handler / attached listener
  }
  get className() { return [...this.classList.s].join(' '); }
  set className(v) { this.classList.s = new Set(String(v).split(' ').filter(Boolean)); }
  get firstChild() { return this.children[0] || null; }
  get firstElementChild() { return this.children[0] || null; }
  get isConnected() { return !!this.parentNode || this.id === '__root'; }
  _detach(n) { if (n.parentNode) { const i = n.parentNode.children.indexOf(n); n.parentNode.children.splice(i, 1); n.parentNode = null; } }
  appendChild(n) { this._detach(n); this.children.push(n); n.parentNode = this; n.moves++; return n; }
  insertBefore(n, ref) { this._detach(n); const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); n.parentNode = this; n.moves++; return n; }
  removeChild(n) { this._detach(n); return n; }
  setAttribute(k, v) { this.attrs[k] = String(v); } getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  set innerHTML(v) { this._html = v; } get innerHTML() { return this._html || ''; }
  focus() { this.focused = true; }
  matches(sel) {
    if (sel === '[data-ph]') return 'data-ph' in this.attrs;
    if (sel === '.ph-actions') return this.classList.contains('ph-actions');
    if (sel === '#ph-more') return this.id === 'ph-more';
    if (sel === '.tb-right') return this.classList.contains('tb-right');
    if (sel === '.page.active') return this.classList.contains('page') && this.classList.contains('active');
    if (sel === ':not(#wf-stepper)') return this.id !== 'wf-stepper';
    return false;
  }
  _all() { const out = []; (function w(n) { n.children.forEach((c) => { out.push(c); w(c); }); })(this); return out; }
  querySelector(sel) {
    if (sel.startsWith(':scope > ')) { const s = sel.slice(9); return this.children.find((c) => c.matches(s)) || null; }
    return this._all().find((c) => c.matches(sel)) || null;
  }
  closest(sel) { let n = this; while (n) { if (n.matches && n.matches(sel)) return n; n = n.parentNode; } return null; }
  contains(o) { for (let n = o; n; n = n.parentNode) if (n === this) return true; return false; }
}

function makeWorld() {
  const root = new El('__root');
  const topbar = new El('', 'topbar'); root.appendChild(topbar);
  const hamburger = new El('mobile-hamburger', 'mobile-hamburger');
  const stepper = new El('wf-stepper', 'wf-stepper');
  const controls = new El('', 'tb-right');
  const theme = new El('theme-toggle-btn'), pill = new El('active-network-pill'), chip = new El('wchip');
  controls.appendChild(theme); controls.appendChild(pill); controls.appendChild(chip);
  topbar.appendChild(hamburger); topbar.appendChild(stepper); topbar.appendChild(controls);
  const pages = {};
  const mk = (id, opts = {}) => {
    const pg = new El('page-' + id, 'page'); root.appendChild(pg);
    if (!opts.noHeader) { const h = new El('', opts.hdrCls || 'page-header', { 'data-ph': '' }); pg.appendChild(h); if (opts.actions) h.appendChild(new El('', 'ph-actions')); pg._h = h; }
    pages[id] = pg; return pg;
  };
  mk('send'); mk('bridge', { actions: true }); mk('batch'); mk('swap', { hdrCls: 'page-header' }); mk('rwa', { noHeader: true }); mk('recipients', { actions: true });
  pages.swap._h.attrs = {};                     // Swap's header is NOT a [data-ph] root
  const doc = {
    body: new El('body'), readyState: 'complete', adds: [], created: 0,
    getElementById: (id) => root._all().find((e) => e.id === id) || null,
    querySelector: (sel) => (sel === '.topbar' ? topbar : sel === '.page.active' ? (root._all().find((e) => e.matches('.page.active')) || null) : null),
    createElement: () => { doc.created++; return new El(); },
    addEventListener: (type, fn) => doc.adds.push([type, fn]),
  };
  const showPage = (id) => { Object.values(pages).forEach((p) => p.classList.remove('active')); pages[id].classList.add('active'); win.PageHeaderRegistry.activate(id); };
  const win = { document: doc };
  const ctx = { window: win, document: doc, Object, Array, Set };
  win.window = win;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { win, doc, root, topbar, hamburger, stepper, controls, theme, pill, chip, pages, showPage, REG: win.PageHeaderRegistry, ctx };
}
const key = (w) => (e) => w.doc.adds.filter((a) => a[0] === e);

describe('PageHeaderRegistry: one bar per page', () => {
  let w;
  beforeEach(() => { w = makeWorld(); });

  it('mounts the three global controls (same nodes) into the active page header and empties the old topbar', () => {
    w.showPage('send');
    const h = w.pages.send._h;
    expect(h.classList.contains('ph-bar')).toBe(true);
    expect(w.controls.parentNode).toBe(h);
    expect(w.hamburger.parentNode).toBe(h);
    expect(h.contains(w.theme) && h.contains(w.pill) && h.contains(w.chip)).toBe(true);
    expect(w.topbar.classList.contains('ph-empty')).toBe(true);          // nothing left -> no residual space
    expect(w.theme.handler()).toBe('orig:theme-toggle-btn');            // same node, handler intact
  });

  it('follows navigation: the controls are always inside the ACTIVE header only', () => {
    for (const id of ['send', 'bridge', 'recipients', 'send', 'bridge']) {
      w.showPage(id);
      const owners = Object.entries(w.pages).filter(([, p]) => p._h && p._h.contains(w.chip)).map(([k]) => k);
      expect(owners).toEqual([id]);
      expect(w.doc.body.getAttribute('data-ph-page')).toBe(id);
    }
  });

  it('never duplicates ids: exactly one node per control exists in the whole tree', () => {
    ['send', 'bridge', 'batch', 'swap', 'send'].forEach((id) => w.showPage(id));
    for (const id of ['theme-toggle-btn', 'active-network-pill', 'wchip', 'mobile-hamburger', 'wf-stepper'])
      expect(w.root._all().filter((e) => e.id === id)).toHaveLength(1);
  });

  it('is idempotent: re-activating the same page moves nothing', () => {
    w.showPage('bridge');
    const before = [w.controls.moves, w.hamburger.moves, w.chip.moves];
    for (let i = 0; i < 20; i++) w.REG.activate('bridge');
    expect([w.controls.moves, w.hamburger.moves, w.chip.moves]).toEqual(before);
  });

  it('registers its global listeners exactly once, however many pages are visited', () => {
    for (let i = 0; i < 60; i++) w.showPage(['send', 'bridge', 'batch', 'recipients', 'swap'][i % 5]);
    expect(key(w)('click')).toHaveLength(1);
    expect(key(w)('keydown')).toHaveLength(1);
  });

  it('Batch hosts the workflow stepper and returns it to the (hidden) topbar when leaving', () => {
    w.showPage('batch');
    expect(w.stepper.parentNode).toBe(w.pages.batch._h);
    expect(w.controls.parentNode).toBe(w.pages.batch._h);
    w.showPage('send');
    expect(w.stepper.parentNode).toBe(w.topbar);
    expect(w.topbar.classList.contains('ph-empty')).toBe(true);          // parked stepper does not keep the bar alive
  });

  it('Swap parks the controls back in the original topbar, in the original order', () => {
    w.showPage('bridge');
    w.showPage('swap');
    expect(w.topbar.children.map((c) => c.id || 'tb-right')).toEqual(['mobile-hamburger', 'wf-stepper', 'tb-right']);
    expect(w.topbar.classList.contains('ph-empty')).toBe(false);
    expect(w.REG.current().mode).toBe('park');
    w.showPage('recipients');
    expect(w.controls.parentNode).toBe(w.pages.recipients._h);
  });

  it('fail-safe: a page without a [data-ph] header never strands the controls', () => {
    w.showPage('bridge');
    w.showPage('rwa');
    expect(w.controls.parentNode).toBe(w.topbar);
    expect(w.topbar.classList.contains('ph-empty')).toBe(false);
  });

  it('ignores unknown / empty page ids without throwing', () => {
    expect(() => { w.REG.activate(''); w.REG.activate(null); w.REG.activate('does-not-exist'); }).not.toThrow();
  });

  it('spec hooks run on enter / leave (and never break navigation if they throw)', () => {
    const log = [];
    w.REG.register('bridge', { onEnter: () => log.push('in'), onLeave: () => { log.push('out'); throw new Error('boom'); } });
    w.showPage('bridge');
    expect(() => w.showPage('send')).not.toThrow();
    expect(log).toEqual(['in', 'out']);
    expect(w.controls.parentNode).toBe(w.pages.send._h);
  });
});

describe('PageHeaderRegistry: overflow menu for secondary actions', () => {
  let w;
  beforeEach(() => { w = makeWorld(); });
  const click = (w, target) => w.doc.adds.filter((a) => a[0] === 'click').forEach(([, fn]) => fn({ target }));

  it('creates ONE overflow button, only on pages whose header has .ph-actions', () => {
    w.showPage('bridge');
    const more = w.doc.getElementById('ph-more');
    expect(more).toBeTruthy();
    expect(more.parentNode).toBe(w.pages.bridge._h);
    w.showPage('send');                                                  // no actions on this page
    expect(w.doc.getElementById('ph-more')).toBeNull();
    w.showPage('recipients');
    expect(w.doc.created).toBe(1);                                       // the same button is reused
    expect(w.doc.getElementById('ph-more')).toBeTruthy();
  });

  it('toggles open/closed with aria-expanded, closes on outside click, Escape and navigation', () => {
    w.showPage('bridge');
    const more = w.doc.getElementById('ph-more'), h = w.pages.bridge._h;
    click(w, more);
    expect(h.classList.contains('ph-more-open')).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    click(w, h.querySelector('.ph-actions'));                           // inside the menu: stays open
    expect(h.classList.contains('ph-more-open')).toBe(true);
    click(w, w.pages.send);                                              // outside: closes
    expect(h.classList.contains('ph-more-open')).toBe(false);
    click(w, more);
    w.doc.adds.filter((a) => a[0] === 'keydown').forEach(([, fn]) => fn({ key: 'Escape' }));
    expect(h.classList.contains('ph-more-open')).toBe(false);
    expect(more.focused).toBe(true);
    click(w, more); w.showPage('recipients');
    expect(h.classList.contains('ph-more-open')).toBe(false);            // navigation closes it
  });
});

describe('PageHeaderRegistry: no business logic', () => {
  it('contains no network, wallet, signing, storage or timer code', () => {
    for (const w of ['fetch(', 'XMLHttpRequest', 'ethers', 'ethereum', 'signTypedData', 'sendTransaction', 'localStorage', 'sessionStorage', 'setInterval', 'setTimeout', 'MutationObserver', 'cloneNode'])
      expect(SRC, w).not.toContain(w);
  });
});
