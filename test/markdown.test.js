'use strict';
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
