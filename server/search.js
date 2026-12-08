'use strict';
// Plain-text search and export over a storage (local or Drive). No LLM involved: instant and free.

/** Case- and Unicode-form-insensitive text for matching (decomposed "Å" from macOS/iOS files = typed "å"). */
const fold = (s) => String(s).normalize('NFC').toLowerCase();

/** At most `max` chars of `text` (NFC) around the match at `idx`, with … where it was cut. */
function snippet(text, idx, qlen, max) {
  const n = String(text).normalize('NFC');
  const lead = n.length - n.trimStart().length; // trim() shifts the match index
  const t = n.trim();
  if (t.length <= max) return t;
  const at = Math.max(0, idx - lead);
  const start = Math.max(0, Math.min(at - Math.floor((max - qlen) / 3), t.length - max));
  return `${start > 0 ? '…' : ''}${t.slice(start, start + max)}${start + max < t.length ? '…' : ''}`;
}

/** Search documents (and optionally transcripts). Returns [{kind, projectId, docId?, document?, section?, line|text, ts?}]. */
async function searchAll(storage, query, { projectId, includeTranscripts = true, limit = 60 } = {}) {
  const q = fold(String(query || '').trim());
  if (!q) throw Object.assign(new Error('Search text is required'), { status: 400 });
  const hits = [];
  for (const p of await storage.listProjects()) {
    if (projectId && p.id !== projectId) continue;
    for (const d of p.docs) {
      const { content } = await storage.getDoc(p.id, d.id);
      let section = '';
      for (const line of content.split('\n')) {
        if (/^##\s+/.test(line)) section = line.replace(/^##\s+/, '');
        const at = fold(line).indexOf(q);
        if (at !== -1) {
          hits.push({ kind: 'document', projectId: p.id, project: p.name, docId: d.id, document: d.title, section, line: snippet(line, at, q.length, 300) });
          if (hits.length >= limit) return hits;
        }
      }
    }
    if (includeTranscripts) {
      for (const e of await storage.listTranscripts(p.id, 2000)) {
        const at = fold(e.text).indexOf(q);
        if (at !== -1) {
          hits.push({ kind: 'transcript', projectId: p.id, project: p.name, ts: e.ts, text: snippet(e.text, at, q.length, 500) });
          if (hits.length >= limit) return hits;
        }
      }
    }
  }
  return hits;
}

/** One Markdown file with every document of a project (and optionally all raw transcripts). */
async function exportProject(storage, projectId, { includeTranscripts = false } = {}) {
  const p = await storage.getProject(projectId);
  const parts = [`<!-- AI Companion export: ${p.name}, ${new Date().toISOString()} -->`, `# ${p.name}`];
  if (p.description) parts.push(p.description);
  for (const d of p.docs) {
    const { content } = await storage.getDoc(projectId, d.id);
    // Demote headings one level so each document becomes a section of the export.
    parts.push(content.replace(/^(#{1,5})\s/gm, '#$1 ').trim());
  }
  if (includeTranscripts) {
    const entries = (await storage.listTranscripts(projectId, 100000)).filter((e) => e.source !== 'voice-raw').reverse();
    parts.push('## Raw transcripts (verbatim)');
    for (const e of entries) parts.push(`**${e.ts}** (${e.source || ''})\n\n${e.text}`);
  }
  return { filename: `${p.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'project'}.md`, markdown: parts.join('\n\n') + '\n' };
}


const STOPWORDS = new Set(('what that this with have from about there their would could should which when where your into than then them they were been does just like also what\'s '
  + 'show tell said say says list main some more much many very only other again want need make made know think thing things '
  + 'vad det den som har hade inte och eller från till med för att jag hon han vill kan ska skulle om när var hur sade sagt säga visa lista alla mycket').split(/\s+/));

/**
 * Sections of a project's documents (outside `excludeDocIds`) that share key terms with `text`: a cheap,
 * deterministic second look for questions, so an answer isn't limited to the documents the router picked.
 * Names (capitalised words) count double. Returns [{ docId, document, section, body, score }].
 */
async function relatedSections(storage, projectId, text, { excludeDocIds = [], maxChars = 6000, minScore = 2 } = {}) {
  const { parseDoc } = require('./markdown');
  const words = String(text).match(/[\p{L}\p{N}'’]+/gu) || [];
  const terms = new Map(); // term -> weight
  words.forEach((w, i) => {
    const t = fold(w).replace(/['’]s$/, '');
    const isName = i > 0 && /^\p{Lu}/u.test(w) && t.length >= 3;
    if ((t.length >= 4 || isName) && !STOPWORDS.has(t)) terms.set(t, Math.max(terms.get(t) || 0, isName ? 2 : 1));
  });
  if (!terms.size) return [];
  // A one-term question ("…about the tolls?") can only score 1: never ask for more than the question has.
  const need = Math.min(minScore, [...terms.values()].reduce((a, b) => a + b, 0));
  const p = await storage.getProject(projectId);
  const found = [];
  for (const d of p.docs) {
    if (excludeDocIds.includes(d.id)) continue;
    const { content } = await storage.getDoc(projectId, d.id);
    for (const sec of parseDoc(content).sections) {
      const hay = fold(`${sec.heading}\n${sec.body}`);
      let score = 0;
      for (const [t, w] of terms) if (hay.includes(t)) score += w;
      if (score >= need) found.push({ docId: d.id, document: d.title, section: sec.heading, body: sec.body, score });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const out = [];
  let used = 0;
  for (const f of found) {
    const size = f.body.length + f.section.length + f.document.length + 20;
    if (used + size > maxChars) continue;
    out.push(f);
    used += size;
  }
  return out;
}

/**
 * Open to-dos: every unticked checkbox ("- [ ] …", "1. [ ] …") in a project's documents (or all projects),
 * with its document and section, outside code blocks. No AI call. Meeting action items land here.
 */
async function openTodos(storage, { projectId, limit = 200 } = {}) {
  const items = [];
  for (const p of await storage.listProjects()) {
    if (projectId && p.id !== projectId) continue;
    for (const d of p.docs) {
      let content;
      try {
        ({ content } = await storage.getDoc(p.id, d.id));
      } catch (err) {
        // One missing/unreadable document (file gone, deleted meanwhile) must not hide every other to-do.
        // Real storage failures (Drive auth/network: they carry an HTTP status other than 404) still surface.
        if (err.status === 404 || (typeof err.code === 'string' && !err.status)) continue;
        throw err;
      }
      let section = '';
      let fence = null; // the opening fence (``` or ~~~); closed only by the same kind, like renderMarkdown in app.js
      for (const line of String(content).split(/\r\n|\r|\n/)) {
        const f = /^\s*(```|~~~)/.exec(line);
        if (!fence && f) { fence = f[1]; continue; }
        if (fence) { if (line.trim().startsWith(fence)) fence = null; continue; }
        if (/^#{2,3}\s+/.test(line)) section = line.replace(/^#+\s+/, '').trim();
        const m = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.*)$/.exec(line);
        if (m && m[1].trim()) {
          items.push({ projectId: p.id, project: p.name, docId: d.id, document: d.title, section, text: m[1].trim() });
          if (items.length >= limit) return items;
        }
      }
    }
  }
  return items;
}

module.exports = { searchAll, exportProject, relatedSections, openTodos };
