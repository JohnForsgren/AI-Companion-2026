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

// Speculation when NOTHING is open (latency of the slowest common path, a message that starts a new
// project): the compile into a blank document starts with the router and may only be used for a
// brand-new project whose single document is still the empty template.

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
const tmp = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-specnew-')));
const blankCompile = (u) => (/\(a new, empty document/.test(u)
  ? { edits: [{ op: 'append', heading: 'Idea', content: '- Podcast about Swedish design, ten episodes' }], docSummary: 'Podcast idea', notes: '' }
  : { edits: [{ op: 'append', heading: 'Idea', content: '- compiled after routing' }], docSummary: 'x', notes: '' });

test('nothing open, router creates a new project → the blank compile started before routing is used', async () => {
  const storage = tmp();
  storage.createProject({ name: 'DesignJoy' });
  let startedBeforeRouter = false;
  const llm = mockLLM({
    router: (u, calls) => {
      startedBeforeRouter = calls.some((c) => c.kind === 'compile');
      return { project: { action: 'create', name: 'Design podcast', description: 'A podcast' }, intent: 'capture', targets: [{ newDocTitle: 'Overview' }], sectionHints: [] };
    },
    compile: blankCompile,
    ackEarly: { addedTo: 'Added to', remark: 'Which era first?' },
    ack: { reply: 'late ack must not be needed' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'New idea: a podcast about Swedish design, ten episodes.', sessionId: 's' });
  assert.ok(startedBeforeRouter, 'compile must run in parallel with the router');
  assert.equal(r.speculative, 'used');
  assert.equal(kinds(llm).filter((k) => k === 'compile').length, 1);
  assert.ok(!kinds(llm).includes('ack'));
  assert.equal(r.projectName, 'Design podcast');
  assert.equal(r.reply, 'Added to Overview › Idea. Which era first?');
  const p = storage.listProjects().find((x) => x.name === 'Design podcast');
  const doc = storage.getProject(p.id).docs[0];
  assert.equal(storage.getDoc(p.id, doc.id).content, '# Overview\n\n## Idea\n\n- Podcast about Swedish design, ten episodes\n');
});

test('nothing open, router picks an EXISTING project → the blank compile is discarded', async () => {
  const storage = tmp();
  const p = storage.createProject({ name: 'DesignJoy' });
  const mkt = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Idea\n\n- Instagram\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: [] },
    compile: blankCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'For DesignJoy marketing, try TikTok.', sessionId: 's' });
  assert.equal(r.speculative, 'discarded');
  const c = storage.getDoc(p.id, mkt.id).content;
  assert.match(c, /compiled after routing/);
  assert.doesNotMatch(c, /Podcast/);
});

test('nothing open, router adds a NEW document to an existing project → discarded (the compile never saw that project)', async () => {
  const storage = tmp();
  const p = storage.createProject({ name: 'DesignJoy' });
  storage.createDoc(p.id, { title: 'Marketing' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ newDocTitle: 'Pricing' }], sectionHints: [] },
    compile: blankCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'DesignJoy pricing: 9 euros a month.', sessionId: 's' });
  assert.equal(r.speculative, 'discarded');
  const doc = storage.getProject(p.id).docs.find((d) => d.title === 'Pricing');
  assert.match(storage.getDoc(p.id, doc.id).content, /compiled after routing/);
});

test('nothing open, router says question → nothing is written, no project created', async () => {
  const storage = tmp();
  const p = storage.createProject({ name: 'DesignJoy' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'question', targets: [], sectionHints: [] },
    compile: blankCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    answer: { reply: 'An answer.' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'Tell me what we have on DesignJoy', sessionId: 's' });
  assert.equal(r.reply, 'An answer.');
  assert.equal(storage.listProjects().length, 1);
  assert.equal(storage.getProject(p.id).docs.length, 0);
});

test('nothing open, router splits over TWO new documents → discarded, both compiled normally', async () => {
  const storage = tmp();
  const llm = mockLLM({
    router: { project: { action: 'create', name: 'Trip', description: '' }, intent: 'capture', targets: [{ newDocTitle: 'Plan' }, { newDocTitle: 'Packing' }], sectionHints: [] },
    compile: blankCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'Kebnekaise in August; pack a tent.', sessionId: 's' });
  assert.equal(r.speculative, 'discarded');
  const p = storage.listProjects()[0];
  for (const d of storage.getProject(p.id).docs) assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /Podcast/);
});

