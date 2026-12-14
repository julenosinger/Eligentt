/**
 * Cloudflare Pages Function — Polygon Mainnet RPC proxy.
 * Route: POST /api/rpc/polygon
 *
 * Symmetric to /api/rpc/arc. Exists so that the Arc→Polygon CCTP mint
 * (receiveMessage on Polygon's MessageTransmitterV2) can succeed even when
 * the browser cannot reach the upstream directly (CORS / connectivity).
 *
 * eth_sendRawTransaction is allowed so that kit.retry() can submit
 * receiveMessage on Polygon from the browser.
 *
 * Polygon Mainnet, chain 137 (0x89). // arc-studio-allow-onchain-literal
 */

const POLYGON_CHAIN_ID = '0x89'; // 137 // arc-studio-allow-onchain-literal

// Polygon Mainnet RPC endpoints — ordered by preference. // arc-studio-allow-onchain-literal
const UPSTREAMS = [
  'https://polygon-bor-rpc.publicnode.com',
  'https://polygon.drpc.org',
];

const ALLOWED_METHODS = new Set([
  'eth_call',
  'eth_chainId',
  'eth_blockNumber',
  'eth_getBalance',
  'eth_getTransactionCount',
  'eth_getTransactionReceipt',
  'eth_estimateGas',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_getCode',
  'eth_getLogs',
  'eth_sendRawTransaction',
  'eth_getBlockByNumber',
  'eth_getTransactionByHash',
  'net_version',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  let body;
  try {
    body = await context.request.json();
  } catch (_e) {
    return jsonError(-32700, 'Parse error', null, 400);
  }

  const requests = Array.isArray(body) ? body : [body];
  for (const req of requests) {
    if (!req || typeof req.method !== 'string') {
      return jsonError(-32600, 'Invalid request', req && req.id != null ? req.id : null, 400);
    }
    if (!ALLOWED_METHODS.has(req.method)) {
      return jsonError(-32601, `Method not allowed: ${req.method}`, req.id ?? null, 403);
    }
  }

  if (!requests.length || new Set(requests.map(r => r.id)).size !== requests.length) {
    return jsonError(-32600, 'Invalid batch', null, 400);
  }
  const write = requests.some(r => r.method === 'eth_sendRawTransaction');
  const key = JSON.stringify(body);
  // Coalesce identical in-flight reads only. Never cache balances or join writes.
  let task = !write && pending.get(key);
  if (!task) {
    task = resolveRpc(body, requests, write);
    if (!write) pending.set(key, task);
  }
  try {
    const result = await task;
    if (!result) return jsonError(-32603, 'Polygon RPC unavailable', Array.isArray(body) ? null : body.id, 502);
    return Response.json(result, {headers:{...CORS_HEADERS,'Cache-Control':'no-store'}});
  } finally {
    if (pending.get(key) === task) pending.delete(key);
  }
}

const pending = new Map();
const unhealthyUntil = new Map();
async function post(url, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, {
      method:'POST', body:JSON.stringify(body), signal:ctrl.signal,
      headers:{'Content-Type':'application/json','Cache-Control':'no-store'}
    });
    if (!res.ok) throw new Error('Polygon provider HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function validReply(req, row) {
  if (!row || row.id !== req.id || row.jsonrpc !== '2.0') return false;
  if (row.error) return Number.isInteger(row.error.code) && !('result' in row);
  if (req.method === 'eth_chainId') return row.result === POLYGON_CHAIN_ID;
  if (['eth_blockNumber','eth_getBalance','eth_getTransactionCount','eth_gasPrice'].includes(req.method))
    return typeof row.result === 'string' && /^0x(0|[1-9a-f][0-9a-f]*)$/i.test(row.result);
  if (req.method === 'eth_call') return typeof row.result === 'string' && /^0x([0-9a-f]{2})*$/i.test(row.result);
  return 'result' in row;
}

async function resolveRpc(body, requests, write) {
  const endpoints = UPSTREAMS.filter(url => !(unhealthyUntil.get(url) > Date.now()));
  for (const url of (endpoints.length ? endpoints : UPSTREAMS)) {
    let submitted = false;
    try {
      const probe = {id:'polygon-network',method:'eth_chainId',jsonrpc:'2.0',params:[]};
      const identity = await post(url, probe);
      if (!validReply(probe, identity) || identity.result !== POLYGON_CHAIN_ID) throw new Error('Wrong chain');
      if (!Array.isArray(body) && body.method === 'eth_chainId') return {...identity,id:body.id};
      submitted = write;
      const data = await post(url, body);
      const rows = Array.isArray(body) ? data : [data];
      if (!Array.isArray(rows) || rows.length !== requests.length ||
          !requests.every(req => validReply(req, rows.find(r => r?.id === req.id)))) {
        throw new Error('Invalid Polygon response');
      }
      unhealthyUntil.delete(url);
      return data; // Preserve JSON-RPC execution errors, including reverts.
    } catch {
      unhealthyUntil.set(url, Date.now() + 15000);
      if (submitted) break; // Never replay a broadcast with an ambiguous result.
    }
  }
  return null;
}

function jsonError(code, message, id, httpStatus) {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }),
    { status: httpStatus, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } }
  );
}
