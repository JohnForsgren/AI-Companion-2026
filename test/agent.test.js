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

function tmpStorage() {
  return new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-')));
}

/** Mock LLM: responds per system prompt with queued answers; records calls. */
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

const config = { maxDocCharsInContext: 40000, openai: {} };

test('capture creates project + doc, compiles content, keeps raw transcript', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({
    router: { project: { action: 'create', name: 'Fantasy Story', description: 'A story' }, intent: 'capture', targets: [{ newDocTitle: 'Characters' }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Grew up in Great Britain' }], docSummary: 'Characters of the story', notes: '' },
    ack: { reply: 'Added to Characters › Jessica.' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'uh so Jessica, she grew up in Great Britain', sessionId: 's-1', source: 'voice' });

  assert.equal(r.intent, 'capture');
  assert.equal(r.projectName, 'Fantasy Story');
  assert.equal(r.reply, 'Added to Characters › Jessica.');
  assert.equal(r.edits.length, 1);
  const { meta, content } = storage.getDoc(r.projectId, r.focusDocId);
  assert.equal(meta.title, 'Characters');
  assert.equal(meta.summary, 'Characters of the story');
  assert.match(content, /## Jessica\n\n- Grew up in Great Britain/);
  // raw transcript kept both globally and in the project, verbatim
  assert.equal(storage.listTranscripts(null)[0].text, 'uh so Jessica, she grew up in Great Britain');
  assert.equal(storage.listTranscripts(r.projectId)[0].text, 'uh so Jessica, she grew up in Great Britain');
});

test('routing to an existing project uses scoped context (only target doc sent to compile)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const mkt = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Channels\n\n- Instagram\n' });
  storage.createDoc(p.id, { title: 'Tech', content: '# Tech\n\nSECRET-TECH-CONTENT\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: mkt.id }], sectionHints: ['Channels'] },
    compile: { edits: [{ op: 'append', heading: 'Channels', content: '- TikTok' }], docSummary: 'Marketing channels', notes: '' },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'For DesignJoy marketing, also TikTok', sessionId: 's-2' });
  const compileCall = llm.calls.find((c) => c.kind === 'compile');
  assert.match(compileCall.user, /Instagram/);
  assert.doesNotMatch(compileCall.user, /SECRET-TECH-CONTENT/);
  assert.match(storage.getDoc(p.id, mkt.id).content, /- Instagram\n\n- TikTok/);
  assert.equal(r.projectId, p.id);
  // previous version is kept in history
  assert.equal(storage.listHistory(p.id, mkt.id).length, 1);
});

test('question intent answers from docs and returns a display, without editing', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- brave\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'show', targets: [{ docId: d.id }] },
    answer: (user) => {
      assert.match(user, /brave/);
      return { reply: 'Jessica is brave.', display: { title: 'Jessica', markdown: '- brave' } };
    },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'show me Jessica traits', sessionId: 's-3', projectId: p.id });
  assert.equal(r.reply, 'Jessica is brave.');
  assert.deepEqual(r.display, { title: 'Jessica', markdown: '- brave' });
  assert.equal(r.edits.length, 0);
  assert.equal(storage.listHistory(p.id, d.id).length, 0);
});

test('router failure still keeps the raw transcript', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({ router: new Error('OpenAI 500') });
  const agent = createAgent({ storage, llm, config });
  await assert.rejects(agent.handleMessage({ text: 'important idea', sessionId: 's-4' }), /OpenAI 500/);
  assert.equal(storage.listTranscripts(null)[0].text, 'important idea');
});

test('capture with no usable targets falls back to a Notes doc (never drops content)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Work' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: 'does-not-exist' }] },
    compile: { edits: [{ op: 'append', heading: 'Ideas', content: 'Weekly sync on Mondays' }], docSummary: 'Notes', notes: '' },
    ack: new Error('ack failed'),
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'weekly sync on mondays', sessionId: 's-5', projectId: p.id });
  const docs = storage.listDocs(p.id);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].title, 'Notes');
  assert.match(storage.getDoc(p.id, docs[0].id).content, /Weekly sync on Mondays/);
  assert.match(r.reply, /Saved to Notes/); // deterministic fallback when the ack call fails
});

test('conversation turns are recorded and fed back as context', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] },
    answer: { reply: 'Hi!', display: null },
  });
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'hello there', sessionId: 's-6', projectId: p.id });
  await agent.handleMessage({ text: 'second', sessionId: 's-6', projectId: p.id });
  const routerCalls = llm.calls.filter((c) => c.kind === 'router');
  assert.match(routerCalls[1].user, /USER: hello there\nASSISTANT: Hi!/);
  assert.equal(storage.getConversation('s-6').turns.length, 4);
});

test('router sees section headings of every document (finds content in big projects)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- brave\n\n## Tom\n\n- older\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] }, answer: { reply: 'ok', display: null } });
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'hi', sessionId: 's-idx', projectId: p.id });
  assert.match(llm.calls[0].user, /title=Characters .*sections: Jessica; Tom/);
});

test('section index is updated when a document changes', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n' });
  storage.saveDoc(p.id, d.id, '# Characters\n\n## Jessica\n\n## Margaret Hale\n');
  assert.deepEqual(storage.getProject(p.id).docs[0].sections, ['Jessica', 'Margaret Hale']);
});

test('navigate intent opens a document without any extra LLM call or edit', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Channels\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'navigate', targets: [{ docId: d.id }], sectionHints: ['Channels'] } });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'open the marketing doc for DesignJoy', sessionId: 's-nav' });
  assert.equal(r.intent, 'navigate');
  assert.equal(r.projectId, p.id);
  assert.equal(r.focusDocId, d.id);
  assert.equal(r.focusHeading, 'Channels');
  assert.equal(r.reply, 'Opened Marketing in DesignJoy.');
  assert.equal(llm.calls.length, 1);
  assert.equal(storage.listHistory(p.id, d.id).length, 0);
});

test('concurrent messages to the same document never lose each other\'s edits', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n' });
  const llm = {
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      if (system === prompts.COMPILE) {
        const fact = /NEW MESSAGE FROM THE USER \(compile this\):\n(.*)$/s.exec(user)[1].trim();
        await new Promise((r) => setTimeout(r, fact.includes('York') ? 60 : 5)); // first call is slower
        return { edits: [{ op: 'append', heading: 'Jessica', content: `- ${fact}` }], docSummary: 'People', notes: '' };
      }
      return { reply: 'ok' };
    },
  };
  const agent = createAgent({ storage, llm, config });
  await Promise.all([
    agent.handleMessage({ text: 'She grew up in York', sessionId: 's-c1', projectId: p.id }),
    agent.handleMessage({ text: 'She is left-handed', sessionId: 's-c2', projectId: p.id }),
  ]);
  const content = storage.getDoc(p.id, d.id).content;
  assert.match(content, /York/);
  assert.match(content, /left-handed/);
});

