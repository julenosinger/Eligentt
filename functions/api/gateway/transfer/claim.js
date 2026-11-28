/**
 * CF Pages Function — POST /api/gateway/transfer/claim
 *
 * Atomic mint claim (GATE D). The actual logic lives in transfer.js
 * (onRequestPostClaim); this file imports and re-exports it for routing.
 */
export { onRequestPostClaim as onRequestPost } from '../transfer.js';
