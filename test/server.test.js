'use strict';
require('./helpers/tmp-cleanup');
// HTTP-level tests with a mocked OpenAI (fetch is replaced; no network, no key needed).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { loadConfig } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');
const { createApp } = require('../server/server');

function fakeFetch(log) {
  return async (url, init) => {
    log.push({ url, init });
    if (url.endsWith('/audio/transcriptions')) {
      assert.ok(init.body instanceof FormData);
      assert.equal(init.body.get('model'), 'gpt-transcribe');
      assert.equal(init.body.get('response_format'), null); // gpt-transcribe: default JSON, no response_format
      return new Response(JSON.stringify({ text: 'hello from audio' }), { status: 200 });
    }
    const body = JSON.parse(init.body);
    const sys = body.messages[0].content;
    let content;
    if (sys.includes('routing step')) content = { project: { action: 'create', name: 'Demo' }, intent: 'capture', targets: [{ newDocTitle: 'Overview' }] };
    else if (sys.includes('COMPILE step')) content = { edits: [{ op: 'append', heading: 'Idea', content: 'Hello from audio.' }], docSummary: 'Demo overview', notes: '' };
    else content = { reply: 'Added to Overview.' };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 });
  };
}

async function startServer(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-srv-'));
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: dataDir, APP_TOKEN: '', ...overrides });
  const log = [];
  const storage = new LocalStorage(config.dataDir);
  const llm = createOpenAI(config.openai, fakeFetch(log));
  const agent = createAgent({ storage, llm, config });
  const server = http.createServer(createApp({ config, storage, llm, agent }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, log, storage };
}

test('full flow: health, transcribe, message, read doc, static files', async (t) => {
  const { server, base, log } = await startServer();
  t.after(() => server.close());

  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.openaiConfigured, true);

  const audio = Buffer.alloc(2000, 1);
  const tr = await fetch(`${base}/api/transcribe?sessionId=s-abc`, { method: 'POST', headers: { 'Content-Type': 'audio/webm' }, body: audio });
  assert.equal(tr.status, 200);
  assert.equal((await tr.json()).text, 'hello from audio');
  assert.ok(log[0].init.headers.Authorization === 'Bearer sk-test');

  const msg = await (await fetch(`${base}/api/message`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'hello from audio', sessionId: 's-abc', source: 'voice' }) })).json();
  assert.equal(msg.reply, 'Added to Overview.');
  assert.equal(msg.projectName, 'Demo');

  const doc = await (await fetch(`${base}/api/projects/${msg.projectId}/docs/${msg.focusDocId}`)).json();
  assert.match(doc.content, /## Idea\n\nHello from audio\./);

  const tx = await (await fetch(`${base}/api/transcripts`)).json();
  assert.deepEqual(tx.entries.map((e) => e.source).sort(), ['voice', 'voice-raw']);

  const html = await fetch(`${base}/`);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /AI Companion/);
  assert.equal((await fetch(`${base}/../server/config.js`)).status, 404);
});

test('APP_TOKEN protects the API (health stays open)', async (t) => {
  const { server, base } = await startServer({ APP_TOKEN: 'secret123' });
  t.after(() => server.close());
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await fetch(`${base}/api/projects`)).status, 401);
  assert.equal((await fetch(`${base}/api/projects`, { headers: { 'x-app-token': 'wrong' } })).status, 401);
  assert.equal((await fetch(`${base}/api/projects`, { headers: { 'x-app-token': 'secret123' } })).status, 200);
});

test('missing API key gives a clear 503', async (t) => {
  const { server, base } = await startServer({ OPENAI_API_KEY: '' });
  t.after(() => server.close());
  const r = await fetch(`${base}/api/message`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x', sessionId: 's-z' }) });
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /OPENAI_API_KEY/);
});

test('invalid ids are rejected', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const r = await fetch(`${base}/api/projects/..%2F..%2Fetc/docs/x`);
  assert.equal(r.status, 400);
});

test('history API: list, read and restore a version', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'H' });
  const d = storage.createDoc(p.id, { title: 'Doc', content: 'first' });
  storage.saveDoc(p.id, d.id, 'second');
  const { versions } = await (await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/history`)).json();
  assert.equal(versions.length, 1);
  const v = await (await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/history/${encodeURIComponent(versions[0])}`)).json();
  assert.equal(v.content, 'first');
  const r = await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: versions[0] }) });
  assert.equal(r.status, 200);
  assert.equal(storage.getDoc(p.id, d.id).content, 'first');
  const bad = await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: '../x' }) });
  assert.equal(bad.status, 400);
});

