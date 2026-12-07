'use strict';
// HTTP server: static PWA + JSON API. Zero dependencies.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('./config');
const { LocalStorage } = require('./storage/local');
const { createOpenAI } = require('./openai');
const { createAgent } = require('./agent');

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
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error(`Request too large (max ${Math.round(limit / 1048576)} MB)`), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req, MAX_JSON_BYTES);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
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

function createApp({ config, storage, llm, agent }) {
  const publicDir = path.join(config.root, 'public');

  async function api(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
    const m = req.method;

    if (parts[1] === 'health' && m === 'GET') {
      return send(res, 200, { ok: true, openaiConfigured: llm.configured(), authRequired: Boolean(config.appToken), models: { chat: config.openai.chatModel, transcribe: config.openai.transcribeModel } });
    }
    if (!tokenOk(req, config.appToken)) return send(res, 401, { error: 'Missing or wrong access token (set it in the app settings).' });

    if (parts[1] === 'transcribe' && m === 'POST') {
      const audio = await readBody(req, MAX_AUDIO_BYTES);
      if (audio.length < 100) return send(res, 400, { error: 'No audio received' });
      const mimeType = String(req.headers['content-type'] || 'audio/webm');
      // Names of projects/docs help the transcriber spell them correctly.
      const vocab = storage.listProjects().flatMap((p) => [p.name, ...p.docs.map((d) => d.title)]).slice(0, 60).join(', ');
      const text = await llm.transcribe(audio, { mimeType, prompt: vocab ? `Names that may appear: ${vocab}.` : undefined });
      // Raw transcript is stored again (with context) when the message is sent; this keeps a copy even if it is never sent.
      storage.appendTranscript(null, { source: 'voice-raw', sessionId: url.searchParams.get('sessionId') || null, text, bytes: audio.length });
      return send(res, 200, { text });
    }

    if (parts[1] === 'message' && m === 'POST') {
      const body = await readJsonBody(req);
      const result = await agent.handleMessage(body);
      return send(res, 200, result);
    }

    if (parts[1] === 'projects') {
      if (parts.length === 2 && m === 'GET') return send(res, 200, { projects: storage.listProjects() });
      if (parts.length === 2 && m === 'POST') {
        const body = await readJsonBody(req);
        return send(res, 201, storage.createProject(body));
      }
      const pid = parts[2];
      if (parts.length === 3 && m === 'GET') return send(res, 200, storage.getProject(pid));
      if (parts.length === 3 && m === 'PATCH') return send(res, 200, storage.updateProject(pid, await readJsonBody(req)));
      if (parts[3] === 'transcripts' && m === 'GET') return send(res, 200, { entries: storage.listTranscripts(pid, Number(url.searchParams.get('limit')) || 200) });
      if (parts[3] === 'docs') {
        if (parts.length === 4 && m === 'POST') {
          const body = await readJsonBody(req);
          return send(res, 201, storage.createDoc(pid, body));
        }
        const docId = parts[4];
        if (parts.length === 5 && m === 'GET') return send(res, 200, storage.getDoc(pid, docId));
        if (parts.length === 5 && m === 'PUT') {
          const body = await readJsonBody(req);
          if (typeof body.content !== 'string') return send(res, 400, { error: 'content (string) required' });
          return send(res, 200, storage.saveDoc(pid, docId, body.content));
        }
        if (parts[5] === 'history' && parts.length === 6 && m === 'GET') return send(res, 200, { versions: storage.listHistory(pid, docId) });
        if (parts[5] === 'history' && parts.length === 7 && m === 'GET') return send(res, 200, { version: parts[6], content: storage.getVersion(pid, docId, decodeURIComponent(parts[6])) });
        if (parts[5] === 'restore' && m === 'POST') {
          const body = await readJsonBody(req);
          return send(res, 200, storage.restoreVersion(pid, docId, body.version));
        }
      }
    }
    if (parts[1] === 'transcripts' && m === 'GET') return send(res, 200, { entries: storage.listTranscripts(null, Number(url.searchParams.get('limit')) || 200) });

    return send(res, 404, { error: 'Not found' });
  }

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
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
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
      return serveStatic(req, res, url);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname}:`, e.message);
      if (!res.headersSent) send(res, status, { error: e.message || 'Server error' });
    }
  };
}

function start(overrides = {}) {
  const config = loadConfig(overrides);
  const storage = new LocalStorage(config.dataDir);
  const llm = createOpenAI(config.openai);
  const agent = createAgent({ storage, llm, config });
  const server = http.createServer(createApp({ config, storage, llm, agent }));
  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.appToken) {
    console.warn('WARNING: listening on a network interface without APP_TOKEN. Anyone on your network can use your OpenAI key. Set APP_TOKEN in .env.');
  }
  server.listen(config.port, config.host, () => {
    console.log(`AI Companion running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    if (!llm.configured()) console.log('Note: OPENAI_API_KEY is not set yet. Copy .env.example to .env and add your key.');
  });
  return server;
}

if (require.main === module) start();

module.exports = { createApp, start };
