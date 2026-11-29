// GatewayChargeLock — Worker entry (PREVIEW-ONLY).
export { GatewayChargeLock } from '../../functions/api/gateway/gateway-charge-lock.do.js';

export default {
  async fetch() {
    return new Response('GatewayChargeLock worker — DO only (no public HTTP route).', { status: 404 });
  },
};
