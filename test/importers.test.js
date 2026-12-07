'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { importFile } = require('../server/importers');
const { parseDoc } = require('../server/markdown');

test('.docx import keeps headings, lists, bold, special characters and every word', () => {
  const { title, markdown } = importFile('Spec.docx', fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.docx')));
  assert.equal(title, 'Spec');
  assert.equal(markdown, '# Product Requirements\n\n## Core vision\n\nTalk to the agent **from anywhere** & keep context <always>.\n\n- Push-to-talk\n- Compile, never summarize – åäö\n\n### Storage\n\nGoogle Drive with drive.file.\n');
  assert.deepEqual(parseDoc(markdown).sections.map((s) => s.heading), ['Core vision']);
});

test('.md/.txt import verbatim; title heading added when missing; BOM and CRLF cleaned', () => {
  assert.equal(importFile('notes.md', Buffer.from('# Mine\n\ntext\n')).markdown, '# Mine\n\ntext\n');
  assert.equal(importFile('Ideas list.txt', Buffer.from('﻿first\r\nsecond\r\n')).markdown, '# Ideas list\n\nfirst\nsecond\n');
});

test('unsupported and broken files give clear errors', () => {
  assert.throws(() => importFile('photo.png', Buffer.from('x')), /Supported: \.md, \.txt, \.docx/);
  assert.throws(() => importFile('broken.docx', Buffer.from('not a zip at all, definitely not')), /Not a valid \.docx/);
});
