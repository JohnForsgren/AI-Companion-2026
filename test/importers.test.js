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

function zipOne(name, data, method = 8) {
  const zlib = require('zlib');
  const comp = method === 8 ? zlib.deflateRawSync(data) : data;
  const n = Buffer.from(name);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(0, 42);
  const cdOff = 30 + n.length + comp.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(46 + n.length, 12); eocd.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, n, comp, central, n, eocd]);
}

test('.docx safety: a zip bomb and a truncated file give clear 400 errors, not a crash or a memory blow-up', () => {
  const bomb = zipOne('word/document.xml', Buffer.alloc(80 * 1024 * 1024, 0x20));
  assert.ok(bomb.length < 1024 * 1024);
  assert.throws(() => importFile('bomb.docx', bomb), (e) => e.status === 400 && /too large/.test(e.message));
  const real = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.docx'));
  const cut = Buffer.concat([real.subarray(0, 200), real.subarray(real.length - 22)]); // EOCD kept, offsets now point past the end
  assert.throws(() => importFile('cut.docx', cut), (e) => e.status === 400 && /Not a valid \.docx/.test(e.message));
  // sanity: a small valid one still imports
  const ok = zipOne('word/document.xml', Buffer.from('<w:document><w:body><w:p><w:r><w:t>Hello there</w:t></w:r></w:p></w:body></w:document>'));
  assert.match(importFile('ok.docx', ok).markdown, /Hello there/);
});

test('.docx: page/line breaks, carriage returns and non-breaking hyphens keep words apart; bad character references do not crash', () => {
  const { docxXmlToMarkdown } = require('../server/importers');
  const md = docxXmlToMarkdown('<w:body><w:p><w:r><w:t>e</w:t></w:r><w:r><w:noBreakHyphen/><w:t>post </w:t></w:r><w:r><w:t>a</w:t><w:cr/><w:t>b</w:t><w:br w:type="page"/><w:t>c</w:t></w:r></w:p><w:p><w:r><w:t>x &#99999999; y</w:t></w:r></w:p></w:body>');
  assert.match(md, /e-post a\nb\nc/);
  assert.match(md, /x � y/);
});
