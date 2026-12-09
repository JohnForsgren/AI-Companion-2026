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

// Speculative compile (latency): the compile for the open/only document starts while the router runs and
// is used only when the router agrees. These tests pin down that it can never produce a wrong edit.

function tmpStorage() {
  return new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-spec-')));
}

function mockLLM(handlers) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      const kind = system === prompts.ROUTER ? 'router' : system === prompts.COMPILE ? 'compile' : system === prompts.ACK ? 'ack' : system === prompts.ACK_EARLY ? 'ackEarly' : system === prompts.REPAIR ? 'repair' : 'answer';
      calls.push({ kind, user });
      const h = handlers[kind];
      if (typeof h === 'function') return h(user, calls);
      if (h instanceof Error) throw h;
      return h;
    },
  };
}

const config = { maxDocCharsInContext: 40000, openai: {}, speculativeCompile: true };
const kinds = (llm) => llm.calls.map((c) => c.kind);

function setup() {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const mkt = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Channels\n\n- Instagram\n' });
  const tech = storage.createDoc(p.id, { title: 'Tech', content: '# Tech\n\n## Stack\n\n- Node\n' });
  return { storage, p, mkt, tech };
}

test('speculation: router agrees → the compile started before routing is used (one compile, no late ACK)', async () => {
  const { storage, p, mkt } = setup();
  let compileStartedBeforeRouterAnswered = false;
  const llm = mockLLM({
    router: (u, calls) => {
      compileStartedBeforeRouterAnswered = calls.some((c) => c.kind === 'compile');
      return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: ['Channels'] };
    },
    compile: { edits: [{ op: 'append', heading: 'Channels', content: '- TikTok' }], docSummary: 'Marketing channels', notes: '' },
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'late ack must not be needed' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'also TikTok', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.ok(compileStartedBeforeRouterAnswered, 'compile must run in parallel with the router');
  assert.equal(r.speculative, 'used');
  assert.equal(kinds(llm).filter((k) => k === 'compile').length, 1);
  assert.ok(!kinds(llm).includes('ack'));
  assert.equal(r.reply, 'Added to Marketing › Channels.');
  assert.match(storage.getDoc(p.id, mkt.id).content, /- Instagram\n\n- TikTok/);
});

test('speculation: router picks another document → speculative result discarded, the right doc is compiled', async () => {
  const { storage, p, mkt, tech } = setup();
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: tech.id }], sectionHints: [] },
    compile: (u) => (/DOCUMENT: Tech/.test(u)
      ? { edits: [{ op: 'append', heading: 'Stack', content: '- Postgres' }], docSummary: 'Tech', notes: '' }
      : { edits: [{ op: 'append', heading: 'Channels', content: '- WRONG' }], docSummary: 'x', notes: '' }),
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'we use Postgres', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(r.speculative, 'discarded');
  assert.doesNotMatch(storage.getDoc(p.id, mkt.id).content, /WRONG/);
  assert.match(storage.getDoc(p.id, tech.id).content, /- Postgres/);
  assert.equal(storage.listHistory(p.id, mkt.id).length, 0, 'the open doc must not get a version');
});

test('speculation: router says question → nothing is written', async () => {
  const { storage, p, mkt } = setup();
  const before = storage.getDoc(p.id, mkt.id).content;
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'question', targets: [{ docId: mkt.id }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'Channels', content: '- WRONG' }], docSummary: 'x', notes: '' },
    ackEarly: { addedTo: 'Added to', remark: '' },
    answer: { reply: 'Instagram.', display: null },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'tell me the channels', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(r.reply, 'Instagram.');
  assert.equal(storage.getDoc(p.id, mkt.id).content, before);
});

test('speculation: document changed while routing → compiled again from the new text, outside change kept', async () => {
  const { storage, p, mkt } = setup();
  const llm = mockLLM({
    router: () => {
      storage.saveDoc(p.id, mkt.id, '# Marketing\n\n## Channels\n\n- Instagram\n- Edited elsewhere\n');
      return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: [] };
    },
    compile: { edits: [{ op: 'append', heading: 'Channels', content: '- TikTok' }], docSummary: 'Marketing', notes: '' },
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'also TikTok', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(r.speculative, 'discarded');
  const compiles = llm.calls.filter((c) => c.kind === 'compile');
  assert.equal(compiles.length, 2);
  assert.match(compiles[1].user, /Edited elsewhere/);
  const content = storage.getDoc(p.id, mkt.id).content;
  assert.match(content, /Edited elsewhere/);
  assert.match(content, /TikTok/);
});

test('speculation: a failed speculative call falls back to the normal compile', async () => {
  const { storage, p, mkt } = setup();
  let n = 0;
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: [] },
    compile: () => { n += 1; if (n === 1) throw new Error('timeout'); return { edits: [{ op: 'append', heading: 'Channels', content: '- TikTok' }], docSummary: 'M', notes: '' }; },
    ackEarly: new Error('down'),
    ack: { reply: 'Added.' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'also TikTok', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(n, 2);
  assert.deepEqual(r.errors, []);
  assert.equal(r.reply, 'Added.');
  assert.match(storage.getDoc(p.id, mkt.id).content, /TikTok/);
});

test('speculation is skipped for questions, meetings, long monologues, big docs, ambiguous projects and when off', async () => {
  const cases = [
    { text: 'what channels do we have?', docOpen: true },
    { text: 'notes', docOpen: true, mode: 'meeting' },
    { text: Array(400).fill('One more long sentence here.').join(' '), docOpen: true },
    { text: 'also TikTok', docOpen: false }, // two docs, none open: no obvious target
    { text: 'also TikTok', docOpen: true, cfg: { ...config, maxDocCharsInContext: 10 } },
    { text: 'also TikTok', docOpen: true, cfg: { ...config, speculativeCompile: false } },
  ];
  for (const c of cases) {
    const { storage, p, mkt } = setup();
    let compileBeforeRouter = false;
    const llm = mockLLM({
      router: (u, calls) => { compileBeforeRouter = calls.some((x) => x.kind === 'compile' || x.kind === 'ackEarly'); return { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] }; },
      answer: { reply: 'ok' },
      compile: { edits: [], docSummary: '', notes: '' },
      ack: { reply: 'ok' },
      ackEarly: { addedTo: 'x' },
    });
    const agent = createAgent({ storage, llm, config: c.cfg || config });
    await agent.handleMessage({ text: c.text, sessionId: 's', projectId: p.id, docId: c.docOpen ? mkt.id : undefined, mode: c.mode });
    assert.equal(compileBeforeRouter, false, `no speculation expected for ${JSON.stringify({ ...c, text: c.text.slice(0, 30) })}`);
  }
});

test('speculation: a project with a single document needs no open document', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Solo' });
  const d = storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'Ideas', content: '- a tea shop' }], docSummary: 'N', notes: '' },
    ackEarly: { addedTo: 'Added to' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'idea: a tea shop', sessionId: 's', projectId: p.id });
  assert.equal(r.speculative, 'used');
  assert.equal(llm.calls.filter((c) => c.kind === 'compile').length, 1);
});
