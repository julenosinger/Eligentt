import { ticketRoutes } from '../../lib/lifi-step.mjs';
import { lifiRead } from '../../lib/lifi-read.mjs';
/**
 * LI.FI — /advanced/routes proxy (server-side only).
 * ═══════════════════════════════════════════════════════════════════════
 * Forwards validated requests to https://li.quest/v1/advanced/routes
 * and returns ALL available routes so the UI can present a comparison.
 *
 *   GET  /api/lifi/routes  → availability check
 *   POST /api/lifi/routes  → fetch multiple routes from LI.FI
 *
 * Never exposes LIFI_API_KEY to the browser.
 */
const LIFI_BASE = 'https://li.quest/v1';
const DEFAULT_ALLOWED_ORIGINS = 'https://elligente.pages.dev,https://elligentttest.pages.dev,https://elligentt.xyz,https://execdaat.xyz,https://elligente-tower.pages.dev';

function allowedOrigins(env) {
  return ((env && env.ALLOWED_ORIGINS) || DEFAULT_ALLOWED_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(env, request) {
  const origin = (request && request.headers && request.headers.get && request.headers.get('Origin')) || '';
  const allow = allowedOrigins(env).includes(origin) ? origin : allowedOrigins(env)[0] || '*';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function json(data, status, env, request) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }, corsHeaders(env, request)),
  });
}

function isAddress(a) { return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a); }
function isChainId(n) { return Number.isFinite(Number(n)) && Number(n) > 0; }
function isAmountString(s) { return typeof s === 'string' && /^[0-9]+$/.test(s) && BigInt(s) > 0n; }

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: corsHeaders(context.env, context.request) });
}

export async function onRequestGet(context) {
  return json({ ok: true, available: true, provider: 'lifi', endpoint: 'routes' }, 200, context.env, context.request);
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try { body = await request.json(); } catch (_) {
    return json({ ok: false, error: 'Invalid JSON', code: 'BAD_JSON' }, 400, env, request);
  }
  body = body || {};

  // Fail-closed validation
  if (!isChainId(body.fromChainId) || !isChainId(body.toChainId)) {
    return json({ ok: false, error: 'Invalid fromChainId/toChainId', code: 'INVALID_CHAIN' }, 400, env, request);
  }
  if (!isAddress(body.fromTokenAddress) || !isAddress(body.toTokenAddress)) {
    return json({ ok: false, error: 'Invalid fromTokenAddress/toTokenAddress', code: 'INVALID_TOKEN' }, 400, env, request);
  }
  if (!isAmountString(body.fromAmount)) {
    return json({ ok: false, error: 'Invalid fromAmount', code: 'INVALID_AMOUNT' }, 400, env, request);
  }
  if (!isAddress(body.fromAddress)) {
    return json({ ok: false, error: 'Invalid fromAddress', code: 'INVALID_ADDRESS' }, 400, env, request);
  }
  if (body.toAddress != null && !isAddress(body.toAddress)) {
    return json({ ok: false, error: 'Invalid toAddress', code: 'INVALID_ADDRESS' }, 400, env, request);
  }

  // Slippage: /v1/advanced/routes requires options.slippage to be a number.
  // When caller requests 'auto' (Smart Slippage), omit the field so LI.FI
  // applies its own default — sending the string 'auto' causes a schema error.
  // Fall back to 0.005 (0.5 %) for any other invalid/absent value.
  const slippageNum = (body.slippage != null && body.slippage !== 'auto' &&
    Number.isFinite(Number(body.slippage)) &&
    Number(body.slippage) >= 0 && Number(body.slippage) <= 1)
      ? Number(body.slippage) : null;  // null = omit field

  const routeOptions = {
    integrator: (typeof body.integrator === 'string' && body.integrator) ? body.integrator : 'elligentt',
    order: 'RECOMMENDED',
    // Quote Simulation: filter routes that would revert before returning them.
    ...(body.simulate === true ? { simulate: true } : {}),
  };
  // Only add slippage when a valid numeric value was provided.
  if (slippageNum !== null) routeOptions.slippage = slippageNum;

  const upstream_body = {
    fromChainId: Number(body.fromChainId),
    toChainId: Number(body.toChainId),
    fromTokenAddress: body.fromTokenAddress,
    toTokenAddress: body.toTokenAddress,
    fromAmount: body.fromAmount,
    fromAddress: body.fromAddress,
    toAddress: body.toAddress || body.fromAddress,
    options: routeOptions,
  };

  const headers = { 'Content-Type': 'application/json' };
  const key = (env && env.LIFI_API_KEY) || '';
  if (key) headers['x-lifi-api-key'] = key;

  const {data,failure}=await lifiRead('routes',LIFI_BASE + '/advanced/routes',{
    method:'POST',headers,body:JSON.stringify(upstream_body)
  },request.signal,corsHeaders(env,request));
  if(failure)return failure;
  const upstreamRoutes=Array.isArray(data.routes)?data.routes:[];
  const routes=body.review===true ? await ticketRoutes(env,upstream_body,upstreamRoutes) : upstreamRoutes;
  const unavailableRoutes = data.unavailableRoutes || null;
  return json({ ok: true, routes, count: routes.length, unavailableRoutes }, 200, env, request);
}
