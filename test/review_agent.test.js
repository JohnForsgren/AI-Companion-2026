'use strict';
// Strict review of server/agent.js (moveContent, auditProject, reorganizeDoc, acceptUnsure, meeting mode,
// handleMessage orchestration). Each test proves one defect; they FAIL until the defect is fixed.
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalStorage } = require('../server/storage/local');
const { createAgent } = require('../server/agent');
const prompts = require('../server/prompts');

function tmpStorage() {
  return new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-review-')));
}

const KINDS = new Map([
  [prompts.ROUTER, 'router'], [prompts.COMPILE, 'compile'], [prompts.ACK, 'ack'], [prompts.REPAIR, 'repair'],
  [prompts.ANSWER, 'answer'], [prompts.AUDIT, 'audit'], [prompts.MEETING, 'meeting'], [prompts.REORGANIZE, 'reorganize'],
]);

/** Mock LLM keyed by prompt kind; records every call. */
function mockLLM(handlers) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      const kind = KINDS.get(system) || 'other';
      calls.push({ kind, user });
      const h = handlers[kind];
      if (typeof h === 'function') return h(user, calls);
      if (h instanceof Error) throw h;
      return h || {};
    },
  };
}

const config = { maxDocCharsInContext: 40000, openai: {} };

test('capture routed to a hallucinated project id (no open project) still lands in a document', async () => {
  const storage = tmpStorage();
  storage.createProject({ name: 'DesignJoy' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: 'designjoy-app' }, intent: 'capture', targets: [{ newDocTitle: 'Ideas' }] },
    compile: { edits: [{ op: 'append', heading: 'Pricing', content: '- 49 euros per month' }], docSummary: '', notes: '' },
    answer: { reply: 'Nice idea.' },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'pricing should be 49 euros per month', sessionId: 's-ghost' });
  const all = storage.listProjects().flatMap((p) => p.docs.map((d) => storage.getDoc(p.id, d.id).content)).join('\n');
  assert.match(all, /49 euros/, 'the message only reached the raw transcript, no document (VISION §2: never only the transcript)');
});

test('meeting mode: router names a non-existent project -> meeting notes are still written', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({
    router: { project: { action: 'use', id: 'atlas' }, intent: 'chat', targets: [] },
    meeting: { title: 'Kickoff', discussion: 'Anna wants the launch on 3 March.', decisions: ['Launch on 3 March'], actionItems: [], openQuestions: [] },
    answer: { reply: 'Sounds good.' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'Anna: I want the launch on 3 March. Bob: agreed.', sessionId: 's-meet-ghost', mode: 'meeting' });
  assert.equal(r.intent, 'meeting', `meeting recording was answered as "${r.intent}" and never written to Meeting notes`);
});

test('reorganize must not drop section headings that carry content (e.g. character names)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const before = '# Characters\n\n## Jessica\n\n- Brave\n- Grew up in York\n\n## Tom\n\n- Shy\n- Plays the violin\n';
  const d = storage.createDoc(p.id, { title: 'Characters', content: before });
  // The "tidied" version keeps every body word but loses WHO each trait belongs to.
  const after = '# Characters\n\n## Traits\n\n- Brave\n- Grew up in York\n- Shy\n- Plays the violin\n';
  const llm = mockLLM({ reorganize: { markdown: after, changes: 'Merged.' } });
  const r = await createAgent({ storage, llm, config }).reorganizeDoc(p.id, d.id);
  assert.equal(r.ok, false, 'saved a reorganization that deleted the names Jessica and Tom');
  assert.equal(storage.getDoc(p.id, d.id).content, before);
});

test('reorganize must not drop or change short numbers (ages, counts, prices under 100)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const before = '# Characters\n\n## Jessica\n\n- Jessica is 17 years old\n- She has 3 brothers\n';
  const d = storage.createDoc(p.id, { title: 'Characters', content: before });
  const after = '# Characters\n\n## Jessica\n\n- Jessica is years old\n- She has 4 brothers\n';
  const llm = mockLLM({ reorganize: { markdown: after, changes: 'Tidied.' } });
  const r = await createAgent({ storage, llm, config }).reorganizeDoc(p.id, d.id);
  assert.equal(r.ok, false, 'saved a reorganization that dropped "17" and changed "3" to "4"');
});

