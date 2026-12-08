'use strict';
require('./helpers/tmp-cleanup');
// Review findings for server/server.js: client errors that come back as 500 "server errors".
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

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-review-'));
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: dataDir, APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  const llm = createOpenAI(config.openai, async () => { throw new Error('no network in this test'); });
  const agent = createAgent({ storage, llm, config });
  const server = http.createServer(createApp({ config, storage, llm, agent }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}`, storage };
}

test('review: a JSON body that is valid JSON but not an object (null) is a 400, not a 500 TypeError', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'R' });
  const d = storage.createDoc(p.id, { title: 'Doc', content: '# Doc\n\nfirst\n' });
  const send = (method, url) => fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: 'null' });
  const routes = [
    ['POST', '/api/message'],
    ['POST', '/api/projects'],
    ['PUT', `/api/projects/${p.id}/docs/${d.id}`],
    ['POST', `/api/projects/${p.id}/docs/${d.id}/restore`],
    ['POST', `/api/projects/${p.id}/docs/${d.id}/accept-unsure`],
  ];
  const got = [];
  for (const [m, u] of routes) {
    const r = await send(m, u);
    got.push(`${m} ${u} → ${r.status} ${(await r.json()).error}`);
  }
  assert.deepEqual(got.filter((x) => / → 5\d\d /.test(x)), [], 'client errors answered as server errors');
});

test('review: malformed percent-encoding in a URL is a 400/404, not a 500 URIError', async (t) => {
  const { server, base, storage } = await startServer();
  t.after(() => server.close());
  const p = storage.createProject({ name: 'R' });
  const d = storage.createDoc(p.id, { title: 'Doc', content: 'first' });
  const stat = await fetch(`${base}/%E0%A4%A`);
  assert.ok([400, 404].includes(stat.status), `static file with bad escape → ${stat.status}`);
  const hist = await fetch(`${base}/api/projects/${p.id}/docs/${d.id}/history/%E0%A4%A`);
  assert.ok([400, 404].includes(hist.status), `history version with bad escape → ${hist.status}`);
});
