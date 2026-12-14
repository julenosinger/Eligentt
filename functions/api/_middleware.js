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
  if(previewHost && origin && origin!==url.origin)return error(403,'preview_origin_mismatch');
  if(env.DEV_AUTH_BYPASS==='true')return error(503,'unsafe_preview_auth');
  const missing=(env.PREVIEW_UNBOUND_KV||'').split(',').filter(Boolean);
  if(missing.some(name=>env[name]!=null))return error(503,'unexpected_preview_binding');
  if(request.method!=='OPTIONS'){
    const path=url.pathname;
    if(!env.AUTH_KV && /^\/api\/(auth\/(login|register|session|sign|verify)|autonoma2\/chat|agent-signer\/(authorize|broadcast|nonce)|agent\/(provision|exec-otp))(\/|$)/.test(path))
      return error(503,'authentication_storage_unavailable');
    if(!env.PAYMENT_LINKS && /^\/api\/(payment-links|invoice|payment)(\/|$)/.test(path))
      return error(503,'billing_storage_unavailable');
    if(!env.RATE_LIMIT_KV && /^\/api\/relayer(\/|$)/.test(path))
      return error(503,'relayer_storage_unavailable');
  }
  const response=await next();
  if(/text\/html/i.test(response.headers.get('Content-Type')||'')){
    await response.body?.cancel();
    return response.status>=500?error(502,'upstream_document'):error(404,'api_route_not_found');
  }
  const result=new Response(response.body,response);
  result.headers.set('X-Elligentt-Environment','preview');
  result.headers.set('Cache-Control','no-store');
  return result;
}