test('concurrent messages creating the same new project/doc do not create duplicates', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({
    router: { project: { action: 'create', name: 'New Thing' }, intent: 'capture', targets: [{ newDocTitle: 'Overview' }] },
    compile: { edits: [{ op: 'append', heading: 'Notes', content: 'x' }], docSummary: '', notes: '' },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  await Promise.all([1, 2, 3].map((i) => agent.handleMessage({ text: `idea ${i}`, sessionId: `s-d${i}` })));
  const ps = storage.listProjects();
  assert.equal(ps.length, 1);
  assert.equal(ps[0].docs.length, 1);
});

test('safety net: content misrouted as chat is still compiled when the answer step flags it', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] },
    answer: { reply: 'Nice idea! What is her job?', display: null, captureSuggested: true },
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Afraid of deep water' }], docSummary: 'Notes', notes: '' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'hey, by the way Jessica is afraid of deep water', sessionId: 's-net', projectId: p.id });
  assert.equal(r.reply, 'Nice idea! What is her job?');
  assert.equal(r.capturedAlso, true);
  const docs = storage.listDocs(p.id);
  assert.match(storage.getDoc(p.id, docs[0].id).content, /Afraid of deep water/);
});

test('plain chat without new content writes nothing', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] }, answer: { reply: 'Hi!', display: null, captureSuggested: false } });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'hello, can you hear me?', sessionId: 's-hi', projectId: p.id });
  assert.equal(r.capturedAlso, undefined);
  assert.equal(storage.listDocs(p.id).length, 0);
  assert.ok(!llm.calls.some((c) => c.kind === 'compile'));
});

test('per-project instructions reach compile and answer prompts, not other projects', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  storage.updateProject(p.id, { instructions: 'Act as a strict story editor. Write in British English.' });
  const other = storage.createProject({ name: 'Work' });
  const llm = mockLLM({
    router: (user) => (/hello/.test(user) ? { project: { action: 'use', id: other.id }, intent: 'chat', targets: [] } : { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ newDocTitle: 'Plot' }] }),
    compile: { edits: [{ op: 'append', heading: 'Ch1', content: 'Whitby.' }], docSummary: '', notes: '' },
    ack: { reply: 'ok' },
    answer: { reply: 'hi', display: null },
  });
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'chapter one starts in Whitby', sessionId: 's-ins', projectId: p.id });
  await agent.handleMessage({ text: 'hello', sessionId: 's-ins2', projectId: other.id });
  assert.match(llm.calls.find((c) => c.kind === 'compile').user, /strict story editor/);
  assert.doesNotMatch(llm.calls.find((c) => c.kind === 'answer').user, /story editor/);
});

test('completeness check: sends transcripts + docs, returns only usable items, and they can be applied', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- From York\n' });
  storage.appendTranscript(p.id, { source: 'voice', text: 'Jessica is from York and she is left-handed' });
  storage.appendTranscript(p.id, { source: 'voice-raw', text: 'raw duplicate that must be ignored' });
  const llm = mockLLM({
    answer: (user) => {
      assert.match(user, /left-handed/);
      assert.match(user, /From York/);
      assert.doesNotMatch(user, /raw duplicate/);
      return {
        missing: [
          { fact: 'Jessica is left-handed', quote: 'she is left-handed', docId: d.id, heading: 'Jessica', content: '- Left-handed' },
          { fact: 'bad item without content', quote: 'x', docId: d.id, heading: 'Jessica', content: '' },
          { fact: 'hallucinated doc id', quote: 'y', docId: 'nope', newDocTitle: 'Plot', heading: 'Ideas', content: 'Something' },
        ],
      };
    },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.auditProject(p.id);
  assert.equal(r.missing.length, 2);
  assert.equal(r.missing[1].docId, null);
  assert.equal(r.missing[1].newDocTitle, 'Plot');
  await agent.applyUserEdit(p.id, r.missing[0]);
  assert.match(storage.getDoc(p.id, d.id).content, /- From York\n\n- Left-handed/);
  const created = await agent.applyUserEdit(p.id, r.missing[1]);
  assert.equal(storage.getDoc(p.id, created.docId).meta.title, 'Plot');
  await assert.rejects(agent.applyUserEdit(p.id, { docId: d.id, heading: '', content: 'x' }), /required/);
});

test('completeness check with no transcripts makes no LLM call', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Empty' });
  const llm = mockLLM({});
  const r = await createAgent({ storage, llm, config }).auditProject(p.id);
  assert.deepEqual(r.missing, []);
  assert.equal(llm.calls.length, 0);
});

test('meeting mode: one dated section with discussion, decisions, action items, open questions', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  const llm = mockLLM({
    answer: (user) => {
      assert.match(user, /RECORDED DISCUSSION/);
      return { title: 'Backend migration', discussion: 'Anna: the migration is two weeks late because the vendor changed pricing.', decisions: ['One-week spike on self-hosted Postgres'], actionItems: [{ what: 'Run the spike', who: 'Anna', due: 'Friday the 18th' }, { what: '' }], openQuestions: ['Offsite date: April 14?'] };
    },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'so anna said ...', sessionId: 's-meet', projectId: p.id, mode: 'meeting' });
  assert.equal(r.intent, 'meeting');
  assert.equal(llm.calls.length, 2, 'router (decides the project; "none" keeps the open one) + meeting');
  assert.equal(r.reply, 'Meeting notes saved: 1 decision(s), 1 action item(s), 1 open question(s).');
  const doc = storage.getDoc(p.id, r.focusDocId);
  assert.equal(doc.meta.title, 'Meeting notes');
  assert.match(doc.content, /## \d{4}-\d{2}-\d{2} \d{2}:\d{2} · Backend migration\n\nAnna: the migration is two weeks late/);
  assert.match(doc.content, /\*\*Decisions\*\*\n\n- One-week spike on self-hosted Postgres/);
  assert.match(doc.content, /- \[ \] Run the spike \(Anna\) \(due: Friday the 18th\)/);
  assert.match(doc.content, /\*\*Open questions\*\*\n\n- Offsite date: April 14\?/);
  assert.equal(storage.listTranscripts(p.id)[0].text, 'so anna said ...');
});

test('meeting mode without a project uses a "Meetings" project', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({
    router: { project: { action: 'none' }, intent: 'chat', targets: [] },
    answer: { title: 'Sync', discussion: 'We talked.', decisions: [], actionItems: [], openQuestions: [] },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'meeting talk', sessionId: 's-meet2', mode: 'meeting' });
  assert.equal(r.projectName, 'Meetings');
  assert.match(storage.getDoc(r.projectId, r.focusDocId).content, /We talked\./);
});

const { splitIntoParts } = require('../server/agent');

