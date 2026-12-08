'use strict';
// Completeness check over many / very long transcripts: batched, long entries split, results merged.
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
const tmp = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-audit-')));

function auditLLM(fn) {
  const calls = [];
  return { calls, configured: () => true, async chatJSON({ system, user }) { assert.equal(system, prompts.AUDIT); calls.push(user); return fn(user, calls.length); } };
}

test('audit: an hour-long monologue is checked in parts (nothing skipped), older entries too', async () => {
  const s = tmp();
  const p = s.createProject({ name: 'Story' });
  s.createDoc(p.id, { title: 'Characters', content: '# Characters\n' });
  s.appendTranscript(p.id, { source: 'voice', text: 'Jessica is left-handed.' });
  const long = Array.from({ length: 1500 }, (_, i) => `Sentence number ${i} about the harbour.`).join(' ') + ' The lighthouse keeper is called Maud.';
  s.appendTranscript(p.id, { source: 'voice', text: long }); // ~60k chars, newest
  const llm = auditLLM((u) => ({ missing: /Maud/.test(u) ? [{ fact: 'keeper', quote: 'called Maud', heading: 'Maud', content: '- The lighthouse keeper is called Maud.' }] : [] }));
  const r = await createAgent({ storage: s, llm, config }).auditProject(p.id, { maxTranscriptChars: 20000, maxCalls: 5 });
  assert.ok(llm.calls.length >= 3, `long entry split over several calls (${llm.calls.length})`);
  assert.ok(llm.calls.every((u) => u.length < 20000 + 2000), 'each call stays within the budget');
  assert.ok(llm.calls.some((u) => /part 1 of/.test(u)) && llm.calls.some((u) => /Maud/.test(u)), 'the end of the monologue was checked');
  assert.ok(llm.calls.some((u) => /left-handed/.test(u)), 'the older entry was checked too');
  assert.equal(r.checkedTranscripts, 2);
  assert.equal(r.notChecked, 0);
  assert.equal(r.missing.length, 1);
});

test('audit: duplicate findings from different batches are merged; maxCalls caps the cost and reports what was not checked', async () => {
  const s = tmp();
  const p = s.createProject({ name: 'Biz' });
  for (let i = 0; i < 6; i++) s.appendTranscript(p.id, { source: 'text', text: `Entry ${i}: ${'idea '.repeat(1800)}` }); // ~9k chars each
  const same = { fact: 'x', quote: 'q', heading: 'Ideas', content: '- Same idea' };
  const llm = auditLLM(() => ({ missing: [same, { ...same, content: '- Same   idea ' }] }));
  const r = await createAgent({ storage: s, llm, config }).auditProject(p.id, { maxTranscriptChars: 20000, maxCalls: 2 });
  assert.equal(llm.calls.length, 2);
  assert.equal(r.missing.length, 1, 'same content found in two batches is listed once');
  assert.equal(r.checkedTranscripts, 4, 'two entries per batch, two batches');
  assert.equal(r.notChecked, 2);
  assert.match(llm.calls[0], /Entry 5[\s\S]*/, 'newest entries are checked first');
  assert.doesNotMatch(llm.calls[0], /Entry 0/);
  // Inside a batch the entries are oldest first.
  assert.ok(llm.calls[0].indexOf('Entry 4') < llm.calls[0].indexOf('Entry 5'));
});