test('Drive mode: health, sign-in callback, import of local projects', async (t) => {
  const { createFakeGoogle } = require('./helpers/fake-google');
  const { createGoogleAuth } = require('../server/google/auth');
  const { DriveStorage } = require('../server/storage/drive');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-srv-drive-'));
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: dataDir, APP_TOKEN: '', STORAGE: 'drive', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'sec' });
  const g = createFakeGoogle();
  const google = createGoogleAuth({ ...config.google, tokenFile: path.join(dataDir, 'google-tokens.json') }, g.fetchImpl);
  const localStorage = new LocalStorage(dataDir);
  const lp = localStorage.createProject({ name: 'Old Local Project' });
  localStorage.createDoc(lp.id, { title: 'Notes', content: '# Notes\n\nkeep me\n' });
  const storage = new DriveStorage({ auth: google, local: localStorage, fetchImpl: g.fetchImpl });
  const llm = createOpenAI(config.openai, fakeFetch([]));
  const server = http.createServer(createApp({ config, storage, llm, agent: createAgent({ storage, llm, config }), google, localStorage }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  let h = await (await fetch(`${base}/api/health`)).json();
  assert.deepEqual(h.storage, { mode: 'drive', googleConfigured: true, driveConnected: false });
  const notConnected = await fetch(`${base}/api/projects`);
  assert.equal(notConnected.status, 503);

  const { url } = await (await fetch(`${base}/api/google/auth-url`)).json();
  const state = new URL(url).searchParams.get('state');
  const cb = await fetch(`${base}/auth/google/callback?code=good-code&state=${state}`, { redirect: 'manual' });
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), '/?drive=connected');
  h = await (await fetch(`${base}/api/health`)).json();
  assert.equal(h.storage.driveConnected, true);

  const imp = await (await fetch(`${base}/api/google/import-local`, { method: 'POST' })).json();
  assert.deepEqual(imp, { projects: 1, docs: 1, skipped: [] });
  const again = await (await fetch(`${base}/api/google/import-local`, { method: 'POST' })).json();
  assert.deepEqual(again.skipped, ['Old Local Project']);
  const { projects } = await (await fetch(`${base}/api/projects`)).json();
  const doc = await (await fetch(`${base}/api/projects/${projects[0].id}/docs/${projects[0].docs[0].id}`)).json();
  assert.match(doc.content, /keep me/);

  const bad = await fetch(`${base}/auth/google/callback?code=good-code&state=forged`, { redirect: 'manual' });
  assert.equal(bad.status, 302);
  assert.match(bad.headers.get('location'), /^\/\?drive_error=.*expired/);
});

test('refuses to listen on the network without APP_TOKEN', () => {
  const { start } = require('../server/server');
  const prev = process.exitCode;
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(m);
  try {
    const srv = start({ HOST: '0.0.0.0', APP_TOKEN: '', PORT: '0', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-ref-')) });
    assert.equal(srv, null);
    assert.match(errors.join(' '), /Refusing to start/);
  } finally {
    console.error = orig;
    process.exitCode = prev;
  }
});

test('import endpoint creates a document from an uploaded file', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'Imports' });
  const docx = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.docx'));
  const r = await fetch(`${base}/api/projects/${p.id}/import?filename=${encodeURIComponent('My Spec.docx')}`, { method: 'POST', body: docx });
  assert.equal(r.status, 201);
  const meta = await r.json();
  assert.equal(meta.title, 'My Spec');
  assert.match(storage.getDoc(p.id, meta.id).content, /## Core vision/);
  const bad = await fetch(`${base}/api/projects/${p.id}/import?filename=x.pdf`, { method: 'POST', body: 'x' });
  assert.equal(bad.status, 415);
});

test('priority endpoint updates the item and keeps history', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'Trip' });
  const d = storage.createDoc(p.id, { title: 'Ideas', content: '# Ideas\n\n## Places\n\n- Oktoberfest\n' });
  const r = await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/priority`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ section: 'Places', text: 'Oktoberfest', prio: 'low' }) });
  assert.equal(r.status, 200);
  assert.match(storage.getDoc(p.id, d.id).content, /- Oktoberfest \[prio: low\]/);
  assert.equal(storage.listHistory(p.id, d.id).length, 1);
  const gone = await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/priority`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ section: 'Places', text: 'Nope', prio: 'low' }) });
  assert.equal(gone.status, 409);
});

