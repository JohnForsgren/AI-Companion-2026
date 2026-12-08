'use strict';
// Convert uploaded files into Markdown documents: .md / .markdown / .txt as-is, .docx via a minimal
// zero-dependency reader (ZIP central directory + zlib inflate + WordprocessingML → Markdown).

const zlib = require('zlib');

/** Read one file out of a ZIP archive (stored or deflated). Returns a Buffer or null. */
const MAX_XML_BYTES = 64 * 1024 * 1024; // far above any real document.xml; stops a "zip bomb"

function unzipEntry(buf, wanted) {
  try {
    return unzipEntryUnsafe(buf, wanted);
  } catch (e) {
    if (e.status) throw e;
    // Truncated/corrupt zip (offsets past the end) or an entry that inflates past the cap.
    throw Object.assign(new Error(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'This .docx is too large to import' : 'Not a valid .docx (zip) file'), { status: 400 });
  }
}

function unzipEntryUnsafe(buf, wanted) {
  // End of central directory record: signature 0x06054b50, search backwards (comment can follow).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw Object.assign(new Error('Not a valid .docx (zip) file'), { status: 400 });
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_XML_BYTES });
      throw Object.assign(new Error(`Unsupported zip compression (${method})`), { status: 400 });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function codePoint(n) {
  try { return String.fromCodePoint(n); } catch { return '\uFFFD'; } // out-of-range reference in a broken/crafted file
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => codePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => codePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/** WordprocessingML (word/document.xml) → Markdown: headings, list items, paragraphs, bold runs. */
/**
 * numbering.xml → (numId, ilvl) → true when that list level is numbered (decimal, letters, roman…),
 * false for bullets. Lets imported numbered lists keep their numbers.
 */
function numberedLevels(numberingXml) {
  const abstract = new Map();
  for (const a of String(numberingXml || '').matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const lvls = new Map();
    for (const l of a[2].matchAll(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      const fmt = (/<w:numFmt w:val="([^"]+)"/.exec(l[2]) || [])[1] || 'bullet';
      lvls.set(l[1], !/^(bullet|none)$/.test(fmt));
    }
    abstract.set(a[1], lvls);
  }
  const map = new Map();
  for (const n of String(numberingXml || '').matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const aid = (/<w:abstractNumId w:val="(\d+)"/.exec(n[2]) || [])[1];
    for (const [lvl, numbered] of abstract.get(aid) || []) map.set(`${n[1]}:${lvl}`, numbered);
  }
  return map;
}

function docxXmlToMarkdown(xml, numberingXml = '') {
  const numbered = numberedLevels(numberingXml);
  const counters = new Map(); // numId:ilvl -> running number
  let body = (/<w:body[^>]*>([\s\S]*)<\/w:body>/.exec(xml) || [, xml])[1];
  // Text boxes hold paragraphs inside a paragraph, which would cut the outer one short. Word also stores
  // each box twice (modern + VML fallback). Drop the fallback copy, lift each box out (placeholder), and
  // import its text as its own paragraphs right after the paragraph that contains it.
  body = body.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
  const boxes = [];
  body = body.replace(/<w:txbxContent>([\s\S]*?)<\/w:txbxContent>/g, (_, inner) => `<aic:box n="${boxes.push(inner) - 1}"/>`);
  // Tables become Markdown tables (first row = header). A table with a table inside stays as paragraphs.
  const tables = [];
  body = body.replace(/<w:tbl>([\s\S]*?)<\/w:tbl>/g, (all, inner) => (/<w:tbl>/.test(inner) ? all : `<w:p><aic:table n="${tables.push(inner) - 1}"/></w:p>`));
  const out = [];
  for (const pm of body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    const p = pm[0];
    const tm = /^<w:p><aic:table n="(\d+)"\/><\/w:p>$/.exec(p);
    if (tm) {
      const rows = [...tables[Number(tm[1])].matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc[ >][\s\S]*?<\/w:tc>/g)]
        .map((c) => docxXmlToMarkdown(`<w:body>${c[0]}</w:body>`, numberingXml).trim().replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|')));
      if (rows.length) {
        const cols = Math.max(1, ...rows.map((r) => r.length));
        const line = (r) => `| ${Array.from({ length: cols }, (_, k) => (r[k] || '').replace(/^\*\*([^*]+)\*\*$/, rows[0] === r ? '$1' : '$&')).join(' | ')} |`;
        out.push([line(rows[0]), `|${' --- |'.repeat(cols)}`, ...rows.slice(1).map(line)].join('\n'));
      }
      continue;
    }
    const boxLines = [...p.matchAll(/<aic:box n="(\d+)"\/>/g)].map((b) => docxXmlToMarkdown(`<w:body>${boxes[Number(b[1])]}</w:body>`, numberingXml).trim()).filter(Boolean);
    const style = (/<w:pStyle w:val="([^"]+)"/.exec(p) || [])[1] || '';
    let text = '';
    for (const rm of p.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)) {
      const r = rm[0];
      let t = '';
      for (const piece of r.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>|<w:noBreakHyphen\/>|<w:softHyphen\/>|<w:(footnote|endnote)Reference\b[^>]*w:id="(-?\d+)"[^>]*\/>/g)) {
        if (piece[2]) t += `[^${piece[2] === 'endnote' ? 'e' : ''}${piece[3]}]`; // note marker; the text follows at the end
        else if (piece[0] === '<w:tab/>') t += '\t';
        else if (piece[0].startsWith('<w:br') || piece[0] === '<w:cr/>') t += '\n'; // line and page breaks
        else if (piece[0] === '<w:noBreakHyphen/>') t += '-';
        else if (piece[0] === '<w:softHyphen/>') t += '';
        else t += decodeXml(piece[1]);
      }
      const bold = /<w:b\/>|<w:b w:val="(true|1)"\/>/.test(r);
      // Word often puts the space next to a bold word inside the bold run; "**word **" isn't emphasis in
      // Markdown (the asterisks would show), so the spaces go outside the markers.
      if (bold && t.trim() && !/^Heading|^Title/i.test(style)) {
        const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(t);
        text += `${lead}**${core}**${trail}`;
      } else text += t;
    }
    text = text.replace(/\*\*\*\*/g, '');
    if (!text.trim()) { out.push('', ...boxLines); continue; }
    const h = /^Heading(\d)$/i.exec(style) || /^Rubrik(\d)$/i.exec(style); // Swedish Word uses "Rubrik1"
    if (/^Title$/i.test(style) || /^Rubrik$/i.test(style)) out.push(`# ${text.trim()}`);
    else if (h) out.push(`${'#'.repeat(Math.min(6, Number(h[1]) + 1))} ${text.trim()}`);
    else if (/<w:numPr>/.test(p) || /^List/i.test(style)) {
      const numId = (/<w:numId w:val="(\d+)"/.exec(p) || [])[1];
      const ilvl = (/<w:ilvl w:val="(\d+)"/.exec(p) || [])[1] || '0';
      const key = `${numId}:${ilvl}`;
      const lvl = Math.min(8, Number(ilvl) || 0);
      // A higher-level item restarts the numbering of the levels below it (Kitchen 1, 2 / Garden 1).
      for (const k of [...counters.keys()]) if (k.startsWith(`${numId}:`) && Number(k.split(':')[1]) > lvl) counters.delete(k);
      const indent = '   '.repeat(lvl); // nested items keep their level (3 spaces fit under "1. " and "- ")
      if (numId && numbered.get(key)) {
        const n = (counters.get(key) || 0) + 1;
        counters.set(key, n);
        out.push(`${indent}${n}. ${text.trim()}`);
      } else out.push(`${indent}- ${text.trim()}`);
    }
    else out.push(text);
    out.push(...boxLines);
  }
  // Blank line between blocks (Markdown paragraphs), but keep consecutive list items together.
  let md = '';
  let prev = '';
  for (const line of out.filter((l, i) => l || (out[i - 1] && out[i - 1] !== ''))) {
    if (!line) continue;
    const item = (l) => /^\s*(- |\d+\. )/.test(l);
    md += md ? (item(line) && item(prev) ? '\n' : '\n\n') : '';
    md += line;
    prev = line;
  }
  return md.trim() + '\n';
}

