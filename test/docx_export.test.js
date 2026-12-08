'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { markdownToDocx, crc32 } = require('../server/docx-export');
const { importFile } = require('../server/importers');

const MD = '# The Salt Road\n\n## Characters\n\n### Jessica\n- Grew up in **York** [unsure: or Leeds?]\n  - since Tom almost drowned\n- [ ] Decide her age\n\nShe is a *cartographer* {AI: checked: York is in North Yorkshire} [tentative]. See [map](https://example.com/m) & <b>.\n\n1. First\n2. Second\n\n1. Again one\n\n```\nx < y\n```\nÅäö \u0001done.';

test('docx export: our own .docx importer reads back headings, lists, bold, markers and special characters', () => {
  const md = importFile('x.docx', markdownToDocx(MD, { title: 'T' })).markdown;
  for (const s of ['# The Salt Road', '## Characters', '### Jessica', '- Grew up in **York** [unsure: or Leeds?]', 'since Tom almost drowned', '☐ Decide her age',
    '{AI: checked: York is in North Yorkshire} [tentative]', 'map (https://example.com/m) & <b>', '1. First', '2. Second', '1. Again one', 'x < y', 'Åäö done.']) {
    assert.ok(md.includes(s), `missing ${JSON.stringify(s)} in:\n${md}`);
  }
});

test('docx export: markers keep their colours (AI blue italic, unsure orange, tentative grey); control characters are dropped', () => {
  const buf = markdownToDocx(MD);
  // Find word/document.xml in the zip (local headers) and inflate it.
  let xml = '';
  for (let o = 0; o < buf.length - 30;) {
    if (buf.readUInt32LE(o) !== 0x04034b50) break;
    const size = buf.readUInt32LE(o + 18); const nlen = buf.readUInt16LE(o + 26);
    const name = buf.subarray(o + 30, o + 30 + nlen).toString();
    const data = zlib.inflateRawSync(buf.subarray(o + 30 + nlen, o + 30 + nlen + size));
    if (name === 'word/document.xml') xml = data.toString();
    o += 30 + nlen + size;
  }
  assert.match(xml, /<w:i\/><w:color w:val="2F6FB0"\/><\/w:rPr><w:t xml:space="preserve">\{AI: checked/);
  assert.match(xml, /<w:color w:val="C25E00"\/><\/w:rPr><w:t xml:space="preserve">\[unsure: or Leeds\?\]/);
  assert.match(xml, /<w:color w:val="808080"\/><\/w:rPr><w:t xml:space="preserve">\[tentative\]/);
  assert.doesNotMatch(xml, /\u0001/);
  // Two separate numbered lists restart at 1 (own numbering instances).
  assert.equal(new Set([...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1]).filter((n) => n !== '1')).size, 2);
});

test('crc32 matches the known value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('GET /api/projects/:id/export?format=docx sends a Word file named after the project', async (t) => {
  const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
  const { createApp } = require('../server/server');
  const { loadConfig } = require('../server/config');
  const { LocalStorage } = require('../server/storage/local');
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-docx-')), APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  const p = await storage.createProject({ name: 'Salt Road' });
  await storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n- From York\n' });
  const server = http.createServer(createApp({ config, storage, llm: { configured: () => true }, agent: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/projects/${p.id}/export?format=docx`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /wordprocessingml/);
  assert.match(res.headers.get('content-disposition'), /Salt%20Road\.docx/);
  const md = importFile('x.docx', Buffer.from(await res.arrayBuffer())).markdown;
  assert.match(md, /# Salt Road/);
  assert.match(md, /## Characters/);
  assert.match(md, /- From York/);
});
