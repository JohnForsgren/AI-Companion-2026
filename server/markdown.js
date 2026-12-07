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

function parseDoc(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  let title = '';
  const preamble = [];
  const sections = [];
  let current = null;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && !title && !current && /^#\s+/.test(line)) {
      title = line.replace(/^#\s+/, '').trim();
      continue;
    }
    if (!inFence && /^##\s+/.test(line)) {
      current = { heading: line.replace(/^##\s+/, '').trim(), lines: [] };
      sections.push(current);
      continue;
    }
    (current ? current.lines : preamble).push(line);
  }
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
  const heading = String(edit.heading || '').replace(/^#+\s*/, '').trim() || 'Notes';
  const content = String(edit.content || '').trim();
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

  if (idx === -1) {
    const section = { heading, body: content };
    const afterIdx = edit.after ? findSection(doc, edit.after) : -1;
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
      items: s.body.split('\n').map((l, i) => ({ l, i })).filter(({ l }) => /^\s*[-*]\s+\S/.test(l)).map(({ l }, index) => {
        const raw = l.replace(/^\s*[-*]\s+/, '');
        const m = PRIO_RE.exec(raw);
        return { index, text: raw.replace(PRIO_RE, ''), prio: m ? m[1].toLowerCase() : null };
      }),
    }))
    .filter((g) => g.items.length);
}

/**
 * Set (or clear with prio=null) the priority marker of one list item. The item is identified by section
 * heading + its text (not just the index), so a concurrent edit can't make us mark the wrong item.
 */
function setItemPriority(markdown, section, itemText, prio) {
  if (prio !== null && !['high', 'medium', 'low'].includes(prio)) throw Object.assign(new Error('prio must be high, medium, low or null'), { status: 400 });
  const doc = parseDoc(markdown);
  const idx = findSection(doc, section);
  if (idx === -1) throw Object.assign(new Error(`Section not found: ${section}`), { status: 404 });
  const lines = doc.sections[idx].body.split('\n');
  const want = String(itemText).trim();
  const li = lines.findIndex((l) => /^\s*[-*]\s+/.test(l) && l.replace(/^\s*[-*]\s+/, '').replace(PRIO_RE, '').trim() === want);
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

module.exports = { parseDoc, serializeDoc, applyEdit, outline, contextView, normalizeHeading, listItems, setItemPriority, moveSections };
