/* Lumina Energy client portal: login session and calls to Supabase, with plain fetch (no library).
   Auth:    /auth/v1/otp (send code), /auth/v1/verify (code to session), /auth/v1/token (refresh), /auth/v1/logout
   Data:    /rest/v1/<table> and /rest/v1/rpc/<function>, every row filtered by the database rules
   Edge:    /functions/v1/<name> (Add person on the Access page), with the user's own session
   Files:   /storage/v1/object/authenticated/results/<path>, read with the user's own token
   The session sits in this browser's local storage under one key and ends after MAX_AGE_DAYS. */
'use strict';
(function () {
  const C = window.PORTAL_CONFIG || {};
  const KEY = 'lumina.portal.session';
  const MAX_AGE_DAYS = 14;
  const BUCKET = 'results';

  class PortalError extends Error {
    constructor(message, status, code) { super(message); this.status = status; this.code = code || ''; }
  }

  const store = {
    get() {
      try {
        const s = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (!s || !s.access_token || !s.refresh_token) return null;
        if (Date.now() - (s.signed_in_at || 0) > MAX_AGE_DAYS * 864e5) { this.clear(); return null; }
        return s;
      } catch (e) { return null; }
    },
    set(s) { localStorage.setItem(KEY, JSON.stringify(s)); },
    clear() { try { localStorage.removeItem(KEY); } catch (e) { /* storage blocked */ } },
  };

  async function readJson(res) {
    const text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { return { message: text.slice(0, 200) }; }
  }

  async function request(path, { method = 'GET', body, token, headers = {} } = {}) {
    const h = Object.assign({ apikey: C.anonKey }, headers);
    if (token) h.Authorization = 'Bearer ' + token;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(C.supabaseUrl + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    } catch (e) {
      throw new PortalError('network', 0);
    }
    const data = await readJson(res);
    if (!res.ok) {
      const msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
      throw new PortalError(String(msg), res.status, data && (data.error_code || data.code));
    }
    return data;
  }

  function keep(session, signedInAt) {
    const s = {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at || Math.floor(Date.now() / 1000) + (session.expires_in || 3600),
      email: session.user && session.user.email,
      user_id: session.user && session.user.id,
      signed_in_at: signedInAt || Date.now(),
    };
    store.set(s);
    return s;
  }

  let refreshing = null;
  async function refresh(s) {
    if (!refreshing) {
      refreshing = request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } })
        .then(r => keep(r, s.signed_in_at))
        .catch(e => { if (e.status >= 400 && e.status < 500) store.clear(); throw e; })
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function accessToken() {
    let s = store.get();
    if (!s) return null;
    if (s.expires_at * 1000 - Date.now() < 90 * 1000) s = await refresh(s);
    return s.access_token;
  }

  // a call with the user's token; one retry after a refresh if the token was refused
  async function authed(path, opts = {}) {
    const t = await accessToken();
    if (!t) throw new PortalError('signed out', 401);
    try {
      return await request(path, Object.assign({}, opts, { token: t }));
    } catch (e) {
      if (e.status !== 401) throw e;
      const s = store.get();
      if (!s) throw e;
      const r = await refresh(s);
      return request(path, Object.assign({}, opts, { token: r.access_token }));
    }
  }

  const Portal = {
    PortalError,
    configured() { return Boolean(C.supabaseUrl && C.anonKey); },
    session() { return store.get(); },

    // Send a one-time code. Unknown addresses get the same answer as known ones, so the page never
    // tells a stranger who has access.
    async sendCode(email) {
      try {
        await request('/auth/v1/otp', { method: 'POST', body: { email, create_user: false } });
      } catch (e) {
        const unknown = e.status === 422 || e.status === 400 && /signup|not allowed|not found/i.test(e.message);
        if (!unknown) throw e;
      }
    },

    async verifyCode(email, code) {
      const r = await request('/auth/v1/verify', { method: 'POST', body: { type: 'email', email, token: code } });
      if (!r || !r.access_token) throw new PortalError('no session', 500);
      return keep(r);
    },

    async signOut(everywhere) {
      const s = store.get();
      store.clear();
      if (!s) return;
      try {
        await request('/auth/v1/logout' + (everywhere ? '?scope=global' : '?scope=local'), { method: 'POST', token: s.access_token });
      } catch (e) { /* the local session is gone either way */ }
    },

    select(table, query) { return authed('/rest/v1/' + table + '?' + query); },
    rpc(fn, args) { return authed('/rest/v1/rpc/' + fn, { method: 'POST', body: args }); },
    // a Supabase Edge Function, called with the user's own session (the function checks it with the database)
    fn(name, body) { return authed('/functions/v1/' + name, { method: 'POST', body }); },

    // Download a file from the results bucket with the user's token, reporting progress.
    async download(path, onProgress) {
      const t = await accessToken();
      if (!t) throw new PortalError('signed out', 401);
      const url = C.supabaseUrl + '/storage/v1/object/authenticated/' + BUCKET + '/' + path.split('/').map(encodeURIComponent).join('/');
      let res;
      try {
        res = await fetch(url, { headers: { apikey: C.anonKey, Authorization: 'Bearer ' + t }, cache: 'no-store' });
      } catch (e) { throw new PortalError('network', 0); }
      if (!res.ok) {
        const d = await readJson(res);
        throw new PortalError((d && (d.message || d.error)) || 'HTTP ' + res.status, res.status);
      }
      const total = Number(res.headers.get('Content-Length')) || 0;
      if (!res.body || !res.body.getReader) return new Uint8Array(await res.arrayBuffer());
      const reader = res.body.getReader();
      const parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        if (onProgress) onProgress(got, total);
      }
      const out = new Uint8Array(got);
      let at = 0;
      for (const p of parts) { out.set(p, at); at += p.length; }
      return out;
    },

    async gunzipText(bytes) {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).text();
    },
  };

  window.Portal = Portal;
})();
