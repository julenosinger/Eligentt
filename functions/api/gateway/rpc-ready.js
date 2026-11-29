/**
 * CF Pages Function — GET /api/gateway/rpc-ready?chainId=…
 *
 * Non-financial RPC preflight (GATE F). Verifies that a destination chain has a
 * configured, reachable RPC on the correct chain (eth_chainId) so that a mint's
 * server-side settlement (/confirm) can actually run. Used before the BurnIntent
 * signature. Read-only — no transactions, no state changes.
 */
export async function onRequestGet(ctx) {
  const { request, env } = ctx;

  const origin = request.headers.get('Origin') || '';
  const secFetchSite = request.headers.get('Sec-Fetch-Site') || '';

  // Read-only endpoint. A same-origin GET (or a non-browser request) sends NO Origin
  // header → allow (this was the regression: `origin && …` rejected empty Origin).
  // A cross-origin request must match the full-origin allowlist or the request's own
  // full origin. A cross-site request (Sec-Fetch-Site) without an Origin is rejected.
  const noOriginOk = !origin && secFetchSite !== 'cross-site';
  const allowlisted = !!(env && env.CORE_ALLOWED_ORIGINS && String(env.CORE_ALLOWED_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean).includes(origin));
  let sameOrigin = false;
  if (request.url && origin) { try { sameOrigin = origin === new URL(request.url).origin; } catch (_) {} }
  if (!noOriginOk && !allowlisted && !sameOrigin) {
    return new Response(JSON.stringify({ ok: false, error: 'forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  const url = new URL(request.url);
  const chainId = parseInt(url.searchParams.get('chainId'), 10);
  if (!chainId || isNaN(chainId)) {
    return new Response(JSON.stringify({ error: 'chainid_required' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }

  let rpcUrl = null;
  if (env && env.GATEWAY_RPC_URLS) {
    try { rpcUrl = JSON.parse(env.GATEWAY_RPC_URLS)[String(chainId)] || null; } catch (_) {}
  }
  if (!rpcUrl) {
    return new Response(JSON.stringify({ ok: false, error: 'rpc_not_configured', chainId }), { status: 503, headers: { 'Content-Type': 'application/json' } });
  }

  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!r.ok) return new Response(JSON.stringify({ ok: false, error: 'rpc_unreachable', chainId }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    const d = await r.json();
    const rpcChain = parseInt(d && d.result, 16);
    if (rpcChain !== chainId) return new Response(JSON.stringify({ ok: false, error: 'rpc_chain_mismatch', chainId, rpcChain }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, chainId }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  } catch (_) {
    return new Response(JSON.stringify({ ok: false, error: 'rpc_unreachable', chainId }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }
}
