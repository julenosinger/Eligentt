/**
 * Swap Standard - Available Routes scroll (presentation only).
 * Guarantees the new CSS block is scoped to #page-swap.swp-standard, cannot touch Advanced or other pages,
 * keeps the existing stacked layout, and adds no logic. The live behaviour (column height == card height,
 * pinned header, scroll kept on refresh, selection still works) is covered by
 * scripts/ui-verify/swap-routes-scroll.mjs in a real headless browser.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
const a = html.indexOf('<style id="swp-routes-scroll">');
const b = html.indexOf('</style>', a);
const css = a >= 0 ? html.slice(a, b) : '';
const rules = css.replace(/^<style[^>]*>/, '').replace(/\/\*[\s\S]*?\*\//g, '');

describe('Swap routes scroll: CSS block', () => {
  it('exists exactly once, in <head>, before the body', () => {
    expect(a).toBeGreaterThan(-1);
    expect(html.split('id="swp-routes-scroll"').length - 1).toBe(1);
    expect(a).toBeLessThan(html.indexOf('<body'));
  });
  it('every selector is scoped to #page-swap (Advanced and other pages are untouched)', () => {
    const selectors = [];
    rules.replace(/@supports[^{]*\{/g, '').replace(/@media[^{]*\{/g, '').split('}').forEach((chunk) => {
      const i = chunk.indexOf('{'); if (i < 0) return;
      chunk.slice(0, i).split(',').forEach((s) => { s = s.trim(); if (s) selectors.push(s); });
    });
    expect(selectors.length).toBeGreaterThan(8);
    for (const s of selectors) expect(s, s).toMatch(/#page-swap/);
    for (const s of selectors) expect(s, s).toMatch(/^(html\[data-theme="light"\] )?#page-swap/);
    for (const s of selectors) if (!/^(html\[data-theme="light"\] )?#page-swap$/.test(s)) expect(s, s).toContain('.swp-standard');   // only the token-holder selector is page-wide
  });
  it('uses only tokens and standard techniques: no !important, no 100vw, no negative margins, no transforms', () => {
    expect(rules).not.toContain('!important');
    expect(rules).not.toContain('100vw');
    expect(rules).not.toMatch(/margin[^:;]*:\s*-/);
    expect(rules).not.toMatch(/transform\s*:/);
  });
  it('the list is the only scroll container; the header (a sibling) is never inside it', () => {
    expect(rules).toContain('#page-swap.swp-standard #swap-route-list{overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable');
    const head = html.indexOf('<div class="swap-route-head">'), list = html.indexOf('<div class="swap-route-list" id="swap-route-list">');
    expect(head).toBeGreaterThan(-1); expect(list).toBeGreaterThan(head);
    const between = html.slice(head, list);
    expect((between.match(/<div/g) || []).length - (between.match(/<\/div>/g) || []).length).toBe(0);   // header closed before the list opens
  });
  it('thin transparent-track scrollbar with spacing, plus the Firefox fallback', () => {
    expect(rules).toContain('::-webkit-scrollbar{width:12px');
    expect(rules).toContain('::-webkit-scrollbar-track{background:transparent');
    expect(rules).toContain('border-right-width:8px');
    expect(rules).toContain('border-radius:999px');
    expect(rules).toContain('@supports (-moz-appearance:none)');
    expect(rules).toContain('scrollbar-width:thin');
  });
  it('desktop only: the column takes the card height; the stacked layout keeps its natural page scrolling', () => {
    expect(rules).toContain('@media (min-width:961px)');
    const desk = rules.slice(rules.indexOf('@media (min-width:961px)'));
    expect(desk).toContain('.swp-routes .st-right-panels{align-items:stretch}');
    expect(desk).toContain('.swp-side-col{contain:size;min-height:0}');
    expect(desk).toContain('.swap-route-selector{flex:0 1 auto;min-height:0}');
    expect(html).toContain('#swap-route-selector{max-height:none}');                 // existing stacked rule is untouched
  });
  it('the existing route markup and handlers are untouched', () => {
    expect(html).toContain('<div class="swap-route-selector" id="swap-route-selector">');
    expect(html).toContain('onclick="swpManualRefresh()"');
    const js = fs.readFileSync(path.resolve(__dirname, '../shared/swapUiModes.js'), 'utf8');
    expect(js).toContain("swpSelectRoute(\\'' + srcQ + '\\')");                       // body click
    expect(js).toContain('brs-select-btn');                                           // Select button
  });
});
