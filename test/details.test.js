'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { keyDetails, missingDetails } = require('../server/details');
const { LocalStorage } = require('../server/storage/local');
const { createAgent } = require('../server/agent');
const prompts = require('../server/prompts');

test('keyDetails: numbers (≥2 digits) and mid-sentence capitalised words, with their sentence', () => {
  const d = keyDetails('So uh, Jessica grew up in Great Britain. Her sister Maud is 34. I think we need 3 screens. Okay and the budget is 10 000 kronor.');
  const vals = d.map((x) => x.value);
  assert.deepEqual(vals, ['Jessica', 'Great Britain', 'Maud', '34', '10 000']);
  assert.equal(d.find((x) => x.value === '34').sentence, 'Her sister Maud is 34.');
  assert.ok(!vals.includes('So') && !vals.includes('Okay') && !vals.includes('3'), 'sentence starts, stop words and single digits are ignored');
});

test('keyDetails ignores the long-message part marker', () => {
  const d = keyDetails('[Part 2 of 3 of one long message; earlier parts are already in the document]\nThe hotel in Lisbon costs 120 euros.');
  assert.deepEqual(d.map((x) => x.value), ['Lisbon', '120']);
});

test('missingDetails: number formats and inflected names compare equal', () => {
  const d = keyDetails('The budget is 10 000 kronor, about 2,5 percent. It is Jessicas idea, and Tom agrees.');
  const missing = missingDetails(d, 'Budget: 10,000 SEK (2.5 %). Idea by Jessica; Tom agrees.');
  assert.deepEqual(missing, []);
  assert.deepEqual(missingDetails(d, 'Budget 10000.').map((x) => x.value), ['2,5', 'Jessicas', 'Tom']);
  const names = keyDetails('Her mentor Margaret Hale lives in Great Britain.');
  assert.deepEqual(names.map((x) => x.value), ['Margaret Hale', 'Great Britain']);
  assert.deepEqual(missingDetails(names, 'Mentor: Hale, Margaret. Lives in Britain.').map((x) => x.value), ['Great Britain']);
});

// ---- pipeline ----
function setup(handlers) {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-det-')));
  const p = storage.createProject({ name: 'Story' });
  const doc = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  const calls = [];
  const llm = {
    configured: () => true,
    async chatJSON({ system, user }) {
      const kind = system === prompts.ROUTER ? 'router' : system === prompts.COMPILE ? 'compile' : system === prompts.REPAIR ? 'repair' : system === prompts.ACK ? 'ack' : 'answer';
      calls.push({ kind, user });
      const h = handlers[kind];
      if (h instanceof Error) throw h;
      return typeof h === 'function' ? h(user) : h;
    },
  };
  const router = { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: doc.id }], sectionHints: ['Jessica'] };
  const agent = createAgent({ storage, llm, config: { maxDocCharsInContext: 40000, openai: {} } });
  return { storage, p, doc, calls, agent, router };
}
const TEXT = 'Jessica has a sister called Maud, she is 34 and lives in York.';

