export { PaymentLock } from '../../functions/api/payment-lock.do.js';
export { AuthChallenge } from './challenge.js';

// Internal namespace bindings only. No public coordination API.
export default { fetch: () => new Response(null, { status: 404 }) };