test('splitIntoParts keeps short texts whole and splits long ones at sentence ends without losing words', () => {
  assert.deepEqual(splitIntoParts('Short message. Two sentences.'), ['Short message. Two sentences.']);
  const sentence = (i) => `This is sentence number ${i} with a few extra words to make it longer.`;
  const long = Array.from({ length: 300 }, (_, i) => sentence(i)).join(' ');
  const parts = splitIntoParts(long, 500);
  assert.ok(parts.length >= 6);
  for (const p of parts) {
    assert.ok(p.split(/\s+/).length <= 520, 'part close to the limit');
    assert.match(p, /longer\.$/, 'ends at a sentence boundary');
  }
  assert.equal(parts.join(' ').split(/\s+/).length, long.split(/\s+/).length, 'no words lost');
  const noPunct = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
  const np = splitIntoParts(noPunct, 900);
  assert.equal(np.join(' '), noPunct);
});

test('a long monologue is compiled part by part, each part seeing the updated document', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Book' });
  const seenDocs = [];
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ newDocTitle: 'Draft' }] },
    compile: (user) => {
      seenDocs.push(user);
      const n = seenDocs.length;
      return { edits: [{ op: 'append', heading: 'Notes', content: `- point from part ${n}` }], docSummary: 'Draft', notes: '' };
    },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  const text = Array.from({ length: 400 }, (_, i) => `Idea number ${i} is about the harbour and the maps.`).join(' ');
  const r = await agent.handleMessage({ text, sessionId: 's-long', projectId: p.id });
  assert.ok(r.parts >= 3);
  assert.equal(seenDocs.length, r.parts);
  assert.match(seenDocs[1], /point from part 1/, 'part 2 sees what part 1 wrote');
  assert.match(seenDocs[1], /\[Part 2 of \d+ of one long message/);
  const content = storage.getDoc(p.id, r.focusDocId).content;
  for (let i = 1; i <= r.parts; i++) assert.match(content, new RegExp(`point from part ${i}`));
  assert.equal(storage.listTranscripts(p.id)[0].text, text, 'the raw transcript stays whole');
});

test('undo info: each changed doc maps to the version saved before this message; restoring it undoes the message', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- From York\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] },
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- WRONG PLACE' }], docSummary: 'x', notes: '' },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'something', sessionId: 's-undo', projectId: p.id });
  assert.ok(r.undo && r.undo[d.id], 'undo version returned');
  assert.match(storage.getDoc(p.id, d.id).content, /WRONG PLACE/);
  storage.restoreVersion(p.id, d.id, r.undo[d.id]);
  assert.equal(storage.getDoc(p.id, d.id).content, '# Characters\n\n## Jessica\n\n- From York\n');
});

test('answers see what the user said recently in the project (verbatim), not other projects', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const other = storage.createProject({ name: 'Work' });
  storage.appendTranscript(p.id, { source: 'voice', text: 'maybe the ending happens in Whitby at dawn' });
  storage.appendTranscript(other.id, { source: 'voice', text: 'quarterly budget secret' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'question', targets: [] }, answer: { reply: 'You were on the ending.', display: null } });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'where were we?', sessionId: 's-recap', projectId: p.id });
  const ans = llm.calls.find((c) => c.kind === 'answer').user;
  assert.match(ans, /WHAT THE USER SAID RECENTLY[\s\S]*ending happens in Whitby/);
  assert.doesNotMatch(ans, /quarterly budget/);
  assert.doesNotMatch(ans.split('WHAT THE USER SAID RECENTLY')[1].split('RECENT CONVERSATION')[0], /where were we\?/);
});

test('captured content with no matching project lands in an Inbox project (never only the transcript)', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({
    router: { project: { action: 'none' }, intent: 'capture', targets: [{ newDocTitle: 'Ideas' }] },
    compile: { edits: [{ op: 'append', heading: 'Random', content: '- Buy a better microphone' }], docSummary: '', notes: '' },
    ack: { reply: 'Noted in your Inbox.' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'I should buy a better microphone', sessionId: 's-inbox' });
  assert.equal(r.projectName, 'Inbox');
  assert.match(storage.getDoc(r.projectId, r.focusDocId).content, /better microphone/);
  const r2 = await agent.handleMessage({ text: 'and new headphones', sessionId: 's-inbox' });
  assert.equal(r2.projectId, r.projectId, 'the same Inbox is reused');
});

const { coverage } = require('../server/agent');
const MESSY = '# Characters\n\n## Notes\n\n- Jessica is brave\n- Tom is older, about thirty\n\n## More\n\n- Jessica grew up in York\n- Jessica is left-handed, comes back in chapter three\n';

test('reorganize saves a faithful restructure (undoable) and refuses one that drops content', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: MESSY });
  const good = '# Characters\n\n## Jessica\n\n- Brave\n- Grew up in York\n- Left-handed, comes back in chapter three\n\n## Tom\n\n- Older, about thirty\n';
  let reply = { markdown: good, changes: 'Grouped by character.' };
  const llm = mockLLM({ answer: () => reply });
  const agent = createAgent({ storage, llm, config });
  const ok = await agent.reorganizeDoc(p.id, d.id);
  assert.equal(ok.ok, true, JSON.stringify(ok.coverage));
  assert.equal(storage.getDoc(p.id, d.id).content, good);
  assert.equal(storage.getVersion(p.id, d.id, ok.undoVersion), MESSY);

  reply = { markdown: '# Characters\n\n## Jessica\n\n- Brave, from York\n', changes: 'Shortened.' };
  const bad = await agent.reorganizeDoc(p.id, d.id);
  assert.equal(bad.ok, false);
  assert.match(bad.message, /Not saved/);
  assert.equal(storage.getDoc(p.id, d.id).content, good, 'unchanged after a refused reorganization');
});

test('coverage measures surviving content words', () => {
  assert.equal(coverage(MESSY, MESSY).distinct, 1);
  assert.ok(coverage(MESSY, '# Characters\n\nJessica').distinct < 0.5);
});

test('voice: "tidy up the character sheet" runs reorganize via the router', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: MESSY });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'reorganize', targets: [{ docId: d.id }] },
    answer: { markdown: MESSY.replace('## More', '## Background'), changes: 'Renamed a section.' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'tidy up the character sheet', sessionId: 's-tidy', projectId: p.id });
  assert.equal(r.intent, 'reorganize');
  assert.match(r.reply, /Tidied up Characters: Renamed a section\./);
  assert.ok(r.undo[d.id]);
  assert.match(storage.getDoc(p.id, d.id).content, /## Background/);
});

