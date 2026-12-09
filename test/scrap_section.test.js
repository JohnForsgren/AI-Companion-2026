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

// Found by the session eval (long-story-growth, 2026-12-09): "Scrap the betrayal at the bridge of Ost" —
// the model correctly returned { op: replace, heading: "Chapter three", content: "", allowShrink: true },
// but empty edits were skipped, so the scrapped plot stayed in the document.
const config = { maxDocCharsInContext: 40000, openai: {} };
const DOC = '# Overview\n\n## Tamsin\n\nA disgraced monk.\n\n## Chapter three\n\nTamsin betrays Mira at the bridge of Ost. [tentative]\n';

function run(edits) {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-scrap-')));
  const p = storage.createProject({ name: 'The Salt Road' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: DOC });
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      if (system === prompts.COMPILE) return { edits, docSummary: 'Novel', notes: '' };
      if (system === prompts.REPAIR) return { edits: [], leftOut: [] };
      return { reply: 'ok', addedTo: 'Updated', remark: '' };
    },
  };
  return { storage, p, d, agent: createAgent({ storage, llm, config: { ...config, speculativeCompile: false } }) };
}

test('a scrapped idea: an empty replace with allowShrink removes that section (undo brings it back)', async () => {
  const { storage, p, d, agent } = run([
    { op: 'append', heading: 'Tamsin', content: 'Tamsin stays loyal.' },
    { op: 'replace', heading: 'Chapter three', content: '', allowShrink: true },
  ]);
  const r = await agent.handleMessage({ text: 'Scrap the betrayal at the bridge of Ost. Tamsin stays loyal.', sessionId: 's', projectId: p.id });
  const md = storage.getDoc(p.id, d.id).content;
  assert.doesNotMatch(md, /betrays/);
  assert.match(md, /Tamsin stays loyal/);
  assert.ok(r.edits.some((e) => e.op === 'remove' && e.heading === 'Chapter three'));
  await agent.handleMessage({ text: 'undo that', sessionId: 's', projectId: p.id });
  assert.equal(storage.getDoc(p.id, d.id).content, DOC);
});

test('an empty replace WITHOUT allowShrink (or for a missing section) changes nothing', async () => {
  const { storage, p, d, agent } = run([
    { op: 'replace', heading: 'Chapter three', content: '' },
    { op: 'replace', heading: 'No such section', content: '', allowShrink: true },
  ]);
  const r = await agent.handleMessage({ text: 'hmm', sessionId: 's2', projectId: p.id });
  assert.equal(storage.getDoc(p.id, d.id).content, DOC);
  assert.equal(r.edits.length, 0);
});
