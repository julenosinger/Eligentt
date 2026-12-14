// One Preview ledger: receipt keys and obligations must share a transaction.
// Never substitute eventually consistent KV for the decision.
export async function paymentDecision(env, message) {
  const ns = env.PAYMENT_LOCK;
  if (env.GATEWAY_ENV !== 'preview' || !ns) throw Error('Payment coordination unavailable');
  const stub = ns.get(ns.idFromName('preview:payments:v1'));
  const response = await stub.fetch('https://internal/payment', {
    method:'POST', body:JSON.stringify({...message, environment:'preview'}),
    signal:AbortSignal.timeout(5000)
  });
  const result = await response.json();
  if (result.environment !== 'preview' || result.version !== 1) throw Error('Wrong coordinator');
  if (response.status === 409 && result.conflict === true) return result;
  if (!response.ok || result.ok !== true) throw Error('Coordination failed');
  return result;
}

export async function paymentReady(env) {
  try { return (await paymentDecision(env,{action:'health'})).ready === true; }
  catch { return false; }
}