test('voice move: sections go verbatim to a (new) document; both docs undoable', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const ov = storage.createDoc(p.id, { title: 'Overview', content: '# Overview\n\n## Vision\n\nTalk anywhere.\n\n## Marketing\n\n- Instagram first\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'move', targets: [{ docId: ov.id }], sectionHints: ['Marketing'], moveTo: { newDocTitle: 'Marketing' } } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move the marketing part to its own doc', sessionId: 's-move', projectId: p.id });
  assert.match(r.reply, /Moved "Marketing" from Overview to Marketing/);
  assert.equal(llm.calls.length, 1, 'no LLM rewriting, only routing');
  const mk = storage.listDocs(p.id).find((d) => d.title === 'Marketing');
  assert.match(storage.getDoc(p.id, mk.id).content, /## Marketing\n\n- Instagram first/);
  assert.doesNotMatch(storage.getDoc(p.id, ov.id).content, /Instagram/);
  storage.restoreVersion(p.id, ov.id, r.undo[ov.id]);
  assert.match(storage.getDoc(p.id, ov.id).content, /Instagram first/);
});

test('voice move with unclear instructions changes nothing and asks', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'X' });
  const d = storage.createDoc(p.id, { title: 'A', content: '# A\n\n## S\n\nx\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'move', targets: [{ docId: d.id }], sectionHints: [], moveTo: null } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move it', sessionId: 's-move2', projectId: p.id });
  assert.match(r.reply, /couldn't tell exactly/);
  assert.equal(storage.listHistory(p.id, d.id).length, 0);
});

test('router prompt stays bounded with many projects: recent ones in full, older by name only', async () => {
  const storage = tmpStorage();
  for (let i = 0; i < 40; i++) {
    const p = storage.createProject({ name: `Project ${i}`, description: 'd'.repeat(500) });
    storage.createDoc(p.id, { title: `Doc of ${i}` });
  }
  const llm = mockLLM({ router: { project: { action: 'none' }, intent: 'chat', targets: [] }, answer: { reply: 'hi' } });
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'hello', sessionId: 's-many' });
  const user = llm.calls.find((c) => c.kind === 'router').user;
  const listing = user.split('ALL PROJECTS:\n')[1].split('\n\nCURRENT PROJECT')[0];
  assert.match(listing, /Older projects \(not used recently\):/);
  assert.equal((listing.match(/^- id=/gm) || []).length, 40, 'every project is still listed');
  assert.equal((listing.match(/docs: /g) || []).length, 25, 'only the 25 most recent in full');
  assert.ok(!/d{201}/.test(listing), 'descriptions are capped');
  assert.ok(listing.length < 12000, `listing is ${listing.length} chars`);
});

test('meeting mode: a long recording is compiled part by part and merged without dropping anything', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  const long = Array.from({ length: 300 }, (_, i) => `we discussed point number ${i} in some detail.`).join(' '); // ~2100 words
  let call = 0;
  const llm = mockLLM({
    answer: (user) => {
      call += 1;
      assert.match(user, new RegExp(`\\[Part ${call} of 2 of one long recording`));
      if (call === 2) assert.match(user, /MEETING IN PROGRESS: this recording continues the meeting "Budget"[\s\S]*Decisions so far:\n1\. Freeze hiring/);
      return call === 1
        ? { title: 'Budget', discussion: '### Budget\n\nPart one talk.', decisions: ['Freeze hiring'], actionItems: [{ what: 'Send numbers', who: 'Ben', due: '' }], openQuestions: ['Q1 target?'] }
        : { title: 'Roadmap', discussion: '### Roadmap\n\nPart two talk.', decisions: ['freeze hiring', 'Ship in May'], actionItems: [{ what: 'Send numbers', who: 'Ben' }, { what: 'Draft roadmap', who: 'Ann' }], openQuestions: [] };
    },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: long, sessionId: 's-long-meet', projectId: p.id, mode: 'meeting' });
  assert.equal(r.parts, 2);
  const doc = storage.getDoc(p.id, r.focusDocId).content;
  assert.match(doc, /· Budget\n\n### Budget\n\nPart one talk\.\n\n### Roadmap\n\nPart two talk\./);
  assert.match(doc, /- Freeze hiring\n- Ship in May\n/, 'decisions merged, exact duplicate once');
  assert.equal((doc.match(/Send numbers/g) || []).length, 1);
  assert.match(doc, /Draft roadmap \(Ann\)/);
  assert.equal(r.reply, 'Meeting notes saved: 2 decision(s), 2 action item(s), 1 open question(s).');
});

test('meeting mode: names dropped from the meeting notes are flagged (older meetings do not mask them)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  storage.createDoc(p.id, { title: 'Meeting notes', content: '# Meeting notes\n\n## 2026-12-01 10:00 · Old\n\nKarin presented the Lisbon plan.\n' });
  const llm = mockLLM({
    answer: { title: 'Sync', discussion: 'Anna said the vendor is late.', decisions: [], actionItems: [], openQuestions: [] },
    repair: { edits: [], leftOut: [] },
  });
  const text = 'So Anna said the vendor is late. And Karin wants to move the Lisbon offsite to 2027.';
  const r = await createAgent({ storage, llm, config }).handleMessage({ text, sessionId: 's-meet-guard', projectId: p.id, mode: 'meeting' });
  assert.deepEqual(r.possiblyMissing.map((m) => m.detail), ['Karin', 'Lisbon', '2027']);
  const repairCall = llm.calls.find((c) => c.kind === 'repair');
  assert.match(repairCall.user, /Add everything to the section "\d{4}-\d{2}-\d{2} \d{2}:\d{2} · Sync"/);
});

test('meeting mode: two meetings with the same title in the same minute get separate sections', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  const llm = mockLLM({ answer: { title: 'Standup', discussion: 'talk', decisions: [], actionItems: [], openQuestions: [] } });
  const agent = createAgent({ storage, llm, config });
  // Two phones (sessions): the same session would continue one meeting instead (see meeting_continue tests).
  const a = await agent.handleMessage({ text: 'first standup', sessionId: 's-su-1', projectId: p.id, mode: 'meeting' });
  await agent.handleMessage({ text: 'second standup', sessionId: 's-su-2', projectId: p.id, mode: 'meeting' });
  const doc = storage.getDoc(p.id, a.focusDocId).content;
  assert.equal((doc.match(/^## .*Standup/gm) || []).length, 2, doc);
});

test('the router sees the current project\'s standing instructions (they describe which documents to keep)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Saga' });
  storage.updateProject(p.id, { instructions: 'Keep separate documents for Characters and Plot.' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'chat', targets: [] }, answer: { reply: 'ok' } });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'hi', sessionId: 's-instr', projectId: p.id });
  assert.match(llm.calls[0].user, /standing instructions for this project[^\n]*\nKeep separate documents for Characters and Plot\./);
});

