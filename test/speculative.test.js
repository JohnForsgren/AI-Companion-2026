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

test('detail check: a corrected value that the compile replaced is not a missing detail (no repair call)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Budget\n\n- Ads: around 500 euros a month.\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }], sectionHints: [] },
    compile: { edits: [{ op: 'replace', heading: 'Budget', content: '- Ads: around 400 euros a month.', allowShrink: true }], docSummary: 'M', notes: '' },
    ackEarly: { addedTo: 'Updated' },
    repair: { edits: [], leftOut: [] },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'Actually make that 400 euros, not 500.', sessionId: 's', projectId: p.id, docId: d.id });
  assert.ok(!llm.calls.some((c) => c.kind === 'repair'), 'no repair call for the replaced old value');
  assert.equal(r.possiblyMissing, undefined);
  assert.match(storage.getDoc(p.id, d.id).content, /400 euros/);
});

test('detail check: a value that was in the doc and got lost WITHOUT a correction cue is still repaired/flagged', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Budget\n\n- Ads: around 500 euros a month.\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }], sectionHints: [] },
    compile: { edits: [{ op: 'replace', heading: 'Budget', content: '- Ads budget set.', allowShrink: true }], docSummary: 'M', notes: '' },
    ackEarly: { addedTo: 'Updated' },
    repair: { edits: [], leftOut: [] },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'The ads budget is 500 euros, Anna confirmed it.', sessionId: 's', projectId: p.id, docId: d.id });
  assert.ok(llm.calls.some((c) => c.kind === 'repair'));
  assert.ok(r.possiblyMissing.some((m) => m.detail === '500'));
});

test('correction cue: English and Swedish, whole words only (å/ä/ö included)', () => {
  const { CORRECTION_CUE } = require('../server/agent');
  for (const t of ['Ändra budgeten till 400', 'vi tar 400 istället för 500', 'det är inte 500', 'Actually 400', 'make that 400']) assert.ok(CORRECTION_CUE.test(t), t);
  for (const t of ['The budget is 500', 'Notable 500 guests', 'vi kör enligt plan', 'Anna confirmed 500']) assert.ok(!CORRECTION_CUE.test(t), t);
});

test('capture + a question in the same message: the question is answered from the documents (in parallel), the content compiled', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: '# Overview\n\n## Pricing\n\n- 12 euros a month\n' });
  let answerSawDocs = false;
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }], sectionHints: ['Pricing'], alsoAsks: "What's the pricing again?" },
    compile: { edits: [{ op: 'append', heading: 'Pricing', content: '- A yearly plan too' }], docSummary: 'O', notes: '' },
    ackEarly: { addedTo: 'Added to', remark: 'Should the yearly plan have a discount?' },
    answer: (u) => { answerSawDocs = /12 euros a month/.test(u) && /What.s the pricing again\?\n\(The rest of this message is being added/.test(u); return { reply: 'It is 12 euros a month.', display: null }; },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: "What's the pricing again? And there will also be a yearly plan.", sessionId: 's', projectId: p.id, docId: d.id });
  assert.ok(answerSawDocs);
  assert.equal(r.reply, 'It is 12 euros a month. Added to Overview › Pricing.');
  assert.match(storage.getDoc(p.id, d.id).content, /yearly plan/);
});

test('capture + question: a failing answer call still leaves the normal confirmation', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: '# Overview\n\n## Pricing\n\n- 12 euros\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }], sectionHints: [], alsoAsks: 'price?' },
    compile: { edits: [{ op: 'append', heading: 'Pricing', content: '- yearly' }], docSummary: 'O', notes: '' },
    ackEarly: { addedTo: 'Added to', remark: '' },
    answer: new Error('down'),
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'price? and a yearly plan', sessionId: 's', projectId: p.id, docId: d.id });
  assert.equal(r.reply, 'Added to Overview › Pricing.');
});

test('speculation guesses the document the message names (title or section) over the open one; no guess on a tie; none for "open …"', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Night Shift' });
  const chars = storage.createDoc(p.id, { title: 'Character sheet', content: '# Character sheet\n\n## Jessica\n\n- Nurse\n' });
  const plot = storage.createDoc(p.id, { title: 'Plot', content: '# Plot\n\n## Chapter three\n\n- The mysterious patient\n' });
  const firstDocSeen = async (text, openId) => {
    let seen = 'none';
    const llm = mockLLM({
      router: (u, calls) => { const c = calls.find((x) => x.kind === 'compile'); if (c) seen = /DOCUMENT: Character sheet/.test(c.user) ? 'chars' : /DOCUMENT: Plot/.test(c.user) ? 'plot' : '?'; return { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] }; },
      compile: { edits: [], docSummary: '', notes: '' }, ackEarly: { addedTo: 'x' }, answer: { reply: 'ok' },
    });
    await createAgent({ storage, llm, config }).handleMessage({ text, sessionId: `s-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, projectId: p.id, docId: openId });
    return seen;
  };
  assert.equal(await firstDocSeen('Another character for the character sheet: Doctor Amir, around fifty.', plot.id), 'chars');
  assert.equal(await firstDocSeen('In chapter three the patient is a former colleague.', chars.id), 'plot');
  assert.equal(await firstDocSeen('She also likes running in the morning.', chars.id), 'chars', 'nothing named: the open document');
  assert.equal(await firstDocSeen('Open the character sheet.', plot.id), 'none');
  assert.equal(await firstDocSeen('Jessica returns in chapter five.', null), 'none', 'tie between two other docs, none open: no guess');
});

test('router gives no document for an existing project: the only (or named) document is used, not a new "Notes"', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Reseprojektet' });
  const d = storage.createDoc(p.id, { title: 'Resanteckningar', content: '# Resanteckningar\n\n## Paris\n\n- Festival\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'Paris', content: '- Nattåget i juli, en vecka' }], docSummary: 'R', notes: '' },
    ackEarly: { addedTo: 'Lade till i' },
  });
  const r = await createAgent({ storage, llm, config: { ...config, speculativeCompile: false } }).handleMessage({ text: 'Vi tar nattåget till Paris i juli.', sessionId: 's' });
  assert.equal(r.focusDocId, d.id);
  assert.equal(storage.getProject(p.id).docs.length, 1, 'no extra Notes document');
  assert.match(storage.getDoc(p.id, d.id).content, /Nattåget/);
});