test('manual edit: saved when the document is unchanged, refused (409) when it changed after the editor opened', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'E' });
  const d = storage.createDoc(p.id, { title: 'Doc', content: '# Doc\n\nv1\n' });
  const url = `${base}/api/projects/${p.id}/docs/${d.id}`;
  const put = (body) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const opened = await (await fetch(url)).json();
  assert.match(opened.rev, /^[0-9a-f]{16}$/);

  // A compile lands while the editor is open → the edit is refused, nothing overwritten.
  storage.saveDoc(p.id, d.id, '# Doc\n\nv1\n\n## Jessica\n\n- compiled meanwhile\n');
  const r1 = await put({ content: '# Doc\n\nmy edit\n', baseRev: opened.rev });
  assert.equal(r1.status, 409);
  assert.match((await r1.json()).error, /changed while you were editing/);
  assert.match(storage.getDoc(p.id, d.id).content, /compiled meanwhile/);

  // Re-opened → saves fine; without baseRev (old clients) it still saves.
  const again = await (await fetch(url)).json();
  assert.equal((await put({ content: '# Doc\n\nmy edit\n', baseRev: again.rev })).status, 200);
  assert.equal(storage.getDoc(p.id, d.id).content, '# Doc\n\nmy edit\n');
  assert.equal((await put({ content: '# Doc\n\nlegacy\n' })).status, 200);
  assert.equal((await put({})).status, 400);
});

test('transcription hint: current project headings first (names), then titles, other projects; bounded', async () => {
  const { transcriptionVocabulary } = require('../server/server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-vocab-'));
  const storage = new LocalStorage(dir);
  const other = storage.createProject({ name: 'DesignJoy' });
  storage.createDoc(other.id, { title: 'Marketing' });
  await new Promise((r) => setTimeout(r, 15)); // distinct updatedAt: projects are listed newest first
  const p = storage.createProject({ name: 'The Salt Road' });
  storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- x\n\n## Maud Hale\n\n- y\n' });
  storage.createDoc(p.id, { title: 'Meeting notes', content: '# Meeting notes\n\n## 2026-12-07 23:24 · Ørestad offsite\n\nz\n' });
  const v = await transcriptionVocabulary(storage, p.id);
  assert.equal(v, 'The Salt Road, Jessica, Maud Hale, Ørestad offsite, Characters, Meeting notes, DesignJoy');
  assert.equal(await transcriptionVocabulary(storage, null), 'The Salt Road, Characters, Meeting notes, DesignJoy, Marketing');
  for (let i = 0; i < 200; i++) storage.createProject({ name: `Project number ${i}` });
  assert.ok((await transcriptionVocabulary(storage, p.id)).length <= 700);
});

