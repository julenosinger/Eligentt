/**
 * PaymentLock — Durable Object for serialized idempotency on chainId+txHash.
 *
 * Each DO instance handles exactly ONE idempotency key (txused:<chainId>:<txHash>).
 * Cloudflare DO guarantees a single active instance per key, serializing all
 * concurrent requests — providing true atomicity without external CAS.
 *
 * API (POST body JSON):
 *   { action: "claim", token: "<invoice-or-paylink-token>" }
 *     → 200 { ok: true, claimed: true, claimant: token }   — this request wins
 *     → 200 { ok: true, claimed: false, claimant: existing } — already claimed (different token)
 *     → 200 { ok: true, claimed: "same", claimant: token }  — same token retry (idempotent)
 *
 *   { action: "commit", token: "<token>" }
 *     → 200 { ok: true }  — upgrades processing sentinel to permanent
 *
 *   { action: "release", token: "<token>" }
 *     → 200 { ok: true }  — releases the processing sentinel on failure/rollback
 *
 * State stored in DO storage (durable):
 *   key "claim"   → { token, status: "processing"|"committed", claimedAt }
 *
 * TTL: processing sentinel auto-expires after 60 s via Durable Object alarm;
 *      committed claim is permanent (alarm cancelled).
 */
export class PaymentLock {
  constructor(state, _env) {
    this.state = state;
    this.env = _env;
  }

  // The Preview worker has its own SQLite namespace. Receipt verification
  // happens outside the transaction. Only verified evidence may take a slot.
  async decide(body) {
    const reply = (data, status=200) => Response.json({environment:'preview',version:1,...data},{status});
    if (body?.environment !== 'preview' || this.env.LOCK_ENV !== 'preview')
      return reply({error:'Environment mismatch'},403);
    const {action,token,identity,chainId,tx,fee,payer,expiresAt} = body;
    const db = this.state.storage;
    if (action === 'health') {
      await db.get('schema');
      return reply({ok:true,ready:true});
    }
    if (!/^[\w-]{1,256}$/.test(token || '') || !/^0x[a-f0-9]{64}$/.test(identity || ''))
      return reply({error:'Invalid obligation'},400);
    const key = 'obligation:'+token;
    if (action === 'read') {
      const prior = await db.get(key);
      if (prior && prior.identity !== identity) return reply({conflict:true},409);
      return reply({ok:true,record:prior || null});
    }
    const validHash = h => typeof h === 'string' && /^0x[a-f0-9]{64}$/.test(h);
    if (action !== 'cancel' && (action !== 'settle' || !Number.isSafeInteger(chainId) || chainId < 1 ||
        !validHash(tx) || (fee !== null && (!validHash(fee) || fee === tx)) ||
        !/^0x[a-f0-9]{40}$/.test(payer || ''))) return reply({error:'Invalid receipt'},400);
    const result = await db.transaction(async storage => {
      const prior = await storage.get(key);
      const cancelled = action === 'cancel';
      if (prior) {
        if (prior.identity !== identity || prior.cancelled !== cancelled ||
            (!cancelled && (prior.tx !== tx || prior.fee !== fee || prior.chainId !== chainId ||
             prior.payer !== payer))) return null;
        return {record:prior,replay:true};
      }
      if (!cancelled && expiresAt != null && !(expiresAt > Date.now())) return null;
      const hashes = cancelled ? [] : [tx,fee].filter(Boolean);
      const keys = hashes.map(hash => 'receipt:'+chainId+':'+hash);
      for (const k of keys) if (await storage.get(k)) return null;
      const record = {identity,cancelled,at:Date.now()};
      if (!cancelled) Object.assign(record,{tx,fee,payer,chainId});
      for (const k of keys) await storage.put(k,token);
      await storage.put(key,record);
      return {record,replay:false};
    });
    return result ? reply({ok:true,...result}) : reply({conflict:true},409);
  }


  async fetch(request) {
    if (request.method !== 'POST') return new Response(null,{status:405});
    const body = await request.json();
    if (this.env.LOCK_ENV || new URL(request.url).pathname === '/payment') return this.decide(body);
    const { action, token } = body;

    if (!action || !token) {
      return new Response(JSON.stringify({ error: 'action and token required' }), { status: 400 });
    }

    const existing = await this.state.storage.get('claim');

    if (action === 'claim') {
      if (!existing) {
        // No claim yet — write processing sentinel and set 60-second alarm.
        await this.state.storage.put('claim', { token, status: 'processing', claimedAt: Date.now() });
        await this.state.storage.setAlarm(Date.now() + 60_000);
        return new Response(JSON.stringify({ ok: true, claimed: true, claimant: token }));
      }

      if (existing.token === token) {
        // Same token re-submitting — idempotent.
        return new Response(JSON.stringify({ ok: true, claimed: 'same', claimant: token }));
      }

      // Different token already claimed this txHash — reject.
      return new Response(JSON.stringify({ ok: true, claimed: false, claimant: existing.token }));
    }

    if (action === 'commit') {
      if (!existing || existing.token !== token) {
        return new Response(JSON.stringify({ error: 'No matching claim to commit' }), { status: 409 });
      }
      // Upgrade to committed and cancel the alarm (permanent claim).
      await this.state.storage.put('claim', { token, status: 'committed', claimedAt: existing.claimedAt });
      await this.state.storage.deleteAlarm();
      return new Response(JSON.stringify({ ok: true }));
    }

    if (action === 'release') {
      if (existing?.status === 'processing' && existing.token === token) {
        await this.state.storage.delete('claim');
        await this.state.storage.deleteAlarm();
      }
      return new Response(JSON.stringify({ ok: true }));
    }

    return new Response(JSON.stringify({ error: 'Unknown action' }), { status: 400 });
  }

  // Alarm fires 60 s after a "processing" claim is written.
  // If commit() was called the alarm was cancelled — this only fires on abandoned/failed requests.
  async alarm() {
    const existing = await this.state.storage.get('claim');
    if (existing && existing.status === 'processing') {
      // Auto-release expired processing sentinel so the payment can be retried.
      await this.state.storage.delete('claim');
    }
  }
}