test('a change made elsewhere during the compile call (MCP plugin, Drive edit) is kept, not overwritten', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] },
    compile: () => {
      // Another process writes while the model is "thinking".
      storage.saveDoc(p.id, d.id, '# Characters\n\n## Jessica\n\n- Brave\n\n## Tom\n\n- Added from Claude Desktop\n');
      return { edits: [{ op: 'append', heading: 'Jessica', content: '- Left-handed' }], docSummary: 'People' };
    },
    ack: { reply: 'ok' },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'jessica is left-handed', sessionId: 's-ext', projectId: p.id });
  const doc = storage.getDoc(p.id, d.id).content;
  assert.match(doc, /- Brave\n\n?- Left-handed/);
  assert.match(doc, /## Tom\n\n- Added from Claude Desktop/);
  assert.match(r.notes, /changed elsewhere/);
});

test('reorganize refuses to save when the document changed elsewhere during the model call', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: MESSY });
  const good = '# Characters\n\n## Jessica\n\n- Brave\n- Grew up in York\n- Left-handed, comes back in chapter three\n\n## Tom\n\n- Older, about thirty\n';
  const changed = `${MESSY}\n## Maud\n\n- Added in Drive meanwhile\n`;
  const llm = mockLLM({ answer: () => { storage.saveDoc(p.id, d.id, changed); return { markdown: good, changes: 'x' }; } });
  const r = await createAgent({ storage, llm, config }).reorganizeDoc(p.id, d.id);
  assert.equal(r.ok, false);
  assert.match(r.message, /changed elsewhere/);
  assert.equal(storage.getDoc(p.id, d.id).content, changed);
});

test('the router uses OPENAI_ROUTER_MODEL when set (other steps keep the chat model)', async () => {
  const storage = tmpStorage();
  const models = [];
  const llm = { configured: () => true, async chatJSON({ system, model }) {
    models.push([system === prompts.ROUTER ? 'router' : 'other', model]);
    return system === prompts.ROUTER ? { project: { action: 'none' }, intent: 'chat', targets: [] } : { reply: 'hi' };
  } };
  await createAgent({ storage, llm, config: { ...config, openai: { routerModel: 'cheap-router' } } }).handleMessage({ text: 'hello', sessionId: 's-rm' });
  assert.deepEqual(models[0], ['router', 'cheap-router']);
  assert.notEqual(models[1][1], 'cheap-router');
});

test('voice move into another project (Inbox → DesignJoy): verbatim, both sides undoable', async () => {
  const storage = tmpStorage();
  const inbox = storage.createProject({ name: 'Inbox' });
  const notes = storage.createDoc(inbox.id, { title: 'Notes', content: '# Notes\n\n## Tea subscription idea\n\n- Monthly box, 12 euros\n\n## Random\n\n- buy milk\n' });
  const dj = storage.createProject({ name: 'DesignJoy' });
  const ideas = storage.createDoc(dj.id, { title: 'Ideas', content: '# Ideas\n\n## Templates\n\n- 200 templates\n' });
  // Router names the source project and section, but no source doc id (fallback finds it by heading).
  const llm = mockLLM({ router: (user) => {
    assert.match(user, /INBOX PROJECT \(id=inbox\) documents:\n- docId=notes \| title=Notes .*sections: Tea subscription idea; Random/);
    return { project: { action: 'use', id: inbox.id }, intent: 'move', targets: [], sectionHints: ['Tea subscription idea'], moveTo: { projectId: dj.id, docTitle: 'ideas' } };
  } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move the tea idea from the inbox to DesignJoy', sessionId: 's-xmove', projectId: dj.id });
  assert.match(r.reply, /Moved "Tea subscription idea" from Notes to DesignJoy › Ideas\./);
  assert.match(storage.getDoc(dj.id, ideas.id).content, /## Tea subscription idea\n\n- Monthly box, 12 euros/);
  assert.doesNotMatch(storage.getDoc(inbox.id, notes.id).content, /Tea subscription/);
  assert.match(storage.getDoc(inbox.id, notes.id).content, /buy milk/);
  // Undo info for both projects.
  assert.ok(r.undo[notes.id]);
  assert.deepEqual(r.undoOther.map((u) => [u.projectId, u.docId]), [[dj.id, ideas.id]]);
  storage.restoreVersion(dj.id, ideas.id, r.undoOther[0].version);
  assert.doesNotMatch(storage.getDoc(dj.id, ideas.id).content, /Tea/);
  assert.equal(r.edits[0].projectId, dj.id);
});

test('voice move into another project creates the destination document when needed', async () => {
  const storage = tmpStorage();
  const inbox = storage.createProject({ name: 'Inbox' });
  const notes = storage.createDoc(inbox.id, { title: 'Notes', content: '# Notes\n\n## Garden plan\n\n- Tomatoes by the wall\n' });
  const home = storage.createProject({ name: 'House' });
  const llm = mockLLM({ router: { project: { action: 'use', id: inbox.id }, intent: 'move', targets: [{ docId: notes.id }], sectionHints: ['Garden plan'], moveTo: { projectId: home.id, docTitle: 'Garden' } } });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move the garden plan to the house project', sessionId: 's-xmove2' });
  const garden = storage.listDocs(home.id).find((d) => d.title === 'Garden');
  assert.ok(garden);
  assert.match(storage.getDoc(home.id, garden.id).content, /## Garden plan\n\n- Tomatoes by the wall/);
  assert.equal(r.undoOther[0].docId, garden.id);
});

test('answers get a second look: related sections from documents the router did not pick', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Saga' });
  const chars = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  // Too big to be read whole (small projects are; see 'a small project is read whole'), so only the
  // keyword second look brings the matching section in.
  storage.createDoc(p.id, { title: 'World', content: `# World\n\n## Salt economy\n\n- Bridges charge tolls paid in salt\n\n## Long history\n\n${'old kings ruled here. '.repeat(1200)}\n` });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'question', targets: [{ docId: chars.id }] },
    answer: (user) => {
      assert.match(user, /RELATED SECTIONS FROM OTHER DOCUMENTS \(found by keyword search\):\n=== World › Salt economy ===\n- Bridges charge tolls paid in salt/);
      return { reply: 'Tolls are paid in salt.' };
    },
  });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'What did I say about the tolls?', sessionId: 's-rel', projectId: p.id });
  assert.equal(r.reply, 'Tolls are paid in salt.');
});

test('a message routed to several documents: each compile call knows the others', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Saga' });
  const a = storage.createDoc(p.id, { title: 'Characters' });
  const b = storage.createDoc(p.id, { title: 'World' });
  const users = [];
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: a.id }, { docId: b.id }] },
    compile: (user) => { users.push(user); return { edits: [], docSummary: '' }; },
    ack: { reply: 'ok' },
  });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'jessica is brave and salt is money', sessionId: 's-multi', projectId: p.id });
  assert.match(users[0], /also being compiled into: World\. Write here only what belongs in "Characters"/);
  assert.match(users[1], /also being compiled into: Characters\. Write here only what belongs in "World"/);
});

