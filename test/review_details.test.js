'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { keyDetails, missingDetails } = require('../server/details');
const { importFile, docxXmlToMarkdown } = require('../server/importers');
const { listItems, setItemPriority } = require('../server/markdown');

// ---- detail guard ----

test('review: Swedish time "kl 12.30" said, "12:30" written, is not reported missing', () => {
  const d = keyDetails('Mötet börjar kl 12.30 imorgon.');
  assert.deepEqual(missingDetails(d, 'Möte imorgon kl. 12:30.').map((x) => x.value), []);
});

test('review: a sentence ending in a closing quote (."/.”) still ends the sentence, so the next word is not a "name"', () => {
  const d = keyDetails('Hon sa ”vi tar det sen.” Sedan åkte vi hem till Göteborg.');
  assert.deepEqual(d.map((x) => x.value), ['Göteborg']);
  const en = keyDetails('He said "we will see." Tomorrow we fly to Lisbon.');
  assert.deepEqual(en.map((x) => x.value), ['Lisbon']);
});

// ---- .docx import ----

const run = (t, bold) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;

test('review: .docx bold run with a trailing space gives valid Markdown emphasis', () => {
  const md = docxXmlToMarkdown(`<w:body><w:p>${run('This is ')}${run('very important ', true)}${run('text.')}</w:p></w:body>`);
  // "**very important **text" is not emphasis in CommonMark (closing ** after a space): the asterisks show literally.
  assert.equal(md, 'This is **very important** text.\n');
});

test('review: .docx nested numbered list keeps its levels and restarts sub-numbering under each parent', () => {
  const numbering = '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>';
  const li = (t, lvl) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(t)}</w:p>`;
  const md = docxXmlToMarkdown(`<w:body>${li('Kitchen', 0)}${li('Paint', 1)}${li('Floor', 1)}${li('Garden', 0)}${li('Fence', 1)}</w:body>`, numbering);
  // Today: "1. Kitchen\n1. Paint\n2. Floor\n2. Garden\n3. Fence" – flat, and "Fence" is numbered 3.
  const lines = md.trim().split('\n');
  assert.match(lines[1], /^\s+1\. Paint$/, 'sub-item indented under its parent');
  assert.match(lines[4], /^\s+1\. Fence$/, 'sub-numbering restarts under the next parent');
});

function zipMany(files) {
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(off, 42);
    locals.push(local, n, comp);
    centrals.push(central, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const count = Object.keys(files).length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(count, 8); eocd.writeUInt16LE(count, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test('review: .docx footnote text is imported, not silently dropped', () => {
  const doc = '<w:document><w:body><w:p><w:r><w:t>The budget is approved.</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p></w:body></w:document>';
  const notes = '<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>Approved by Margaret on 2026-11-30, max 45 000 kr.</w:t></w:r></w:p></w:footnote></w:footnotes>';
  const { markdown } = importFile('Plan.docx', zipMany({ 'word/document.xml': doc, 'word/footnotes.xml': notes }));
  assert.match(markdown, /Approved by Margaret on 2026-11-30, max 45 000 kr\./);
});

// ---- card view priorities ----

test('review: priority on the second of two same-text nested items marks that item, not the first', () => {
  const md = '# House\n\n## Tasks\n\n- Kitchen\n  - Budget\n- Garden\n  - Budget\n';
  const items = listItems(md)[0].items;
  assert.deepEqual(items.map((i) => i.text), ['Kitchen', 'Budget', 'Garden', 'Budget']);
  // The card for items[3] ("Budget" under Garden) can only send { section, text } – the API cannot tell them apart.
  assert.equal(items[3].nth, 1);
  const out = setItemPriority(md, 'Tasks', items[3].text, 'high', items[3].nth);
  assert.equal(out, '# House\n\n## Tasks\n\n- Kitchen\n  - Budget\n- Garden\n  - Budget [prio: high]\n');
});
