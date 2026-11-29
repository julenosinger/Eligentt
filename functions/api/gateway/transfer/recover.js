/**
 * CF Pages Function — POST /api/gateway/transfer/recover
 *
 * Recovery (GATE D): returns the attestation + operator signature for a pending mint.
 * The wallet-control signature travels in the POST body (never a URL query string).
 * The actual logic lives in transfer.js (onRequestPostRecover).
 */
export { onRequestPostRecover as onRequestPost } from '../transfer.js';
