/**
 * AUTONOMA-6B — Circle dev-controlled Wallets helper (server-side only).
 * ═══════════════════════════════════════════════════════════════════════
 * Implements the official Circle Wallets (developer-controlled) REST flow so
 * the Autonoma agent can sign + broadcast through a Circle-managed wallet
 * WITHOUT any private key ever reaching the browser.
 *
 * Credentials are read from `context.env` (Cloudflare Secrets) ONLY:
 *   CIRCLE_API_KEY          — Circle API key (Bearer auth)
 *   CIRCLE_ENTITY_SECRET    — the developer entity secret (never leaves server)
 *   CIRCLE_WALLET_ID        — the dev-controlled wallet id to use
 *   CIRCLE_WALLET_ADDRESS   — the wallet address (for nonce/verification)
 *
 * Official API reference (validate against the live docs before enabling):
 *   https://developers.circle.com/api-reference/wallets
 * Endpoints used (dev-controlled Wallets API):
 *   GET  /v1/w3s/config/entity                       → entity public key
 *   POST /v1/w3s/developer/transactions/contractExecution
 *
 * This file is NOT routed by Cloudflare Pages (leading underscore).
 */

const W3S_BASE = 'https://api.circle.com/v1/w3s';

// PLATFORM wallet address — exported for legacy reference only. // arc-studio-allow-onchain-literal
// This is the PLATFORM/ADMIN wallet; it must NEVER be used as a user's
// personal wallet identity. Per-user wallet addresses are stored in KV
// under user.circleWalletId / user.circleWalletAddress and resolved via
// resolveUserWallet() / getUserCredentials(). Any code that reads this
// constant as a user identity is a security bug. The authoritative runtime
// value is env.CIRCLE_WALLET_ADDRESS (Cloudflare Secret).
const CANONICAL_CIRCLE_WALLET = '0x794eb2f43a333e9eab9731d8f5e5423d5ec628eb'; // arc-studio-allow-onchain-literal

const CHAIN_RPC = {
  5042: 'https://rpc.mainnet.arc.io',
  1: 'https://cloudflare-eth.com',
  8453: 'https://mainnet.base.org',
  42161: 'https://arb1.arbitrum.io/rpc',
  10: 'https://mainnet.optimism.io',
  137: 'https://polygon-bor-rpc.publicnode.com',
};

const DEFAULT_ALLOWED_ORIGINS = 'https://execdaat.xyz,https://elligentt.xyz,https://elligente.pages.dev,https://elligentttest.pages.dev';

function getCredentials(env) {
  return {
    apiKey: (env && env.CIRCLE_API_KEY) || '',
    entitySecret: (env && env.CIRCLE_ENTITY_SECRET) || '',
    walletId: (env && env.CIRCLE_WALLET_ID) || '',
    walletAddress: (env && env.CIRCLE_WALLET_ADDRESS) || '',
  };
}

function isConfigured(env) {
  const c = getCredentials(env);
  return !!(c.apiKey && c.entitySecret && c.walletId && c.walletAddress);
}

function allowedOrigin(env) {
  const list = ((env && env.ALLOWED_ORIGINS) || DEFAULT_ALLOWED_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean);
  return list;
}

function corsHeaders(env, request) {
  const origin = (request && request.headers && request.headers.get('Origin')) || '';
  const allow = allowedOrigin(env).includes(origin) ? origin : allowedOrigin(env)[0] || '*';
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
    headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control':'private, no-store' }, corsHeaders(env, request)),
  });
}

function err(message, status, env, request) {
  return json({ ok: false, error: message }, status || 500, env, request);
}

