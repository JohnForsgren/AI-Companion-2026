'use strict';
// Google OAuth 2.0 (web server flow) limited to the drive.file scope: the app can only see and change
// files it created itself (or that the user explicitly opens with it). Never the rest of the user's Drive.
// Tokens are stored in data/google-tokens.json (gitignored). fetch is injectable for tests.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeFileAtomic } = require('../storage/local');

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

function createGoogleAuth({ clientId, clientSecret, redirectUri, tokenFile }, fetchImpl = globalThis.fetch) {
  const pendingStates = new Map(); // state -> expiry (CSRF protection for the callback)
  let cache = null;
  let cacheMtime = -1;
  let refreshing = null; // one token refresh at a time

  const configured = () => Boolean(clientId && clientSecret && redirectUri);

  // The token file is shared with other processes (the MCP plugin runs as its own process), so the
  // in-memory copy is only trusted while the file hasn't changed on disk.
  function load() {
    let mtime = -2;
    try { const st = fs.statSync(tokenFile); mtime = `${st.mtimeMs}:${st.size}`; } catch { /* no file yet */ }
    if (cache && mtime === cacheMtime) return cache;
    try {
      cache = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
    } catch {
      cache = null; // missing, or caught mid-write by another process: treated as not connected this once
    }
    cacheMtime = mtime;
    return cache;
  }

  function save(tokens) {
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    // Atomic (temp file + rename): another process never reads a half-written file.
    writeFileAtomic(tokenFile, JSON.stringify(tokens, null, 2));
    try { fs.chmodSync(tokenFile, 0o600); } catch { /* Windows: best effort */ }
    cache = tokens;
    try { const st = fs.statSync(tokenFile); cacheMtime = `${st.mtimeMs}:${st.size}`; } catch { cacheMtime = -1; }
  }

  function authUrl() {
    if (!configured()) throw Object.assign(new Error('Google is not configured: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (see docs/QUESTIONS.md Q3).'), { status: 503 });
    const state = crypto.randomBytes(16).toString('hex');
    for (const [k, exp] of pendingStates) if (exp < Date.now()) pendingStates.delete(k);
    pendingStates.set(state, Date.now() + 10 * 60 * 1000);
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state });
    return `${AUTH_URL}?${q}`;
  }

  async function tokenRequest(params) {
    const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }).toString() });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Google sign-in failed: ${data.error_description || data.error || res.status}`), { status: 502, googleError: data.error });
    return data;
  }

  async function handleCallback(code, state) {
    const exp = pendingStates.get(state);
    pendingStates.delete(state);
    if (!exp || exp < Date.now()) throw Object.assign(new Error('Sign-in link expired or invalid. Please try connecting again.'), { status: 400 });
    const t = await tokenRequest({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
    if (t.scope && !String(t.scope).split(' ').includes(SCOPE)) throw Object.assign(new Error('Google did not grant Drive file access.'), { status: 400 });
    const prev = load() || {};
    save({ refresh_token: t.refresh_token || prev.refresh_token, access_token: t.access_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000, scope: t.scope || SCOPE, connectedAt: new Date().toISOString() });
  }

  /** A valid access token. `force` = the cached one was just rejected (401): refresh even if not expired. */
  async function accessToken({ force = false } = {}) {
    const t = load();
    if (!t || !t.refresh_token) throw Object.assign(new Error('Google Drive is not connected. Open the app and choose "Connect Google Drive".'), { status: 503, code: 'drive_not_connected' });
    if (!force && t.access_token && t.expires_at > Date.now() + 60 * 1000) return t.access_token;
    if (!refreshing) refreshing = refresh(t).finally(() => { refreshing = null; });
    return refreshing;
  }

  async function refresh(t) {
    try {
      const r = await tokenRequest({ refresh_token: t.refresh_token, grant_type: 'refresh_token' });
      // Save only if nobody reconnected/disconnected meanwhile (this or another process): never bring
      // back a refresh token the user has replaced or revoked.
      const now = load();
      if (now && now.refresh_token === t.refresh_token) save({ ...now, access_token: r.access_token, expires_at: Date.now() + (r.expires_in || 3600) * 1000 });
      return r.access_token;
    } catch (e) {
      if (e.googleError === 'invalid_grant') {
        // Revoked in the Google account: forget the tokens so the UI offers to reconnect, but only if
        // the file still holds the token that failed (the user may have just reconnected elsewhere).
        const now = load();
        if (now && now.refresh_token && now.refresh_token !== t.refresh_token) return accessToken();
        save({});
        throw Object.assign(new Error('Google Drive access was revoked. Please connect again.'), { status: 503, code: 'drive_not_connected' });
      }
      throw e;
    }
  }

  async function disconnect() {
    const t = load();
    if (t && (t.refresh_token || t.access_token)) {
      await fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(t.refresh_token || t.access_token)}`, { method: 'POST' }).catch(() => {});
    }
    save({});
  }

  const connected = () => { const t = load(); return Boolean(t && t.refresh_token); };

  return { configured, connected, authUrl, handleCallback, accessToken, disconnect, SCOPE };
}

module.exports = { createGoogleAuth, SCOPE };
