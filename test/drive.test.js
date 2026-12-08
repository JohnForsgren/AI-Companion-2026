'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeGoogle } = require('./helpers/fake-google');
const { createGoogleAuth } = require('../server/google/auth');
const { DriveStorage } = require('../server/storage/drive');
const { LocalStorage } = require('../server/storage/local');

function setup({ connected = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-drive-'));
  const g = createFakeGoogle();
  const tokenFile = path.join(dir, 'google-tokens.json');
  if (connected) fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'rt-1' }));
  const auth = createGoogleAuth({ clientId: 'cid', clientSecret: 'secret', redirectUri: 'http://localhost:8787/auth/google/callback', tokenFile }, g.fetchImpl);
  const local = new LocalStorage(dir);
  const storage = new DriveStorage({ auth, local, fetchImpl: g.fetchImpl });
  return { g, auth, storage, local, dir, tokenFile };
}

test('OAuth: auth URL asks only for drive.file; callback checks state and stores tokens', async () => {
  const { auth, tokenFile } = setup({ connected: false });
  assert.equal(auth.connected(), false);
  const url = new URL(auth.authUrl());
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  await assert.rejects(auth.handleCallback('good-code', 'forged-state'), /expired or invalid/);
  await auth.handleCallback('good-code', url.searchParams.get('state'));
  assert.equal(auth.connected(), true);
  assert.equal(JSON.parse(fs.readFileSync(tokenFile, 'utf8')).refresh_token, 'rt-1');
  // state is single-use
  await assert.rejects(auth.handleCallback('good-code', url.searchParams.get('state')), /expired or invalid/);
});

test('OAuth: revoked refresh token disconnects cleanly with a clear error', async () => {
  const { auth, tokenFile } = setup({ connected: false });
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'revoked' }));
  await assert.rejects(auth.accessToken(), /revoked/);
  assert.equal(auth.connected(), false);
});

test('not connected: storage calls fail with a 503 that tells the user what to do', async () => {
  const { storage } = setup({ connected: false });
  await assert.rejects(storage.listProjects(), (e) => e.status === 503 && /Connect Google Drive/.test(e.message));
});

test('projects and documents round-trip through Drive, inside one "AI Companion" root folder', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'Fantasy Story' });
  const d = await storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- brave\n' });
  assert.equal((await storage.getDoc(p.id, d.id)).content, '# Characters\n\n## Jessica\n\n- brave\n');
  const roots = [...g.files.values()].filter((f) => f.appProperties && f.appProperties.aicRoot === '1');
  assert.equal(roots.length, 1);
  assert.equal(roots[0].name, 'AI Companion');
  const docFile = [...g.files.values()].find((f) => f.name === 'Characters.md');
  assert.equal(docFile.mimeType, 'text/markdown');

  // A second instance (e.g. another device/server restart) sees the same data.
  const { DriveStorage: DS } = require('../server/storage/drive');
  const again = new DS({ auth: storage.auth, local: storage.local, fetchImpl: g.fetchImpl });
  const list = await again.listProjects();
  assert.deepEqual(list.map((x) => x.name), ['Fantasy Story']);
  assert.equal(list[0].docs[0].title, 'Characters');
  assert.equal(await again.hasProject(p.id), true);
  // and does not create a second root folder
  assert.equal([...g.files.values()].filter((f) => f.appProperties && f.appProperties.aicRoot === '1').length, 1);
});

test('saving keeps history in Drive; restore works and is undoable', async () => {
  const { storage } = setup();
  const p = await storage.createProject({ name: 'P' });
  const d = await storage.createDoc(p.id, { title: 'Doc', content: 'v1' });
  await storage.saveDoc(p.id, d.id, 'v2', { summary: 'second' });
  assert.equal((await storage.getProject(p.id)).docs[0].summary, 'second');
  const versions = await storage.listHistory(p.id, d.id);
  assert.equal(versions.length, 1);
  assert.equal(await storage.getVersion(p.id, d.id, versions[0]), 'v1');
  await storage.restoreVersion(p.id, d.id, versions[0]);
  assert.equal((await storage.getDoc(p.id, d.id)).content, 'v1');
  const all = await Promise.all((await storage.listHistory(p.id, d.id)).map((v) => storage.getVersion(p.id, d.id, v)));
  assert.ok(all.includes('v2'));
  await assert.rejects(storage.getVersion(p.id, d.id, '../x'), /Invalid version/);
});

