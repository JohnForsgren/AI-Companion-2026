'use strict';
// Plain-text search and export over a storage (local or Drive). No LLM involved: instant and free.

/** Search documents (and optionally transcripts). Returns [{kind, projectId, docId?, document?, section?, line|text, ts?}]. */
async function searchAll(storage, query, { projectId, includeTranscripts = true, limit = 60 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) throw Object.assign(new Error('Search text is required'), { status: 400 });
  const hits = [];
  for (const p of await storage.listProjects()) {
    if (projectId && p.id !== projectId) continue;
    for (const d of p.docs) {
      const { content } = await storage.getDoc(p.id, d.id);
      let section = '';
      for (const line of content.split('\n')) {
        if (/^##\s+/.test(line)) section = line.replace(/^##\s+/, '');
        if (line.toLowerCase().includes(q)) {
          hits.push({ kind: 'document', projectId: p.id, project: p.name, docId: d.id, document: d.title, section, line: line.trim().slice(0, 300) });
          if (hits.length >= limit) return hits;
        }
      }
    }
    if (includeTranscripts) {
      for (const e of await storage.listTranscripts(p.id, 2000)) {
        if (String(e.text).toLowerCase().includes(q)) {
          hits.push({ kind: 'transcript', projectId: p.id, project: p.name, ts: e.ts, text: String(e.text).slice(0, 500) });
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

module.exports = { searchAll, exportProject };
