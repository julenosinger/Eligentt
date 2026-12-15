import { importEntityKey } from '../api/agent-signer/_circle.js';
import { readCircle } from '../api/agent-signer/_wallet.mjs';

// Public service health only. No account selector, credential echo, provider
// body, wallet query, ciphertext, mail submission or signing operation.
async function circleHealth(env) {
  const result = await readCircle(env, '/config/entity/publicKey');
  if (result.error === 'circle_credentials_rejected') return 'denied';
  if (!result.data?.publicKey) return 'unavailable';
  try {
    await importEntityKey(result.data.publicKey);
    return 'available';
  } catch {
    return 'invalid_response';
  }
}

async function mailHealth(env) {
  if (!env.RESEND_API_KEY?.trim()) return 'unavailable';
  try {
    const res = await fetch('https://api.resend.com/domains', {
      method:'GET', redirect:'manual', signal:AbortSignal.timeout(6000),
      headers:{Authorization:'Bearer '+env.RESEND_API_KEY, Accept:'application/json'}
    });
    const data = await res.json();
    // Resend distinguishes send-only keys (401) from inactive keys (403).
    if (res.status === 401 && data?.name === 'restricted_api_key') return 'read_restricted';
    if ([400,401,403].includes(res.status)) return 'denied';
    if (!res.ok || !Array.isArray(data?.data)) return 'unavailable';
    const target = data.data.find(item=>item?.name === 'elligentt.xyz');
    if (!target) return 'unconfirmed';
    return target.status === 'verified' ? 'verified' : 'unconfirmed';
  } catch {
    return 'unavailable';
  }
}

// Bounded, deployment-local observations. Never await a different Workers
// request's I/O, persist secret-derived data, or trigger a probe on app load.
const last = new WeakMap();
export async function providerHealth(env) {
  const now = Date.now();
  const previous = last.get(env);
  if (previous && previous.until > now) return previous.value;
  last.set(env,{until:now+15000, value:{circleRead:'checking',resendDomain:'checking'}});
  const [circleRead,resendDomain] = await Promise.all([circleHealth(env),mailHealth(env)]);
  const value = {circleRead,resendDomain};
  last.set(env,{until:Date.now()+300000,value});
  return value;
}