test('edits made directly in Drive are picked up (documents are read fresh)', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'P' });
  const d = await storage.createDoc(p.id, { title: 'Doc', content: 'mine' });
  g.files.get(d.fileId).content = 'edited in Drive';
  assert.equal((await storage.getDoc(p.id, d.id)).content, 'edited in Drive');
});

test('transient Drive errors are retried; transcripts stay local', async () => {
  const { storage, g, local } = setup();
  g.failNextDriveCalls(2);
  const p = await storage.createProject({ name: 'Resilient' });
  assert.equal(p.name, 'Resilient');
  await storage.appendTranscript(p.id, { text: 'spoken words' });
  assert.equal(local.listTranscripts(p.id)[0].text, 'spoken words');
  assert.ok(![...g.files.values()].some((f) => /spoken words/.test(f.content || '')));
});

test('the agent pipeline works unchanged on Drive storage', async () => {
  const { storage } = setup();
  const prompts = require('../server/prompts');
  const { createAgent } = require('../server/agent');
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'create', name: 'Drive Story' }, intent: 'capture', targets: [{ newDocTitle: 'Characters' }] };
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Jessica', content: '- From York' }], docSummary: 'People', notes: '' };
      return { reply: 'Saved.' };
    },
  };
  const agent = createAgent({ storage, llm, config: { maxDocCharsInContext: 40000, openai: {} } });
  const r = await agent.handleMessage({ text: 'Jessica is from York', sessionId: 's-drive' });
  assert.equal(r.reply, 'Saved.');
  assert.match((await storage.getDoc(r.projectId, r.focusDocId)).content, /## Jessica\n\n- From York/);
});

test('a document deleted in Drive is recreated from the last known content', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'P' });
  const d = await storage.createDoc(p.id, { title: 'Doc', content: '# Doc\n\nkeep me\n' });
  const oldFileId = d.fileId;
  g.files.delete(oldFileId);
  const { content, meta } = await storage.getDoc(p.id, d.id);
  assert.equal(content, '# Doc\n\nkeep me\n');
  assert.notEqual(meta.fileId, oldFileId);
  assert.ok(g.files.has(meta.fileId));
  await storage.saveDoc(p.id, d.id, '# Doc\n\nkeep me\n\nmore\n');
  assert.match(g.files.get(meta.fileId).content, /more/);
});

test('after a restart (no cache), a deleted document is recreated from its newest history version', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'P' });
  const d = await storage.createDoc(p.id, { title: 'Doc', content: 'v1' });
  await storage.saveDoc(p.id, d.id, 'v2');
  await storage.saveDoc(p.id, d.id, 'v3');
  const fileId = (await storage.getProject(p.id)).docs[0].fileId;
  g.files.delete(fileId);
  const { DriveStorage: DS } = require('../server/storage/drive');
  const fresh = new DS({ auth: storage.auth, local: storage.local, fetchImpl: g.fetchImpl });
  assert.equal((await fresh.getDoc(p.id, d.id)).content, 'v2', 'newest saved version (v3 itself was never in history)');
});

test('a deleted document with no copy anywhere gives a clear 410', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'P' });
  const d = await storage.createDoc(p.id, { title: 'Lost', content: 'x' });
  g.files.delete(d.fileId);
  const { DriveStorage: DS } = require('../server/storage/drive');
  const fresh = new DS({ auth: storage.auth, local: storage.local, fetchImpl: g.fetchImpl });
  await assert.rejects(fresh.getDoc(p.id, d.id), (e) => e.status === 410 && /deleted in Google Drive/.test(e.message));
});