test('nothing open: no speculation for questions, meetings or when switched off', async () => {
  for (const [text, extra, cfg] of [['What did we decide about pricing?', {}, config], ['We decided pricing.', { mode: 'meeting' }, config], ['New idea: a podcast.', {}, { ...config, speculativeCompile: false }]]) {
    const storage = tmp();
    let compilesBeforeRouter = 0;
    const llm = mockLLM({
      router: (u, calls) => { compilesBeforeRouter = calls.filter((c) => c.kind === 'compile').length; return { project: { action: 'create', name: 'X', description: '' }, intent: 'capture', targets: [{ newDocTitle: 'Notes' }], sectionHints: [] }; },
      compile: blankCompile,
      ackEarly: { addedTo: 'Added to', remark: '' },
      ack: { reply: 'ok' },
      answer: { reply: 'ok' },
    });
    await createAgent({ storage, llm, config: cfg }).handleMessage({ text, sessionId: 's', ...extra }).catch(() => {});
    assert.equal(compilesBeforeRouter, 0, `no speculative compile for: ${text} ${JSON.stringify(extra)}`);
  }
});

// A project is open and the message announces something new: both the open-document compile and the
// blank one start with the router; the router's answer decides which is kept.
function openSetup() {
  const storage = tmp();
  const p = storage.createProject({ name: 'DesignJoy' });
  const mkt = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Idea\n\n- Instagram\n' });
  return { storage, p, mkt };
}
const bothCompile = (u) => (/\(a new, empty document/.test(u)
  ? { edits: [{ op: 'append', heading: 'Idea', content: '- BLANK version' }], docSummary: 'new', notes: '' }
  : /DOCUMENT: Marketing/.test(u)
    ? { edits: [{ op: 'append', heading: 'Idea', content: '- OPEN-DOC version' }], docSummary: 'm', notes: '' }
    : { edits: [{ op: 'append', heading: 'Idea', content: '- AFTER-ROUTING version' }], docSummary: 'x', notes: '' });

test('project open + "new project" cue, router creates a project → the blank compile is used, open doc untouched', async () => {
  const { storage, p, mkt } = openSetup();
  let before = [];
  const llm = mockLLM({
    router: (u, calls) => { before = calls.filter((c) => c.kind === 'compile').map((c) => (/empty document/.test(c.user) ? 'blank' : 'open')); return { project: { action: 'create', name: 'Podcast', description: '' }, intent: 'capture', targets: [{ newDocTitle: 'Overview' }], sectionHints: [] }; },
    compile: bothCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'late ack must not be needed' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: "New idea: I'm starting a podcast about board games.", sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.deepEqual(before.sort(), ['blank', 'open'], 'both guesses run in parallel with the router');
  assert.equal(r.speculative, 'used');
  assert.equal(kinds(llm).filter((k) => k === 'compile').length, 2, 'no third compile after routing');
  assert.ok(!kinds(llm).includes('ack'));
  const np = storage.listProjects().find((x) => x.name === 'Podcast');
  const d = storage.getProject(np.id).docs[0];
  assert.match(storage.getDoc(np.id, d.id).content, /BLANK version/);
  assert.doesNotMatch(storage.getDoc(p.id, mkt.id).content, /version/);
});

test('project open + "new idea" cue, router keeps the open project → the open-document compile is used', async () => {
  const { storage, p, mkt } = openSetup();
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: ['Idea'] },
    compile: bothCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'New idea for the marketing: a TikTok series.', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(r.speculative, 'used');
  assert.equal(storage.listProjects().length, 1);
  const c = storage.getDoc(p.id, mkt.id).content;
  assert.match(c, /OPEN-DOC version/);
  assert.doesNotMatch(c, /BLANK|AFTER-ROUTING/);
});

test('project open + "ny idé" cue (Swedish), router picks ANOTHER existing project → both guesses discarded', async () => {
  const { storage, p, mkt } = openSetup();
  const q = storage.createProject({ name: 'Novellen' });
  const k = storage.createDoc(q.id, { title: 'Karaktärer', content: '# Karaktärer\n\n## Idea\n\n- Jessica\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: q.id }, intent: 'capture', targets: [{ docId: k.id }], sectionHints: [] },
    compile: bothCompile,
    ackEarly: { addedTo: 'Lade till i', remark: '' },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'Ny idé till novellen: Jessica har en bror.', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(r.speculative, 'discarded');
  assert.match(storage.getDoc(q.id, k.id).content, /AFTER-ROUTING version/);
  assert.doesNotMatch(storage.getDoc(p.id, mkt.id).content, /version/);
});

test('project open, no "new" cue → only the open-document guess runs (no extra cost)', async () => {
  const { storage, p, mkt } = openSetup();
  let before = 0;
  const llm = mockLLM({
    router: (u, calls) => { before = calls.filter((c) => c.kind === 'compile').length; return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: [] }; },
    compile: bothCompile,
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'ok' },
  });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'Also try TikTok.', sessionId: 's', projectId: p.id, docId: mkt.id });
  assert.equal(before, 1);
});
