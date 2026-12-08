'use strict';
// Markdown → .docx (Word) with no dependencies: a minimal OOXML package (document, styles, numbering)
// zipped with Node's zlib. Covers what the app writes: headings, paragraphs, bullet/numbered lists
// (nested), checkboxes, **bold**, *italic*, `code`, links, block quotes, code blocks, horizontal rules,
// and the app's markers, which keep their meaning in colour: {AI: …} blue italic, [unsure: …] orange,
// [tentative] / [prio: …] grey. Word, Google Docs and LibreOffice open it.
const zlib = require('zlib');

// zlib.crc32 exists from Node 20.15 / 22.2; a table-driven fallback keeps Node 18 working.
let crcTable;
const crc32 = typeof zlib.crc32 === 'function' ? (b) => zlib.crc32(b) >>> 0 : (b) => {
  if (!crcTable) crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Characters XML 1.0 forbids (control codes) would make Word refuse the whole file.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

function run(text, { b, i, code, color } = {}) {
  if (!text) return '';
  // CT_RPr is a sequence: rFonts, b, i, …, color. Out-of-order children make Word call the file corrupt.
  const pr = `${code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : ''}${b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}`;
  return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}

/** Inline Markdown + app markers → runs. */
function inline(text, base = {}) {
  let out = '';
  // Order matters: markers first (they may contain * or links), then code, links, bold, italic.
  // Bracketed parts are length-bounded: an opener with no closer ("[" or "{AI:" left open) would otherwise
  // scan to the end of the paragraph from every opener, which is quadratic on long pasted text.
  const re = /(\{AI:[^}]{0,2000}\})|(\[unsure:[^\]]{0,2000}\])|(\[(?:tentative|prio:[^\]]{0,200})\])|(`[^`]{1,2000}`)|(\[([^\]]{1,1000})\]\(([^)\s]{1,2000})\))|(\*\*([^*]+)\*\*|__([^_]+)__)|(\*([^*\s][^*]*)\*|(?<![\p{L}\p{N}])_([^_\s][^_]*)_(?![\p{L}\p{N}]))/gu;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    out += run(text.slice(last, m.index), base);
    if (m[1]) out += run(m[1], { ...base, i: true, color: '2F6FB0' });
    else if (m[2]) out += run(m[2], { ...base, color: 'C25E00' });
    else if (m[3]) out += run(m[3], { ...base, color: '808080' });
    else if (m[4]) out += run(m[4].slice(1, -1), { ...base, code: true });
    else if (m[5]) out += run(m[6], base) + (m[7] !== m[6] ? run(` (${m[7]})`, { ...base, color: '555555' }) : '');
    else if (m[8]) out += inline(m[9] ?? m[10], { ...base, b: true });
    else if (m[11]) out += inline(m[12] ?? m[13], { ...base, i: true });
    last = re.lastIndex;
  }
  return out + run(text.slice(last), base);
}

const para = (runs, { style, numId, ilvl = 0, indent } = {}) => {
  const ppr = `${style ? `<w:pStyle w:val="${style}"/>` : ''}${numId ? `<w:numPr><w:ilvl w:val="${Math.min(ilvl, 8)}"/><w:numId w:val="${numId}"/></w:numPr>` : ''}${indent ? `<w:ind w:left="${indent}"/>` : ''}`;
  return `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${runs}</w:p>`;
};

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const tableCells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** A Markdown table → a Word table (header row bold and repeated on each page, thin borders, full width). */
function table(head, rows) {
  const cols = Math.max(1, head.length, ...rows.map((r) => r.length)); // a row with an extra cell must not lose it
  const w = Math.floor(9638 / cols); // A4 text width (11906 - 2 × 1134) in twentieths of a point
  const cell = (text, b) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${para(inline(text || '', b ? { b: true } : {}))}</w:tc>`;
  const border = (side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="AAAAAA"/>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${w * cols}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>`
    + `<w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
    + `<w:tr><w:trPr><w:tblHeader/></w:trPr>${Array.from({ length: cols }, (_, k) => cell(head[k], true)).join('')}</w:tr>`
    + rows.map((r) => `<w:tr>${Array.from({ length: cols }, (_, k) => cell(r[k])).join('')}</w:tr>`).join('')
    + '</w:tbl><w:p/>'; // Word needs a paragraph between two tables (and after a table at the end)
}