test('project listing is cached briefly (no Drive download storm per message), new projects still appear', async () => {
  const { storage, g } = setup();
  for (const n of ['A', 'B', 'C']) await storage.createProject({ name: n });
  const reads = () => g.calls.filter((c) => /GET \/drive\/v3\/files\/f\d+$/.test(c)).length;
  await storage.listProjects();
  const before = reads();
  for (let i = 0; i < 5; i++) await storage.listProjects();
  assert.equal(reads(), before, 'no metadata downloads within the TTL');
  // a project created by "another device" (another instance) is found via hasProject's real check
  const { DriveStorage: DS } = require('../server/storage/drive');
  const other = new DS({ auth: storage.auth, local: storage.local, fetchImpl: g.fetchImpl });
  const np = await other.createProject({ name: 'From phone' });
  assert.equal(await storage.hasProject(np.id), true);
  assert.equal((await storage.getProject(np.id)).name, 'From phone');
});

test('Drive 403 errors: rate limits are retried, quota and permission problems become plain language', async () => {
  const { storage, g } = setup();
  g.failDriveWith({ status: 403, reason: 'userRateLimitExceeded' }, { status: 403, reason: 'rateLimitExceeded' });
  const p = await storage.createProject({ name: 'Busy' });
  assert.equal(p.name, 'Busy');

  const d = await storage.createDoc(p.id, { title: 'Doc', content: '# Doc\n' });
  g.failDriveWith({ status: 403, reason: 'storageQuotaExceeded' });
  await assert.rejects(storage.saveDoc(p.id, d.id, '# Doc\n\nmore'), (e) => {
    assert.match(e.message, /Google Drive is full/);
    assert.match(e.message, /safe in the transcript/);
    assert.ok(!/403/.test(e.message));
    return true;
  });

  g.failDriveWith({ status: 403, reason: 'appNotAuthorizedToFile' });
  await assert.rejects(storage.saveDoc(p.id, d.id, '# Doc\n\nmore again'), /can only open files it created itself/);

  // An unknown error keeps Google's own message for debugging.
  g.failDriveWith({ status: 400, reason: 'badRequest' });
  await assert.rejects(storage.saveDoc(p.id, d.id, '# Doc\n\nx'), /Google Drive 400: The request failed: badRequest/);
});

test('a Drive quota error during capture is reported next to the reply; the transcript is kept', async () => {
  const { storage, g, local } = setup();
  const prompts = require('../server/prompts');
  const { createAgent } = require('../server/agent');
  const p = await storage.createProject({ name: 'Full drive' });
  const d = await storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n' });
  const llm = { configured: () => true, async chatJSON({ system }) {
    if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
    if (system === prompts.COMPILE) { g.failDriveWith({ status: 403, reason: 'storageQuotaExceeded' }, { status: 403, reason: 'storageQuotaExceeded' }, { status: 403, reason: 'storageQuotaExceeded' }); return { edits: [{ op: 'append', heading: 'Ideas', content: '- a quiet idea' }], docSummary: 's' }; }
    return { reply: 'ok' };
  } };
  const agent = createAgent({ storage, llm, config: { maxDocCharsInContext: 40000, openai: {} } });
  const r = await agent.handleMessage({ text: 'a quiet idea', sessionId: 's-q', projectId: p.id });
  assert.ok(r.errors.some((e) => /Google Drive is full/.test(e)), JSON.stringify(r.errors));
  assert.equal(local.listTranscripts(p.id)[0].text, 'a quiet idea');
});

test('export as Google Doc: converted copy in the project folder, updated in place, recreated if deleted', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'Share me' });
  const d = await storage.createDoc(p.id, { title: 'Pitch', content: '# Pitch\n\n## Idea\n\n- Salt as money {AI: check}\n' });
  const r1 = await storage.exportGoogleDoc(p.id, d.id);
  assert.equal(r1.created, true);
  assert.equal(r1.url, `https://docs.google.com/document/d/${r1.fileId}/edit`);
  const f = g.files.get(r1.fileId);
  assert.equal(f.mimeType, 'application/vnd.google-apps.document');
  assert.equal(f.name, 'Pitch (Google Doc)');
  assert.equal(f.content, '# Pitch\n\n## Idea\n\n- Salt as money {AI: check}\n');
  assert.equal(f.appProperties.aicExportOf, d.id);
  const docFile = g.files.get(d.fileId);
  assert.deepEqual(f.parents, docFile.parents, 'same project folder');

  await storage.saveDoc(p.id, d.id, '# Pitch\n\n## Idea\n\n- Salt as money\n- Bridges take tolls\n');
  const r2 = await storage.exportGoogleDoc(p.id, d.id);
  assert.equal(r2.created, false);
  assert.equal(r2.fileId, r1.fileId);
  assert.match(g.files.get(r1.fileId).content, /Bridges take tolls/);

  g.files.delete(r1.fileId); // user deleted it in Drive
  const r3 = await storage.exportGoogleDoc(p.id, d.id);
  assert.equal(r3.created, true);
  assert.notEqual(r3.fileId, r1.fileId);
  assert.equal((await storage.getProject(p.id)).docs.find((x) => x.id === d.id).exportFileId, r3.fileId);
  // The export is not a project document.
  assert.equal((await storage.listDocs(p.id)).length, 1);
});

