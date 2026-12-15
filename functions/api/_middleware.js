// Pages may serve the SPA for an unmatched request. The Preview must never
// interpret a document as an API response, nor read an inherited KV binding.
export async function onRequest({request,env,next}) {
  const url=new URL(request.url);
  const previewHost=url.hostname.endsWith('.elligentttest.pages.dev');
  if(!previewHost && env.GATEWAY_ENV!=='preview')return next();
  const error=(status,reason)=>Response.json({ok:false,error:reason},{
    status,headers:{'Cache-Control':'no-store','X-Elligentt-Environment':'preview'}
  });
  if(env.GATEWAY_ENV!=='preview'||url.hostname==='elligentttest.pages.dev')
    return error(503,'environment_mismatch');
  const origin=request.headers.get('Origin');
  if(origin && origin!==url.origin)return error(403,'preview_origin_mismatch');
  if(request.headers.get('Sec-Fetch-Site')==='cross-site' && !['GET','HEAD'].includes(request.method))
    return error(403,'preview_cross_site_request');
  if(env.DEV_AUTH_BYPASS==='true')return error(503,'unsafe_preview_auth');
  const missing=(env.PREVIEW_UNBOUND_KV||'').split(',').filter(Boolean);
  if(missing.some(name=>env[name]!=null))return error(503,'unexpected_preview_binding');
  if(request.method!=='OPTIONS'){
    const path=url.pathname;
    if(path==='/api/auth/register' && env.AUTH_KV && !env.RESEND_API_KEY)
      return error(503,'mail_unavailable');
    if(request.method==='POST' && /^\/api\/(payment-links|invoice)$/.test(path) && env.PAYMENT_LINKS &&
       (!env.AUTH_KV || !env.RATE_LIMIT_KV)) return error(503,'billing_dependencies_unavailable');
    if(!env.AUTH_KV && /^\/api\/(auth\/(login|register|session|sign|verify)|autonoma2\/chat|agent-signer\/(authorize|broadcast|nonce)|agent\/(provision|exec-otp))(\/|$)/.test(path))
      return error(503,'authentication_storage_unavailable');
    if(!env.PAYMENT_LINKS && /^\/api\/(payment-links|invoice|payment)(\/|$)/.test(path))
      return error(503,'billing_storage_unavailable');
    if(!env.RATE_LIMIT_KV && /^\/api\/relayer(\/|$)/.test(path))
      return error(503,'relayer_storage_unavailable');
  }
  // Pages aliases share Preview KV. Validate the absolute lifetime and identity
  // even on routes that previously relied exclusively on eventual KV expiration.
  const sessionRoute = /^\/api\/(auth\/(session|sign)|settings|payment-links|invoice|autonoma2\/chat|agent-signer\/(authorize|broadcast|status|nonce))(\/|$)/;
  if (previewHost && env.AUTH_KV && (sessionRoute.test(url.pathname) || (request.method === 'DELETE' && url.pathname.startsWith('/api/payment/'))) && request.method !== 'OPTIONS' &&
      !(url.pathname === '/api/auth/session' && request.method === 'DELETE')) {
    const bearer = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    const cookie = request.headers.get('Cookie')?.match(/(?:^|;\s*)elligente_sid=([^;]+)/)?.[1];
    // Only the read-only restoration endpoint resolves mixed credentials.
    // It validates the host cookie and reports bearerMatched for tab cleanup.
    const restore = url.pathname==='/api/auth/session' && request.method==='GET';
    if (!restore && bearer && cookie && cookie !== bearer) return error(401,'ambiguous_session');
    if (request.headers.has('Authorization') && !bearer) return error(401,'invalid_authorization');
    if (!cookie && request.headers.get('Cookie')?.includes('elligente_sid=')) return error(401,'invalid_cookie');
    const sid = restore ? cookie || bearer : bearer || cookie;
    if (sid) try {
      const raw = await env.AUTH_KV.get('session:'+sid);
      const session = raw && JSON.parse(raw);
      if (!session || !session.userId || !session.email || !Number.isFinite(session.createdAt) ||
          session.createdAt > Date.now() || Date.now() >= session.createdAt + 86400000 ||
          (session.expiresAt != null && !(session.expiresAt > Date.now()))) return error(401,'invalid_session');
      const userRaw = await env.AUTH_KV.get('user:'+session.email);
      const user = userRaw && JSON.parse(userRaw);
      if (!user || user.id !== session.userId || (session.walletAddress &&
          user.wallet?.address?.toLowerCase() !== session.walletAddress.toLowerCase())) return error(401,'session_identity_changed');
    } catch (_) { return error(503,'identity_storage_unavailable'); }
  }
  let response;
  try { response=await next(); }
  catch (error) {
    if (!url.pathname.startsWith('/api/auth/')) throw error;
    return Response.json({ok:false,error:'authentication_unavailable'},{status:503,
      headers:{'Cache-Control':'no-store','X-Elligentt-Environment':'preview'}});
  }
  if(/text\/html/i.test(response.headers.get('Content-Type')||'')){
    await response.body?.cancel();
    return response.status>=500?error(502,'upstream_document'):error(404,'api_route_not_found');
  }
  const result=new Response(response.body,response);
  if (origin && origin === url.origin) {
    result.headers.set('Access-Control-Allow-Origin',url.origin);
    result.headers.set('Access-Control-Allow-Credentials','true');
    result.headers.append('Vary','Origin');
  }
  result.headers.set('X-Elligentt-Environment','preview');
  result.headers.set('Cache-Control','no-store');
  return result;
}
