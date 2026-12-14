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