// Strict review 2026-12-08: a project listing that overlaps a write must not drop a document.
test('a project listing running while a document is created does not drop it from project.json', async () => {
  const { DriveStorage: DS } = require('../server/storage/drive');
  const files = new Map();
  let n = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const resp = (body, status = 200) => ({ status, ok: status < 400, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const m = init.method || 'GET';
    await sleep(5);
    if (m === 'GET' && u.pathname.endsWith('/files')) {
      const mm = /key='(\w+)' and value='([^']*)'/.exec(u.searchParams.get('q'));
      return resp({ files: [...files.values()].filter((f) => f.appProperties && f.appProperties[mm[1]] === mm[2]).map(({ text, ...f }) => f) });
    }
    if (m === 'GET' && u.searchParams.get('alt') === 'media') {
      const f = files.get(decodeURIComponent(u.pathname.split('/').pop()));
      const snap = f.text; // body as it was when the download started; project.json downloads slowly
      await sleep(f.name === 'project.json' ? 60 : 0);
      return resp(snap);
    }
    if (m === 'POST' && u.searchParams.get('uploadType') === 'multipart') {
      const parts = init.body.split(/--aic[^\r]*\r\n/);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
      const text = parts[2].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '');
      const id = `f${++n}`;
      files.set(id, { id, name: meta.name, appProperties: meta.appProperties, parents: meta.parents, text });
      return resp({ id });
    }
    if (m === 'POST') { const b = JSON.parse(init.body); const id = `f${++n}`; files.set(id, { id, ...b }); return resp({ id }); }
    if (m === 'PATCH') { files.get(decodeURIComponent(u.pathname.split('/').pop())).text = init.body; return resp({}); }
    throw new Error(`unhandled ${m} ${url}`);
  }
  const ttl = DS.LIST_TTL_MS;
  DS.LIST_TTL_MS = 0;
  try {
    const s = new DS({ auth: { accessToken: async () => 't' }, local: null, fetchImpl });
    const p = await s.createProject({ name: 'Story' });
    await s.createDoc(p.id, { title: 'Characters' });
    // e.g. the phone refreshes the project list while a message creates a new doc
    await Promise.all([s.listProjects(), (async () => { await sleep(10); await s.createDoc(p.id, { title: 'Places', content: '# Places\n\nMaud lives by the sea.\n' }); })()]);
    await Promise.all([(async () => { await sleep(5); await s.listProjects(); })(), s.createDoc(p.id, { title: 'Plot' })]);
    await s.saveDoc(p.id, 'characters', '# Characters\n\n## Jessica\n\nAge 34.\n');
    const metaFile = [...files.values()].find((f) => f.name === 'project.json');
    assert.deepStrictEqual(JSON.parse(metaFile.text).docs.map((d) => d.id).sort(), ['characters', 'places', 'plot']);
    assert.deepStrictEqual((await s.getProject(p.id)).docs.map((d) => d.id).sort(), ['characters', 'places', 'plot']);
  } finally {
    DS.LIST_TTL_MS = ttl;
  }
});

