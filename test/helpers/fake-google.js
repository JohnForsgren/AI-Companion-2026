'use strict';
// In-memory fake of the Google OAuth token endpoint and the Drive v3 endpoints DriveStorage uses.
// Enforces drive.file semantics loosely: only files created through this fake exist.

function parseQuery(qs) {
  // Supports: appProperties has { key='K' and value='V' } | 'ID' in parents | name='X' | mimeType='X' | trashed=false
  const clauses = [];
  const re = /appProperties has \{ key='([^']*)' and value='((?:[^'\\]|\\.)*)' \}|'([^']+)' in parents|name='((?:[^'\\]|\\.)*)'|mimeType='([^']+)'|trashed=false/g;
  let match;
  while ((match = re.exec(qs))) {
    const m = match; // each clause keeps its own match
    if (m[1] !== undefined) clauses.push((f) => (f.appProperties || {})[m[1]] === m[2].replace(/\\(.)/g, '$1'));
    else if (m[3]) clauses.push((f) => (f.parents || []).includes(m[3]));
    else if (m[4] !== undefined) clauses.push((f) => f.name === m[4].replace(/\\(.)/g, '$1'));
    else if (m[5]) clauses.push((f) => f.mimeType === m[5]);
    else clauses.push((f) => !f.trashed);
  }
  return (f) => clauses.every((c) => c(f));
}

function createFakeGoogle() {
  const files = new Map();
  const calls = [];
  let n = 0;
  let failNext = 0; // make the next N Drive calls return 503
  const failQueue = []; // next Drive calls fail with these { status, reason } (Google's error shape)
  let tokenCount = 0;
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    calls.push(`${method} ${u.pathname}`);
    if (u.host === 'oauth2.googleapis.com') {
      if (u.pathname === '/revoke') return json({});
      const body = new URLSearchParams(init.body);
      if (body.get('grant_type') === 'authorization_code' && body.get('code') !== 'good-code') return json({ error: 'invalid_grant', error_description: 'Bad code' }, 400);
      if (body.get('grant_type') === 'refresh_token' && body.get('refresh_token') === 'revoked') return json({ error: 'invalid_grant' }, 400);
      tokenCount += 1;
      return json({ access_token: `at-${tokenCount}`, expires_in: 3600, refresh_token: 'rt-1', scope: 'https://www.googleapis.com/auth/drive.file' });
    }
    if (!String((init.headers || {}).Authorization || '').startsWith('Bearer at-')) return json({ error: { message: 'unauthorized' } }, 401);
    if (failNext > 0) { failNext -= 1; return json({ error: { message: 'backend error' } }, 503); }
    if (failQueue.length) {
      const f = failQueue.shift();
      return json({ error: { code: f.status, message: `The request failed: ${f.reason}`, errors: [{ domain: 'global', reason: f.reason, message: f.reason }] } }, f.status);
    }

    const idMatch = u.pathname.match(/\/files\/([^/]+)$/);
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const pred = parseQuery(u.searchParams.get('q') || '');
      return json({ files: [...files.values()].filter(pred).map(({ content, ...meta }) => meta) });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(init.body);
      const id = `f${++n}`;
      files.set(id, { id, ...meta, modifiedTime: new Date().toISOString() });
      return json({ id });
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const boundary = /boundary=(.+)$/.exec(init.headers['Content-Type'])[1];
      const parts = String(init.body).split(`--${boundary}`).slice(1, -1).map((p) => p.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, ''));
      const meta = JSON.parse(parts[0]);
      const id = `f${++n}`;
      files.set(id, { id, ...meta, content: parts[1], modifiedTime: new Date().toISOString() });
      return json({ id });
    }
    if (idMatch && u.pathname.startsWith('/upload/') && method === 'PATCH') {
      const f = files.get(decodeURIComponent(idMatch[1]));
      if (!f) return json({ error: { message: 'File not found' } }, 404);
      f.content = String(init.body);
      f.modifiedTime = new Date().toISOString();
      return json({ id: f.id });
    }
    if (idMatch && method === 'GET' && u.searchParams.get('alt') === 'media') {
      const f = files.get(decodeURIComponent(idMatch[1]));
      if (!f) return json({ error: { message: 'File not found' } }, 404);
      return new Response(f.content || '', { status: 200 });
    }
    return json({ error: { message: `fake: unsupported ${method} ${u.pathname}` } }, 400);
  }

  return { fetchImpl, files, calls, failNextDriveCalls: (k) => { failNext = k; }, failDriveWith: (...fs) => { failQueue.push(...fs); } };
}

module.exports = { createFakeGoogle };
