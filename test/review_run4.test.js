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

// Review run 4: split / scrap / multi-project / voice undo.
const config = { maxDocCharsInContext: 40000, openai: {}, speculativeCompile: false };

function tmp() { return new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-rev4-'))); }

test('split: with repeated headings ("## Notes" per topic) the planned section moves, not the first one with that heading', async () => {
  const DOC = '# Overview\n\n## Plot\n\nMira leaves Vell.\n\n## Notes\n\nPLOT NOTE: the marsh chapter is too long.\n\n## Characters\n\nTamsin, a monk.\n\n## Notes\n\nCHARACTER NOTE: Tamsin needs a flaw.\n';
  const storage = tmp();
  const p = storage.createProject({ name: 'Salt' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: DOC });
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'split', targets: [{ docId: d.id }] };
      if (system === prompts.SPLIT_PLAN) return { documents: [{ title: 'Characters', sections: [3, 4] }] };
      return { reply: 'ok' };
    },
  };
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'Move the characters into their own document', sessionId: 's', projectId: p.id });
  const chars = storage.getDoc(p.id, storage.getProject(p.id).docs.find((x) => x.title === 'Characters').id).content;
  const over = storage.getDoc(p.id, d.id).content;
  assert.match(chars, /CHARACTER NOTE/);
  assert.doesNotMatch(chars, /PLOT NOTE/);
  assert.match(over, /PLOT NOTE/);
  assert.doesNotMatch(over, /CHARACTER NOTE/);
});

test('scrap: removing a scrapped section does not make the detail guard "repair" the scrapped plot back in', async () => {
  const DOC = '# Overview\n\n## Tamsin\n\nA disgraced monk.\n\n## Chapter three\n\nTamsin betrays Mira at the bridge of Ost.\n';
  const storage = tmp();
  const p = storage.createProject({ name: 'The Salt Road' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: DOC });
  let repairs = 0;
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Tamsin', content: 'Tamsin stays loyal.' }, { op: 'replace', heading: 'Chapter three', content: '', allowShrink: true }], docSummary: 'Novel', notes: '' };
      // A repair model told "Ost is missing" puts it back.
      if (system === prompts.REPAIR) { repairs++; return { edits: [{ op: 'append', heading: 'Chapter three', content: 'The betrayal at the bridge of Ost.' }], leftOut: [] }; }
      return { reply: 'ok', addedTo: 'Updated', remark: '' };
    },
  };
  const agent = createAgent({ storage, llm, config });
  const r = await agent.handleMessage({ text: 'Scrap the betrayal at the bridge of Ost. Tamsin stays loyal.', sessionId: 's', projectId: p.id });
  const md = storage.getDoc(p.id, d.id).content;
  assert.doesNotMatch(md, /Ost/);
  assert.equal(repairs, 0);
  assert.ok(!(r.possiblyMissing || []).length);
});

test('scrap: a section the compile model never saw (large document, partial view) is not removed', async () => {
  const filler = Array.from({ length: 30 }, (_, i) => `## Chapter ${i + 1}\n\n${`Chapter ${i + 1} text. `.repeat(40)}`).join('\n\n');
  const DOC = `# Overview\n\n${filler}\n`;
  const storage = tmp();
  const p = storage.createProject({ name: 'Big' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: DOC });
  const llm = {
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }], sectionHints: ['Chapter 2'] };
      if (system === prompts.COMPILE) {
        assert.match(user, /partial view/);
        assert.doesNotMatch(user, /Chapter 7 text/);
        // Guesses from the outline that the scrapped scene is in Chapter 7, which it was never shown.
        return { edits: [{ op: 'replace', heading: 'Chapter 7', content: '', allowShrink: true }], docSummary: 'Novel', notes: '' };
      }
      if (system === prompts.REPAIR) return { edits: [], leftOut: [] };
      return { reply: 'ok', addedTo: 'Updated', remark: '' };
    },
  };
  const agent = createAgent({ storage, llm, config: { ...config, maxDocCharsInContext: 4000 } });
  await agent.handleMessage({ text: 'scrap the storm scene', sessionId: 's', projectId: p.id });
  assert.match(storage.getDoc(p.id, d.id).content, /## Chapter 7\n\nChapter 7 text/);
});
