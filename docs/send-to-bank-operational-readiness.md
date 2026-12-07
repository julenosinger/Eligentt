# Send Assets > Send to Bank (CPN) - what it takes to be operational

Scope: read-only analysis of the current code against Circle's published CPN docs (fetched 2026-12-07).
No production code was changed.

## 1. Verdict

The tab is well built on the outside (session auth, ownership checks, idempotency, calldata validation, 6 test
files) but it was written against an API shape that does not match Circle's real CPN contract, and it signs
with a method browser wallets do not have. A payout cannot succeed today, even with a valid API key.

There are 3 independent layers to fix: business onboarding, API/signing integration, compliance data.

## 2. Blockers found (evidence)

| # | Area | Current code | Circle CPN docs | Impact |
|---|------|--------------|-----------------|--------|
| B1 | Base URL | proxy forwards everything to https://api.circle.com/v2/cpn (functions/api/cpn/[[route]].mjs, CPN_BASE_URL) | quotes, payments, requirements, configurations, RFIs live under /v1/cpn; only the transaction create/submit endpoints are /v2/cpn | quotes and payments return 404/400 |
| B2 | Quote request | { amount, sourceCurrency:'USD', destinationCurrency, destinationCountry } (shared/cpnFiatPayout.js getQuotes) | { paymentMethodType, senderCountry, destinationCountry, sourceAmount{currency:'USDC'}, destinationAmount{amount,currency}, blockchain, senderType, recipientType, transactionVersion:'VERSION_2' } | rejected: required fields missing |
| B3 | Quote response | expects { quotes:[...] } with exchangeRate/provider/fee/estimatedSettlementTime | returns { data:[...] } with exchangeRate{rate,pair}, fees{totalAmount,breakdown}, fiatSettlementTime{min,max,unit}, quoteExpireDate, certificate (JWK) | UI would render empty/NaN cards |
| B4 | Payment creation | sends plain beneficiaryDetails / senderDetails (name, bank, account, country) | requires GET /payments/requirements?quoteId, then travelRuleData + beneficiaryAccountData encrypted as JWE (ECDH-ES+A128KW) with the quote certificate, plus senderAddress, refundAddress, blockchain, reasonForPayment, useCase (B2B/B2C/C2B/C2C) | payment cannot be created; also plaintext PII would pass through our proxy |
| B5 | Onchain step | gets { to, data, value, chainId } and calls signer.signTransaction(rawTx), then submits signedTransaction (shared/cpnFiatPayout.js, index.html saExecuteCPNPayout) | Transactions V2: POST /v2/cpn/payments/{id}/transactions returns messageToBeSigned = Permit2 PermitWitnessTransferFrom EIP-712 typed data; the OFI signs the typed data (eth_signTypedData_v4) and submits the signature | injected wallets (MetaMask etc.) do not implement signTransaction; the V1 calldata model (and validateTxObject) does not apply |
| B6 | Permit2 allowance | not handled | USDC allowance must be granted to the Permit2 contract before any payment | first signature would revert at settlement |
| B7 | Status machine | PENDING_REVIEW, PENDING_ONCHAIN, ONCHAIN_SUBMITTED, FIAT_PENDING... | CRYPTO_FUNDS_PENDING, COMPLETED, FAILED (+ statusAddendum), plus RFI states INFORMATION_REQUIRED, refunds, transaction states CREATED/PENDING/COMPLETED/FAILED | polling would never reach a known terminal state |
| B8 | Chains | allows 1, 5042, 8453, 42161, 10, 137, 43114 | supported list: Arc (V2 only), Ethereum, Polygon PoS, Solana | Base/Arbitrum/Optimism/Avalanche would be rejected by CPN |
| B9 | Corridors | hardcoded 20 currencies; free-text bank name / account / routing | per country + payment method (SPEI, PIX, wire, ...) with dynamic required fields (CLABE, PIX key, IBAN...) from /payments/requirements and /configurations/routes | many users cannot complete a valid payout; wrong fields are rejected |
| B10 | Amounts | parseFloat(sa-amount).toFixed(2) in saFetchCPNQuotes / saExecuteCPNPayout | CPN quotes by destination amount and returns exact source amount (6 decimals) | float rounding on a money path; amount may not match the quote |

## 3. Infrastructure and business prerequisites

1. Circle Hub account with CPN enabled (OFI onboarding via Circle account team). Without it the API key returns 403.
2. API key with CPN access. Prefix TEST_API_KEY = sandbox, LIVE_API_KEY = mainnet; same base URL, key decides the environment.
   Set as secret CPN_API_KEY in the Pages project (never in the repo).
3. Durable Object binding CPN_LOCK: class CpnLock exists (functions/api/cpn-lock.do.js) but is NOT bound in wrangler.jsonc.
   Today POST /api/cpn/payments fails closed with 503 CPN_LOCK_NOT_CONFIGURED (or runs on weaker KV locking if
   CPN_ALLOW_KV_FALLBACK=true, which should not be used for money).