test('a document file missing from project.json is re-attached (once), not left invisible', async () => {
  const { storage, g } = setup();
  const p = await storage.createProject({ name: 'Story' });
  await storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\nBrave.\n' });
  await storage.createDoc(p.id, { title: 'Places', content: '# Places\n\n## Coast\n\nMaud lives by the sea.\n' });
  await storage.exportGoogleDoc?.(p.id, 'places').catch(() => {}); // an export must never be taken for a doc
  // Simulate the lost update: project.json forgets "places".
  const metaFile = [...g.files.values()].find((f) => f.name === 'project.json' && (f.appProperties || {}).aicProject === p.id);
  const pj = JSON.parse(metaFile.content);
  pj.docs = pj.docs.filter((d) => d.id !== 'places');
  metaFile.content = JSON.stringify(pj);
  const { DriveStorage: DS } = require('../server/storage/drive');
  const fresh = new DS({ auth: storage.auth, local: storage.local, fetchImpl: g.fetchImpl });
  const docs = await fresh.listDocs(p.id);
  assert.deepStrictEqual(docs.map((d) => d.id).sort(), ['characters', 'places']);
  const rec = docs.find((d) => d.id === 'places');
  assert.equal(rec.title, 'Places');
  assert.equal(rec.recovered, true);
  assert.deepStrictEqual(rec.sections, ['Coast']);
  assert.match((await fresh.getDoc(p.id, 'places')).content, /Maud lives by the sea/);
  assert.deepStrictEqual(JSON.parse(metaFile.content).docs.map((d) => d.id).sort(), ['characters', 'places'], 'saved back to project.json');
  const calls = g.calls.length;
  await fresh.listDocs(p.id);
  await fresh.getProject(p.id);
  assert.ok(g.calls.length - calls <= 0, 'healing runs once per project, not on every read');
});

test('Google tokens: shared with another process (MCP); reconnects are seen, never wiped by a stale refresh; one refresh at a time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-auth-'));
  const tokenFile = path.join(dir, 'google-tokens.json');
  const g = createFakeGoogle();
  const opts = { clientId: 'cid', clientSecret: 'secret', redirectUri: 'http://localhost:8787/auth/google/callback', tokenFile };
  let tick = 0; // each write gets a distinct mtime, like real writes seconds apart
  const write = (t) => { fs.writeFileSync(tokenFile, JSON.stringify(t)); const later = new Date(Date.now() + 5000 + 1000 * ++tick); fs.utimesSync(tokenFile, later, later); };

  // 1) The other process (B) has a cached token; the user reconnects in the web app → B uses the new one.
  write({ refresh_token: 'rt-old', access_token: 'at-old', expires_at: Date.now() + 3600e3 });
  const B = createGoogleAuth(opts, g.fetchImpl);
  assert.equal(await B.accessToken(), 'at-old');
  write({ refresh_token: 'rt-new', access_token: 'at-new', expires_at: Date.now() + 3600e3 });
  assert.equal(await B.accessToken(), 'at-new');

  // 2) A refresh with a revoked token fails while the user reconnects meanwhile: the new tokens survive.
  write({ refresh_token: 'revoked', access_token: 'x', expires_at: 0 });
  const C = createGoogleAuth(opts, async (url, init) => {
    if (String(init.body).includes('refresh_token=revoked')) {
      const t = new Date(Date.now() + 60000);
      fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'rt-fresh', access_token: 'at-fresh', expires_at: Date.now() + 3600e3 }));
      fs.utimesSync(tokenFile, t, t);
    }
    return g.fetchImpl(url, init);
  });
  assert.equal(await C.accessToken(), 'at-fresh');
  assert.equal(JSON.parse(fs.readFileSync(tokenFile, 'utf8')).refresh_token, 'rt-fresh');
  assert.equal(C.connected(), true);

  // 3) Expired token, three parallel requests → one refresh call.
  write({ refresh_token: 'rt-1', access_token: 'old', expires_at: 0 });
  const D = createGoogleAuth(opts, g.fetchImpl);
  const before = g.calls.filter((c) => c.startsWith('POST /token')).length;
  const toks = await Promise.all([D.accessToken(), D.accessToken(), D.accessToken()]);
  assert.equal(new Set(toks).size, 1);
  assert.equal(g.calls.filter((c) => c.startsWith('POST /token')).length - before, 1);
  // A truly revoked token (nobody reconnected) still disconnects cleanly.
  write({ refresh_token: 'revoked', access_token: 'x', expires_at: 0 });
  const E = createGoogleAuth(opts, g.fetchImpl);
  await assert.rejects(E.accessToken(), /revoked/);
  assert.equal(E.connected(), false);
});