test('export as Google Doc on local storage → clear 400', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'L' });
  const d = storage.createDoc(p.id, { title: 'Doc' });
  const r = await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/export-gdoc`, { method: 'POST' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /needs Google Drive storage/);
});

test('a resent message (same clientMsgId) is not compiled twice; a failed one can be retried', async (t) => {
  const { createApp } = require('../server/server');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-idem-'));
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: dataDir, APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  let calls = 0;
  let fail = false;
  const agent = { handleMessage: async (body) => { calls += 1; await new Promise((r) => setTimeout(r, 50)); if (fail) throw Object.assign(new Error('boom'), { status: 502 }); return { reply: `done ${body.text}` }; } };
  const server = http.createServer(createApp({ config, storage, llm: { configured: () => true }, agent }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) => fetch(`${base}/api/message`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // Two sends while the first is still running, then one after it finished: one real run.
  const [a, b] = await Promise.all([post({ text: 'x', clientMsgId: 't-123-abcd', sessionId: 's' }), post({ text: 'x', clientMsgId: 't-123-abcd', sessionId: 's' })]);
  const c = await post({ text: 'x', clientMsgId: 't-123-abcd', sessionId: 's' });
  assert.equal(calls, 1);
  assert.equal((await a.json()).reply, 'done x');
  const bj = await b.json();
  assert.equal(bj.reply, 'done x');
  assert.equal(bj.deduplicated, true);
  assert.equal((await c.json()).deduplicated, true);

  // A failure is not remembered: the retry runs again.
  fail = true;
  assert.equal((await post({ text: 'y', clientMsgId: 't-456-abcd', sessionId: 's' })).status, 502);
  fail = false;
  assert.equal((await (await post({ text: 'y', clientMsgId: 't-456-abcd', sessionId: 's' })).json()).reply, 'done y');
  assert.equal(calls, 3);
  // Without an id, every send runs.
  await post({ text: 'z', sessionId: 's' }); await post({ text: 'z', sessionId: 's' });
  assert.equal(calls, 5);
});

test('PWA: every manifest icon, the apple-touch-icon and every service-worker shell file is served', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  const pngs = manifest.icons.filter((i) => i.type === 'image/png');
  assert.ok(pngs.some((i) => i.sizes === '192x192') && pngs.some((i) => i.sizes === '512x512'), 'Android needs 192 and 512 PNGs');
  assert.ok(manifest.icons.some((i) => /maskable/.test(i.purpose || '')), 'a maskable icon');
  const html = await (await fetch(`${base}/`)).text();
  const touch = /<link rel="apple-touch-icon" href="([^"]+)"/.exec(html);
  assert.ok(touch, 'apple-touch-icon link for iOS');
  const sw = await (await fetch(`${base}/sw.js`)).text();
  const shell = JSON.parse(/const SHELL = (\[[^\]]*\])/.exec(sw)[1].replace(/'/g, '"'));
  for (const src of new Set([...manifest.icons.map((i) => i.src), touch[1], ...shell])) {
    const res = await fetch(`${base}${src}`);
    assert.equal(res.status, 200, src);
    if (src.endsWith('.png')) {
      assert.equal(res.headers.get('content-type'), 'image/png', src);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.subarray(1, 4).toString(), 'PNG', src);
      const icon = manifest.icons.find((i) => i.src === src);
      if (icon) assert.equal(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`, icon.sizes, `${src} real size matches the manifest`);
    }
  }
});

test('an oversized request gets a real 413 answer (not a dropped connection the app would retry forever)', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const big = JSON.stringify({ text: 'x'.repeat(3 * 1024 * 1024), sessionId: 's-big' });
  const res = await fetch(`${base}/api/message`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: big });
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /too large/i);
});

test('GET /api/progress/:clientMsgId shows what the agent is doing while a message runs, then nothing', async (t) => {
  const { createApp } = require('../server/server');
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-prog-')), APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  let release;
  const gate = new Promise((r) => { release = r; });
  const agent = { handleMessage: async (body, { onProgress } = {}) => { onProgress('Writing part 2 of 3 into Bakery Plan…'); await gate; return { reply: 'ok' }; } };
  const server = http.createServer(createApp({ config, storage, llm: { configured: () => true }, agent }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const sent = fetch(`${base}/api/message`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'x', clientMsgId: 'p-123-abcd', sessionId: 's' }) });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await (await fetch(`${base}/api/progress/p-123-abcd`)).json(), { text: 'Writing part 2 of 3 into Bakery Plan…' });
  assert.deepEqual(await (await fetch(`${base}/api/progress/unknown-id`)).json(), { text: null });
  release();
  assert.equal((await (await sent).json()).reply, 'ok');
  assert.deepEqual(await (await fetch(`${base}/api/progress/p-123-abcd`)).json(), { text: null });
});

test('GET /api/usage: the monthly estimate from real calls; without a usage log a null estimate', async (t) => {
  const { createApp } = require('../server/server');
  const { UsageLog } = require('../server/usage');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-use-'));
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: dataDir, APP_TOKEN: '' });
  const usage = new UsageLog(dataDir);
  usage.record({ model: 'gpt-6.1-terra', input: 2e6, output: 0 });
  const server = http.createServer(createApp({ config, storage: new LocalStorage(dataDir), llm: { configured: () => true }, agent: {}, usage }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const u = await (await fetch(`http://127.0.0.1:${server.address().port}/api/usage`)).json();
  assert.equal(u.estimateUsd, 1);
  assert.equal(u.byModel['gpt-6.1-terra'].calls, 1);
  const { server: s2, base } = await startServer();
  t.after(() => s2.close());
  assert.equal((await (await fetch(`${base}/api/usage`)).json()).estimateUsd, null);
});
