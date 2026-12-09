'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const { parseDoc, serializeDoc, applyEdit, contextView } = require('../server/markdown');

const DOC = `# Story

Intro line.

## Characters

- Jessica: brave

## Plot

It starts in London.
`;

test('parse and serialize round-trip keeps content', () => {
  const d = parseDoc(DOC);
  assert.equal(d.title, 'Story');
  assert.equal(d.preamble, 'Intro line.');
  assert.deepEqual(d.sections.map((s) => s.heading), ['Characters', 'Plot']);
  assert.equal(serializeDoc(d), DOC);
});

test('append adds to an existing section (case-insensitive heading match)', () => {
  const { markdown, applied } = applyEdit(DOC, { op: 'append', heading: 'characters', content: '- Jessica is from Great Britain' });
  assert.match(markdown, /- Jessica: brave\n\n- Jessica is from Great Britain\n\n## Plot/);
  assert.equal(applied.op, 'append');
});

test('append to a missing section creates it', () => {
  const { markdown, applied } = applyEdit(DOC, { op: 'append', heading: 'Marketing', content: 'Target boomers.' });
  assert.match(markdown, /## Marketing\n\nTarget boomers.\n$/);
  assert.equal(applied.op, 'insert_section');
});

test('insert_section respects "after"', () => {
  const { markdown } = applyEdit(DOC, { op: 'insert_section', heading: 'Setting', content: 'Britain.', after: 'Characters' });
  assert.deepEqual(parseDoc(markdown).sections.map((s) => s.heading), ['Characters', 'Setting', 'Plot']);
});

test('replace that would drop most content is downgraded to append (no silent loss)', () => {
  const long = `# D\n\n## A\n\n${'Important detail. '.repeat(30)}\n`;
  const { markdown, applied } = applyEdit(long, { op: 'replace', heading: 'A', content: 'Short.' });
  assert.equal(applied.downgraded, true);
  assert.match(markdown, /Important detail/);
  assert.match(markdown, /Short\./);
});

test('replace with allowShrink really replaces', () => {
  const long = `# D\n\n## A\n\n${'Old. '.repeat(80)}\n`;
  const { markdown } = applyEdit(long, { op: 'replace', heading: 'A', content: 'New.', allowShrink: true });
  assert.doesNotMatch(markdown, /Old\./);
});

test('headings inside code fences are not sections', () => {
  const md = '# T\n\n## Real\n\n```\n## not a heading\n```\n';
  assert.deepEqual(parseDoc(md).sections.map((s) => s.heading), ['Real']);
});

test('contextView returns outline + hinted sections for large docs', () => {
  const big = `# Big\n\n## Characters\n\nJessica.\n\n## Manuscript\n\n${'x'.repeat(5000)}\n`;
  const v = contextView(big, 1000, ['characters']);
  assert.equal(v.partial, true);
  assert.match(v.text, /Jessica/);
  assert.doesNotMatch(v.text, /x{100}/);
  assert.match(v.text, /Manuscript \(5000 chars\)/);
});

const { listItems, setItemPriority } = require('../server/markdown');
const IDEAS = '# Germany trip\n\n## Places\n\n- Miniatur Wunderland\n- Oktoberfest [prio: low]\n\nSome prose.\n\n## Food\n\n* Currywurst\n';

test('listItems groups list items by section and reads priority markers', () => {
  assert.deepEqual(listItems(IDEAS), [
    { section: 'Places', items: [{ index: 0, nth: 0, text: 'Miniatur Wunderland', prio: null }, { index: 1, nth: 0, text: 'Oktoberfest', prio: 'low' }] },
    { section: 'Food', items: [{ index: 0, nth: 0, text: 'Currywurst', prio: null }] },
  ]);
});

test('setItemPriority sets, changes and clears markers on the right item only', () => {
  let md = setItemPriority(IDEAS, 'places', 'Miniatur Wunderland', 'high');
  assert.match(md, /- Miniatur Wunderland \[prio: high\]\n- Oktoberfest \[prio: low\]/);
  md = setItemPriority(md, 'Places', 'Oktoberfest', 'medium');
  assert.match(md, /- Oktoberfest \[prio: medium\]/);
  md = setItemPriority(md, 'Places', 'Oktoberfest', null);
  assert.match(md, /- Oktoberfest\n/);
  assert.match(md, /Some prose\./);
  assert.throws(() => setItemPriority(IDEAS, 'Places', 'Not there', 'high'), /not found/);
  assert.throws(() => setItemPriority(IDEAS, 'Places', 'Oktoberfest', 'urgent'), /prio must be/);
});

const { moveSections } = require('../server/markdown');
test('moveSections moves sections verbatim and merges into an existing heading', () => {
  const from = '# Overview\n\n## Vision\n\nTalk anywhere.\n\n## Marketing\n\n- Instagram\n- Boomers\n';
  const to = '# Marketing\n\n## Marketing\n\n- TikTok later\n';
  const r = moveSections(from, to, ['marketing', 'Not there']);
  assert.deepEqual(r.moved, ['Marketing']);
  assert.equal(r.from, '# Overview\n\n## Vision\n\nTalk anywhere.\n');
  assert.equal(r.to, '# Marketing\n\n## Marketing\n\n- TikTok later\n\n- Instagram\n- Boomers\n');
});

// ---- Fenced code blocks (strict review 2026-12-08): an unbalanced fence must never hide headings ----
const { fenceMask } = require('../server/markdown');
const LONG_B = 'B '.repeat(150).trim();

test('parseDoc: an unclosed fence does not swallow the following sections', () => {
  const md = `# Doc\n\n## A\n\nExample:\n\`\`\`js\nconst x = 1;\n\n## B\n\n${LONG_B}\n\n## C\n\ncharlie`;
  assert.deepStrictEqual(parseDoc(md).sections.map((s) => s.heading), ['A', 'B', 'C']);
});

test('parseDoc: one-line ```code``` is inline code, a ~~~ line inside a ``` block does not close it', () => {
  const md1 = '# D\n\n## Setup\n\n```npm install```\n\n## Run\n\nnpm start';
  assert.deepStrictEqual(parseDoc(md1).sections.map((s) => s.heading), ['Setup', 'Run']);
  const md2 = '# D\n\n## Code\n\n```md\n~~~\n## Not a heading\n~~~\n```\n\n## After\n\nx';
  assert.deepStrictEqual(parseDoc(md2).sections.map((s) => s.heading), ['Code', 'After']);
  assert.match(parseDoc(md2).sections[0].body, /## Not a heading/);
});

test('parseDoc: a closing fence must be at least as long as the opening one', () => {
  const md = '# D\n\n## X\n\n````\n```\n## inside\n```\n````\n\n## Y\n\ny';
  assert.deepStrictEqual(parseDoc(md).sections.map((s) => s.heading), ['X', 'Y']);
});

test('applyEdit: an edit that opens a fence and never closes it cannot wipe later sections', () => {
  let md = `# Doc\n\n## A\n\nalpha\n\n## B\n\n${LONG_B}\n\n## C\n\n\`\`\`\ncode in C\n\`\`\`\n\ncharlie`;
  md = applyEdit(md, { op: 'append', heading: 'A', content: 'Example:\n```js\nconst x = 1;' }).markdown;
  assert.deepStrictEqual(parseDoc(md).sections.map((s) => s.heading), ['A', 'B', 'C']);
  const r = applyEdit(md, { op: 'replace', heading: 'A', content: 'x'.repeat(425) });
  assert.deepStrictEqual(parseDoc(r.markdown).sections.map((s) => s.heading), ['A', 'B', 'C']);
  assert.match(r.markdown, /code in C/);
  assert.ok(r.markdown.includes(LONG_B));
});

test('fenceMask marks only closed fences and reports an unclosed one', () => {
  const m = fenceMask(['a', '```', 'b', '```', '~~~', 'c']);
  assert.deepStrictEqual([...m], [false, true, true, true, false, false]);
  assert.deepStrictEqual(m.unclosed, { ch: '~', len: 3, start: 4 });
});

test('applyEdit: a replace with empty content and allowShrink removes the section; without allowShrink nothing changes', () => {
  const { applyEdit } = require('../server/markdown');
  const md = '# Story\n\n## Tamsin\n\nLoyal.\n\n## Chapter three\n\nTamsin betrays Mira at the bridge of Ost.\n\n## Chapter four\n\nKarth.\n';
  const r = applyEdit(md, { op: 'replace', heading: 'Chapter three', content: '', allowShrink: true });
  assert.equal(r.applied.op, 'remove');
  assert.doesNotMatch(r.markdown, /betrays|Chapter three/);
  assert.match(r.markdown, /## Tamsin\n\nLoyal\.\n\n## Chapter four\n\nKarth\./);
  assert.equal(applyEdit(md, { op: 'replace', heading: 'No such', content: '', allowShrink: true }).applied.op, 'none');
});
