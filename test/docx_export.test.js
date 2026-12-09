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

// --- review findings ---
function docXml(buf) {
  for (let o = 0; o < buf.length - 30;) {
    if (buf.readUInt32LE(o) !== 0x04034b50) break;
    const size = buf.readUInt32LE(o + 18); const nlen = buf.readUInt16LE(o + 26);
    const name = buf.subarray(o + 30, o + 30 + nlen).toString();
    if (name === 'word/document.xml') return zlib.inflateRawSync(buf.subarray(o + 30 + nlen, o + 30 + nlen + size)).toString();
    o += 30 + nlen + size;
  }
  return '';
}

test('docx export: a loose numbered list (blank lines / continuation paragraphs between items) keeps counting 1, 2, 3', () => {
  const md = importFile('x.docx', markdownToDocx('1. One\n\n2. Two\n\n   More about two.\n\n3. Three\n')).markdown;
  for (const s of ['1. One', '2. Two', '3. Three']) assert.ok(md.includes(s), `missing ${s} in:\n${md}`);
});

test('docx export: an indented code block inside a numbered item does not restart the numbering', () => {
  const md = importFile('x.docx', markdownToDocx('1. Open a terminal and run:\n\n   ```\n   npm start\n   ```\n\n2. Open the address\n')).markdown;
  assert.ok(md.includes('2. Open the address'), md);
});

test('docx export: a numbered list that starts at another number keeps that number (startOverride)', () => {
  const buf = markdownToDocx('Intro.\n\n4. Four\n5. Five\n\nText.\n\n1. Fresh\n\n99999999999999999999. Huge\n');
  let numbering = '';
  for (let o = 0; o < buf.length - 30;) {
    const size = buf.readUInt32LE(o + 18); const nlen = buf.readUInt16LE(o + 26);
    if (buf.subarray(o + 30, o + 30 + nlen).toString() === 'word/numbering.xml') numbering = zlib.inflateRawSync(buf.subarray(o + 30 + nlen, o + 30 + nlen + size)).toString();
    o += 30 + nlen + size;
  }
  const starts = [...numbering.matchAll(/<w:startOverride w:val="([^"]+)"\/>/g)].map((m) => m[1]);
  assert.deepEqual(starts, ['4', '1', '32767']);
});

test('docx export: nested numbered lists under different bullets each restart', () => {
  const xml = docXml(markdownToDocx('- A\n  1. x\n  2. y\n- B\n  1. z\n'));
  const ids = [...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1]).filter((n) => n !== '1');
  assert.equal(ids.length, 3);
  assert.notEqual(ids[2], ids[0], 'the list under B must be its own numbering instance');
});

test('docx export: run properties follow the schema order (rFonts before b/i before color), or Word reports the file as corrupt', () => {
  const xml = docXml(markdownToDocx('**use `npm test` now** and *see `x`*'));
  for (const [, pr] of xml.matchAll(/<w:rPr>(.*?)<\/w:rPr>/g)) {
    const order = [...pr.matchAll(/<w:(\w+)/g)].map((m) => ['rFonts', 'b', 'i', 'color'].indexOf(m[1]));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), pr);
  }
  assert.match(xml, /<w:rFonts[^>]*\/><w:b\/>/);
});

test('docx export: many unclosed [ / {AI: / [unsure: openers on one long paragraph stay fast (no quadratic scan)', () => {
  // Scaling, not a fixed time limit (slow VMs take ~2 s for the big case): 4× the input must take well
  // under 16× the time (quadratic), and the big case must finish at all in reasonable time.
  const time = (s) => { const t = process.hrtime.bigint(); markdownToDocx(s); return Number(process.hrtime.bigint() - t) / 1e6; };
  for (const [unit, n] of [['[', 200000], ['{AI:', 50000], ['[unsure:', 25000], ['[a](', 50000]]) {
    const small = Math.max(time(unit.repeat(n / 4)), 5);
    const big = time(unit.repeat(n));
    assert.ok(big < 10000, `${unit}× ${n} took ${big} ms`);
    assert.ok(big / small < 9, `${unit}: 4× input took ${(big / small).toFixed(1)}× the time (quadratic?)`);
  }
});

test('docx export: Markdown tables become Word tables (header bold, escaped pipes, extra cells kept)', () => {
  const buf = markdownToDocx('# T\n\n| Item | Owner |\n|---|:---:|\n| Offer **now** | Anna |\n| Room \\| hall | Ben | extra |\n\nAfter.');
  const md = importFile('x.docx', buf).markdown;
  // Read back by our own importer as a Markdown table again (round trip).
  assert.ok(md.includes('| Item | Owner |  |\n| --- | --- | --- |\n| Offer **now** | Anna |  |\n| Room \\| hall | Ben | extra |'), md);
  assert.ok(md.includes('After.'));
});

test('GET /api/projects/:id/docs/:docId/export sends that one document as a Word file named after it', async (t) => {
  const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
  const { createApp } = require('../server/server');
  const { loadConfig } = require('../server/config');
  const { LocalStorage } = require('../server/storage/local');
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-docx1-')), APP_TOKEN: '' });
  const storage = new LocalStorage(config.dataDir);
  const p = await storage.createProject({ name: 'Salt Road' });
  await storage.createDoc(p.id, { title: 'Overview', content: '# Overview\n\nOther doc.\n' });
  const d = await storage.createDoc(p.id, { title: 'Karaktärer/"Main"', content: '# Karaktärer\n\n## Jessica\n- From York\n' });
  const server = http.createServer(createApp({ config, storage, llm: { configured: () => true }, agent: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/projects/${p.id}/docs/${d.id}/export`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /filename\*=UTF-8''Karakt%C3%A4rerMain\.docx/);
  const md = importFile('x.docx', Buffer.from(await res.arrayBuffer())).markdown;
  assert.match(md, /## Jessica/);
  assert.doesNotMatch(md, /Other doc/);
});
