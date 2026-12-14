import { pbkdf2 } from 'ethers';

// Keep the exact v1/v2 format (UTF-8 password and textual salt, 256 bits).
// Hosted Workers can reject 600k iterations even when local workerd accepts
// them. Pages bundles ethers' browser implementation (@noble/hashes).
export async function hashPassword(password,salt,iterations=100000,env) {
  const encoder = new TextEncoder();
  const input = encoder.encode(password);
  const saltBytes = encoder.encode(salt);
  const material = await crypto.subtle.importKey('raw',input,'PBKDF2',false,['deriveBits']);
  try {
    const bits = await crypto.subtle.deriveBits(
      {name:'PBKDF2',salt:saltBytes,iterations,hash:'SHA-256'},material,256
    );
    return Array.from(new Uint8Array(bits),b=>b.toString(16).padStart(2,'0')).join('');
  } catch (error) {
    if (iterations !== 600000 || error?.name !== 'NotSupportedError') throw error;
    // Pages can exhaust its CPU budget performing 600k rounds in JS.
    // Keep the same KDF in the private Preview auth object, never in KV.
    if (env?.GATEWAY_ENV !== 'preview') return deriveV2(password,salt);
    const ns = env.AUTH_CHALLENGE;
    if (!ns) throw Error('Private derivation unavailable');
    const object = ns.get(ns.newUniqueId());
    const response = await object.fetch('https://internal/derive-v2',{
      method:'POST',body:JSON.stringify({password,salt}),signal:AbortSignal.timeout(15000)
    });
    if (response.status !== 200) throw Error('Private derivation failed');
    const data = await response.json();
    if (data.environment !== 'preview' || typeof data.hash !== 'string' || !/^[a-f0-9]{64}$/.test(data.hash))
      throw Error('Invalid derivation response');
    return data.hash;
  }
}

export function deriveV2(password,salt) {
  const encoder = new TextEncoder();
  return pbkdf2(encoder.encode(password),encoder.encode(salt),600000,32,'sha256').slice(2);
}
