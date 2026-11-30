/**
 * CF Pages Function — POST /api/capital-hub/charge
 *
 * Phase 1.0.1D.4.2.5.1 (GATE B — server-bound charge identity).
 *
 * This is the DEDICATED protected path for the Capital Hub "Charge in USDC"
 * operation. Unlike the conventional Billing endpoints (/api/payment-links,
 * /api/invoice), the protected identity here is bound to the SERVER, not to a
 * client-supplied marker: the idempotency key is MANDATORY and `source:'capital-hub'`
 * is forced by the server before delegating to the internal Billing services.
 *
 * A client cannot reach this endpoint without a valid idempotency key (400), and
 * therefore cannot bypass the GatewayChargeLock for the protected flow. The
 * conventional Billing endpoints remain unchanged for legacy consumers.
 *
 * Body: { kind:'link'|'invoice', ...charge fields..., idempotencyKey }
 */

import { onRequestPost as paylinksPost } from '../payment-links.js';
import { onRequestPost as invoicePost } from '../invoice.js';

function jsonResp(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestPost(context) {
  const { request } = context;

  let body;
  try { body = await request.json(); } catch (_) { body = null; }
  if (!body || typeof body !== 'object') {
    return jsonResp({ error: 'Invalid request body' }, 400);
  }

  // GATE B — SERVER-bound protected path. The idempotency key is mandatory and is
  // validated server-side (never trusted to be optional). The source marker is
  // FORCED here, so the internal Billing handler always treats this as the
  // protected (atomic) flow.
  if (typeof body.idempotencyKey !== 'string' || !body.idempotencyKey.trim()) {
    return jsonResp({ error: 'Idempotency key required' }, 400);
  }

  const type = body.kind === 'invoice' ? 'invoice' : 'link';
  const protectedBody = { ...body, source: 'capital-hub' };

  // Reuse the internal Billing services with a freshly-constructed request so the
  // downstream handler re-reads the (server-forced) body.
  const subContext = {
    ...context,
    request: new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(protectedBody),
    }),
  };

  return type === 'invoice' ? invoicePost(subContext) : paylinksPost(subContext);
}
