import { describe, it, expect, vi } from 'vitest';
import { onRequest } from '../functions/api/_middleware.js';
import { onRequestGet as health } from '../functions/api/auth/health.js';

const host = 'https://test.elligentttest.pages.dev';
const preview = { GATEWAY_ENV: 'preview', PREVIEW_UNBOUND_KV: 'AUTH_KV,PAYMENT_LINKS,RATE_LIMIT_KV' };
function invoke(path, env = preview, init = {}, base = host, next = vi.fn(() => Response.json({}))) {
  return onRequest({ request: new Request(base + '/api/' + path, init), env, next });
}

describe('Pages Preview isolation', () => {
  it.each(['auth/session', 'auth/login', 'autonoma2/chat', 'payment-links', 'invoice', 'payment/test', 'relayer'])(
    '%s cannot access absent storage', async path => {
      const next = vi.fn();
      const response = await invoke(path, preview, {}, host, next);
      expect(next).not.toHaveBeenCalled();
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ok:false, error:expect.stringContaining('storage_unavailable')});
    });
  it.each(['PAYMENT_LINKS', 'AUTH_KV', 'RATE_LIMIT_KV'])('rejects inherited %s', async name => {
    const response = await invoke('gateway/health', {...preview, [name]:{}});
    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe('unexpected_preview_binding');
  });
  it('leaves production responses untouched', async () => {
    const original = Response.json({message:'test'}, {status:401});
    expect(await invoke('auth/session', {GATEWAY_ENV:'production'}, {}, 'https://elligentttest.pages.dev', () => original)).toBe(original);
  });
  it('rejects misrouted environments and development authentication', async () => {
    expect((await invoke('gateway/health', {GATEWAY_ENV:'production'})).status).toBe(503);
    expect((await invoke('gateway/health', preview, {}, 'https://elligentttest.pages.dev')).status).toBe(503);
    expect((await invoke('auth/session', {...preview,DEV_AUTH_BYPASS:'true'})).status).toBe(503);
  });
  it('preserves independent services and reports actual dependency state', async () => {
    const response = await invoke('auth/health', preview, {}, host, () => health({env:preview,request:new Request(host)}));
    expect(await response.json()).toMatchObject({kv:false,circleKey:false});
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Elligentt-Environment')).toBe('preview');
    expect((await invoke('gateway/health')).status).toBe(200);
  });
  it('rejects other origins and preserves same-origin authorization failures', async () => {
    expect((await invoke('gateway/health', preview, {headers:{Origin:'https://elligentt.com'}})).status).toBe(403);
    const response = await invoke('settings', preview, {headers:{Origin:host}}, host, () => Response.json({error:'auth'}, {status:401}));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({error:'auth'});
  });
  it('rejects an HTML fallback regardless of its 200 status', async () => {
    const response = await invoke('missing', preview, {}, host, () => new Response('<html>',{headers:{'Content-Type':'text/html'}}));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ok:false,error:'api_route_not_found'});
  });
});

// Run the real lazy loader with the UMD namespace exported by version 2.17.0.
// Stop before a connection. No remote SDK, wallet or signature is needed here.
it('loads the pinned WalletConnect UMD on demand and handles a cancelled modal', async () => {
  const {readFileSync} = await import('node:fs');
  const {runInNewContext} = await import('node:vm');
  const source = readFileSync('index.html','utf8');
  expect(source).not.toContain('@web3modal/ethereum@2.7.1/dist/index.js');
  const loader = source.slice(source.indexOf('async function connectWalletConnect()'), source.indexOf('// Legacy alias', source.indexOf('async function connectWalletConnect()')));
  const init = vi.fn().mockRejectedValue(new Error('Modal closed'));
  const win = {location:{origin:host}};
  const toast = vi.fn();
  const appendChild = vi.fn(script => {
    win['@walletconnect/ethereum-provider'] = {EthereumProvider:{init}};
    script.onload();
  });
  const document = {getElementById:()=>null,createElement:()=>({}),head:{appendChild}};
  const connect = runInNewContext(loader+';connectWalletConnect',{window:win,document,toast,WC_PROJECT_ID:'fixture'});
  expect(appendChild).not.toHaveBeenCalled();
  await connect();
  expect(appendChild).toHaveBeenCalledWith(expect.objectContaining({
    integrity:'sha384-wrWB8k7e8bdhA9YtMG1sssI6F6Q7US4WrIo2Wl4OpSOTyc9FNn4RluaQ8ezTtSar',
    crossOrigin:'anonymous',src:'https://cdn.jsdelivr.net/npm/@walletconnect/ethereum-provider@2.17.0/dist/index.umd.js'
  }));
  expect(init).toHaveBeenCalledWith(expect.objectContaining({chains:[5042],showQrModal:true}));
  expect(toast).toHaveBeenCalledWith('WalletConnect cancelled','info');
});