test('a replace planned on a section that changed elsewhere during the model call becomes an append', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Brave\n\n## Tom\n\n- Tall\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] },
    compile: () => {
      storage.saveDoc(p.id, d.id, '# Characters\n\n## Jessica\n\n- Brave\n- From York (added in Drive)\n\n## Tom\n\n- Tall\n');
      return { edits: [
        { op: 'replace', heading: 'Jessica', content: '- Brave and left-handed' }, // planned on the old Jessica text
        { op: 'replace', heading: 'Tom', content: '- Very tall' }, // Tom did not change: a real replace
      ] };
    },
    ack: { reply: 'ok' },
  });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'jessica is brave and left-handed, tom is very tall', sessionId: 's-rep', projectId: p.id });
  const doc = storage.getDoc(p.id, d.id).content;
  assert.match(doc, /From York \(added in Drive\)/);
  assert.match(doc, /Brave and left-handed/);
  assert.match(doc, /## Tom\n\n- Very tall\n?$/);
});

test('if the detail check cannot re-read the documents, the rest of a long message is still compiled', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Story' });
  const d = storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n' });
  const sentence = (n) => `Part ${n} has the number ${n}000 and some more words to make it long enough here. `;
  const text = sentence(1).repeat(60) + sentence(2).repeat(60);
  let compiles = 0;
  const llm = mockLLM({
    router: { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] },
    compile: () => { compiles++; return { edits: [{ op: 'append', heading: 'Log', content: `- compiled part ${compiles}` }] }; },
    repair: { edits: [] },
    ack: { reply: 'ok' },
  });
  const realGet = storage.getDoc.bind(storage);
  let calls = 0;
  storage.getDoc = (...a) => { calls++; if (calls === 3) throw new Error('Drive is not reachable'); return realGet(...a); };
  const r = await createAgent({ storage, llm, config }).handleMessage({ text, sessionId: 's-guard', projectId: p.id });
  assert.ok(r.parts >= 2, `expected a split message, got ${r.parts} part(s)`);
  assert.equal(compiles, r.parts);
  assert.match(realGet(p.id, d.id).content, new RegExp(`compiled part ${r.parts}`));
  assert.ok(r.errors.some((e) => /double-check/.test(e)), JSON.stringify(r.errors));
});

test('lookup: web search answer with sources, nothing written to the documents; off switch; failure is reported', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Trip' });
  const d = storage.createDoc(p.id, { title: 'Plan', content: '# Plan\n\n## Munich\n\n- Visit in autumn\n' });
  const before = storage.getDoc(p.id, d.id).content;
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'lookup', targets: [] } });
  const searches = [];
  llm.webSearch = async (args) => { searches.push(args); return { text: 'Oktoberfest 2026 runs 19 Sep to 4 Oct.\n---\n- 16 days\n- Fits the autumn visit', citations: [{ url: 'https://example.org/a', title: 'Official [site]' }], queries: ['oktoberfest 2026'] }; };
  const agent = createAgent({ storage, llm, config: { ...config, openai: { searchModel: 'gpt-6.2-astra', searchCountry: 'DE' } } });
  const r = await agent.handleMessage({ text: 'look up when oktoberfest is this year', sessionId: 's-look', projectId: p.id });
  assert.equal(r.intent, 'lookup');
  assert.equal(r.reply, 'Oktoberfest 2026 runs 19 Sep to 4 Oct.');
  assert.deepEqual(r.sources, [{ url: 'https://example.org/a', title: 'Official [site]' }]);
  assert.match(r.display.markdown, /16 days[\s\S]*\*\*Sources\*\*[\s\S]*\[Official site\]\(https:\/\/example\.org\/a\)/);
  assert.equal(storage.getDoc(p.id, d.id).content, before, 'web content is never compiled into the documents');
  assert.match(searches[0].input, /PROJECT: Trip[\s\S]*Munich[\s\S]*LOOK THIS UP:\nlook up when oktoberfest/);
  assert.equal(searches[0].model, 'gpt-6.2-astra');
  assert.equal(searches[0].country, 'DE');
  const conv = storage.getConversation('s-look').turns;
  assert.match(conv[conv.length - 1].text, /Sources: https:\/\/example\.org\/a/);

  const off = createAgent({ storage, llm, config: { ...config, openai: { webSearch: false } } });
  const r2 = await off.handleMessage({ text: 'look it up', sessionId: 's-look2', projectId: p.id });
  assert.match(r2.reply, /turned off/);
  assert.equal(searches.length, 1);

  llm.webSearch = async () => { throw new Error('OpenAI is having problems right now.'); };
  const r3 = await agent.handleMessage({ text: 'look up x', sessionId: 's-look3', projectId: p.id });
  assert.match(r3.reply, /couldn't search the web/);
  assert.ok(r3.errors.some((e) => /Web lookup failed/.test(e)));
});

test('meeting: a deadline changed later in a long meeting is kept; a string instead of a list does not crash', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  let n = 0;
  const llm = mockLLM({ answer: () => {
    n++;
    return n === 1
      ? { title: 'Spec', discussion: 'Part one talk.', decisions: ['Use Postgres'], actionItems: [{ what: 'Write spec', who: 'Anna', due: 'Friday' }], openQuestions: [] }
      : { title: 'Spec', discussion: 'Part two talk.', decisions: ['Use Postgres'], actionItems: [{ what: 'Write spec', who: 'Anna', due: 'Monday' }], openQuestions: [] };
  } });
  const long = 'Anna and Ben talk about the spec and the deadline for a long time here. '.repeat(260);
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: long, sessionId: 's-m1', projectId: p.id, mode: 'meeting' });
  assert.ok(r.parts >= 2);
  const doc = storage.getDoc(p.id, r.focusDocId).content;
  assert.match(doc, /Write spec \(Anna\) \(due: Monday\)/);
  assert.match(doc, /Write spec \(Anna\) \(due: Friday\)/);
  assert.equal((doc.match(/- Use Postgres/g) || []).length, 1);

  const llm2 = mockLLM({ answer: { title: 'Quick', discussion: 'Short.', decisions: 'Ship on Friday', actionItems: 'Tell the team', openQuestions: null } });
  const r2 = await createAgent({ storage, llm: llm2, config }).handleMessage({ text: 'short meeting', sessionId: 's-m2', projectId: p.id, mode: 'meeting' });
  const doc2 = storage.getDoc(p.id, r2.focusDocId).content;
  assert.match(doc2, /- Ship on Friday/);
  assert.match(doc2, /- \[ \] Tell the team/);
  assert.match(r2.reply, /1 decision\(s\), 1 action item\(s\), 0 open/);
});

