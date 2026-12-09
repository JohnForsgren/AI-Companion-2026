'use strict';
// Section-level helpers for the compiled Markdown documents.
// A document looks like:
//   # Title
//   optional intro text
//   ## Section A
//   body...
//   ## Section B
//   body...
// Edits from the compile step address sections by their "## " heading.
// Lines inside fenced code blocks are never treated as headings.

function normalizeHeading(h) {
  return String(h || '')
    .replace(/^#+\s*/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Which lines are inside a *closed* fenced code block (delimiters included).
 * CommonMark-style: a fence opens with ``` or ~~~ (3+), a backtick fence's info string has no backtick
 * (so ```npm i``` on one line is inline code, not a fence), and it closes only on a line that is just
 * the same character repeated at least as often. A fence never closed is ignored: an unbalanced fence
 * (from a model edit, a manual edit or an import) must never hide the headings after it, or a later
 * section replace would silently swallow those sections.
 */
function fenceMask(lines) {
  const mask = new Array(lines.length).fill(false);
  let open = null; // { ch, len, start }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!open) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) open = { ch: m[1][0], len: m[1].length, start: i };
      continue;
    }
    const c = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
    if (c && c[1][0] === open.ch && c[1].length >= open.len) {
      for (let j = open.start; j <= i; j++) mask[j] = true;
      open = null;
    }
  }
  mask.unclosed = open; // { ch, len, start } of a fence that never closed, or null
  return mask;
}

function parseDoc(md) {
  const lines = String(md || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const inFence = fenceMask(lines);
  let title = '';
  const preamble = [];
  const sections = [];
  let current = null;
  lines.forEach((line, i) => {
    if (!inFence[i] && !title && !current && /^#\s+/.test(line)) {
      title = line.replace(/^#\s+/, '').trim();
      return;
    }
    if (!inFence[i] && /^##\s+/.test(line)) {
      current = { heading: line.replace(/^##\s+/, '').trim(), lines: [] };
      sections.push(current);
      return;
    }
    (current ? current.lines : preamble).push(line);
  });
  return {
    title,
    preamble: trimBlank(preamble).join('\n'),
    sections: sections.map((s) => ({ heading: s.heading, body: trimBlank(s.lines).join('\n') })),
  };
}

function trimBlank(lines) {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
}

function serializeDoc(doc) {
  const parts = [];
  if (doc.title) parts.push(`# ${doc.title}`);
  if (doc.preamble) parts.push(doc.preamble);
  for (const s of doc.sections) {
    parts.push(s.body ? `## ${s.heading}\n\n${s.body}` : `## ${s.heading}`);
  }
  return parts.join('\n\n') + '\n';
}

function findSection(doc, heading) {
  const key = normalizeHeading(heading);
  return doc.sections.findIndex((s) => normalizeHeading(s.heading) === key);
}

/**
 * Apply one edit to a markdown string.
 * edit = { op: 'append' | 'replace' | 'insert_section', heading, content, after?, allowShrink? }
 *  - append: add content to the end of the section (create the section if missing).
 *  - replace: replace the section body. Guarded: if the new body is much shorter than the
 *    old one and allowShrink is not set, the edit is downgraded to an append so content is
 *    never silently lost (core product rule: compile, never summarize away).
 *  - insert_section: create a new section (after `after` heading if given, else at the end).
 *    If it already exists this behaves like append.
 * Returns { markdown, applied: {op, heading, downgraded?} }.
 */
function applyEdit(markdown, edit) {
  const doc = parseDoc(markdown);
  // One line only: a newline in a heading (model output, MCP clients) would inject extra headings.
  const heading = String(edit.heading || '').replace(/[\r\n]+/g, ' ').replace(/^#+\s*/, '').trim() || 'Notes';
  let content = String(edit.content || '').replace(/\r\n?/g, '\n').trim(); // CRLF from Windows clients/models
  // A model (or MCP client) that opens a code block and forgets to close it would otherwise pair with
  // the next fence further down the document and hide every heading in between: close it here.
  const open = fenceMask(content.split('\n')).unclosed;
  if (open) content += `\n${open.ch.repeat(open.len)}`;
  let op = edit.op || 'append';
  let downgraded = false;
  let idx = findSection(doc, heading);

  if (op === 'replace' && idx !== -1) {
    const oldBody = doc.sections[idx].body;
    if (!edit.allowShrink && oldBody.length > 200 && content.length < oldBody.length * 0.6) {
      op = 'append';
      downgraded = true;
    }
  }

  // The user scrapped everything a section said ("scrap the betrayal at the bridge"): a replace with
  // nothing left and allowShrink removes the section (History/undo keep it). Without allowShrink an empty
  // replace is never applied (see the shrink guard above and the callers' empty-content check).
  if (op === 'replace' && !content && edit.allowShrink === true) {
    if (idx === -1) return { markdown, applied: { op: 'none', heading } };
    const removed = doc.sections[idx].heading;
    doc.sections.splice(idx, 1);
    return { markdown: serializeDoc(doc), applied: { op: 'remove', heading: removed } };
  }

  if (idx === -1) {
    const section = { heading, body: content };
    const afterIdx = edit.after ? findSection(doc, String(edit.after).replace(/[\r\n]+/g, ' ')) : -1;
    if (afterIdx !== -1) doc.sections.splice(afterIdx + 1, 0, section);
    else doc.sections.push(section);
    return { markdown: serializeDoc(doc), applied: { op: 'insert_section', heading } };
  }

  if (op === 'replace') {
    doc.sections[idx].body = content;
  } else {
    const body = doc.sections[idx].body;
    doc.sections[idx].body = body ? `${body}\n\n${content}` : content;
    op = 'append';
  }
  return { markdown: serializeDoc(doc), applied: { op, heading: doc.sections[idx].heading, downgraded } };
}

function outline(markdown) {
  const doc = parseDoc(markdown);
  return doc.sections.map((s) => `- ${s.heading} (${s.body.length} chars)`).join('\n');
}

/** Context for the LLM: the whole doc if small enough, else outline + selected sections. */
function contextView(markdown, maxChars, sectionHints = []) {
  if (markdown.length <= maxChars) return { text: markdown, partial: false };
  const doc = parseDoc(markdown);
  const hints = sectionHints.map(normalizeHeading);
  const picked = doc.sections.filter((s) =>
    hints.some((h) => normalizeHeading(s.heading).includes(h) || h.includes(normalizeHeading(s.heading)))
  );
  let text = `# ${doc.title}\n\n[Document is large; showing outline and relevant sections only]\n\nOutline:\n${outline(markdown)}\n\n`;
  for (const s of picked) {
    if (text.length + s.body.length > maxChars) break;
    text += `## ${s.heading}\n\n${s.body}\n\n`;
  }
  return { text, partial: true };
}

const PRIO_RE = /\s*\[prio:\s*(high|medium|low)\]\s*$/i;

/** List items per section, for the card view: [{ section, items: [{ index, text, prio }] }]. */
function listItems(markdown) {
  return parseDoc(markdown).sections
    .map((s) => ({
      section: s.heading,
      items: (() => {
        const lines = s.body.split('\n');
        const fence = fenceMask(lines); // "- x" inside a code block is not a card
        const seen = new Map();
        return lines.filter((l, i) => !fence[i] && /^\s*[-*]\s+\S/.test(l)).map((l, index) => {
          const raw = l.replace(/^\s*[-*]\s+/, '');
          const m = PRIO_RE.exec(raw);
          const text = raw.replace(PRIO_RE, '');
          const nth = seen.get(text.trim()) || 0; // which of several same-text items (nested lists repeat)
          seen.set(text.trim(), nth + 1);
          return { index, nth, text, prio: m ? m[1].toLowerCase() : null };
        });
      })(),
    }))
    .filter((g) => g.items.length);
}

/**
 * Set (or clear with prio=null) the priority marker of one list item. The item is identified by section
 * heading + its text (not just the index), so a concurrent edit can't make us mark the wrong item.
 */
function setItemPriority(markdown, section, itemText, prio, nth = 0) {
  if (prio !== null && !['high', 'medium', 'low'].includes(prio)) throw Object.assign(new Error('prio must be high, medium, low or null'), { status: 400 });
  const doc = parseDoc(markdown);
  const idx = findSection(doc, section);
  if (idx === -1) throw Object.assign(new Error(`Section not found: ${section}`), { status: 404 });
  const lines = doc.sections[idx].body.split('\n');
  const want = String(itemText).trim();
  const fence = fenceMask(lines);
  // The nth item with this text (0 = first): same-text items under different parents are told apart.
  const matches = lines.map((l, i) => i).filter((i) => !fence[i] && /^\s*[-*]\s+/.test(lines[i]) && lines[i].replace(/^\s*[-*]\s+/, '').replace(PRIO_RE, '').trim() === want);
  const li = matches.length ? matches[Math.min(Math.max(0, nth), matches.length - 1)] : -1;
  if (li === -1) throw Object.assign(new Error('That item was not found (the document may have changed). Reload and try again.'), { status: 409 });
  const base = lines[li].replace(PRIO_RE, '');
  lines[li] = prio ? `${base} [prio: ${prio}]` : base;
  doc.sections[idx].body = lines.join('\n');
  return serializeDoc(doc);
}

/**
 * Move whole sections (by heading) from one document to another, verbatim. If the destination already has
 * a section with that heading, the moved body is appended to it. Returns { from, to, moved: [headings] }.
 */
function moveSections(fromMd, toMd, headings) {
  const src = parseDoc(fromMd);
  let to = toMd;
  const moved = [];
  for (const h of headings) {
    const i = findSection(src, h);
    if (i === -1) continue;
    const [sec] = src.sections.splice(i, 1);
    to = applyEdit(to, { op: 'append', heading: sec.heading, content: sec.body || '(empty section)' }).markdown;
    moved.push(sec.heading);
  }
  return { from: serializeDoc(src), to, moved };
}

module.exports = { fenceMask, parseDoc, serializeDoc, applyEdit, outline, contextView, normalizeHeading, listItems, setItemPriority, moveSections };
