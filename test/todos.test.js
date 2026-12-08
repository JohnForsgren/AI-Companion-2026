'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
const { createApp } = require('../server/server');
const { loadConfig } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');

test('GET /api/todos lists unticked checkboxes with doc and section, skips ticked ones and code blocks, filters by project', async (t) => {
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-todo-')), APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  const a = await storage.createProject({ name: 'Team' });
  await storage.createDoc(a.id, { title: 'Meeting notes', content: '# Meeting notes\r\n\r\n## 2026-12-08 · Kickoff\r\n### Action items\r\n- [ ] Anna: send the offer\r\n- [x] Ben: book the room\r\n1. [ ] Cleo: draft budget\r\n```\r\n- [ ] not a task\r\n```\r\n- [ ]   \r\n' });
  const b = await storage.createProject({ name: 'Other' });
  await storage.createDoc(b.id, { title: 'Plan', content: '# Plan\n\n## Next\n- [ ] Call the bank\n' });
  const server = http.createServer(createApp({ config, storage, llm: { configured: () => true }, agent: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mine = (await (await fetch(`${base}/api/todos?projectId=${a.id}`)).json()).items;
  assert.deepEqual(mine.map((x) => [x.text, x.section, x.document]), [['Anna: send the offer', 'Action items', 'Meeting notes'], ['Cleo: draft budget', 'Action items', 'Meeting notes']]);
  const all = (await (await fetch(`${base}/api/todos`)).json()).items;
  assert.equal(all.length, 3);
  assert.ok(all.some((x) => x.text === 'Call the bank' && x.project === 'Other'));
});
