'use strict';
// HTTP server: static PWA + JSON API. Zero dependencies.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('./config');
const { LocalStorage } = require('./storage/local');
const { UsageLog } = require('./usage');
const { createOpenAI } = require('./openai');
const { createAgent, docRev } = require('./agent');
const { DriveStorage } = require('./storage/drive');
const { createGoogleAuth } = require('./google/auth');
const { importFile } = require('./importers');
const { searchAll, exportProject, openTodos } = require('./search');
const { markdownToDocx } = require('./docx-export');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // OpenAI transcription limit
const MAX_JSON_BYTES = 2 * 1024 * 1024;

function readBody(req, limit) {
  // Over the limit: keep reading (and discarding) so the client gets a real 413 answer. Destroying the
  // socket instead looks like "server unreachable" to the app, whose offline outbox would then retry the
  // same oversized request forever. Only a wildly oversized upload is cut off.
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const tooLarge = () => Object.assign(new Error(`Request too large (max ${Math.round(limit / 1048576)} MB)`), { status: 413 });
    req.on('data', (c) => {
      size += c.length;
      if (size > limit * 4) { reject(tooLarge()); req.destroy(); return; }
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => (size > limit ? reject(tooLarge()) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req, MAX_JSON_BYTES);
  if (!buf.length) return {};
  let v;
  try {
    v = JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
  // Every route expects an object; `null`, arrays or numbers are client errors, not 500 TypeErrors.
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('JSON body must be an object'), { status: 400 });
  return v;
}

// decodeURIComponent throws URIError on a malformed escape ("%E0%A4%A"); that is a bad request.
function decodePart(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw Object.assign(new Error('Malformed URL'), { status: 400 });
  }
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function tokenOk(req, token) {
  if (!token) return true;
  const given = String(req.headers['x-app-token'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Copy all local projects/documents into Drive. Skips projects whose name already exists there. */
async function importLocalIntoDrive(local, drive) {
  const existing = new Set((await drive.listProjects()).map((p) => p.name.toLowerCase()));
  const out = { projects: 0, docs: 0, skipped: [] };
  for (const p of local.listProjects()) {
    if (existing.has(p.name.toLowerCase())) { out.skipped.push(p.name); continue; }
    const np = await drive.createProject({ name: p.name, description: p.description });
    out.projects += 1;
    for (const d of p.docs) {
      const { content } = local.getDoc(p.id, d.id);
      await drive.createDoc(np.id, { title: d.title, summary: d.summary, content });
      out.docs += 1;
    }
  }
  return out;
}

/**
 * Spelling hint for the transcriber: names the user is likely to say. The current project's section
 * headings come first (characters, places, features: "Jessica", "Maud", "Brand kits"), then its document
 * titles, then other projects' names. Deduplicated and kept well under the prompt limit.
 */
async function transcriptionVocabulary(storage, projectId) {
  const out = [];
  const add = (x) => {
    const t = String(x || '').replace(/\s+/g, ' ').trim();
    if (t && t.length <= 60 && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const projects = await storage.listProjects();
  const current = projectId && projects.find((p) => p.id === projectId);
  if (current) {
    add(current.name);
    for (const d of current.docs) for (const h of d.sections || []) add(h.replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · /, '')); // meeting headings: drop the date
    for (const d of current.docs) add(d.title);
  }
  for (const p of projects) { add(p.name); if (!current) for (const d of p.docs) add(d.title); }
  let text = '';
  for (const t of out) {
    if (text.length + t.length + 2 > 700) break;
    text += (text ? ', ' : '') + t;
  }
  return text;
}

function createApp({ config, storage, llm, agent, google, localStorage, usage = null }) {
  const publicDir = path.join(config.root, 'public');

  // Idempotent messages: the client sends its own id with each message. If the connection drops while a
  // long message is processing, the phone resends it (Retry or the offline outbox); the resend then gets
  // the original result, or waits for the one still running, instead of compiling the content twice.
  const recent = new Map(); // clientMsgId -> { promise, at }
  const RECENT_TTL_MS = 60 * 60 * 1000;
  // clientMsgId -> what the agent is doing right now (GET /api/progress/:id, polled by the client).
  const progress = new Map();
  function handleOnce(body) {
    const id = typeof body.clientMsgId === 'string' && /^[\w-]{6,80}$/.test(body.clientMsgId) ? body.clientMsgId : null;
    if (!id) return agent.handleMessage(body);
    const now = Date.now();
    for (const [k, v] of recent) if (now - v.at > RECENT_TTL_MS || recent.size > 500) recent.delete(k); else break; // oldest first
    const hit = recent.get(id);
    if (hit) return hit.promise.then((r) => ({ ...r, deduplicated: true }));
    for (const [k, v] of progress) if (now - v.at > RECENT_TTL_MS) progress.delete(k);
    const promise = agent.handleMessage(body, { onProgress: (text) => progress.set(id, { text: String(text).slice(0, 200), at: Date.now() }) });
    promise.then(() => progress.delete(id), () => progress.delete(id));
    recent.set(id, { promise, at: now });
    promise.catch(() => recent.delete(id)); // a failed message may be retried for real
    return promise;
  }

  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
    const m = req.method;

    if (parts[1] === 'health' && m === 'GET') {
      return send(res, 200, {
        ok: true,
        openaiConfigured: llm.configured(),
        authRequired: Boolean(config.appToken),
        models: { chat: config.openai.chatModel, transcribe: config.openai.transcribeModel },
        storage: { mode: config.storage, googleConfigured: Boolean(google && google.configured()), driveConnected: Boolean(google && google.connected()) },
      });
    }
    if (!tokenOk(req, config.appToken)) return send(res, 401, { error: 'Missing or wrong access token (set it in the app settings).' });

    if (parts[1] === 'google' && google) {
      if (parts[2] === 'auth-url' && m === 'GET') return send(res, 200, { url: google.authUrl() });
      if (parts[2] === 'disconnect' && m === 'POST') { await google.disconnect(); return send(res, 200, { ok: true }); }
      if (parts[2] === 'import-local' && m === 'POST') {
        if (config.storage !== 'drive') return send(res, 400, { error: 'Set STORAGE=drive in .env first.' });
        return send(res, 200, await importLocalIntoDrive(localStorage, storage));
      }
    }

    if (parts[1] === 'transcribe' && m === 'POST') {
      const audio = await readBody(req, MAX_AUDIO_BYTES);
      if (audio.length < 100) return send(res, 400, { error: 'No audio received' });
      const mimeType = String(req.headers['content-type'] || 'audio/webm');
      const vocab = await transcriptionVocabulary(storage, url.searchParams.get('projectId'));
      const text = await llm.transcribe(audio, { mimeType, prompt: vocab ? `Names that may appear: ${vocab}.` : undefined });
      // Raw transcript is stored again (with context) when the message is sent; this keeps a copy even if it is never sent.
      await storage.appendTranscript(null, { source: 'voice-raw', sessionId: url.searchParams.get('sessionId') || null, text, bytes: audio.length });
      return send(res, 200, { text });
    }

    if (parts[1] === 'speak' && m === 'POST') {
      const body = await readJsonBody(req);
      const audio = await llm.speak(body.text);
      const type = audio.subarray(0, 4).toString('latin1') === 'RIFF' ? 'audio/wav' : 'audio/mpeg';
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
      return res.end(audio);
    }

    if (parts[1] === 'usage' && m === 'GET') {
      return send(res, 200, usage ? usage.summary() : { month: null, estimateUsd: null, byModel: {}, estimated: true });
    }

    if (parts[1] === 'progress' && parts.length === 3 && m === 'GET') {
      const p = progress.get(parts[2]);
      return send(res, 200, { text: p ? p.text : null });
    }

    if (parts[1] === 'message' && m === 'POST') {
      const body = await readJsonBody(req);
      return send(res, 200, await handleOnce(body));
    }

    if (parts[1] === 'projects') {
      if (parts.length === 2 && m === 'GET') return send(res, 200, { projects: await storage.listProjects() });
      if (parts.length === 2 && m === 'POST') {
        const body = await readJsonBody(req);
        return send(res, 201, await storage.createProject(body));
      }
      const pid = parts[2];
      if (parts.length === 3 && m === 'GET') return send(res, 200, await storage.getProject(pid));
      if (parts.length === 3 && m === 'PATCH') return send(res, 200, await storage.updateProject(pid, await readJsonBody(req)));
      if (parts[3] === 'export' && m === 'GET') {
        const { filename, markdown } = await exportProject(storage, pid, { includeTranscripts: url.searchParams.get('transcripts') === '1' });
        if (url.searchParams.get('format') === 'docx') {
          const docx = markdownToDocx(markdown, { title: filename.replace(/\.md$/, '') });
          const name = filename.replace(/\.md$/, '.docx');
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Length': docx.length, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' });
          return res.end(docx);
        }
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`, 'Cache-Control': 'no-store' });
        return res.end(markdown);
      }
      if (parts[3] === 'import' && m === 'POST') {
        const buf = await readBody(req, 15 * 1024 * 1024);
        const { title, markdown } = importFile(url.searchParams.get('filename'), buf);
        const meta = await storage.createDoc(pid, { title, content: markdown });
        return send(res, 201, meta);
      }
      if (parts[3] === 'audit' && m === 'POST') return send(res, 200, await agent.auditProject(pid));
      if (parts[3] === 'edit' && m === 'POST') return send(res, 200, await agent.applyUserEdit(pid, await readJsonBody(req)));
      if (parts[3] === 'transcripts' && m === 'GET') return send(res, 200, { entries: await storage.listTranscripts(pid, Number(url.searchParams.get('limit')) || 200) });
      if (parts[3] === 'docs') {
        if (parts.length === 4 && m === 'POST') {
          const body = await readJsonBody(req);
          return send(res, 201, await storage.createDoc(pid, body));
        }
        const docId = parts[4];
        if (parts.length === 6 && parts[5] === 'check-unsure' && m === 'POST') return send(res, 200, await agent.checkUnsure(pid, docId));
        if (parts.length === 6 && parts[5] === 'accept-unsure' && m === 'POST') return send(res, 200, await agent.acceptUnsure(pid, docId, await readJsonBody(req)));
        if (parts.length === 5 && m === 'GET') {
          const doc = await storage.getDoc(pid, docId);
          return send(res, 200, { ...doc, rev: docRev(doc.content) });
        }
        if (parts.length === 5 && m === 'PUT') {
          const body = await readJsonBody(req);
          return send(res, 200, await agent.saveDocManual(pid, docId, body));
        }
        if (parts[5] === 'history' && parts.length === 6 && m === 'GET') return send(res, 200, { versions: await storage.listHistory(pid, docId) });
        if (parts[5] === 'history' && parts.length === 7 && m === 'GET') return send(res, 200, { version: parts[6], content: await storage.getVersion(pid, docId, decodePart(parts[6])) });
        if (parts.length === 6 && parts[5] === 'export' && m === 'GET') {
          // One document as a Word file (the project export above covers all documents).
          const doc = await storage.getDoc(pid, docId);
          const title = String((doc.meta && doc.meta.title) || doc.title || 'document');
          const name = `${title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'document'}.docx`;
          const docx = markdownToDocx(doc.content, { title });
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Length': docx.length, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' });
          return res.end(docx);
        }
        if (parts[5] === 'export-gdoc' && m === 'POST') {
          if (typeof storage.exportGoogleDoc !== 'function') return send(res, 400, { error: 'Export as Google Doc needs Google Drive storage (Settings → Where documents are saved).' });
          return send(res, 200, await storage.exportGoogleDoc(pid, docId));
        }
        if (parts[5] === 'reorganize' && m === 'POST') return send(res, 200, await agent.reorganizeDoc(pid, docId));
        if (parts[5] === 'priority' && m === 'POST') return send(res, 200, await agent.setPriority(pid, docId, await readJsonBody(req)));
        if (parts[5] === 'restore' && m === 'POST') {
          const body = await readJsonBody(req);
          return send(res, 200, await agent.restoreDocVersion(pid, docId, body.version));
        }
      }
    }
    if (parts[1] === 'search' && m === 'GET') {
      return send(res, 200, { hits: await searchAll(storage, url.searchParams.get('q'), { projectId: url.searchParams.get('projectId') || undefined }) });
    }
    if (parts[1] === 'todos' && m === 'GET') return send(res, 200, { items: await openTodos(storage, { projectId: url.searchParams.get('projectId') || undefined }) });
    if (parts[1] === 'transcripts' && m === 'GET') return send(res, 200, { entries: await storage.listTranscripts(null, Number(url.searchParams.get('limit')) || 200) });

    return send(res, 404, { error: 'Not found' });
  }

  function serveStatic(req, res, url) {
    let rel = decodePart(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('Not found');
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  return async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (url.pathname === '/auth/google/callback' && google) {
        // Google redirects the browser here after consent. No app token on this request (it's a top-level
        // navigation); it is protected by the single-use OAuth state instead.
        let err = url.searchParams.get('error');
        if (!err) {
          try {
            await google.handleCallback(url.searchParams.get('code'), url.searchParams.get('state'));
          } catch (e) {
            err = e.message;
          }
        }
        res.writeHead(302, { Location: err ? `/?drive_error=${encodeURIComponent(err)}` : '/?drive=connected' });
        return res.end();
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
      return serveStatic(req, res, url);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname}:`, e.message);
      if (!res.headersSent) send(res, status, { error: e.message || 'Server error' });
    }
  };
}

function isLoopback(host) {
  return ['127.0.0.1', 'localhost', '::1'].includes(String(host));
}

function start(overrides = {}) {
  const config = loadConfig(overrides);
  const localStorage = new LocalStorage(config.dataDir);
  const google = createGoogleAuth({ ...config.google, tokenFile: path.join(config.dataDir, 'google-tokens.json') });
  const storage = config.storage === 'drive' ? new DriveStorage({ auth: google, local: localStorage }) : localStorage;
  const usage = new UsageLog(config.dataDir, { env: config.prices });
  const llm = createOpenAI(config.openai, globalThis.fetch, { onUsage: (e) => usage.record(e) });
  const agent = createAgent({ storage, llm, config });
  const server = http.createServer(createApp({ config, storage, llm, agent, google, localStorage, usage }));
  if (!isLoopback(config.host) && !config.appToken) {
    // Refuse rather than warn: anyone on the network could otherwise spend the owner's OpenAI credit
    // and read all documents.
    console.error(`Refusing to start: HOST=${config.host} makes the app reachable from other devices, but APP_TOKEN is empty. Set APP_TOKEN in .env (any long random text), or use HOST=127.0.0.1.`);
    process.exitCode = 1;
    return null;
  }
  server.listen(config.port, config.host, () => {
    console.log(`AI Companion running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    console.log(`Storage: ${config.storage === 'drive' ? `Google Drive (${google.connected() ? 'connected' : 'NOT connected yet: open the app to connect'})` : 'local (data/ folder)'}`);
    if (!llm.configured()) console.log('Note: OPENAI_API_KEY is not set yet. Copy .env.example to .env and add your key.');
  });
  return server;
}

if (require.main === module) start();

module.exports = { transcriptionVocabulary, createApp, start, importLocalIntoDrive, isLoopback };
