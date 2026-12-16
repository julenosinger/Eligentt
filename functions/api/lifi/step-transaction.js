import { verifyTicket, reviewStep } from '../../lib/lifi-step.mjs';
import { lifiRead } from '../../lib/lifi-read.mjs';
/**
 * LI.FI — /advanced/stepTransaction proxy (server-side only).
 * ═══════════════════════════════════════════════════════════════════════
 * Called ONLY for the step selected by the user.
 * Forwards to https://li.quest/v1/advanced/stepTransaction and returns
 * the transactionRequest for that specific step.
 *
 *   POST /api/lifi/step-transaction  → get transactionRequest for a step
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

export async function onRequestOptions(context) {
  return new Response(null, { status: 204, headers: corsHeaders(context.env, context.request) });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try { body = await request.json(); } catch (_) {
    return json({ ok: false, error: 'Invalid JSON', code: 'BAD_JSON' }, 400, env, request);
  }
  body = body || {};

  // The step object must be present
  if (!body.step || typeof body.step !== 'object') {
    return json({ ok: false, error: 'Missing step object', code: 'MISSING_STEP' }, 400, env, request);
  }

  // Basic sanity: step must have id, action, AND tool (required by LI.FI)
  const step = body.step;
  if (!step.id || !step.action) {
    return json({ ok: false, error: 'Invalid step: missing id or action', code: 'INVALID_STEP' }, 400, env, request);
  }
  if(body.ticket!=null && !(await verifyTicket(env,step,body.ticket))) {
    return json({ok:false,code:'INVALID_ROUTE',error:'Refresh the route'},409,env,request);
  }
  // Derive tool from toolDetails or id if missing (LI.FI requires this field)
  if (!step.tool) {
    if (step.toolDetails) {
      step.tool = step.toolDetails.key || step.toolDetails.name || '';
    }
    // Last resort: use step type or id — any non-empty string satisfies LI.FI validation
    if (!step.tool) step.tool = step.type || step.id || 'lifi';
  }

  const headers = { 'Content-Type': 'application/json' };
  const key = (env && env.LIFI_API_KEY) || '';
  if (key) headers['x-lifi-api-key'] = key;

  const {data,failure}=await lifiRead('step',LIFI_BASE + '/advanced/stepTransaction',{
    method:'POST',headers,body:JSON.stringify(step)
  },request.signal,corsHeaders(env,request));
  if(failure)return failure;
  if(body.ticket!=null) {
    const verified=await reviewStep(env,step,body.ticket,data);
    if(!verified)return json({ok:false,code:'ROUTE_CHANGED',error:'Review the updated route'},409,env,request);
    return json({ok:true,step:data,...verified},200,env,request);
  }
  return json({ ok: true, step: data }, 200, env, request);
}
