// Shared by registration and financial authorization. A provider receipt means
// accepted for processing. It is not confirmation of delivery to the inbox.
const defaultSender = 'Elligentt <noreply@elligentt.xyz>';

export function mailbox(value) {
  return typeof value === 'string' && value.length <= 320 &&
    /^[^\s<>,;@\x00-\x1f\x7f]+@[^\s<>,;@\x00-\x1f\x7f]+\.[^\s<>,;@\x00-\x1f\x7f]+$/u.test(value);
}

function sender(env) {
  // Preserve the existing fallback outside Preview. A Pages secret is read
  // through the same server binding as a text value.
  const raw = env.MAIL_FROM || (env.GATEWAY_ENV === 'preview' ? '' : defaultSender);
  if (typeof raw !== 'string' || /[\r\n\x00-\x1f\x7f]/.test(raw)) return null;
  const from = raw.trim();
  const address = from.match(/^[^<>@]+<([^<>]+)>$/)?.[1] || from;
  return mailbox(address) ? from : null;
}

export function mailStatus(env) {
  const from = sender(env);
  const key = env.RESEND_API_KEY;
  const configured = typeof key === 'string' && !!key && !/\s/.test(key) && !!from;
  return {configured, expectedSender: from === defaultSender};
}

export async function sendCode(env, email, { subject, text, html }) {
  if (!mailStatus(env).configured || !mailbox(email) || /[\r\n]/.test(subject)) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({from:sender(env), to:[email], subject, text, html}),
    });
    if (response.ok) {
      const result = await response.json();
      if (!result?.error && typeof result?.id === 'string' && result.id.trim()) return true;
    }
    console.warn(JSON.stringify({event:'email_not_accepted',status:response.status}));
  } catch {
    console.warn(JSON.stringify({event:'email_transport_unavailable'}));
  }
  return false;
}
