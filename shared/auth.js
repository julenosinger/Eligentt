const AuthManager = (() => {
  'use strict';

  const SESSION_KEY = 'elligente_session';
  const PROFILE_KEY = 'elligente_auth_profile';
  const MIGRATED_KEY = 'elligente_auth_migrated';
  const API_BASE = '/api/auth';

  let _session = null;
  let _profile = null;
  let _sessionToken = null;   // kept in memory; also persisted to sessionStorage for same-tab reloads
  let generation = 0;
  let restoreId = null;
  let validation = null;
  let provisionUntil = 0;
  let disallowCookieDiscovery = false;
  let loggingOut = null;
  const TAB_ACCOUNT = 'elligente_session_owner';
  const TOKEN_KEY = 'elligente_st';
  let _remoteSigner = null;
  let _remoteProvider = null;
  let _custodialUnlocked = false;

  function _saveToken(tok) {
    if (!tok) return;
    try { sessionStorage.setItem(TOKEN_KEY, tok); } catch (_) {}
  }

  function _loadToken() {
    try { return sessionStorage.getItem(TOKEN_KEY) || null; } catch (_) { return null; }
  }

  function _clearToken() {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (_) {}
  }

  function _loadSession() {
    // The legacy session key is removed on login. A cached profile or tab
    // token is a hint for a server check, never proof of authentication.
    try {
      const profile = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
      const owner = sessionStorage.getItem(TAB_ACCOUNT);
      if (owner && owner !== profile?.id) {
        disallowCookieDiscovery = true;
        _clearToken();
        sessionStorage.removeItem(TAB_ACCOUNT);
        return;
      }
      if (profile?.id)
        restoreId = profile.id;
    } catch (_) { /* No usable restore hint */ }
  }

  function _saveProfile(profile) {
    _profile = profile;
    restoreId = profile.id;
    try { sessionStorage.setItem(TAB_ACCOUNT, profile.id); } catch (_) {}
    window.dispatchEvent?.(new Event('autonoma:identity'));
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(_profile)); } catch (_) {}
  }

  function _clearLegacyTokens() {
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
    try { localStorage.setItem(MIGRATED_KEY, '1'); } catch (_) {}
  }

  async function unlockCustodial(password) {
    const current = generation;
    const data = await _api('/unlock', { password });
    if (current !== generation) throw Error('Sign-in changed');
    if (data.ok && data.unlocked) {
      _custodialUnlocked = true;
    }
    return data;
  }

  function isCustodialUnlocked() {
    return _custodialUnlocked;
  }

  function _clearSession(clearShared = true) {
    try {window.sessionStorage?.removeItem('elligentt_agent_grant_session');}
    catch { console.warn('Session storage unavailable'); }
    generation++;
    restoreId = null;
    provisionUntil = 0;
    _session = null;
    _profile = null;
    disallowCookieDiscovery = true;
    _sessionToken = null;
    _remoteSigner = null;
    _remoteProvider = null;
    _custodialUnlocked = false;
    _clearToken();
    try { sessionStorage.removeItem(TAB_ACCOUNT); } catch (_) {}
    window.dispatchEvent?.(new Event('autonoma:identity'));
    if (!clearShared) return;
    try {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(PROFILE_KEY);
    } catch (_) {}
  }

  async function _api(endpoint, body, method = 'POST', logoutToken) {
    const headers = { 'Content-Type': 'application/json' };
    const opts = { method, headers, credentials: 'same-origin' };
    if (method === 'DELETE' && logoutToken) headers.Authorization = 'Bearer ' + logoutToken;
    if (endpoint === '/session' && method === 'GET' && restoreId) {
      // Only use a bearer saved for this tab's own account. The server
      // prioritizes the HttpOnly cookie and tells us if the token matched.
      let bearer = _sessionToken;
      try {
        if (!bearer && sessionStorage.getItem(TAB_ACCOUNT) === restoreId) bearer = _loadToken();
      } catch (_) { /* Cookie-only session */ }
      if (bearer) headers.Authorization = 'Bearer ' + bearer;
    }
    if (body && method !== 'GET') opts.body = JSON.stringify(body);

    // Never retry a submission or impose a new timeout on a signing call.
    if (endpoint !== '/sign') opts.signal = AbortSignal.timeout(30000);
    let resp;
    try {
      resp = await fetch(API_BASE + endpoint, opts);
    } catch (networkErr) {
      throw new Error('Network error — check your connection and try again.');
    }

    const contentType = resp.headers.get('content-type') || '';
    const text = await resp.text();

    // Guard against SPA HTML fallback, Cloudflare error pages, or 5xx HTML bodies.
    if (!contentType.includes('application/json')) {
      console.error('[AuthManager] Non-JSON response from', API_BASE + endpoint, {
        status: resp.status, contentType
      });
      throw new Error(
        resp.status >= 500
          ? 'Server error — please try again in a moment.'
          : 'Authentication service unavailable — please try again.'
      );
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      console.error('[AuthManager] Invalid JSON from', API_BASE + endpoint);
      throw new Error('Invalid response from authentication server.');
    }

    if (!resp.ok) {
      const pt = /^pt\b/i.test(window.AutonomaConversation?.language?.() || window.document?.documentElement?.lang || window.navigator?.language || '');
      const messages = {
        'Mail unavailable':['Email verification is unavailable. Try again later.','Verificação por e-mail indisponível. Tente novamente mais tarde.'],
        'Verification unavailable':['Verification is temporarily unavailable.','Verificação temporariamente indisponível.'],
        'Verification email unavailable. Please retry after 60 seconds.':['Email delivery failed. Retry after 60 seconds.','Falha no envio do e-mail. Tente novamente em 60 segundos.'],
        'Invalid credentials':['Invalid credentials','E-mail ou senha incorretos.'],
        'AUTH_KV not configured':['Sign-in service unavailable.','Serviço de acesso indisponível.'],
        'Invalid verification code':['Invalid verification code','Código de verificação inválido.'],
        'Session expired or invalid':['Sign in again.','Entre novamente.']
      };
      const code = ({
        mail_unavailable:'Mail unavailable',authentication_unavailable:'AUTH_KV not configured',
        identity_storage_unavailable:'AUTH_KV not configured',authentication_storage_unavailable:'AUTH_KV not configured',
        session_identity_changed:'Session expired or invalid',invalid_session:'Session expired or invalid'
      })[data.error] || data.error;
      const msg = messages[code]?.[pt ? 1 : 0] || data.error || data.message || 'Request failed';
      throw Object.assign(new Error(msg),{status:resp.status});
    }
    return data;
  }

  async function requestCode(email) {
    return _api('/register', { email });
  }

  async function authenticate(endpoint, body) {
    if (loggingOut) await loggingOut;
    const current = ++generation;
    const data = await _api(endpoint, body);
    if (current !== generation) throw Error('Sign-in changed');
    if (!data.ok || !data.sessionToken || !data.profile?.id) throw Error('Incomplete login response');
    _session = { ts: Date.now() };
    disallowCookieDiscovery = false;
    provisionUntil = data.provisioning==='requested' ? Date.now()+30000 : 0;
    _sessionToken = data.sessionToken;
    _saveToken(_sessionToken);
    _custodialUnlocked = false;
    _remoteSigner = _remoteProvider = null;
    _saveProfile(data.profile);
    _clearLegacyTokens();
    _buildRemoteSigner();
    return data;
  }

  function verifyCode(email, code, password, name) {
    return authenticate('/verify', { email, code, password: password || undefined, name: name || undefined });
  }

  function loginWithPassword(email, password) {
    return authenticate('/login', { email, password });
  }

  function validateSession() {
    if (!restoreId || loggingOut) return Promise.resolve(false);
    if (validation?.generation === generation) return validation.pending;
    const current = generation;
    const pending = checkSession(current).finally(() => {
      if (validation?.pending === pending) validation = null;
    });
    validation = {generation:current,pending};
    return pending;
  }

  // A valid /agent/status response can reveal a cookie-only login after a
  // reload. Confirm its owner independently before exposing account data.
  function restoreAgentSession(userId) {
    if (!userId || loggingOut || (restoreId && restoreId !== userId)) return Promise.resolve(false);
    if (!restoreId) {
      if (disallowCookieDiscovery) return Promise.resolve(false);
      restoreId = userId;
    }
    return validateSession();
  }

  async function checkSession(current) {
    try {
      const data = await _api('/session', null, 'GET');
      if (current !== generation) return false;
      if (!data.ok || data.profile?.id !== restoreId) {
        _clearSession(false);
        return false;
      }
      _session = { ts: Date.now() };
      if (data.bearerMatched === false) _clearToken();
      _sessionToken = data.sessionToken || _loadToken();
      _saveToken(_sessionToken);
      _custodialUnlocked = !!data.custodialUnlocked;
      _remoteSigner = _remoteProvider = null;
      _saveProfile(data.profile);
      _buildRemoteSigner();
      return true;
    } catch (e) {
      if (current !== generation) return false;
      if ([401,403,404].includes(e.status)) _clearSession();
      else {
        // Do not claim expiry on transport failure. Keep only the restore
        // hint so a subsequent validation can recover without a new login.
        _session = _profile = _sessionToken = _remoteSigner = _remoteProvider = null;
        _custodialUnlocked = false;
        window.dispatchEvent?.(new Event('autonoma:identity'));
        console.warn('[AuthManager] Session validation unavailable');
      }
      return false;
    }
  }

  function logout() {
    if (loggingOut) return loggingOut;
    const logoutToken = _sessionToken;
    _clearSession();
    loggingOut = _api('/session', null, 'DELETE', logoutToken).then(data => {
      if (!data.ok) throw Error('Session revocation unconfirmed');
    }).finally(() => { loggingOut = null; });
    return loggingOut;
  }

  // A cookie is shared by tabs. Never erase a different tab's profile or
  // send a logout for the new identity in response to a storage event.
  window.addEventListener?.('storage', event => {
    if (event.storageArea !== localStorage || (event.key !== PROFILE_KEY && event.key !== null)) return;
    if (!restoreId) return;
    let next;
    try { next = JSON.parse(event.newValue || 'null'); } catch (_) { next = null; }
    if (next?.id === restoreId) return;
    const signer = _remoteSigner;
    _clearSession(false);
    if (signer && window.signer === signer) window.WalletManager?.deactivateInternalWallet();
  });

  async function _ensureUnlocked() {
    if (_custodialUnlocked) return true;
    if (typeof window._promptCustodialUnlock === 'function') {
      const password = await window._promptCustodialUnlock();
      if (!password) return false;
      try {
        const data = await unlockCustodial(password);
        return data.ok && data.unlocked;
      } catch (_) { return false; }
    }
    return false;
  }

  async function signOnServer(action, payload) {
    if (!_session) throw new Error('Not authenticated');
    const current = generation;
    const unlocked = await _ensureUnlocked();
    if (current !== generation || !_session) throw Error('Sign-in changed');
    if (!unlocked) throw new Error('Custodial wallet locked. Unlock required.');
    try {
      return await _api('/sign', { action, ...payload });
    } catch (e) {
      if (e.message && e.message.indexOf('Custodial') >= 0) {
        _custodialUnlocked = false;
      }
      throw e;
    }
  }

  function _buildRemoteSigner() {
    if (!_profile || !_profile.wallet || !_profile.wallet.address) return;
    if (typeof ethers === 'undefined') return;

    const addr = _profile.wallet.address;
    const rpc = 'https://rpc.mainnet.arc.io';
    _remoteProvider = new ethers.JsonRpcProvider(rpc);

    _remoteSigner = {
      _isRemoteSigner: true,
      provider: _remoteProvider,

      getAddress: async () => addr,

      signMessage: async (message) => {
        const result = await signOnServer('signMessage', { message });
        return result.signature;
      },

      // SECURITY: EIP-712 typed-data signing (capability only — dormant until the
      // relayer flow opts in). Produces a signature, never a transaction.
      signTypedData: async (domain, types, value) => {
        const result = await signOnServer('signTypedData', { domain, types, value });
        return result.signature;
      },

      signTransaction: async (tx) => {
        const serializable = {};
        for (const key of Object.keys(tx)) {
          const val = tx[key];
          if (typeof val === 'bigint') serializable[key] = '0x' + val.toString(16);
          else serializable[key] = val;
        }
        const result = await signOnServer('signTransaction', { transaction: serializable });
        return result.signedTransaction;
      },

      sendTransaction: async (tx) => {
        const serializable = {};
        for (const key of Object.keys(tx)) {
          const val = tx[key];
          if (typeof val === 'bigint') serializable[key] = '0x' + val.toString(16);
          else serializable[key] = val;
        }
        const result = await signOnServer('sendTransaction', { transaction: serializable });
        return {
          hash: result.txHash,
          wait: async () => {
            const receipt = await _remoteProvider.getTransactionReceipt(result.txHash);
            return receipt || { blockNumber: result.blockNumber, status: result.status };
          }
        };
      },

      connect: (prov) => {
        _remoteSigner.provider = prov;
        return _remoteSigner;
      },

      getNonce: async () => {
        return _remoteProvider.getTransactionCount(addr);
      },

      estimateGas: async (tx) => {
        return _remoteProvider.estimateGas({ ...tx, from: addr });
      },
    };

    _remoteSigner[Symbol.for('ethers.abstractSigner')] = true;
  }

  function isAuthenticated() {
    return !!(_session && _profile);
  }

  function getProfile() {
    return _profile;
  }

  function getSessionToken() {
    return _sessionToken || null;
  }

  function getRemoteSigner() {
    return _remoteSigner;
  }

  function getRemoteProvider() {
    return _remoteProvider;
  }

  function getWalletAddress() {
    return _profile ? _profile.wallet?.address : null;
  }

  _loadSession();
  if (_session && _profile) {
    _buildRemoteSigner();
  }

  return {
    requestCode,
    setInitialPassword: (email,password) => _api('/verify',{email,password,setupPassword:true}),
    verifyCode,
    loginWithPassword,
    provisioningRequested: () => Date.now()<provisionUntil,
    canRestoreSession: () => !!restoreId,
    validateSession,
    restoreAgentSession,
    logout,
    signOnServer,
    isAuthenticated,
    getProfile,
    getSessionToken,
    getRemoteSigner,
    getRemoteProvider,
    getWalletAddress,
    unlockCustodial,
    isCustodialUnlocked,
  };
})();

if (typeof window !== 'undefined') {
  window.AuthManager = AuthManager;
}

