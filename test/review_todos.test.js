'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const { createApp } = require('../server/server');
const { loadConfig } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { openTodos } = require('../server/search');

const mkStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-rtodo-')));

test('openTodos: a ``` line inside a ~~~ code block neither lists code as to-dos nor hides the real to-dos after it (same fences as the renderer)', async () => {
  const s = mkStorage();
  const p = await s.createProject({ name: 'P' });
  await s.createDoc(p.id, { title: 'D', content: '# D\n\n## Notes\n~~~\n```\n- [ ] code, not a task\n~~~\n- [ ] real task after the block\n' });
  assert.deepEqual((await openTodos(s)).map((x) => x.text), ['real task after the block']);
});

test('GET /api/todos: one unreadable document (file missing) does not kill the whole list', async (t) => {
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-rtodo-')), APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  const p = await storage.createProject({ name: 'P' });
  const broken = await storage.createDoc(p.id, { title: 'Broken', content: '# Broken\n- [ ] lost\n' });
  await storage.createDoc(p.id, { title: 'Fine', content: '# Fine\n\n## Next\n- [ ] Call the bank\n' });
  for (const f of fs.readdirSync(path.join(config.dataDir, 'projects', p.id, 'docs'))) {
    if (f.startsWith(broken.id)) fs.unlinkSync(path.join(config.dataDir, 'projects', p.id, 'docs', f));
  }
  const server = http.createServer(createApp({ config, storage, llm: { configured: () => true }, agent: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/todos`);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).items.map((x) => x.text), ['Call the bank']);
});
