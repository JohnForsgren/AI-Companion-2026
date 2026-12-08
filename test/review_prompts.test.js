'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalStorage } = require('../server/storage/local');
const { createAgent } = require('../server/agent');
const prompts = require('../server/prompts');

const config = { maxDocCharsInContext: 40000, openai: {} };
const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-')));

function mockLLM(handlers) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      const kind = system === prompts.ROUTER ? 'router' : system === prompts.COMPILE ? 'compile' : system === prompts.ACK ? 'ack' : system === prompts.REPAIR ? 'repair' : 'answer';
      calls.push({ kind, user });
      const h = handlers[kind];
      return typeof h === 'function' ? h(user, calls) : h;
    },
  };
}

// COMPILE asks for "<unchanged summary>" when nothing belongs in the document; the model can only do that
// if it is shown the current summary.
test('compile call shows the current document summary (the prompt asks to return it unchanged)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Saga' });
  const d = storage.createDoc(p.id, { title: 'Characters', summary: 'The main cast: Jessica and Tom', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] },
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Left-handed' }], docSummary: 'The main cast: Jessica and Tom' },
    ack: { reply: 'ok' },
  });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'jessica is left-handed', sessionId: 's-sum', projectId: p.id });
  const c = llm.calls.find((x) => x.kind === 'compile');
  assert.match(c.user, /The main cast: Jessica and Tom/);
});

test('a compile with no edits does not rewrite the summary or create an undo version', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Saga' });
  const a = storage.createDoc(p.id, { title: 'Characters', summary: 'The main cast', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  const b = storage.createDoc(p.id, { title: 'World', summary: 'Places and economy', content: '# World\n\n## Money\n\n- Salt\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: a.id }, { docId: b.id }] },
    // Characters gets nothing; the model paraphrases the summary it was told to keep.
    compile: (user) => (/DOCUMENT: Characters/.test(user)
      ? { edits: [], docSummary: 'Main characters of the saga', notes: '' }
      : { edits: [{ op: 'append', heading: 'Money', content: '- Tolls are paid in salt' }], docSummary: 'Places and economy', notes: '' }),
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'tolls are paid in salt', sessionId: 's-noop', projectId: p.id });
  assert.equal(storage.getDoc(p.id, a.id).meta.summary, 'The main cast');
  assert.deepEqual(storage.listHistory(p.id, a.id), []);
  assert.ok(!(r.undo && r.undo[a.id]), 'no undo entry for an untouched document');
  assert.ok(r.undo && r.undo[b.id]);
});

test('a no-edit compile may still fill in a missing summary', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Saga' });
  const a = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: a.id }] },
    compile: { edits: [], docSummary: 'The main cast', notes: '' },
    ack: { reply: 'ok' },
  });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'hm', sessionId: 's-fill', projectId: p.id });
  assert.equal(storage.getDoc(p.id, a.id).meta.summary, 'The main cast');
});