test('check unsure facts: one web search for the [unsure] lines; an accepted suggestion is added as {AI: checked: …} next to the marker', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Trip' });
  const d = storage.createDoc(p.id, { title: 'Memories', content: '# Memories\n\n## Festivals\n\n- We saw Arctic Monkeys at a festival in Paris [unsure: 2023 or 2024?]\n- Rain all weekend\n- The hotel was near Gare du Nord [unsure: or Gare de l\'Est?]\n' });
  const llm = mockLLM({});
  const calls = [];
  llm.webSearch = async (a) => { calls.push(a); return { text: '1. Rock en Seine, Paris, August 2023 | https://example.org/res\n2. not found | -', citations: [{ url: 'https://example.org/res', title: 'Rock en Seine 2023' }] }; };
  const agent = createAgent({ storage, llm, config });
  const r = await agent.checkUnsure(p.id, d.id);
  assert.equal(calls.length, 1);
  assert.match(calls[0].input, /^1\. - We saw Arctic Monkeys[^\n]*\n2\. - The hotel/);
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.items[0], { line: '- We saw Arctic Monkeys at a festival in Paris [unsure: 2023 or 2024?]', suggestion: 'Rock en Seine, Paris, August 2023', url: 'https://example.org/res', title: 'Rock en Seine 2023' });
  assert.equal(r.items[1].suggestion, null);
  assert.equal(storage.getDoc(p.id, d.id).content.includes('{AI'), false, 'checking changes nothing');

  const a = await agent.acceptUnsure(p.id, d.id, r.items[0]);
  assert.ok(a.ok);
  const md = storage.getDoc(p.id, d.id).content;
  assert.match(md, /\[unsure: 2023 or 2024\?\] \{AI: checked: Rock en Seine, Paris, August 2023\} \[source\]\(https:\/\/example\.org\/res\)/);
  assert.match(md, /- Rain all weekend/);
  // already checked lines are not looked up again; a changed line is refused
  await agent.checkUnsure(p.id, d.id);
  assert.match(calls[1].input, /^1\. - The hotel/);
  await assert.rejects(agent.acceptUnsure(p.id, d.id, { line: '- something else [unsure: x]', suggestion: 'y' }), (e) => e.status === 409);
});

test('voice: "check the unsure facts" runs the check on the target document and returns the suggestions', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Trip' });
  const d = storage.createDoc(p.id, { title: 'Memories', content: '# Memories\n\n## Festivals\n\n- A festival in Paris [unsure: 2023 or 2024?]\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'check_unsure', targets: [{ docId: d.id }] } });
  llm.webSearch = async () => ({ text: '1. Rock en Seine, 2023 | https://example.org/r', citations: [{ url: 'https://example.org/r', title: 'R' }] });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'check the unsure facts in my memories', sessionId: 's-cu', projectId: p.id });
  assert.equal(r.intent, 'check_unsure');
  assert.equal(r.unsureCheck.docId, d.id);
  assert.equal(r.unsureCheck.items[0].suggestion, 'Rock en Seine, 2023');
  assert.match(r.reply, /found 1 suggestion/);
  assert.ok(!storage.getDoc(p.id, d.id).content.includes('{AI'));
});

test('web lookups switched off on the device (Settings): no search call, a clear reply', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Trip' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'lookup', targets: [] } });
  let searched = 0;
  llm.webSearch = async () => { searched++; return { text: 'x', citations: [] }; };
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'look up the weather', sessionId: 's-web', projectId: p.id, web: false });
  assert.equal(searched, 0);
  assert.match(r.reply, /switched off in Settings/);
});

test('todos intent lists unticked checkboxes on screen without an answer call or any edit', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Team' });
  const d = storage.createDoc(p.id, { title: 'Meeting notes', content: '# Meeting notes\n\n## Action items\n- [ ] Anna: send the offer\n- [x] Ben: room booked\n- [ ] Cleo: budget\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'todos', targets: [] } });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'vad är kvar att göra?', sessionId: 's-todo' });
  assert.equal(r.intent, 'todos');
  assert.equal(r.reply, '2 open to-dos in Team; they are on screen.');
  assert.equal(r.display.markdown, '### Meeting notes › Action items\n- [ ] Anna: send the offer\n- [ ] Cleo: budget');
  assert.deepEqual(r.todos, [{ projectId: p.id, docId: d.id, section: 'Action items' }, { projectId: p.id, docId: d.id, section: 'Action items' }]);
  assert.equal(llm.calls.length, 1);
  assert.equal(storage.listHistory(p.id, d.id).length, 0);
  const none = createAgent({ storage: tmpStorage(), llm: mockLLM({ router: { project: { action: 'none' }, intent: 'todos' }, answer: { reply: 'Which project do you mean?' } }), config });
  assert.ok((await none.handleMessage({ text: "what's still open?", sessionId: 's2' })).reply);
});

test('a message for several documents compiles them in parallel; edits stay in target order; one failure keeps the others', async () => {
  const storage = tmpStorage();
  let inFlight = 0;
  let maxInFlight = 0;
  const llm = mockLLM({
    router: { project: { action: 'create', name: 'DesignJoy' }, intent: 'capture', targets: [{ newDocTitle: 'Marketing' }, { newDocTitle: 'Features' }, { newDocTitle: 'Pricing' }], sectionHints: [] },
    compile: async (user) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const doc = /DOCUMENT: (\w+)/.exec(user)[1];
      await new Promise((r) => setTimeout(r, doc === 'Marketing' ? 60 : 10)); // first target finishes last
      inFlight--;
      if (doc === 'Pricing') throw new Error('boom');
      return { edits: [{ op: 'append', heading: doc, content: `- about ${doc}` }], docSummary: doc, notes: '' };
    },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'TikTok ads; exports as PDF; price ten euros', sessionId: 's-par' });
  assert.equal(maxInFlight, 3);
  assert.deepEqual(r.edits.map((e) => e.docTitle), ['Marketing', 'Features']);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /boom/);
});

test('findRef: exact id, normalised id/title, one near miss; ambiguous or short → null', () => {
  const { findRef } = require('../server/agent');
  const docs = [{ id: 'resanteckningar', title: 'Resanteckningar' }, { id: 'budget', title: 'Budget' }, { id: 'characters', title: 'Characters' }, { id: 'characters-2', title: 'Charactors' }];
  assert.equal(findRef(docs, 'budget', 'title').id, 'budget');
  assert.equal(findRef(docs, 'reseanteckningar', 'title').id, 'resanteckningar'); // one typo (live router answer)
  assert.equal(findRef(docs, 'Resanteckningar', 'title').id, 'resanteckningar'); // title instead of id
  assert.equal(findRef(docs, 'Budgt', 'title'), null); // short refs need an exact/normalised match
  assert.equal(findRef(docs, 'Budgett', 'title').id, 'budget');
  assert.equal(findRef(docs, 'charactrs', 'title'), null); // two docs within 2 typos → don't guess
  assert.equal(findRef(docs, 'something-else', 'title'), null);
  assert.equal(findRef(docs, '', 'title'), null);
});

