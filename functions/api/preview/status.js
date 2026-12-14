import {resolveProvider} from '../_ai/orchestrator.js';

// Public capability flags only. The Reown project identifier is public client
// configuration. Never serialize the environment or a provider object here.
export function onRequestGet({request,env}) {
  if (env.GATEWAY_ENV !== 'preview' || !new URL(request.url).hostname.endsWith('.elligentttest.pages.dev')) {
    return Response.json({error:'not_found'},{status:404});
  }
  const id = env.WC_PROJECT_ID;
  const ai = resolveProvider(env);
  return Response.json({
    environment:'preview',
    walletConnectProjectId:typeof id === 'string' && /^[a-f0-9]{32}$/i.test(id) ? id : null,
    sessions:!!env.AUTH_KV,
    registration:!!(env.AUTH_KV && env.AUTH_SECRET && env.RESEND_API_KEY),
    billingStorage:!!env.PAYMENT_LINKS,
    rateLimitStorage:!!env.RATE_LIMIT_KV,
    paymentLock:!!env.PAYMENT_LOCK,
    aiProvider:ai.ok ? 'configured' : ai.code,
    chatConfigured:!!(ai.ok && env.AUTH_KV),
    gatewayBinding:!!env.GATEWAY_OP_LOCK,
    treasuryCoordinator:!!env.TREASURY_COORDINATOR
  },{headers:{'Cache-Control':'no-store'}});
}
