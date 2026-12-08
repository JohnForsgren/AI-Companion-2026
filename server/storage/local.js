'use strict';
const { parseDoc } = require('../markdown');
const sectionsOf = (md) => parseDoc(md).sections.map((x) => x.heading).slice(0, 60);
// Local filesystem storage. Layout (under dataDir):
//   projects/<projectId>/project.json            { id, name, description, createdAt, updatedAt, docs: [{id,title,summary,updatedAt}] }
//   projects/<projectId>/docs/<docId>.md         compiled document (Markdown)
//   projects/<projectId>/history/<docId>/<ts>.md previous version, saved before every change
//   projects/<projectId>/transcripts/<date>.jsonl raw transcripts, append-only (never edited)
//   transcripts/<date>.jsonl                      raw transcripts not yet tied to a project
//   conversations/<sessionId>.json                recent chat turns per client session
// Same interface will be implemented by a Google Drive adapter (Milestone 2).

const fs = require('fs');
const path = require('path');

function slugify(s) {
  const slug = String(s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'item';
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Write via a temp file + rename, so a crash never leaves a half-written document. On Windows, the rename
 * fails with EPERM/EBUSY while another program (antivirus, OneDrive, an editor) briefly holds the target,
 * so it is retried for up to ~2 s before giving up. `renameImpl` is injectable for tests.
 */
function writeFileAtomic(file, data, { renameImpl = fs.renameSync, attempts = 8 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data);
  for (let i = 0; ; i++) {
    try {
      renameImpl(tmp, file);
      return;
    } catch (e) {
      if (!RETRY_CODES.has(e.code) || i >= attempts - 1) {
        try { fs.unlinkSync(tmp); } catch { /* best effort */ }
        throw e;
      }
      sleepSync(25 * 2 ** Math.min(i, 4));
    }
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

function safeId(id) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(id || ''))) throw Object.assign(new Error(`Invalid id: ${id}`), { status: 400 });
  return id;
}

function endsTorn(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (!size) return false;
    const b = Buffer.alloc(1);
    fs.readSync(fd, b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

class LocalStorage {
  constructor(dataDir) {
    this.dir = dataDir;
    fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  }

  _pdir(pid) {
    return path.join(this.dir, 'projects', safeId(pid));
  }

  listProjects() {
    const root = path.join(this.dir, 'projects');
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        try { return readJson(path.join(root, d.name, 'project.json'), null); } catch { return null; } // one corrupt project must not hide all others
      })
      .filter(Boolean)
      .map((p) => this._healOrphans(p))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  getProject(pid) {
    const p = readJson(path.join(this._pdir(pid), 'project.json'), null);
    if (!p) throw Object.assign(new Error(`Project not found: ${pid}`), { status: 404 });
    return this._healOrphans(p);
  }

  /**
   * A document file without an entry in project.json (crash between the two writes, or the MCP plugin
   * and the web server updating project.json at the same moment) is re-attached instead of being invisible.
   */
  _healOrphans(p) {
    let files = [];
    try { files = fs.readdirSync(path.join(this._pdir(p.id), 'docs')).filter((f) => /^[a-z0-9][a-z0-9-]{0,63}\.md$/.test(f)); } catch { return p; }
    const known = new Set(p.docs.map((d) => d.id));
    const orphans = files.map((f) => f.slice(0, -3)).filter((id) => !known.has(id));
    if (!orphans.length) return p;
    for (const id of orphans.sort()) {
      const file = path.join(this._pdir(p.id), 'docs', `${id}.md`);
      const text = fs.readFileSync(file, 'utf8');
      const title = (parseDoc(text).title || id.replace(/-/g, ' ')).slice(0, 120);
      const at = fs.statSync(file).mtime.toISOString();
      p.docs.push({ id, title, summary: '', createdAt: at, updatedAt: at, sections: sectionsOf(text), recovered: true });
    }
    try { this._saveProject(p); } catch { /* still returned healed; saved next time */ }
    return p;
  }

  hasProject(pid) {
    try {
      return fs.existsSync(path.join(this._pdir(pid), 'project.json'));
    } catch {
      return false;
    }
  }

  _saveProject(p) {
    p.updatedAt = new Date().toISOString();
    writeFileAtomic(path.join(this._pdir(p.id), 'project.json'), JSON.stringify(p, null, 2));
    return p;
  }

  createProject({ name, description = '' }) {
    if (!String(name || '').trim()) throw Object.assign(new Error('Project name required'), { status: 400 });
    const base = slugify(name);
    let id = base;
    for (let i = 2; this.hasProject(id); i++) id = `${base}-${i}`;
    const now = new Date().toISOString();
    return this._saveProject({ id, name: name.trim(), description, createdAt: now, updatedAt: now, docs: [] });
  }

  updateProject(pid, patch) {
    const p = this.getProject(pid);
    if (patch.name) p.name = String(patch.name).trim();
    if (patch.description !== undefined) p.description = String(patch.description);
    if (patch.instructions !== undefined) p.instructions = String(patch.instructions).slice(0, 4000);
    return this._saveProject(p);
  }

  listDocs(pid) {
    return this.getProject(pid).docs;
  }

  createDoc(pid, { title, summary = '', content }) {
    if (!String(title || '').trim()) throw Object.assign(new Error('Document title required'), { status: 400 });
    const p = this.getProject(pid);
    const base = slugify(title);
    let id = base;
    for (let i = 2; p.docs.some((d) => d.id === id); i++) id = `${base}-${i}`;
    const now = new Date().toISOString();
    const text = content || `# ${title.trim()}\n`;
    const meta = { id, title: title.trim(), summary, createdAt: now, updatedAt: now, sections: sectionsOf(text) };
    p.docs.push(meta);
    writeFileAtomic(path.join(this._pdir(pid), 'docs', `${id}.md`), text);
    this._saveProject(p);
    return meta;
  }

  getDoc(pid, docId) {
    const p = this.getProject(pid);
    const meta = p.docs.find((d) => d.id === docId);
    if (!meta) throw Object.assign(new Error(`Document not found: ${docId}`), { status: 404 });
    const content = fs.readFileSync(path.join(this._pdir(pid), 'docs', `${safeId(docId)}.md`), 'utf8');
    return { meta, content };
  }

  /** Save a new version; the previous version is kept in history/ first. */
  saveDoc(pid, docId, content, { summary } = {}) {
    const p = this.getProject(pid);
    const meta = p.docs.find((d) => d.id === docId);
    if (!meta) throw Object.assign(new Error(`Document not found: ${docId}`), { status: 404 });
    const file = path.join(this._pdir(pid), 'docs', `${safeId(docId)}.md`);
    let savedVersion = null;
    if (fs.existsSync(file)) {
      const prev = fs.readFileSync(file, 'utf8');
      if (prev === content && summary === undefined) return meta;
      const hdir = path.join(this._pdir(pid), 'history', docId);
      let t = new Date();
      while (fs.existsSync(path.join(hdir, `${stamp(t)}.md`))) t = new Date(t.getTime() + 1); // never overwrite an old version
      writeFileAtomic(path.join(hdir, `${stamp(t)}.md`), prev);
      savedVersion = `${stamp(t)}.md`;
    }
    writeFileAtomic(file, content);
    meta.updatedAt = new Date().toISOString();
    meta.sections = sectionsOf(content);
    if (summary !== undefined && summary !== null) meta.summary = String(summary);
    this._saveProject(p);
    // savedVersion = the history entry holding the content *before* this save (for undo).
    return { ...meta, savedVersion };
  }

  listHistory(pid, docId) {
    const dir = path.join(this._pdir(pid), 'history', safeId(docId));
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse();
  }

  _versionFile(pid, docId, version) {
    // Versions are timestamps produced by stamp(): 2026-12-07T21-30-00-000Z.md
    if (!/^\d{4}-\d{2}-\d{2}T[\d-]+Z\.md$/.test(String(version || ''))) throw Object.assign(new Error(`Invalid version: ${version}`), { status: 400 });
    const file = path.join(this._pdir(pid), 'history', safeId(docId), version);
    if (!fs.existsSync(file)) throw Object.assign(new Error(`Version not found: ${version}`), { status: 404 });
    return file;
  }

  getVersion(pid, docId, version) {
    return fs.readFileSync(this._versionFile(pid, docId, version), 'utf8');
  }

  /** Restore an old version. The current content is saved to history first, so a restore is itself undoable. */
  restoreVersion(pid, docId, version) {
    const content = this.getVersion(pid, docId, version);
    return this.saveDoc(pid, docId, content);
  }

  /** Raw transcripts are append-only. pid may be null (not yet assigned to a project). */
  appendTranscript(pid, entry) {
    const now = new Date();
    const record = { ts: now.toISOString(), ...entry };
    const dir = pid ? path.join(this._pdir(pid), 'transcripts') : path.join(this.dir, 'transcripts');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${now.toISOString().slice(0, 10)}.jsonl`);
    // A crash mid-append can leave a torn last line without '\n'; start on a fresh line so this record
    // is not glued onto it (which would make both unparseable and silently drop this one).
    fs.appendFileSync(file, (endsTorn(file) ? '\n' : '') + JSON.stringify(record) + '\n');
    return record;
  }

  listTranscripts(pid, limit = 200) {
    const dir = pid ? path.join(this._pdir(pid), 'transcripts') : path.join(this.dir, 'transcripts');
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort().reverse()) {
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).reverse();
      for (const l of lines) {
        try {
          out.push(JSON.parse(l));
        } catch {
          /* skip corrupt line */
        }
        if (out.length >= limit) return out;
      }
    }
    return out;
  }

  getConversation(sessionId) {
    return readJson(path.join(this.dir, 'conversations', `${safeId(sessionId)}.json`), { sessionId, turns: [] });
  }

  appendConversation(sessionId, turn, keep = 40) {
    const c = this.getConversation(sessionId);
    c.turns.push({ ts: new Date().toISOString(), ...turn });
    c.turns = c.turns.slice(-keep);
    writeFileAtomic(path.join(this.dir, 'conversations', `${safeId(sessionId)}.json`), JSON.stringify(c, null, 2));
    return c;
  }
}

module.exports = { LocalStorage, slugify, writeFileAtomic };
