'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalStorage } = require('../server/storage/local');
const { searchAll, exportProject } = require('../server/search');

function setup() {
  const s = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-search-')));
  const a = s.createProject({ name: 'Story', description: 'A novel' });
  s.createDoc(a.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- From York\n\n## Tom\n\n- Lives in Leeds\n' });
  s.createDoc(a.id, { title: 'Plot', content: '# Plot\n\n## Chapter 1\n\nWhitby harbour, York is mentioned.\n' });
  s.appendTranscript(a.id, { source: 'voice', text: 'uh Jessica is from York, not Leeds' });
  s.appendTranscript(a.id, { source: 'voice-raw', text: 'raw York copy' });
  const b = s.createProject({ name: 'Work' });
  s.createDoc(b.id, { title: 'Notes', content: '# Notes\n\nYork office opens in May.\n' });
  return { s, a, b };
}

test('search finds lines with project, document and section, plus transcripts', async () => {
  const { s, a } = setup();
  const hits = await searchAll(s, 'york');
  const docs = hits.filter((h) => h.kind === 'document');
  assert.deepEqual(docs.map((h) => `${h.project}/${h.document}/${h.section}`).sort(), ['Story/Characters/Jessica', 'Story/Plot/Chapter 1', 'Work/Notes/']);
  assert.ok(hits.some((h) => h.kind === 'transcript' && /not Leeds/.test(h.text)));
  const scoped = await searchAll(s, 'YORK', { projectId: a.id, includeTranscripts: false });
  assert.equal(scoped.length, 2);
  await assert.rejects(searchAll(s, '  '), /required/);
});

test('export: one Markdown file, documents as sections, optional transcripts (without raw duplicates)', async () => {
  const { s, a } = setup();
  const { filename, markdown } = await exportProject(s, a.id, { includeTranscripts: true });
  assert.equal(filename, 'Story.md');
  assert.match(markdown, /^<!-- AI Companion export: Story/);
  assert.match(markdown, /\n# Story\n\nA novel\n\n## Characters\n\n### Jessica/);
  assert.match(markdown, /## Plot\n\n### Chapter 1/);
  assert.match(markdown, /## Raw transcripts \(verbatim\)[\s\S]*not Leeds/);
  assert.doesNotMatch(markdown, /raw York copy/);
  const noTx = await exportProject(s, a.id);
  assert.doesNotMatch(noTx.markdown, /Raw transcripts/);
});

test('relatedSections finds sections in other documents that share key terms (names count double)', async () => {
  const { relatedSections } = require('../server/search');
  const { LocalStorage } = require('../server/storage/local');
  const s = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-rel-')));
  const p = s.createProject({ name: 'Saga' });
  const chars = s.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Brave\n' });
  s.createDoc(p.id, { title: 'World', content: '# World\n\n## Salt economy\n\n- Bridges charge tolls paid in salt\n\n## Weather\n\n- Fog every morning\n' });
  s.createDoc(p.id, { title: 'Plot', content: '# Plot\n\n## Chapter 4\n\n- Maud crosses the bridge without paying\n' });
  const r = await relatedSections(s, p.id, 'What did I say about the tolls at the bridges?', { excludeDocIds: [chars.id] });
  assert.deepEqual(r.map((x) => `${x.document} › ${x.section}`), ['World › Salt economy']);
  const r2 = await relatedSections(s, p.id, 'What does Maud do at the bridge?', { excludeDocIds: [chars.id] });
  assert.equal(r2[0].section, 'Chapter 4');
  assert.deepEqual(await relatedSections(s, p.id, 'what did I say', {}), []);
});