test('detail guard: no repair call when every detail made it in', async () => {
  const handlers = { compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Has a sister called Maud, 34, lives in York' }], docSummary: 'x' }, ack: { reply: 'ok' } };
  const t = setup(handlers);
  handlers.router = t.router;
  const r = await t.agent.handleMessage({ text: TEXT, sessionId: 's' });
  assert.ok(!t.calls.some((c) => c.kind === 'repair'));
  assert.equal(r.possiblyMissing, undefined);
});

test('detail guard: a dropped detail is repaired in one targeted call', async () => {
  const handlers = {
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Has a sister called Maud who lives in York' }], docSummary: 'x' },
    repair: (user) => {
      assert.match(user, /- 34 {2}\(said in: "Jessica has a sister called Maud, she is 34/);
      return { edits: [{ op: 'append', heading: 'Jessica', content: '- Maud is 34' }], leftOut: [] };
    },
    ack: { reply: 'ok' },
  };
  const t = setup(handlers);
  handlers.router = t.router;
  const r = await t.agent.handleMessage({ text: TEXT, sessionId: 's' });
  assert.equal(t.calls.filter((c) => c.kind === 'repair').length, 1);
  assert.match(t.storage.getDoc(t.p.id, t.doc.id).content, /- Maud is 34/);
  assert.ok(r.edits.some((e) => e.repaired));
  assert.equal(r.possiblyMissing, undefined);
  // Undo still points at the version before the message's first change.
  assert.ok(r.undo[t.doc.id]);
});

test('detail guard: details the model says were abandoned are not reported', async () => {
  const handlers = {
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Has a sister called Maud, lives in York' }], docSummary: 'x' },
    repair: { edits: [], leftOut: [{ detail: '34', reason: 'user corrected the age later' }] },
    ack: { reply: 'ok' },
  };
  const t = setup(handlers);
  handlers.router = t.router;
  const r = await t.agent.handleMessage({ text: TEXT, sessionId: 's' });
  assert.equal(r.possiblyMissing, undefined);
});

test('detail guard: still missing (or repair failed) → reported with the verbatim sentence', async () => {
  const handlers = {
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Has a sister' }], docSummary: 'x' },
    repair: new Error('model timeout'),
    ack: { reply: 'ok' },
  };
  const t = setup(handlers);
  handlers.router = t.router;
  const r = await t.agent.handleMessage({ text: TEXT, sessionId: 's' });
  assert.deepEqual(r.possiblyMissing.map((m) => m.detail), ['Maud', '34', 'York']);
  assert.equal(r.possiblyMissing[0].sentence, TEXT);
  assert.equal(r.possiblyMissing[0].docId, t.doc.id);
  assert.equal(r.reply, 'ok', 'the message itself still succeeds');
});

test('missingDetails: times and dates written in another format still count', () => {
  const d = keyDetails('We meet at 10:30 on the 14th, budget 2.5 million.');
  assert.deepEqual(missingDetails(d, 'Meeting 10.30 on the 14th; budget 2,5 million.'), []);
  assert.deepEqual(missingDetails(keyDetails('The room fits 120 people.'), 'Room for 1200 people.').map((x) => x.value), ['120']);
});

test('detail guard: project and document names are routing words, not missing content', async () => {
  const handlers = {
    compile: { edits: [{ op: 'append', heading: 'Jessica', content: '- Has a sister' }], docSummary: 'x' },
    repair: { edits: [], leftOut: [] },
    ack: { reply: 'ok' },
  };
  const t = setup(handlers);
  handlers.router = t.router;
  t.storage.updateProject(t.p.id, { name: 'The Salt Road' });
  const r = await t.agent.handleMessage({ text: 'For The Salt Road, on the Characters doc: Jessica has a sister.', sessionId: 's' });
  assert.ok(!t.calls.some((c) => c.kind === 'repair'), 'no repair call for routing words');
  assert.equal(r.possiblyMissing, undefined);
});

test('names must be their own word (Eva is not in "evaluation"), inflections still count; adjacent numbers', () => {
  const { keyDetails: kd, missingDetails: md } = require('../server/details');
  assert.deepEqual(md(kd('We met Eva and Max yesterday.'), 'We discussed evaluation and maximum budget.').map((x) => x.value), ['Eva', 'Max']);
  assert.deepEqual(md(kd('We met Eva and Max yesterday.'), 'Evas bok. Max was there.'), []);
  assert.deepEqual(md(kd('In 2024 150 people came.'), 'In 2024, 150 people came.'), []);
});

test('sentence splitting keeps decimals and abbreviations together, so their numbers and names are checked', () => {
  const { keyDetails: kd } = require('../server/details');
  assert.deepEqual(kd('It costs 2.5 million. We called Dr. Lindqvist about it.').map((x) => x.value), ['2.5', 'Lindqvist']);
  assert.deepEqual(kd('Hon bor i York, t.ex. nära Minster. Sedan kom Maud.').map((x) => x.value), ['York', 'Minster', 'Maud']);
});

test('sentence splitting: a lowercase one-letter word (sv "ö") still ends a sentence; initials do not', () => {
  const { keyDetails: kd } = require('../server/details');
  assert.deepEqual(kd('Vi bodde på en ö. Sedan åkte vi hem.'), []);
  assert.deepEqual(kd('We called J. Smith yesterday.').map((x) => x.value), ['Smith']);
});

test('a name said with a straight apostrophe is found with a curly one in the document (and back)', () => {
  const { keyDetails: kd, missingDetails: md } = require('../server/details');
  assert.deepEqual(md(kd("We met Sean O'Brien in Dublin."), 'Met Sean O’Brien (Dublin).').map((x) => x.value), []);
  assert.deepEqual(md(kd('We met Sean O’Brien in Dublin.'), "Met Sean O'Brien (Dublin).").map((x) => x.value), []);
});