/**
 * Convert an uploaded file to { title, markdown }. Title from the file name; content is kept verbatim
 * (an import must never lose anything, so no LLM is involved).
 */
function importFile(filename, buf) {
  const name = String(filename || 'Imported').replace(/[\\/]/g, '_');
  const ext = (/\.([a-z0-9]+)$/i.exec(name) || [, ''])[1].toLowerCase();
  const title = name.replace(/\.[a-z0-9]+$/i, '').trim() || 'Imported';
  let md;
  if (['md', 'markdown', 'txt', 'text'].includes(ext)) {
    md = buf.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  } else if (ext === 'docx') {
    const xml = unzipEntry(buf, 'word/document.xml');
    if (!xml) throw Object.assign(new Error('This .docx has no document content'), { status: 400 });
    const numbering = unzipEntry(buf, 'word/numbering.xml');
    md = docxXmlToMarkdown(xml.toString('utf8'), numbering ? numbering.toString('utf8') : '');
    // Footnotes and endnotes live in their own parts: never drop them (markers [^n] / [^en] in the text).
    const notes = [];
    for (const [part, tag, prefix] of [['word/footnotes.xml', 'footnote', ''], ['word/endnotes.xml', 'endnote', 'e']]) {
      const x = unzipEntry(buf, part);
      if (!x) continue;
      for (const m of x.toString('utf8').matchAll(new RegExp(`<w:${tag}\\b([^>]*)>([\\s\\S]*?)<\\/w:${tag}>`, 'g'))) {
        const id = (/w:id="(-?\d+)"/.exec(m[1]) || [])[1];
        if (id === undefined || /w:type="(separator|continuationSeparator|continuationNotice)"/.test(m[1])) continue;
        const body = docxXmlToMarkdown(`<w:body>${m[2]}</w:body>`).trim();
        if (body) notes.push(`[^${prefix}${id}]: ${body.replace(/\n+/g, ' ')}`);
      }
    }
    if (notes.length) md = `${md.trimEnd()}\n\n${notes.join('\n')}\n`;
  } else {
    throw Object.assign(new Error(`Can't import .${ext || '?'} files yet. Supported: .md, .txt, .docx`), { status: 415 });
  }
  if (!/^#\s/m.test(md.split('\n').find((l) => l.trim()) || '')) md = `# ${title}\n\n${md}`;
  return { title, markdown: md };
}

module.exports = { importFile, unzipEntry, docxXmlToMarkdown };
