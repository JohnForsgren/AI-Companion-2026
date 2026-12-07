'use strict';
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
      assert.equal(init.body.get('model'), 'gpt-4o-transcribe');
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