test('move into an existing doc of another project by docId (as listed for the Inbox) uses that doc', async () => {
  const storage = tmpStorage();
  const dj = storage.createProject({ name: 'DesignJoy' });
  const ov = storage.createDoc(dj.id, { title: 'Overview', content: '# Overview\n\n## Tea idea\n\n- Monthly box\n' });
  const inbox = storage.createProject({ name: 'Inbox' });
  const notes = storage.createDoc(inbox.id, { title: 'Notes', content: '# Notes\n\n## Old\n\n- x\n' });
  // The router sees "INBOX PROJECT (id=inbox) documents: - docId=notes | title=Notes" and names the docId.
  const llm = mockLLM({ router: { project: { action: 'use', id: dj.id }, intent: 'move', targets: [{ docId: ov.id }], sectionHints: ['Tea idea'], moveTo: { projectId: inbox.id, docId: notes.id } } });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'move the tea idea back to the inbox notes', sessionId: 's-xm', projectId: dj.id });
  const titles = storage.listDocs(inbox.id).map((x) => x.title);
  assert.deepEqual(titles, ['Notes'], `content was moved into a new document titled ${JSON.stringify(titles.slice(1))}`);
  assert.match(storage.getDoc(inbox.id, notes.id).content, /Monthly box/);
});

test('accepting an unsure suggestion that contains "$1" / "$&" keeps the suggestion text verbatim', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Biz' });
  const line = '- Competitor raised money last year [unsure: how much?]';
  const d = storage.createDoc(p.id, { title: 'Market', content: `# Market\n\n## Competitors\n\n${line}\n` });
  const agent = createAgent({ storage, llm: mockLLM({}), config });
  await agent.acceptUnsure(p.id, d.id, { line, suggestion: 'US$1.5 billion (Series C, R$& D)' });
  const md = storage.getDoc(p.id, d.id).content;
  assert.ok(md.includes('{AI: checked: US$1.5 billion (Series C, R$& D)}'), `suggestion was mangled by String.replace patterns:\n${md}`);
});

test('accepting an unsure suggestion on a marker with nested brackets puts the {AI:} note after the whole marker', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Trip' });
  const line = '- We stayed near the station [unsure: [Gare du Nord] or Gare de l\'Est?]';
  const d = storage.createDoc(p.id, { title: 'Memories', content: `# Memories\n\n## Paris\n\n${line}\n` });
  const agent = createAgent({ storage, llm: mockLLM({}), config });
  await agent.acceptUnsure(p.id, d.id, { line, suggestion: 'Gare du Nord' });
  const md = storage.getDoc(p.id, d.id).content;
  assert.ok(md.includes('[unsure: [Gare du Nord] or Gare de l\'Est?] {AI: checked: Gare du Nord}'), `the AI note was inserted inside the user's marker:\n${md}`);
});

test('completeness check: one very long recent transcript does not make the check skip every transcript', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n' });
  storage.appendTranscript(p.id, { source: 'voice', text: 'Jessica is left-handed' });
  storage.appendTranscript(p.id, { source: 'voice', text: `hour-long monologue ${'word '.repeat(14000)}` }); // ~70k chars, newest
  let user = '';
  const llm = mockLLM({ audit: (u) => { user = u; return { missing: [] }; } });
  const r = await createAgent({ storage, llm, config }).auditProject(p.id);
  assert.ok(r.checkedTranscripts > 0, `checked ${r.checkedTranscripts} of ${r.totalTranscripts} transcripts`);
  assert.match(user, /left-handed/);
});

test('meeting decisions/questions returned as objects are not reduced to "[object Object]" (and not merged into one)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  const llm = mockLLM({
    meeting: {
      title: 'Planning',
      discussion: 'We talked about launch and pricing.',
      decisions: [{ decision: 'Launch on 3 March' }, { decision: 'Price at 49 euros' }],
      actionItems: [],
      openQuestions: [{ question: 'Who designs the logo?' }],
    },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'Launch on 3 March. Price at 49 euros. Who designs the logo?', sessionId: 's-meet-obj', projectId: p.id, mode: 'meeting' });
  const md = storage.getDoc(p.id, r.focusDocId).content;
  assert.doesNotMatch(md, /\[object Object\]/);
  assert.match(md, /Price at 49 euros/);
});