test('router near-miss doc and project ids are repaired: content goes to the existing doc, not a new "Notes"', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Reseprojektet' });
  storage.createDoc(p.id, { title: 'Resanteckningar', content: '# Resanteckningar\n\n## Paris\n\nFestival.\n' });
  const llm = mockLLM({
    router: { project: { action: 'use', id: 'rese-projektet' }, intent: 'capture', targets: [{ docId: 'reseanteckningar' }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'Paris', content: 'Nattåget i juli.' }], docSummary: 'Resor', notes: '' },
    ack: { reply: 'ok' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'Vi tar nattåget i juli', sessionId: 's-ref' });
  assert.equal(r.projectId, p.id);
  assert.deepEqual(storage.listDocs(p.id).map((d) => d.title), ['Resanteckningar']);
  assert.match(storage.getDoc(p.id, 'resanteckningar').content, /Nattåget i juli/);
});

test('capture reply: written in parallel with the compile when it went cleanly; full ACK when there are notes', async () => {
  const storage = tmpStorage();
  const order = [];
  const llm = mockLLM({
    router: { project: { action: 'create', name: 'DesignJoy' }, intent: 'capture', targets: [{ newDocTitle: 'Marketing' }], sectionHints: [] },
    compile: async () => { order.push('compile start'); await new Promise((r) => setTimeout(r, 20)); order.push('compile end'); return { edits: [{ op: 'append', heading: 'TikTok ads', content: '- 500 euros a month' }], docSummary: 'm', notes: '' }; },
    ackEarly: async () => { order.push('early'); return { addedTo: 'Lade till i:', remark: 'Vilket mål har annonserna?' }; },
    ack: { reply: 'FULL ACK' },
  });
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'TikTok-annonser, 500 euro i månaden', sessionId: 's-early' });
  assert.equal(r.reply, 'Lade till i Marketing › TikTok ads. Vilket mål har annonserna?');
  assert.ok(order.indexOf('early') < order.indexOf('compile end'), 'reply is written while compiling');
  assert.ok(!llm.calls.some((c) => c.kind === 'ack'));

  // Unsure points from the compile → the full ACK (it sees them), not the early reply.
  const llm2 = mockLLM({
    router: { project: { action: 'create', name: 'DesignJoy' }, intent: 'capture', targets: [{ newDocTitle: 'Marketing' }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'TikTok ads', content: '- budget [unsure: 500?]' }], docSummary: 'm', notes: 'Budget unclear' },
    ackEarly: { addedTo: 'Added to', remark: '' },
    ack: { reply: 'FULL ACK' },
  });
  const r2 = await createAgent({ storage: tmpStorage(), llm: llm2, config }).handleMessage({ text: 'budget maybe 500', sessionId: 's-early2' });
  assert.equal(r2.reply, 'FULL ACK');

  // Early reply failed or empty → full ACK.
  const llm3 = mockLLM({
    router: { project: { action: 'create', name: 'X' }, intent: 'capture', targets: [{ newDocTitle: 'Notes' }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'A', content: 'b' }], docSummary: 'm', notes: '' },
    ackEarly: new Error('timeout'),
    ack: { reply: 'FULL ACK' },
  });
  const r3 = await createAgent({ storage: tmpStorage(), llm: llm3, config }).handleMessage({ text: 'a b', sessionId: 's-early3' });
  assert.equal(r3.reply, 'FULL ACK');
});

test('handleMessage reports progress steps (routing, writing, checking details)', async () => {
  const storage = tmpStorage();
  const llm = mockLLM({
    router: { project: { action: 'create', name: 'DesignJoy' }, intent: 'capture', targets: [{ newDocTitle: 'Marketing' }], sectionHints: [] },
    compile: { edits: [{ op: 'append', heading: 'Ads', content: '- TikTok ads, 500 euros a month' }], docSummary: 'm', notes: '' },
    ack: { reply: 'ok' },
  });
  const steps = [];
  await createAgent({ storage, llm, config }).handleMessage({ text: 'TikTok ads, 500 euros a month', sessionId: 's-prog' }, { onProgress: (t) => steps.push(t) });
  assert.deepEqual(steps.slice(0, 3), ['Finding where this belongs…', 'Writing into Marketing…', 'Checking names and numbers…']);
  // A throwing progress callback never breaks the message.
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'more', sessionId: 's-prog2' }, { onProgress: () => { throw new Error('x'); } });
  assert.equal(r.intent, 'capture');
});

test('answers list the not-loaded documents with their section headings', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const f = storage.createDoc(p.id, { title: 'Features', content: '# Features\n\n## Exports\n\nPDF.\n' });
  storage.createDoc(p.id, { title: 'Business', content: `# Business\n\n## Pricing\n\n12 euros.\n\n## Notes\n\n${'long notes here. '.repeat(1500)}\n` });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'question', targets: [{ docId: f.id }], sectionHints: [] }, answer: { reply: 'ok' } });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'what about exports?', sessionId: 's-oth', projectId: p.id });
  const a = llm.calls.find((c) => c.kind === 'answer');
  assert.match(a.user, /Other documents in this project \(not loaded\): Business \(sections: Pricing; Notes\)/);
});

test('a small project is read whole for answers (the router may have picked the wrong document)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const f = storage.createDoc(p.id, { title: 'Features', content: '# Features\n\n## Exports\n\nPDF.\n' });
  storage.createDoc(p.id, { title: 'Business', content: '# Business\n\n## Pricing\n\n12 euros a month.\n' });
  const llm = mockLLM({ router: { project: { action: 'use', id: p.id }, intent: 'question', targets: [{ docId: f.id }], sectionHints: [] }, answer: { reply: 'ok' } });
  await createAgent({ storage, llm, config }).handleMessage({ text: 'what did I decide about pricing?', sessionId: 's-whole', projectId: p.id });
  const a = llm.calls.find((c) => c.kind === 'answer');
  assert.match(a.user, /=== Features ===[\s\S]*=== Business ===\n# Business\n\n## Pricing\n\n12 euros a month\./);
  assert.match(a.user, /Other documents in this project \(not loaded\): none/);
});

test('localStamp: the phone time zone decides the meeting heading time; bad zones fall back', () => {
  const { localStamp } = require('../server/agent');
  const d = new Date('2026-12-08T22:30:00Z');
  assert.equal(localStamp(d, 'Europe/Stockholm'), '2026-12-08 23:30');
  assert.equal(localStamp(d, 'America/New_York'), '2026-12-08 17:30');
  assert.equal(localStamp(d, 'Not/AZone'), d.toLocaleString('sv-SE').slice(0, 16));
  assert.equal(localStamp(d, '<script>'), d.toLocaleString('sv-SE').slice(0, 16));
  assert.equal(localStamp(d, undefined), d.toLocaleString('sv-SE').slice(0, 16));
});