/** Markdown → word/document.xml body. Each numbered list gets its own numbering instance (restarts at 1). */
function body(markdown) {
  const lines = String(markdown).replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  const numbered = []; // { id, lvl, start } per numbered list: its own numbering instance and start number
  // Current numbered list: numId (0 = none), the level it started at and the number its next item should have.
  // Blank lines and indented continuation paragraphs don't end it ("loose" lists: 1. … blank … 2. …).
  let listNum = 0;
  let listLvl = 0;
  let listNext = 0;
  let afterBlank = false;
  const endList = () => { listNum = 0; };
  let inCode = false;
  let para_ = [];
  const flush = () => { if (para_.length) { out.push(para(inline(para_.join(' ')))); para_ = []; } };
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const line = raw.replace(/\s+$/, '');
    if (/^\s*(```|~~~)/.test(line)) { flush(); if (!/^\s{2,}/.test(line)) endList(); inCode = !inCode; continue; } // an indented fence belongs to a list item
    if (inCode) { out.push(para(run(raw || ' ', { code: true }), { style: 'Code' })); continue; }
    if (/^<!--.*-->$/.test(line.trim())) continue; // export stamps / app comments
    let m;
    if (!line.trim()) { flush(); afterBlank = true; continue; }
    const blankBefore = afterBlank;
    afterBlank = false;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); endList(); out.push(para(inline(m[2]), { style: m[1].length === 1 ? 'Title' : `Heading${Math.min(m[1].length - 1, 4)}` })); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); endList(); out.push(para('', { style: 'Rule' })); continue; }
    if (line.includes('|') && li + 1 < lines.length && TABLE_SEP.test(lines[li + 1]) && lines[li + 1].includes('-')) {
      flush(); endList();
      const head = tableCells(line);
      const rows = [];
      for (li += 2; li < lines.length && lines[li].includes('|') && lines[li].trim(); li++) rows.push(tableCells(lines[li]));
      li--;
      out.push(table(head, rows));
      continue;
    }
    if ((m = /^(\s*)[-*+]\s+(?:\[( |x|X)\]\s+)?(.*)$/.exec(line))) {
      flush();
      const lvl = Math.min(8, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
      if (listNum && lvl <= listLvl) endList(); // a bullet at the list's own level or above ends a numbered list
      const box = m[2] === undefined ? '' : m[2] === ' ' ? '☐ ' : '☑ ';
      out.push(para(run(box) + inline(m[3]), { numId: 1, ilvl: lvl }));
      continue;
    }
    if ((m = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line))) {
      flush();
      const lvl = Math.min(8, Math.floor(m[1].replace(/\t/g, '  ').length / 2));
      const n = Math.min(Number(m[2]), 32767); // Word's largest start value
      // Same list: a nested item, the expected next number, or any number before a blank line (Markdown
      // ignores the digits of later items). A "1." after a blank line, or a number that doesn't follow on,
      // starts a new list, and every new list starts at its own first number ("4." → 4).
      const same = listNum && (lvl > listLvl || (lvl === listLvl && (n === listNext || (!blankBefore && n !== 1))));
      if (!same) { listNum = 3 + numbered.length; listLvl = lvl; numbered.push({ id: listNum, lvl, start: n }); }
      if (lvl === listLvl) listNext = n + 1;
      out.push(para(inline(m[3]), { numId: listNum, ilvl: lvl }));
      continue;
    }
    if ((m = /^>\s?(.*)$/.exec(line))) { flush(); endList(); out.push(para(inline(m[1], { i: true }), { style: 'Quote' })); continue; }
    if (/^\s{2,}\S/.test(raw) && out.length && !para_.length) { out.push(para(inline(line.trim()), { indent: 720 })); continue; } // list continuation
    if (blankBefore && !para_.length) endList(); // a plain paragraph after a blank line ends the list
    para_.push(line.trim());
  }
  flush();
  return { xml: out.join(''), numbered };
}

function numberingXml(numbered) {
  const lvls = (fmt) => Array.from({ length: 9 }, (_, l) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt === 'bullet' ? 'bullet' : ['decimal', 'lowerLetter', 'lowerRoman'][l % 3]}"/><w:lvlText w:val="${fmt === 'bullet' ? ['•', '◦', '▪'][l % 3] : `%${l + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
    + `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('bullet')}</w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvls('decimal')}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    + numbered.map(({ id, lvl, start }) => `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="${lvl}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join('')
    + '</w:numbering>';
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
  + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>'
  + [1, 2, 3, 4].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${n === 1 ? 320 : 240}" w:after="100"/><w:outlineLvl w:val="${n}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[32, 28, 24, 22][n - 1]}"/></w:rPr></w:style>`).join('')
  + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:color w:val="555555"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Rule"><w:name w:val="Rule"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="AAAAAA"/></w:pBdr></w:pPr></w:style>'
  + '</w:styles>';

/** Minimal ZIP writer (deflate). files: [{ name, data: Buffer|string }]. */
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12); // 1980-01-01 (fixed: same input, same file)
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    locals.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Markdown → .docx Buffer. */
function markdownToDocx(markdown, { title = '' } = {}) {
  const { xml, numbered } = body(markdown);
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${xml || '<w:p/>'}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title><dc:creator>AI Companion</dc:creator></cp:coreProperties>` },
    { name: 'word/_rels/document.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>' },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: STYLES },
    { name: 'word/numbering.xml', data: numberingXml(numbered) },
  ]);
}

module.exports = { markdownToDocx, zip, crc32 };
