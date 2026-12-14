import { pbkdf2 } from 'ethers';

// Keep the exact v1/v2 format (UTF-8 password and textual salt, 256 bits).
// Hosted Workers can reject 600k iterations even when local workerd accepts
// them. Pages bundles ethers' browser implementation (@noble/hashes).
export async function hashPassword(password,salt,iterations=100000) {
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
    return pbkdf2(input,saltBytes,iterations,32,'sha256').slice(2);
  }
}
