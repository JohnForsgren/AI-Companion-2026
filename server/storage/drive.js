'use strict';
const { parseDoc } = require('../markdown');
const sectionsOf = (md) => parseDoc(md).sections.map((x) => x.heading).slice(0, 60);
// Google Drive storage (drive.file scope). Same interface as LocalStorage, but async.
//
// Layout in the user's Drive (all files created by the app, so drive.file can see them):
//   AI Companion/                          root folder        appProperties {aicRoot: '1'}
//     <Project name>/                      project folder     {aicProject: <pid>}
//       project.json                       project metadata   {aicKind: 'project', aicProject: <pid>}
//       <Doc title>.md                     compiled document  {aicDoc: <docId>, aicProject: <pid>}
//       history/                           folder             {aicHistoryFolder: <pid>}
//         <docId> <stamp>.md               old versions       {aicHist: '<pid>/<docId>', aicVersion: '<stamp>.md'}
// Documents are plain Markdown files (readable in Drive, exact round-trip). Raw transcripts and chat turns
// stay LOCAL (delegated to LocalStorage): they are the safety copy and must work even when Drive is down.

const { slugify } = require('./local');
const { createLocks } = require('../lock');

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const MD = 'text/markdown';
const GDOC = 'application/vnd.google-apps.document';

function httpError(message, status) {
  return Object.assign(new Error(message), { status });
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function q(str) {
  return `'${String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

// Google reports most Drive problems as 403 with a machine-readable reason. Rate limits are retried;
// the rest become plain-language messages the user can act on (shown next to the reply in the app).
const RATE_LIMIT_REASONS = new Set(['userRateLimitExceeded', 'rateLimitExceeded', 'sharingRateLimitExceeded']);

function driveErrorReason(body) {
  try {
    const e = JSON.parse(body).error;
    return (e.errors && e.errors[0] && e.errors[0].reason) || (e.details && e.details[0] && e.details[0].reason) || e.status || '';
  } catch {
    return '';
  }
}

function driveErrorMessage(status, body) {
  const reason = driveErrorReason(body);
  if (reason === 'storageQuotaExceeded' || reason === 'quotaExceeded') {
    return 'Your Google Drive is full, so the document could not be saved there. Your words are safe in the transcript. Free up space in Drive (or buy more storage), then use "Check completeness" to add what is missing.';
  }
  if (reason === 'dailyLimitExceeded') return 'Google Drive\'s daily limit for this app was reached. Your words are safe in the transcript; try again tomorrow.';
  if (RATE_LIMIT_REASONS.has(reason) || status === 429) return 'Google Drive is busy (too many requests right now). Your words are safe in the transcript; try again in a minute.';
  if (['insufficientPermissions', 'insufficientFilePermissions', 'appNotAuthorizedToFile', 'forbidden', 'PERMISSION_DENIED', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'].includes(reason) || status === 403) {
    return 'Google Drive refused access to this file. The app can only open files it created itself; if you moved, shared or replaced it, reconnect Drive in Settings. Your words are safe in the transcript.';
  }
  if (status === 401) return 'Google Drive sign-in expired or was revoked. Reconnect Google Drive in Settings. Your words are safe in the transcript.';
  let msg = body;
  try { msg = JSON.parse(body).error.message; } catch { /* raw */ }
  return `Google Drive ${status}: ${String(msg || '').slice(0, 200)}`;
}

const gdocUrl = (id) => `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;

class DriveStorage {
  constructor({ auth, local, fetchImpl = globalThis.fetch }) {
    this.auth = auth;
    this.local = local;
    this.fetch = fetchImpl;
    this.rootId = null;
    this.projects = null; // pid -> { meta, folderId, metaFileId }
    this.content = new Map(); // fileId -> text, small cache of document bodies we wrote/read
    this.withLock = createLocks(); // serialize writes per project (project.json is read-modify-write)
  }

  async _call(url, init = {}, attempt = 0, forceToken = false) {
    const token = await this.auth.accessToken({ force: forceToken });
    const res = await this.fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
    if (res.status === 401 && attempt === 0) return this._call(url, init, 1, true); // token rejected: get a fresh one
    let body = null;
    if (res.status === 403) body = await res.text().catch(() => '');
    const rateLimited = res.status === 429 || (res.status === 403 && RATE_LIMIT_REASONS.has(driveErrorReason(body)));
    if ((rateLimited || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
      return this._call(url, init, attempt + 1);
    }
    if (!res.ok) {
      if (body === null) body = await res.text().catch(() => '');
      throw httpError(driveErrorMessage(res.status, body), res.status === 404 ? 404 : res.status === 507 ? 507 : 502);
    }
    return res;
  }

  async _list(query) {
    const files = [];
    let pageToken = '';
    do {
      const params = new URLSearchParams({ q: `${query} and trashed=false`, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,appProperties,parents)', pageSize: '1000', spaces: 'drive' });
      if (pageToken) params.set('pageToken', pageToken);
      const data = await (await this._call(`${API}/files?${params}`)).json();
      files.push(...(data.files || []));
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return files;
  }

  async _createFolder(name, parentId, appProperties) {
    const body = { name, mimeType: FOLDER, appProperties, ...(parentId ? { parents: [parentId] } : {}) };
    return (await this._call(`${API}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  }

  // fileMime: the type of the Drive file; a Google Doc (GDOC) is converted by Drive from the uploaded text.
  async _createFile(name, parentId, appProperties, text, mimeType = MD, fileMime = mimeType) {
    const boundary = `aic${Date.now()}${Math.random().toString(16).slice(2)}`;
    const meta = { name, mimeType: fileMime, parents: [parentId], appProperties };
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${text}\r\n--${boundary}--`;
    const f = await (await this._call(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body })).json();
    this.content.set(f.id, text);
    return f;
  }

  async _updateText(fileId, text, mimeType = MD) {
    await this._call(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': `${mimeType}; charset=UTF-8` }, body: text });
    this.content.set(fileId, text);
  }

  async _readText(fileId, { fresh = false } = {}) {
    if (!fresh && this.content.has(fileId)) return this.content.get(fileId);
    const text = await (await this._call(`${API}/files/${encodeURIComponent(fileId)}?alt=media`)).text();
    this.content.set(fileId, text);
    return text;
  }

  async _root() {
    if (this.rootId) return this.rootId;
    // Single flight: concurrent first calls (the app loads several endpoints at once) must not each
    // create an "AI Companion" folder on an empty Drive.
    if (!this.rootPromise) {
      this.rootPromise = (async () => {
        const found = await this._list(`appProperties has { key='aicRoot' and value='1' }`);
        return found.length ? found[0].id : (await this._createFolder('AI Companion', null, { aicRoot: '1' })).id;
      })().then((id) => { this.rootId = id; return id; }).finally(() => { this.rootPromise = null; });
    }
    return this.rootPromise;
  }

  /** Load all projects (one list call + one read per project). Cached; call with fresh=true to reload. */
  async _load(fresh = false) {
    // A fresh listing at most every LIST_TTL_MS: the router lists projects on every message, and each
    // project costs a Drive download. Our own writes update the cache directly; other devices' changes
    // show up within the TTL.
    if (this.projects && (!fresh || Date.now() - this.loadedAt < DriveStorage.LIST_TTL_MS)) return this.projects;
    await this._root();
    const startedAt = Date.now();
    const metas = await this._list(`appProperties has { key='aicKind' and value='project' }`);
    const map = new Map();
    let unreadable = 0;
    for (const f of metas) {
      try {
        const meta = JSON.parse(await this._readText(f.id, { fresh: true }));
        map.set(meta.id, { meta, metaFileId: f.id, folderId: (f.parents || [])[0] });
      } catch {
        unreadable += 1; // unreadable metadata file: skip rather than break the whole app
      }
    }
    this.unreadableProjects = unreadable;
    // Downloads take a while. A project written by this process meanwhile (a doc created or saved
    // while the listing ran) may have been downloaded in its OLD state: keep our in-memory entry for
    // it, or the next metadata write would drop that doc from project.json.
    for (const [pid, old] of this.projects || []) {
      if (old.writing > 0 || (old.writtenAt || 0) >= startedAt) map.set(pid, old);
    }
    this.projects = map;
    this.loadedAt = Date.now();
    return map;
  }

  async _entry(pid) {
    let e = (await this._load()).get(pid);
    if (!e) { this.loadedAt = 0; e = (await this._load(true)).get(pid); } // maybe created on another device
    if (!e) throw httpError(`Project not found: ${pid}`, 404);
    return e;
  }

  async _saveMeta(entry) {
    entry.meta.updatedAt = new Date().toISOString();
    entry.writing = (entry.writing || 0) + 1;
    try {
      await this._updateText(entry.metaFileId, JSON.stringify(entry.meta, null, 2), 'application/json');
    } finally {
      entry.writing -= 1;
      entry.writtenAt = Date.now();
    }
    // A listing may have replaced the cache while this write was in flight: what we just wrote is the
    // newest state, so it is the entry the cache must hold.
    if (this.projects && this.projects.get(entry.meta.id) !== entry) this.projects.set(entry.meta.id, entry);
    return entry.meta;
  }

  async listProjects() {
    return [...(await this._load(true)).values()].map((e) => e.meta).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  async hasProject(pid) {
    if ((await this._load()).has(pid)) return true;
    this.loadedAt = 0; // not known locally: check Drive for real (may be new from another device)
    return (await this._load(true)).has(pid);
  }

  async getProject(pid) {
    await this._healOnce(pid);
    return (await this._entry(pid)).meta;
  }

  /**
   * Once per project and process: a document file in the project's folder without an entry in
   * project.json (a crash between the two writes, or another device/process writing project.json at
   * the same moment) is re-attached instead of staying invisible. Same idea as LocalStorage._healOrphans.
   */
  async _healOnce(pid) {
    this.healed = this.healed || new Set();
    if (this.healed.has(pid)) return;
    this.healed.add(pid);
    try {
      await this.withLock(pid, async () => {
        const e = await this._entry(pid);
        const known = new Set(e.meta.docs.map((d) => d.id));
        const files = (await this._list(`appProperties has { key='aicProject' and value=${q(pid)} }`))
          .filter((f) => f.appProperties && f.appProperties.aicDoc && !known.has(f.appProperties.aicDoc) && (f.parents || []).includes(e.folderId));
        if (!files.length) return;
        for (const f of files.sort((a, b) => String(a.modifiedTime).localeCompare(String(b.modifiedTime)))) {
          const id = f.appProperties.aicDoc;
          if (known.has(id)) continue; // two files claim the same id: keep the first
          known.add(id);
          const text = await this._readText(f.id, { fresh: true });
          const at = f.modifiedTime || new Date().toISOString();
          const title = (parseDoc(text).title || String(f.name || id).replace(/\.md$/, '')).slice(0, 120);
          e.meta.docs.push({ id, title, summary: '', createdAt: at, updatedAt: at, fileId: f.id, sections: sectionsOf(text), recovered: true });
        }
        await this._saveMeta(e);
      });
    } catch {
      this.healed.delete(pid); // try again next time; healing must never break reading a project
    }
  }

  createProject(opts) {
    return this.withLock('__projects__', () => this._createProject(opts));
  }

  async _createProject({ name, description = '' }) {
    if (!String(name || '').trim()) throw httpError('Project name required', 400);
    this.loadedAt = 0;
    const map = await this._load(true);
    // A project.json we couldn't read might hold the id we'd pick: two projects with one id would make
    // one of them vanish from every listing. Better to ask for a retry.
    if (this.unreadableProjects) throw httpError('Google Drive could not read one of your projects just now, so no new project was created. Try again in a moment; your words are saved in Transcripts.', 503);
    const base = slugify(name);
    let id = base;
    for (let i = 2; map.has(id); i++) id = `${base}-${i}`;
    const root = await this._root();
    const folder = await this._createFolder(name.trim(), root, { aicProject: id });
    const now = new Date().toISOString();
    const meta = { id, name: name.trim(), description, createdAt: now, updatedAt: now, docs: [] };
    const f = await this._createFile('project.json', folder.id, { aicKind: 'project', aicProject: id }, JSON.stringify(meta, null, 2), 'application/json');
    map.set(id, { meta, metaFileId: f.id, folderId: folder.id });
    return meta;
  }

  updateProject(pid, patch) {
    return this.withLock(pid, () => this._updateProject(pid, patch));
  }

  async _updateProject(pid, patch) {
    const e = await this._entry(pid);
    if (patch.name) e.meta.name = String(patch.name).trim();
    if (patch.description !== undefined) e.meta.description = String(patch.description);
    if (patch.instructions !== undefined) e.meta.instructions = String(patch.instructions).slice(0, 4000);
    return this._saveMeta(e);
  }

  async listDocs(pid) {
    await this._healOnce(pid);
    return (await this._entry(pid)).meta.docs;
  }

  async createDoc(pid, opts) {
    // Adopt orphaned doc files first, so a new doc never takes the id of one (it would stay hidden).
    await this._healOnce(pid);
    return this.withLock(pid, () => this._createDoc(pid, opts));
  }

  async _createDoc(pid, { title, summary = '', content }) {
    if (!String(title || '').trim()) throw httpError('Document title required', 400);
    const e = await this._entry(pid);
    const base = slugify(title);
    let id = base;
    for (let i = 2; e.meta.docs.some((d) => d.id === id); i++) id = `${base}-${i}`;
    const now = new Date().toISOString();
    const text = content || `# ${title.trim()}\n`;
    const f = await this._createFile(`${title.trim()}.md`, e.folderId, { aicDoc: id, aicProject: pid }, text);
    const meta = { id, title: title.trim(), summary, createdAt: now, updatedAt: now, fileId: f.id, sections: sectionsOf(text) };
    e.meta.docs.push(meta);
    await this._saveMeta(e);
    return meta;
  }

  async _docMeta(pid, docId) {
    const e = await this._entry(pid);
    const meta = e.meta.docs.find((d) => d.id === docId);
    if (!meta) throw httpError(`Document not found: ${docId}`, 404);
    return { e, meta };
  }

  /**
   * Read a document's file. If it was deleted or trashed in Drive, recreate it from the last content we
   * saw (or the newest history version) instead of failing; never silently return empty content.
   */
  async _readDoc(e, meta) {
    try {
      return await this._readText(meta.fileId, { fresh: true });
    } catch (err) {
      if (err.status !== 404) throw err;
      let text = this.content.get(meta.fileId);
      if (text === undefined) {
        const versions = await this._list(`appProperties has { key='aicHist' and value=${q(`${e.meta.id}/${meta.id}`)} }`);
        const newest = versions.sort((a, b) => String(b.appProperties.aicVersion).localeCompare(String(a.appProperties.aicVersion)))[0];
        if (newest) text = await this._readText(newest.id, { fresh: true });
      }
      if (text === undefined) throw httpError(`"${meta.title}" was deleted in Google Drive and no copy is available. Restore it from Drive's trash.`, 410);
      const f = await this._createFile(`${meta.title}.md`, e.folderId, { aicDoc: meta.id, aicProject: e.meta.id }, text);
      meta.fileId = f.id;
      meta.recreatedAt = new Date().toISOString();
      await this._saveMeta(e);
      return text;
    }
  }

  async getDoc(pid, docId) {
    const { meta } = await this._docMeta(pid, docId);
    // Always read fresh: the user may have edited the .md in Drive or on another device.
    try {
      return { meta, content: await this._readText(meta.fileId, { fresh: true }) };
    } catch (err) {
      if (err.status !== 404) throw err;
    }
    // Deleted in Drive: recreate it under the project lock, like saves do, so a read and a save of the
    // same deleted doc can't each create a file (the save's words would end up in a file nobody reads).
    return this.withLock(pid, async () => {
      const { e, meta: m } = await this._docMeta(pid, docId);
      return { meta: m, content: await this._readDoc(e, m) };
    });
  }

  async _historyFolder(e) {
    if (e.historyFolderId) return e.historyFolderId;
    const found = await this._list(`appProperties has { key='aicHistoryFolder' and value=${q(e.meta.id)} }`);
    e.historyFolderId = found.length ? found[0].id : (await this._createFolder('history', e.folderId, { aicHistoryFolder: e.meta.id })).id;
    return e.historyFolderId;
  }

  saveDoc(pid, docId, content, opts = {}) {
    return this.withLock(pid, () => this._saveDoc(pid, docId, content, opts));
  }

  async _saveDoc(pid, docId, content, { summary } = {}) {
    const { e, meta } = await this._docMeta(pid, docId);
    const prev = await this._readDoc(e, meta);
    if (prev === content && summary === undefined) return { ...meta, savedVersion: null };
    let savedVersion = null;
    if (prev !== content) {
      // Strictly increasing version names, even for several saves within one millisecond.
      let t = Date.now();
      if (t <= (this.lastVersionMs || 0)) t = this.lastVersionMs + 1;
      this.lastVersionMs = t;
      const version = `${stamp(new Date(t))}.md`;
      await this._createFile(`${docId} ${version}`, await this._historyFolder(e), { aicHist: `${pid}/${docId}`, aicVersion: version }, prev);
      savedVersion = version;
      await this._updateText(meta.fileId, content);
    }
    meta.updatedAt = new Date().toISOString();
    meta.sections = sectionsOf(content);
    if (summary !== undefined && summary !== null) meta.summary = String(summary);
    await this._saveMeta(e);
    return { ...meta, savedVersion };
  }

  async _versions(pid, docId) {
    await this._docMeta(pid, docId);
    return this._list(`appProperties has { key='aicHist' and value=${q(`${pid}/${docId}`)} }`);
  }

  async listHistory(pid, docId) {
    return (await this._versions(pid, docId)).map((f) => f.appProperties.aicVersion).sort().reverse();
  }

  async getVersion(pid, docId, version) {
    if (!/^\d{4}-\d{2}-\d{2}T[\d-]+Z\.md$/.test(String(version || ''))) throw httpError(`Invalid version: ${version}`, 400);
    const f = (await this._versions(pid, docId)).find((x) => x.appProperties.aicVersion === version);
    if (!f) throw httpError(`Version not found: ${version}`, 404);
    return this._readText(f.id);
  }

  /**
   * Export a document as a Google Doc (for reading and sharing; a one-way snapshot, edits in the Google Doc
   * don't come back). Drive converts the Markdown. The same Google Doc is updated on later exports; if it
   * was deleted, a new one is made. Returns { url, fileId, created }.
   */
  async exportGoogleDoc(pid, docId) {
    return this.withLock(pid, async () => {
      const { e, meta } = await this._docMeta(pid, docId);
      const text = await this._readDoc(e, meta);
      if (meta.exportFileId) {
        try {
          await this._call(`${UPLOAD}/files/${encodeURIComponent(meta.exportFileId)}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': `${MD}; charset=UTF-8` }, body: text });
          return { fileId: meta.exportFileId, url: gdocUrl(meta.exportFileId), created: false };
        } catch (err) {
          if (err.status !== 404) throw err; // deleted in Drive: make a new one below
        }
      }
      const f = await this._createFile(`${meta.title} (Google Doc)`, e.folderId, { aicExportOf: docId, aicProject: pid }, text, MD, GDOC);
      this.content.delete(f.id); // the stored file is the converted Doc, not this text
      meta.exportFileId = f.id;
      await this._saveMeta(e);
      return { fileId: f.id, url: gdocUrl(f.id), created: true };
    });
  }

  async restoreVersion(pid, docId, version) {
    return this.saveDoc(pid, docId, await this.getVersion(pid, docId, version));
  }

  // Raw transcripts and conversations stay local (safety copy, works offline).
  appendTranscript(pid, entry) { return this.local.appendTranscript(pid, entry); }
  listTranscripts(pid, limit) { return this.local.listTranscripts(pid, limit); }
  getConversation(sessionId) { return this.local.getConversation(sessionId); }
  appendConversation(sessionId, turn, keep) { return this.local.appendConversation(sessionId, turn, keep); }
}

DriveStorage.LIST_TTL_MS = 30 * 1000;

module.exports = { DriveStorage };
