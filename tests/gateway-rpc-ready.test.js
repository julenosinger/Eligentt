/**
 * gateway-rpc-ready.test.js
 * ═══════════════════════════════════════════════════════════════════════════
 * Phase 1.0.1D.3.3.1 — GATE A/F regression fix. The rpc-ready preflight must
 * allow same-origin GETs (no Origin header) and reject unauthorized cross-origin.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { onRequestGet } from '../functions/api/gateway/rpc-ready.js';

const CORE = 'https://execdaat.xyz,https://elligentt.xyz,https://elligente.pages.dev,https://elligentttest.pages.dev';
const ENV = { GATEWAY_RPC_URLS: JSON.stringify({ 5042: 'https://rpc.mainnet.arc.io' }), CORE_ALLOWED_ORIGINS: CORE };

function req(origin, url = 'https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev/api/gateway/rpc-ready?chainId=5042') {
  const headers = {};
  if (origin) headers['Origin'] = origin;
  return new Request(url, { headers });
}

afterEach(() => { delete globalThis.fetch; });

describe('gateway rpc-ready preflight', () => {
  it('allows a same-origin GET with NO Origin header (the regression)', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x13b2' }), { status: 200 });
    const res = await onRequestGet({ request: req(null), env: ENV });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it('allows an allowlisted origin', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x13b2' }), { status: 200 });
    const res = await onRequestGet({ request: req('https://elligentttest.pages.dev'), env: ENV });
    expect(res.status).toBe(200);
  });

  it('allows a same-origin dynamic preview request', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x13b2' }), { status: 200 });
    const res = await onRequestGet({ request: req('https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev'), env: ENV });
    expect(res.status).toBe(200);
  });

  it('rejects an unauthorized external origin (403)', async () => {
    const res = await onRequestGet({ request: req('https://evil.example.com'), env: ENV });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('forbidden');
  });

  it('rejects a cross-site request with no Origin (Sec-Fetch-Site)', async () => {
    const r = new Request('https://work-capital-hub-phase-1-0-1.elligentttest.pages.dev/api/gateway/rpc-ready?chainId=5042', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    const res = await onRequestGet({ request: r, env: ENV });
    expect(res.status).toBe(403);
  });

  it('returns rpc_not_configured for a missing chain', async () => {
    const res = await onRequestGet({ request: req(null, 'https://x/api/gateway/rpc-ready?chainId=999'), env: ENV });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('rpc_not_configured');
  });

  it('returns rpc_unreachable when the RPC cannot be reached', async () => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    const res = await onRequestGet({ request: req(null), env: ENV });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('rpc_unreachable');
  });

  it('returns rpc_chain_mismatch when eth_chainId disagrees', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }), { status: 200 });
    const res = await onRequestGet({ request: req(null), env: ENV });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('rpc_chain_mismatch');
  });
});
