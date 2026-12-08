'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { LocalStorage } = require('../server/storage/local');
const { createAgent } = require('../server/agent');
const prompts = require('../server/prompts');

const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-rtodoi-')));
function mockLLM(handlers) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    async chatJSON({ system }) {
      const kind = system === prompts.ROUTER ? 'router' : system === prompts.COMPILE ? 'compile' : system === prompts.ACK ? 'ack' : 'answer';
      calls.push({ kind });
      return handlers[kind];
    },
  };
}
const config = { maxDocCharsInContext: 40000, openai: {} };
// Same rule as renderMarkdown in public/app.js for which display lines become <li class="task">: the UI maps
// the n-th li.task to result.todos[n], so every to-do must be exactly one task line and nothing else may be one.
const taskLines = (md) => md.split('\n').filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+/.test(l));

test('todos with no current project and none named: lists the open to-dos of all projects (no answer call that could invent them)', async () => {
  const storage = tmpStorage();
  const a = storage.createProject({ name: 'Alpha' });
  const da = storage.createDoc(a.id, { title: 'Plan', content: '# Plan\n\n## Next\n- [ ] Call the bank\n' });
  const b = storage.createProject({ name: 'Beta' });
  const db = storage.createDoc(b.id, { title: 'Plan', content: '# Plan\n\n## Next\n- [ ] Book the venue\n' });
  const llm = mockLLM({ router: { project: { action: 'none' }, intent: 'todos', targets: [] }, answer: { reply: 'You have nothing open.' } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: "what's still open?", sessionId: 's' });
  assert.equal(r.intent, 'todos');
  assert.deepEqual(llm.calls.map((c) => c.kind), ['router']);
  const byProject = { [a.id]: 'Call the bank', [b.id]: 'Book the venue' };
  assert.deepEqual(r.todos.map((t) => t.projectId).sort(), [a.id, b.id].sort());
  assert.ok(r.todos.every((t) => t.docId === (t.projectId === a.id ? da.id : db.id) && t.section === 'Next'));
  // the n-th shown task line is todos[n]
  assert.deepEqual(taskLines(r.display.markdown).map((l) => l.replace('- [ ] ', '')), r.todos.map((t) => byProject[t.projectId]));
  assert.match(r.display.markdown, /### Alpha › Plan › Next\n- \[ \] Call the bank/);
  assert.match(r.display.markdown, /### Beta › Plan › Next\n- \[ \] Book the venue/);
  assert.match(r.reply, /^2 open to-dos/);
});

test('todos: a document title with a line break cannot add an extra task line (client maps n-th li.task to todos[n])', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'P' });
  storage.createDoc(p.id, { title: 'Notes\n- [ ] not a to-do', content: '# Notes\n\n## Next\n- [ ] Real one\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'todos', targets: [] } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: "what's open?", sessionId: 's' });
  assert.equal(taskLines(r.display.markdown).length, r.todos.length);
});

test('todos: more open to-dos than the list limit are not reported as an exact count', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Big' });
  const lines = Array.from({ length: 250 }, (_, i) => `- [ ] item ${i + 1}`).join('\n');
  storage.createDoc(p.id, { title: 'Backlog', content: `# Backlog\n\n## All\n${lines}\n` });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'todos', targets: [] } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: "what's open?", sessionId: 's' });
  assert.equal(r.todos.length, 200);
  assert.equal(taskLines(r.display.markdown).length, 200);
  assert.doesNotMatch(r.reply, /^200 open/);
  assert.match(r.reply, /more than 200/i);
});

test('COMPILE: the "replace only when…" rule allows ticking a to-do (no contradiction with the to-do rule)', () => {
  const rule = prompts.COMPILE.split('\n').find((l) => l.startsWith('- Use "append"'));
  assert.match(rule, /tick/i);
});

test('ROUTER: todos with no current project and no project named → project none (lists all projects)', () => {
  const rule = prompts.ROUTER.split('\n').find((l) => l.startsWith('- intent "todos"'));
  assert.match(rule, /"none"/);
});
