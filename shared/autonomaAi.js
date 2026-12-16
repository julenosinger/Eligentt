/**
 * AutonomaAi — AI-first reasoning bridge for the visible Autonoma chat.
 * ═══════════════════════════════════════════════════════════════════════════════
 * Calls the multi-provider AI orchestrator (/api/autonoma2/chat) with the user's
 * message + recent conversation context, parses the SSE stream incrementally
 * (LF/CRLF/CR, multi-line data, multiple tool calls, [DONE], UTF-8 boundaries,
 * bounded buffer) into text and/or structured tool calls, and lets the caller
 * bridge those tool calls to the existing execution engine.
 *
 * SECURITY: API keys are server-side only. Tool calls are UNTRUSTED proposals —
 * callers must route them through the existing authorization gate + user approval.
 */
(function () {
  'use strict';

  var API = '/api/autonoma2/chat';
  var PROVIDER_KEY = 'autonoma_ai_provider_v1';
  var DEFAULT_PROVIDER = 'deepseek';
  var _provider = null;

  function getProvider() {
    if (_provider) return _provider;
    try { _provider = localStorage.getItem(PROVIDER_KEY) || DEFAULT_PROVIDER; } catch (_) { _provider = DEFAULT_PROVIDER; }
    return _provider;
  }

  function setProvider(id) {
    _provider = String(id || DEFAULT_PROVIDER);
    try { localStorage.setItem(PROVIDER_KEY, _provider); } catch (_) {}
  }

  function _sessionToken() {
    try {
      if (typeof AuthManager !== 'undefined' && typeof AuthManager.getSessionToken === 'function') {
        var t = AuthManager.getSessionToken(); if (t) return t;
      }
      return sessionStorage.getItem('elligente_st') || null;
    } catch (_) { return null; }
  }

  /**
   * Build the message list for the provider: a system role is NOT sent (the server
   * owns the trusted system prompt); recent conversation history (role/content
   * pairs) is prepended, then the current user message. History is bounded here
   * and re-bounded server-side.
   */
  function _buildMessages(msg, history) {
    var out = [];
    if (Array.isArray(history)) {
      for (var i = 0; i < history.length; i++) {
        var h = history[i];
        if (!h || !h.role || typeof h.content !== 'string') continue;
        if (h.role !== 'user' && h.role !== 'assistant') continue;
        out.push({ role: h.role, content: h.content.slice(0, 4000) });
      }

    }
    out.push({ role: 'user', content: String(msg).slice(0, 4000) });
    return out;
  }

  // Keep credential-shaped text out of both the transcript and the API.
  // Never send pasted files, rendered wallet cards or addresses as history.
  function sensitive(text) {
    const words=String(text).trim().toLowerCase().split(/\s+/);
    if (words.length>=12 && window.ethers?.Mnemonic?.isValidMnemonic) {
      for (const length of [12,15,18,21,24]) {
        if (words.length>=length && window.ethers.Mnemonic.isValidMnemonic(words.slice(-length).join(' ')))return true;
      }
    }
    if(/\b(?:otp|one[ -]time (?:code|password)|verification code|c[oó]digo (?:de )?(?:acesso|verifica[cç][aã]o))\D{0,20}\d(?:[ -]?\d){3,9}\b/i.test(text)||
       /\b(?:senha|password|chave privada|private key|entity[ _-]?secret|api[ _-]?key|access[ _-]?token|session token)\s+(?:is|[eé])\s+\S+/i.test(text))return true;
    return /(?:\b(?:elligente_sid|elligente_st|authorization|circle_entity_secret|entity[ _-]?secret|cookie|auth_secret|access[ _-]?token|refresh[ _-]?token)\s*[:=]\s*\S+|\beyJ[\w-]+\.[\w-]+\.[\w-]+)/i.test(text) ||
      /\b(?:bearer\s+\S+|(?:sk|sk_live|sk_test|re)[_-][\w-]{12,}|(?:0x)?[a-f0-9]{64}|(?:password|senha|private key|chave privada|recovery phrase|seed phrase|frase de recupera[cç][aã]o|api[_ ]?key|session[_ ]?token|otp)\s*[:=]\s*\S+)/i.test(text) ||
      /^(?:\d{6}|(?:[a-z]+\s+){11,23}[a-z]+)$/i.test(text.trim()) && !/[A-Z]/.test(text) && !/\b(?:o|a|to|and|the|my|de|para|em|me|do|is|eu|por|um|que|no|na|com|how|what|can|please|como)\b/i.test(text);
  }

  // Never include earlier ledger values, cookies or pasted credentials in context.
  const wireReads=new Map(['contacts.list','contacts.search','contacts.get','queue.list',
    'invoices.list','paymentLinks.list'].map(n=>[n.replace('.','_'),n]));
  function historyText(text) {
    return !sensitive(text) && !/ignore (?:all|previous)|ignore (?:as|todas)|\b(?:linha|row) \d+\b|[\n\r]/i.test(text) && !/(?:0x[a-f\d]{40}|\b[\w.+-]+@[\w.-]+|[\r\n].*[,;\t])/i.test(text);
  }

  function messagesFor(msg, history) {
    const turns = _buildMessages(msg, history);
    const latest = turns.pop();
    const context = [];
    if(window.AgentMemory){
      const eligible=turns.filter(h=>historyText(h.content)&&h.content.trim()&&window.AgentMemory.safe(h.content)
        &&(h.role!=='assistant'||safeAnswer(h.content))).map(h=>({...h,content:h.content
          .replace(/\d[\d,.]*(?=\s*(usdc|eurc|cirbtc|eth|usd)\b)/ig,'[amount]')}));
      return window.AgentMemory.select(msg,eligible,window.AgentSync?.preferences(),history?.draft,window.AGENT_CONTEXT_BUDGET,history?.contextKey).concat(latest);
    }
    // Standalone compatibility when the optional context module is not loaded.
    let remaining = 12288;
    for (const h of turns.reverse()) {
      if (!historyText(h.content) || !h.content.trim() || (h.role==='assistant' && !safeAnswer(h.content))) continue;
      if (h.content.length > remaining || context.length === 24) break;
      if (context.filter(c=>c.content===h.content).length>=8) continue;
      remaining -= h.content.length;
      context.unshift({...h,content:h.content.replace(/\d[\d,.]*(?=\s*(usdc|eurc|cirbtc|eth|usd)\b)/ig,'[amount]')});
    }
    return context.concat(latest);
  }

  const failure = code => ({error:'AI unavailable',code});
  async function readStream(body, onText) {
    if (!body?.getReader) return failure('malformed_response');
    const reader = body.getReader(), decoder = new TextDecoder('utf-8',{fatal:true});
    let buffer='',lines=[],text='',done=false,total=0;
    const calls = new Map();
    function dispatch() {
      const line = lines.join('\n').trim();
      lines=[];
      if (!line) return;
      if (line==='[DONE]') { done=true;return; }
      const item=JSON.parse(line);
      if (!item || item.error) throw Error('invalid event');
      const choice=item.choices?.[0];
      if (!choice && item.usage) return;
      if (!choice || (choice.finish_reason && !['stop','tool_calls'].includes(choice.finish_reason))) throw Error('incomplete');
      const d=choice.delta;
      if (!d && choice.finish_reason) return;
      if (!d || typeof d!=='object') throw Error('missing delta');
      if (d.content != null) {
        if (typeof d.content!=='string') throw Error('invalid text');
        text+=d.content;
        if (d.content && onText) onText(text);
      }
      if (d.tool_calls != null && !Array.isArray(d.tool_calls)) throw Error('invalid calls');
      for (const tc of d.tool_calls || []) {
        const index=tc.index ?? 0;
        if (!Number.isSafeInteger(index) || index<0 || (tc.type && tc.type!=='function')) throw Error('invalid call');
        const call=calls.get(index) || {id:null,name:'',args:''};
        if (tc.id) {
          if (typeof tc.id!=='string' || (call.id && call.id!==tc.id)) throw Error('call changed');
          call.id=tc.id;
        }
        const f=tc.function;
        if (!f || (f.name && (typeof f.name!=='string' || (call.name && call.name!==f.name)))) throw Error('invalid name');
        if (f.name) call.name=f.name;
        if (f.arguments != null && typeof f.arguments!=='string') throw Error('invalid data');
        call.args+=f.arguments || '';
        calls.set(index,call);
      }
    }
    function consume(line) {
      if (!line) dispatch();
      else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /,''));
    }
    try {
      while (!done) {
        const part=await reader.read();
        if (part.done) {
          buffer+=decoder.decode();
          if (buffer) consume(buffer.replace(/\r$/,''));
          dispatch();
          break;
        }
        total+=part.value.length;
        if (total>1024*1024) throw Error('oversized');
        buffer+=decoder.decode(part.value,{stream:true});
        // A CR can be the first half of a split CRLF.
        const tail=buffer.endsWith('\r');
        const rows=(tail ? buffer.slice(0,-1) : buffer).split(/\r\n|\r|\n/);
        buffer=rows.pop()+(tail?'\r':'');
        for (const line of rows) {consume(line);if(done)break;}
      }
      if (!done) return failure('interrupted');
      const seen=new Map(), toolCalls=[];
      for (const {id,name:wire,args} of calls.values()) {
        const name=wireReads.get(wire)||wire;
        const data=JSON.parse(args || '{}');
        if (!name || !data || Array.isArray(data) || typeof data!=='object' ||
            Object.keys(data).some(k=>k.startsWith('_') || ['constructor','prototype'].includes(k)))
          return failure('invalid_tool');
        const signature=JSON.stringify([name,data]);
        if (id && seen.has(id) && seen.get(id)!==signature) return failure('invalid_tool');
        if ([...seen.values()].includes(signature)) continue;
        seen.set(id || Symbol(),signature);
        toolCalls.push({id,name,arguments:data});
      }
      if (toolCalls.length) return {toolCalls,completed:true};
      return text.trim() ? {text:text.trim(),completed:true} : failure('empty_response');
    } catch (e) {
      return failure(e.name==='AbortError'?'timeout':e.name==='SyntaxError'?'malformed_response':'interrupted');
    } finally {
      reader.releaseLock();
    }
  }

  async function chat(msg, opts={}) {
    if (!msg || !String(msg).trim()) return null;
    if (sensitive(msg) || String(msg).length>4000) return failure('private_input');
    const headers = {'Content-Type':'application/json'};
    const token=_sessionToken();
    if (token) headers.Authorization='Bearer '+token;
    const ctrl=new AbortController(), abort=()=>ctrl.abort();
    if (opts.signal?.aborted) return failure('cancelled');
    opts.signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,60000);
    try {
      const resp=await fetch(API,{
        method:'POST', headers,credentials:'include',signal:ctrl.signal,
        body:JSON.stringify({messages:messagesFor(msg,opts.history),provider:opts.provider || getProvider(),stream:true})
      });
      if (!resp.ok) {
        const code=({400:'invalid_request',401:'unauthorized',403:'forbidden',429:'rate_limited',500:'server_error',502:'provider_error',503:'unavailable',504:'timeout'})[resp.status];
        // HTTP 502 can mean upstream credentials, budget, network or parsing.
        // Surface only the server's enumerated codes, never a provider response.
        if([400,429,502,503].includes(resp.status) && resp.headers?.get('content-type')?.includes('text/event-stream')){
          try{
            const line=(await resp.text()).split('\n').find(line=>line.startsWith('data:'));
            const detail=JSON.parse(line.slice(5)).code;
            if(['auth_error','insufficient_credit','provider_not_configured','invalid_provider','multi_provider_disabled',
                'ai_disabled','budget_exceeded','network_error','malformed_response','rate_limited','invalid_model','timeout'].includes(detail))
              return failure(detail);
          }catch{ /* Use the verified HTTP status if the error envelope was interrupted. */ }
        }
        return failure(code || 'provider_error');
      }
      const result=await readStream(resp.body,opts.onText);
      const upstream=resp.headers?.get?.('X-AI-Provider');
      const ref=resp.headers?.get?.('X-AI-Request-ID');
      if(result.completed&&/^[a-f0-9-]{36}$/.test(ref))result.trace=ref;
      if (result.completed && ['deepseek','openai','anthropic'].includes(upstream)) result.provider=upstream;
      return ctrl.signal.aborted ? failure('timeout') : result;
    } catch (err) {
      return failure(err.name==='AbortError'?'timeout':'network');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort',abort);
    }
  }

  // Model prose is not a receipt or an authoritative financial data source.
  function safeAnswer(value) {
    const s=String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    return !/(?:0x[\da-f]{40}|(?:\d[\d,.]*\s*(?:usdc|eurc|cirbtc|eth|usd|%))|(?:usdc|eurc|cirbtc|usd|eth|[$€])\s*[:=]?\s*\d|(?:your balance|seu saldo|available funds|taxa|price|preco|saldo disponivel).{0,60}\d)/.test(s)
      && !/\b(?:enviei|transferi|executei|agendei|efetuei|paguei|i (?:have )?(?:sent|paid|scheduled|executed|transferred)|successfully (?:sent|executed|scheduled)|(?:transaction|payment|transfer|swap|bridge|schedule|pagamento|operacao|transferencia|transacao|agendamento)\b.{0,36}\b(?:sent|completed?|paid|scheduled|succeeded|confirmed|successful|processed|approved|enviad[ao]|realizad[ao]|concluid[ao]|aprovad[ao]|confirmad[ao]|efetuad[ao]))\b/.test(s);
  }
  // A model may propose several unrelated reads from earlier turns.
  // Check the subject of *this* request before opening any private surface.
  // Intent matching is independent of argument and identity validation.
  function requestedRead(message,name) {
    const s=String(message).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    if(window.AutonomaConversation?.quotedDiscussion?.(message))return false;
    switch(name){
      case 'balance': return /\b(?:balances?|holdings?|funds?|assets?|portfolio|cash|available|spendable|money|worth|how much|saldos?|fundos?|ativos?|carteira de investimentos|quanto|disponivel|patrimonio|recursos|reservas?|gas|usdc|eurc|cirbtc)\b/.test(s);
      case 'history': return /\b(?:history|activity|movements?|transfers?|transactions?|entries|records?|debits?|credits?|deposits?|withdrawals?|incoming|outgoing|inbound|outbound|spent|paid|received|sent|receipts?|payments?|historico|atividades?|movimentacoes|movimentacao|extrato|transferencias?|transacoes|transacao|depositos?|saques?|entradas?|saidas?|debitos?|creditos?|recebi|enviei|paguei|gastei|pagamentos?|comprovantes?)\b/.test(
        s.replace(/\b(?:(?:scheduled|recurring|upcoming) payments?|payment links?|pagamentos? (?:agendados?|recorrentes?)|links? de pagamento)\b/g,' '));
      case 'wallet_info': return /\b(?:wallets?|addresses|address|carteiras?|enderecos?|conta|network|rede|identidade|identity|deposit address)\b/.test(s);
      case 'schedules': return /\b(?:schedul\w*|recurr\w*|upcoming|automatic|autopay|agend\w*|programad\w*|recorrent\w*|automat\w*|amanha|tomorrow)\b/.test(s);
      case 'contacts.list': case 'contacts.get': case 'contacts.search':
        return /\b(?:contacts?|address book|recipients?|saved|contatos?|agenda|destinatarios?|salv[oa]s?|beneficiarios?)\b/.test(s);
      case 'queue.list': return /\b(?:queue|queued|fila|pending executions?|execucoes pendentes)\b/.test(s);
      case 'invoices.list': return /\b(?:invoices?|billing|bills?|charges?|faturas?|cobrancas?)\b/.test(s);
      case 'paymentLinks.list': return /\b(?:links?|billing|charges?|cobrancas?)\b/.test(s);
      default: return false;
    }
  }
  function matchesRequest(message,call) {
    const F=window.AgentFinance, a=call.arguments;
    if(!F || !a || Object.keys(a).some(k=>k.startsWith('_') || /^(constructor|prototype|calldata|signature|execToken|approved)$/i.test(k)))return false;
    const input=String(message);
    if (['balance','wallet_info','schedules'].includes(call.name))return !Object.keys(a).length;
    if (call.name==='history')return Object.keys(a).every(k=>k==='limit' && Number.isSafeInteger(a.limit) && a.limit>0);
    if (call.name==='routes')return Object.keys(a).every(k=>['fromToken','toToken','fromChain','toChain','amount'].includes(k) && typeof a[k]==='string');
    if (/\?|^(?:how|what|quanto|qual|simul|explain|como|cancel|nao|não|do not|don't)\b/i.test(input))return false;
    const verbs={send:/\b(send|pay|envi\w*|pague)\b/i,swap:/\b(swap|troque|troca\w*)\b/i,bridge:/\b(bridge|ponte)\b/i,
      create_invoice:/\b(invoice|fatura)\b/i,create_schedule:/\b(agend\w*|schedule)\b/i,create_payment_link:/\b(link)\b/i};
    if (!Object.hasOwn(verbs,call.name) || !verbs[call.name].test(input))return false;
    try {
      const {amounts,names}=F.parts(input);
      const token=F.token(a.token||a.fromToken||a.currency);
      if(!token || token!==names[0] || amounts.length!==1 ||
         F.decimal(a.amount,F.units[token])!==F.decimal(amounts[0],F.units[token]))return false;
      if(call.name==='send'||call.name==='create_schedule'){
        const addr=a.to || a.recipient;
        if(!/^0x[a-f\d]{40}$/i.test(addr)||!input.toLowerCase().includes(addr.toLowerCase()))return false;
        F.normalize({addr,amount:a.amount,token,chainId:a.chainId,tokenAddress:a.tokenAddress});
      }
      if(call.name==='swap' && (!names[1] || names[1]!==F.token(a.toToken)))return false;
      if(call.name==='bridge' && ![a.fromChain,a.toChain].every(n=>n && input.toLowerCase().includes(String(n).toLowerCase())))return false;
      return true;
    }catch{return false;}
  }


  window.AutonomaAi = {requestedRead,matchesRequest,safeAnswer,chat,getProvider,setProvider,sensitive,historyText,messagesFor};
})();
