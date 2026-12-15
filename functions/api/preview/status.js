import {capabilities} from '../agent/index.js';
import {paymentReady} from '../../lib/payment-coordination.mjs';
import {challenge} from '../../lib/auth-challenge.mjs';
import {resolveProvider} from '../_ai/orchestrator.js';

// Public capability flags only. The Reown project identifier is public client
// configuration. Never serialize the environment or a provider object here.
export function onRequestGet({request,env}) {
  if (env.GATEWAY_ENV !== 'preview' || !new URL(request.url).hostname.endsWith('.elligentttest.pages.dev')) {
    return Response.json({error:'not_found'},{status:404});
  }
  return diagnostics(env);
}

async function diagnostics(env) {
  const id = env.WC_PROJECT_ID;
  const ai = resolveProvider(env);
  const [paymentLock,authStatus] = await Promise.all([
    paymentReady(env), challenge(env,'health',{action:'health'})
  ]);
  return Response.json({
    environment:'preview',
    walletConnectProjectId:typeof id === 'string' && /^[a-f0-9]{32}$/i.test(id) ? id : null,
    sessions:!!env.AUTH_KV,
    mailConfigured:!!(env.RESEND_API_KEY && env.MAIL_FROM?.trim()),
    authChallenge:authStatus === 200,
    paymentLockBinding:!!env.PAYMENT_LOCK,
    // The legacy flag describes the platform wallet only. Personal wallets
    // never require a global wallet ID or platform address.
    circlePersonal:capabilities(env),
    circleManagedConfigured:!!(env.CIRCLE_API_KEY && env.CIRCLE_ENTITY_SECRET &&
      env.CIRCLE_WALLET_ID && /^0x[0-9a-f]{40}$/i.test(env.CIRCLE_WALLET_ADDRESS || '')),
    registration:!!(env.AUTH_KV && env.AUTH_SECRET && env.RESEND_API_KEY && env.MAIL_FROM?.trim() &&
      authStatus === 200),
    billingStorage:!!env.PAYMENT_LINKS,
    rateLimitStorage:!!env.RATE_LIMIT_KV,
    paymentLock,
    aiProvider:ai.ok ? 'configured' : ai.code,
    chatConfigured:!!(ai.ok && env.AUTH_KV),
    gatewayBinding:!!env.GATEWAY_OP_LOCK,
    treasuryCoordinator:!!env.TREASURY_COORDINATOR
  },{headers:{'Cache-Control':'no-store'}});
}