4. AUTH_KV and a logged-in session (the proxy requires it). Wallet connection alone is not enough.
5. ALLOWED_ORIGINS default does not list elligentt.com (only CORS header, same-origin calls still work).
6. Webhook endpoint for payment/transaction/RFI events (recommended; polling only is fragile for hours-long fiat settlement).

## 4. Product / compliance decisions you must take first

D1. Who is the OFI? CPN is institution-to-institution. Elligentt (the company) is the OFI and its customers are
    senders. That means KYC/KYB of every sender, sanctions screening, and collecting the travel-rule originator
    data (name, address, account, DOB, nationality, ID number depending on corridor). The current form only asks
    sender name and country.
D2. Wallet model for the signature:
    A. User signs with own wallet (EIP-1193, Permit2 EIP-712). Fits the current UX. Circle's allowance guide shows an
       EIP-1193 example, but the wallet-compatibility page assumes a custodial/operational wallet. Confirm with the
       Circle account team that a retail wallet as senderAddress is allowed for your OFI agreement.
    B. Operational wallet (Circle developer-controlled or BYOW): user deposits USDC to you, backend signs and pays.
       Cleaner for CPN, but you custody funds (regulatory and accounting impact, new ledger).
D3. Which corridors/payment methods go live first (start with 1-2, e.g. USDC to MXN via SPEI or BRL via PIX) and the
    reason-for-payment / use-case rules (B2C vs C2C).
D4. Fee policy: CPN fees come in the quote (tax, BFI fee, gas in USDC). Decide if Elligentt adds its own fee.

## 5. Recommended plan (small, reversible phases)

Phase 0 - Onboarding (no code): Circle CPN enablement, sandbox + live keys, decisions D1-D4, legal review.

Phase 1 - Server contract (functions/api/cpn):
  - base URLs: /v1/cpn for quotes, payments, requirements, configurations, RFIs; /v2/cpn for transactions.
  - add routes: GET configurations/enabledRoutes, GET payments/requirements, GET quotes/{id}, RFI routes, refunds read.
  - keep session auth, ownership, idempotency, body cap; bind CPN_LOCK in wrangler.jsonc (preview first).
  - JWE encryption of travel-rule and beneficiary data must happen in the browser (or a dedicated Worker step that never
    logs it) so plaintext PII never reaches KV/logs. Use a vetted library (jose) with ECDH-ES+A128KW.
  - map CPN errors (e.g. 290211 wrong useCase) to clear user messages.

Phase 2 - Client (shared/cpnFiatPayout.js + saExecuteCPNPayout):
  - discover corridors from enabledRoutes instead of the hardcoded currency list.
  - quote by destination amount; render fees breakdown and quoteExpireDate countdown; refuse expired quotes.
  - dynamic beneficiary/travel-rule form generated from payments/requirements (and JSON schema guide).
  - amounts as decimal strings end-to-end (no parseFloat).

Phase 3 - Signing (Transactions V2):
  - check/grant Permit2 allowance (one approval transaction, shown and explained before the first payout).
  - POST /v2/cpn/payments/{id}/transactions, validate messageToBeSigned (chainId = connected chain, token = canonical USDC,
    witness.from = sender, amount/fees match the quote) then eth_signTypedData_v4, then submit the signature.
  - replace validateTxObject (calldata model) with a typed-data validator; keep the fail-closed philosophy.

Phase 4 - Lifecycle: real statuses, statusAddendum, RFI handling UI (INFORMATION_REQUIRED), refunds, receipts, webhooks,
  reconciliation job for payments stuck in CRYPTO_FUNDS_PENDING until expireDate.

Phase 5 - Tests and rollout: update the 6 CPN test files (they pin the old shape), add recorded-fixture tests from the
  sandbox, run end-to-end on TEST_API_KEY with CPN magic values, then a capped live pilot.

## 6. Until it is operational

Keep the tab but make the state honest: use GET /api/cpn/health ({configured}) to show "Not available yet" and disable
the action when the key, CPN_LOCK or onboarding are missing; do not show a live-looking quote form that cannot succeed.

## 7. What is already good and should be kept

- Session authentication, per-user ownership of payment ids, body size cap, route allowlist (proxy).
- Idempotency key generated once per logical payout and kept across retries (UI) plus server reservation and DO lock.
- Fail-closed validation philosophy and decimal-exact helpers (_usdcStringToRaw).
- In-flight guards when switching tabs (saSetModeTab) and stash/restore of the payout state.
- No mock mode: errors from Circle are surfaced, nothing is fabricated.

Sources: developers.circle.com/cpn quickstart (integrate-with-cpn-ofi), transactions-v2, supported-blockchains,
wallet-provider-compatibility, mainnet-vs-testnet, bring-your-own-wallet, component-states-and-workflows, cpn-ofi.yaml.
