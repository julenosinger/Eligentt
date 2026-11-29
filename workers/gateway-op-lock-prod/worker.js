// GatewayOpLock — PRODUCTION Worker entry.
// Re-exports the Durable Object class from the shared source so this Worker and the
// Pages Functions stay in lock-step (no duplicated class definition). Same source as
// the preview Worker; this Worker exists only to provide a SEPARATE namespace for
// production financial isolation.

export { GatewayOpLock } from '../../functions/api/gateway/gateway-op-lock.do.js';

export default {
  async fetch() {
    return new Response('GatewayOpLock production worker — DO only (no public HTTP route).', { status: 404 });
  },
};