/* ── crypto helpers ── */
function pemToArrayBuffer(pem) {
  const b64 = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function hexToBytes(hex) {
  const clean = String(hex).replace(/^0x/, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/* ── Circle Wallets API ── */
// workerd supports manual and follow only. Use manual so no authenticated
// request can be redirected. A 3xx response fails the HTTP success check.
async function fetchEntityPublicKey(env) {
  const creds = getCredentials(env);
  // Correct endpoint per Circle API docs: GET /v1/w3s/config/entity/publicKey
  // (the legacy /config/entity endpoint returns only appId, not publicKey)
  const resp = await fetch(W3S_BASE + '/config/entity/publicKey', {
    method: 'GET', redirect:'manual', signal:AbortSignal.timeout(6000),
    headers: { Authorization: 'Bearer ' + creds.apiKey, 'Content-Type': 'application/json' },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw Error('Circle entity key unavailable ('+resp.status+')');
  }
  // Response shape: { data: { publicKey: "-----BEGIN PUBLIC KEY-----..." } }
  const pub = (data && data.data && data.data.publicKey) || (data && data.publicKey) || null;
  if (!pub) {
    throw Error('Circle entity key missing');
  }
  return pub;
}

export function importEntityKey(pem) {
  return crypto.subtle.importKey('spki', pemToArrayBuffer(pem),
    { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
}

// Encrypt the entity secret with Circle's entity public key (RSA-OAEP/SHA-256).
async function encryptEntitySecret(env) {
  const creds = getCredentials(env);
  if (!/^(?:0x)?[a-f0-9]{64}$/i.test(creds.entitySecret)) throw Error('Invalid entity secret format');
  const pubPem = await fetchEntityPublicKey(env);
  const key = await importEntityKey(pubPem);
  const secretBytes = hexToBytes(creds.entitySecret);
  const encrypted = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, secretBytes);
  return bytesToBase64(new Uint8Array(encrypted));
}

/**
 * Create + sign + broadcast a contract-execution transaction through the
 * Circle dev-controlled wallet. Returns Circle's response (contains txHash/state).
 */
async function createContractExecution(env, req) {
  const creds = getCredentials(env);
  const entitySecretCiphertext = await encryptEntitySecret(env);
  const body = {
    idempotencyKey: req.idempotencyKey,
    walletId: req.walletIdOverride || creds.walletId,
    contractAddress: req.contractAddress,
    abiFunctionSignature: req.abiFunctionSignature,
    abiParameters: req.abiParameters || [],
    ...(req.networkFee ? customFee(req.networkFee) : {feeLevel:'MEDIUM'}),
    entitySecretCiphertext,
  };
  if (req.abiFunctionSignature === '@reviewed-li.fi') {
    if (!isReviewedRouter(req.contractAddress) || !req.reviewed || req.value)
      throw Error('Invalid reviewed route');
    // Circle expects either callData or an ABI. Wrapping router calldata in
    // execute(bytes) changes its selector and invalidates the reviewed step.
    delete body.abiFunctionSignature;
    delete body.abiParameters;
    body.callData = req.abiParameters[0];
  }
  if (req.value && req.value !== '0x0' && req.value !== '0') body.value = req.value;

  const resp = await fetch(W3S_BASE + '/developer/transactions/contractExecution', {
    method: 'POST', redirect:'manual',
    headers: { Authorization: 'Bearer ' + creds.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error('Circle contractExecution failed (' + resp.status + ')');
  }
  return data;
}

// Query the nonce for the circle wallet on a given chain (eth_getTransactionCount).
async function fetchNonce(env, chainId, address, walletIdOverride) {
  const creds = getCredentials(env);
  // Use explicit walletId when provided (per-user wallet), otherwise fall back to platform
  const resolvedWalletId = walletIdOverride || creds.walletId;

  // ── Primary: Circle Wallets API nonce (no RPC call, no rate-limit risk) ──
  // GET /v1/w3s/wallets/{walletId} returns the wallet's current nonce field.
  if (creds.apiKey && resolvedWalletId) {
    try {
      const wResp = await fetch(W3S_BASE + '/wallets/' + resolvedWalletId, {
        method: 'GET', redirect:'manual',
        headers: {
          'Authorization': 'Bearer ' + creds.apiKey,
          'Content-Type': 'application/json',
        },
      });
      const wData = wResp.ok ? await wResp.json().catch(() => ({})) : null;
      // Circle returns { data: { wallet: { accountType, nonce, ... } } }
      const nonce = wData && wData.data && wData.data.wallet && wData.data.wallet.nonce;
      if (nonce != null) return '0x' + Number(nonce).toString(16);
    } catch (_) {
      // fall through to RPC
    }
  }
  // Note: resolvedWalletId used above for Circle API; address used below for RPC fallback

  // ── Fallback: eth_getTransactionCount via RPC with retry ──
  const rpc = CHAIN_RPC[chainId];
  if (!rpc) throw new Error('Unsupported chain ' + chainId);
  const target = address || creds.walletAddress;
  if (!target) throw new Error('Circle wallet address missing');

  let lastErr = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 300 * attempt));
    try {
      const resp = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'eth_getTransactionCount',
          params: [target, 'pending'],
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (data && data.result != null) return data.result;
      lastErr = (data && data.error && data.error.message) || 'empty result';
      // If rate-limited, retry; otherwise break immediately
      if (lastErr.toLowerCase().indexOf('rate') === -1) break;
    } catch (e) {
      lastErr = e.message || String(e);
    }
  }
  throw new Error('Nonce lookup failed: ' + lastErr);
}

/* ── Operation status reconciliation ────────────────────────────────────────
   The Circle contractExecution response may carry an operation UUID (`id`)
   BEFORE the EVM transaction hash is available. These helpers reconcile the
   Circle operation id → EVM txHash → on-chain receipt, so the client never
   treats the Circle UUID as a transaction hash.
   ─────────────────────────────────────────────────────────────────────── */

// Query a Circle transaction by its operation id.
// The Circle GET /transactions/{id} response nests the transaction under
// `data.transaction` (unlike the flat `data` object returned by the
// contractExecution POST). Normalize both shapes to the transaction object
// itself so callers read a single consistent shape (state / txHash).
async function getTransaction(env, txId) {
  const creds = getCredentials(env);
  const resp = await fetch(W3S_BASE + '/transactions/' + txId, {
    method: 'GET', redirect:'manual',
    headers: { Authorization: 'Bearer ' + creds.apiKey, 'Content-Type': 'application/json' },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error('Circle transaction lookup failed (' + resp.status + ')');
  }
  return (data && data.data && data.data.transaction) || (data && data.data) || data || {};
}

// Query an EVM transaction receipt on a given chain (returns null while pending).
async function getReceipt(chainId, txHash) {
  const rpc = CHAIN_RPC[chainId];
  if (!rpc) throw new Error('Unsupported chain ' + chainId);
  const resp = await fetch(rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [txHash] }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error('RPC receipt lookup failed (' + resp.status + ')');
  return (data && data.result) || null;
}

/* ───────────────────────────────────────────────────────────────────────
   AUTONOMA-6C — Structured request → Circle contract-execution descriptor.
   The endpoint never accepts a raw transaction as the authority of truth.
   Every operation maps to a concrete, allowlisted contract + real ABI.
   ─────────────────────────────────────────────────────────────────────── */

// Known/allowlisted contracts (mirror functions/api/shared-config.mjs SIGN_ALLOWLIST,
// lowercased). A contractExecution request may ONLY target one of these.
const LI_FI_DIAMOND = '0xa4072583658fae592a3506a42431cb6316a8d40b'; // arc-studio-allow-onchain-literal
export function isReviewedRouter(target) { return typeof target==='string' && target.toLowerCase()===LI_FI_DIAMOND; }
const SIGN_ALLOWLIST = [
  '0x3600000000000000000000000000000000000000', // USDC
  '0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1', // EURC
  '0x171a4217b86a807a64eb94757db6849fb4bdbaa0', // CIRBTC
  '0xbfc9e8f79bd30b912081ae88f9ad0a515f08c2f1', // TreasuryVault
  '0x18076d992005186aeb13ac5270cad6e27db95247', // Pool
  '0x17cfb1aacbc64d0f0c247ed261b66c3d56e3eb16', // CrosschainBatch
  '0x0a127252248ded4499c910e7e187e77c804cf19a', // MultiSendExecutor V4
  '0xca11bde05977b3631167028862be2a173976ca11', // Multicall3
  '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', // CCTP TokenMessenger
  '0x81d40f21f12a8f0e3252bccb954d722d4c464b64', // CCTP MessageTransmitter
  '0xfd78ee919681417d192449715b2594ab58f5d002', // CCTP TokenMinter
  '0x5294e9927c3306dcbadb03fe70b92e01ccede505', // Memo
  '0x0000000000000000000000000000000000000001', // SwapRouter // arc-studio-allow-onchain-literal
  LI_FI_DIAMOND, // LI.FI Diamond (Arc Mainnet) // arc-studio-allow-onchain-literal
].map((a) => a.toLowerCase());

const KNOWN_CONTRACTS = {
  USDC: '0x3600000000000000000000000000000000000000',
  CCTP_TOKEN_MESSENGER: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
};

function isAddress(a) {
  return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);
}

function isKnownContract(addr) {
  return typeof addr === 'string' && SIGN_ALLOWLIST.indexOf(addr.toLowerCase()) !== -1;
}

function toBytes32Hex(bytes32Like) {
  const s = String(bytes32Like || '');
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s;
  if (isAddress(s)) return '0x' + s.slice(2).padStart(64, '0');
  throw new Error('invalid bytes32');
}

export function networkFee(input){
  const fee={};
  for(const key of ['ceiling','gasLimit','maxFeeWei','tipWei']){
    const n=input?.[key];
    if(typeof n!=='string'||!/^(0|[1-9]\d{0,77})$/.test(n)||BigInt(n)>=2n**256n)
      throw Error('Invalid network fee');
    fee[key]=n;
  }
  const cost=BigInt(fee.gasLimit)*BigInt(fee.maxFeeWei);
  if(cost===0n||cost>BigInt(fee.ceiling)||BigInt(fee.tipWei)>BigInt(fee.maxFeeWei))
    throw Error('Network fee exceeds reviewed budget');
  return fee;
}

// Circle accepts EIP-1559 prices in gwei and an integer unit limit.
// Keep all other requests on their original fee level.
function customFee(input){
  const {gasLimit,maxFeeWei,tipWei}=networkFee(input);
  const gwei=n=>String(BigInt(n)/1000000000n)+'.'+String(BigInt(n)%1000000000n).padStart(9,'0');
  return {gasLimit,maxFee:gwei(maxFeeWei),priorityFee:gwei(tipWei)};
}


/**
 * Map a structured request into a Circle contract-execution descriptor.
 *   { type:'transfer', tokenAddress, to, amount }
 *   { type:'bridge', amount, destinationDomain, mintRecipient, burnToken?, destinationCaller?, maxFee?, finality? }
 *   { type:'swap' | 'multisend' | 'contractExecution', contractAddress, abiFunctionSignature, abiParameters, value? }
 *
 * FAIL-CLOSED: unknown type, unknown/unauthorized contract, or invalid ABI
 * signature throws — the request is rejected, never silently re-routed.
 */
function mapStructuredRequest(req) {
  if (!req || typeof req !== 'object') throw new Error('missing request');
  const type = req.type || 'contractExecution';

  if (type === 'transfer' || type === 'send') {
    if (!req.tokenAddress || !req.to || req.amount == null) {
      throw new Error('transfer requires tokenAddress, to, amount');
    }
    if (!isKnownContract(req.tokenAddress)) throw new Error('transfer token not allowlisted');
    if (!isAddress(req.to)) throw new Error('transfer recipient invalid');
    return {
      contractAddress: String(req.tokenAddress).toLowerCase(),
      abiFunctionSignature: 'transfer(address,uint256)',
      abiParameters: [String(req.to), String(req.amount)],
      value: null,
    };
  }

  if (type === 'bridge' || type === 'depositForBurn') {
    // Real CCTP V2 TokenMessenger.depositForBurn (source chain) — same signature
    // and contract the existing CCTP V2 bridge uses.
    if (req.amount == null) throw new Error('bridge requires amount');
    const destDomain = Number(req.destinationDomain);
    if (!Number.isFinite(destDomain) || destDomain < 0) throw new Error('bridge requires destinationDomain');
    const mintRecipient = toBytes32Hex(req.mintRecipient);
    const burnToken = req.burnToken || KNOWN_CONTRACTS.USDC;
    if (!isKnownContract(burnToken)) throw new Error('bridge burn token not allowlisted');
    const destinationCaller = req.destinationCaller != null ? toBytes32Hex(req.destinationCaller) : '0x' + '0'.repeat(64);
    const maxFee = req.maxFee != null ? String(req.maxFee) : '500000'; // 0.5 USDC default (existing flow)
    const finality = req.finality != null ? String(Math.floor(Number(req.finality))) : '1000';
    return {
      contractAddress: KNOWN_CONTRACTS.CCTP_TOKEN_MESSENGER.toLowerCase(),
      abiFunctionSignature: 'depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)',
      abiParameters: [String(req.amount), String(destDomain), mintRecipient, String(burnToken).toLowerCase(), destinationCaller, maxFee, finality],
      value: null,
    };
  }

  // swap / multisend / generic contractExecution: the adapter supplies the real
  // contract + ABI. The contract MUST be allowlisted; the signature MUST be a
  // syntactically valid ABI function signature.
  if (type === 'swap' || type === 'multisend' || type === 'contractExecution') {
    if (!req.contractAddress || !req.abiFunctionSignature) {
      throw new Error(type + ' requires contractAddress, abiFunctionSignature');
    }
    if (!isKnownContract(req.contractAddress)) throw new Error('contract not allowlisted');
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*\([a-zA-Z0-9\[\],\s]*\)$/.test(req.abiFunctionSignature)) {
      throw new Error('invalid abiFunctionSignature');
    }
    if (req.abiParameters != null && !Array.isArray(req.abiParameters)) {
      throw new Error('abiParameters must be an array');
    }
    return {
      contractAddress: String(req.contractAddress).toLowerCase(),
      abiFunctionSignature: req.abiFunctionSignature,
      abiParameters: req.abiParameters || [],
      value: req.value || null,
    };
  }

  // lifi: raw calldata execution through the LI.FI Diamond.
  // The calldata is an opaque bytes payload produced by the LI.FI API.
  // We wrap it as execute(bytes) so the Circle SDK receives a valid ABI call.
  // Security: contractAddress must be the allowlisted LI.FI Diamond only.
  if (type === 'lifi') {
    if (!req.contractAddress || !req.calldata) {
      throw new Error('lifi requires contractAddress and calldata');
    }
    if (!isKnownContract(req.contractAddress)) throw new Error('contract not allowlisted');
    // Validate calldata is a hex string
    if (typeof req.calldata !== 'string' || !/^0x[0-9a-fA-F]+$/.test(req.calldata)) {
      throw new Error('lifi calldata must be a hex string');
    }
    return {
      contractAddress: String(req.contractAddress).toLowerCase(),
      abiFunctionSignature: 'execute(bytes)',
      abiParameters: [req.calldata],
      value: req.value || null,
    };
  }

  throw new Error('unknown request type: ' + type);
}

/**
 * Derive a deterministic UUID v4 from an arbitrary string seed.
 * Uses SHA-256 so the same seed always produces the same UUID — safe for
 * idempotency keys that must be stable across retries without clock skew.
 * Output is a valid RFC-4122 UUID v4 (variant bits set correctly).
 */
async function deterministicUUID(seed) {
  const enc = new TextEncoder();
  const hashBuf = await crypto.subtle.digest('SHA-256', enc.encode(seed));
  const b = new Uint8Array(hashBuf).slice(0, 16);
  // Set version 4 (bits 12-15 of byte 6)
  b[6] = (b[6] & 0x0f) | 0x40;
  // Set variant bits 10 (bits 6-7 of byte 8)
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Generate a random UUID v4 (crypto.randomUUID when available, fallback via
 * getRandomValues). Each call returns a unique value — required by Circle for
 * every mutating request (idempotencyKey + entitySecretCiphertext must both be
 * fresh per request to prevent replay-attack rejection).
 */
function randomUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Manual fallback for environments without randomUUID
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10
  const h = Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20,32)}`;
}

async function createUserWallet(env, userId, userEmail, beforeSubmit) {
  const creds = getCredentials(env);
  if (!creds.apiKey || !creds.entitySecret) {
    throw new Error('Circle API key or entity secret not configured');
  }

  // ── Step 1: Resolve walletSetId ───────────────────────────────────────────
  // Prefer a pre-configured shared wallet set (CIRCLE_WALLET_SET_ID env secret).
  // If absent, create one per-user. Each call to POST /walletSets MUST send a
  // fresh entitySecretCiphertext — Circle rejects reused ciphertexts.
  let resolvedWalletSetId = (env && env.CIRCLE_WALLET_SET_ID) || null;

  if (!resolvedWalletSetId) {
    const wsCiphertext = await encryptEntitySecret(env); // fresh per request
    const wsBody = {
      // DETERMINISTIC idempotency key derived from the user id: concurrent or
      // retried provisioning requests resolve to the SAME wallet set at Circle
      // (idempotent dedupe), so a double-click / multi-tab / OTP race cannot
      // create duplicate wallet sets. The entitySecretCiphertext stays fresh
      // (RSA-OAEP is randomized) — dedupe is keyed on idempotencyKey only.
      idempotencyKey: await deterministicUUID('elligentt:provision-walletset:' + userId),
      entitySecretCiphertext: wsCiphertext,
      name: 'Elligentt',
    };
    const wsResp = await fetch(W3S_BASE + '/developer/walletSets', {
      method: 'POST', redirect:'manual', signal:AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + creds.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(wsBody),
    });
    const wsData = await wsResp.json().catch(() => ({}));
    if (!wsResp.ok) {
      throw Error('Circle wallet set unavailable ('+wsResp.status+')');
    }
    resolvedWalletSetId = wsData && wsData.data && wsData.data.walletSet && wsData.data.walletSet.id;
    if (!resolvedWalletSetId) {
      throw Error('Circle wallet set ID missing');
    }
  }

  // ── Step 2: Create wallet ─────────────────────────────────────────────────
  // entitySecretCiphertext MUST be unique per request — generate fresh one.
  // blockchain: "ARC" = Arc Mainnet (chain id 5042). "ARC-TESTNET" for testnet.
  const walletCiphertext = await encryptEntitySecret(env);
  const walletBody = {
    // DETERMINISTIC idempotency key derived from the user id — concurrent or
    // retried requests resolve to the SAME per-user wallet at Circle (dedupe),
    // guaranteeing "one logical Circle wallet per user".
    idempotencyKey: await deterministicUUID('elligentt:provision-wallet:' + userId),
    entitySecretCiphertext: walletCiphertext,
    accountType: 'EOA',
    walletSetId: resolvedWalletSetId,
    blockchains: ['ARC'],                    // Arc Mainnet — NOT "ARC-MAINNET"
    count: 1,
    metadata: [{ name: userEmail || userId, refId: userId }],
  };
  await beforeSubmit();
  const resp = await fetch(W3S_BASE + '/developer/wallets', {
    method: 'POST', redirect:'manual', signal:AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + creds.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(walletBody),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw Error('Circle wallet request failed ('+resp.status+')');
  }
  const wallets = data && data.data && data.data.wallets;
  if (!Array.isArray(wallets) || wallets.length !== 1) {
    throw Error('Unexpected wallet count');
  }
  const w = wallets[0];
  return {
    walletId: w.id,
    address: w.address,
    refId: w.refId,
    blockchain: w.blockchain,
    accountType: w.accountType,
  };
}

/**
 * Resolve effective credentials for a user.
 * If the user has a per-user Circle wallet (user.circleWalletId), use it.
 * No personal association means no delegated signer.
 * Returns { apiKey, entitySecret, walletId, walletAddress }.
 */
function getUserCredentials(env, user) {
  const base = getCredentials(env);
  if (user && user.circleWalletId && user.circleWalletAddress) {
    return {
      apiKey: base.apiKey,
      entitySecret: base.entitySecret,
      isPerUser:true,
      walletId: user.circleWalletId,
      walletAddress: user.circleWalletAddress,
    };
  }
  return null;
}

export {
  deterministicUUID,
  W3S_BASE, CHAIN_RPC, getCredentials, isConfigured, corsHeaders, json, err,
  createContractExecution, fetchNonce, getTransaction, getReceipt, CANONICAL_CIRCLE_WALLET,
  mapStructuredRequest, isKnownContract, isAddress, SIGN_ALLOWLIST, KNOWN_CONTRACTS,
  createUserWallet, getUserCredentials, encryptEntitySecret,
};
