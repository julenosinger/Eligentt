/**
 * CF Pages Function — POST /api/gateway/transfer/release
 *
 * Release an atomic mint claim (GATE D): minting → accepted with the matching
 * claim token. The actual logic lives in transfer.js (onRequestPostRelease).
 */
export { onRequestPostRelease as onRequestPost } from '../transfer.js';
