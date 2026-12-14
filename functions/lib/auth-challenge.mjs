export async function fingerprint(text) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function challenge(env,email,body) {
  if (env.GATEWAY_ENV !== 'preview' || !env.AUTH_CHALLENGE) return 503;
  try {
    const ns=env.AUTH_CHALLENGE;
    const stub=ns.get(ns.idFromName('preview:'+await fingerprint(email)));
    const response=await stub.fetch('https://internal/challenge',{
      method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(5000)
    });
    const data=await response.json();
    if (data.environment !== 'preview' || data.ok !== response.ok) return 503;
    return [200,401,403,429].includes(response.status) ? response.status : 503;
  } catch { return 503; }
}
