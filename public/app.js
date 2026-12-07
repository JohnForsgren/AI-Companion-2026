'use strict';
// AI Companion PWA client. Vanilla JS, no build step.

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const state = {
  sessionId: store.get('sessionId', null) || `s-${crypto.getRandomValues(new Uint32Array(2)).join('').slice(0, 16)}`,
  projectId: store.get('projectId', ''), // '' = auto
  docId: store.get('docId', ''),
  token: store.get('token', ''),
  review: store.get('review', false),
  projects: [],
  busy: false,
};
store.set('sessionId', state.sessionId);

// ---------- API ----------
async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  if (state.token) h['x-app-token'] = state.token;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  const res = await fetch(path, { method, headers: h, body });
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- Markdown (small, safe renderer) ----------
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\{(AI:[^{}]*)\}/g, '<span class="ai" title="Written by the AI, not by you">{$1}</span>')
    .replace(/\[(unsure:[^\]]*)\]/gi, '<span class="unsure" title="Needs checking">[$1]</span>');
}
function renderMarkdown(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let list = null;
  let para = [];
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(' '))}</p>`; para = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const line of lines) {
    let m;
    if (!line.trim()) { flushPara(); closeList(); continue; }
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      flushPara(); closeList();
      const n = m[1].length;
      html += `<h${n} data-heading="${esc(m[2].trim().toLowerCase())}">${inline(m[2])}</h${n}>`;
      continue;
    }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/)) || (m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara();
      const kind = /^\s*\d/.test(line) ? 'ol' : 'ul';
      if (list !== kind) { closeList(); html += `<${kind}>`; list = kind; }
      html += `<li>${inline(m[1])}</li>`;
      continue;
    }
    closeList();
    para.push(line.trim());
  }
  flushPara(); closeList();
  return html;
}

// ---------- UI helpers ----------
function banner(text, kind = 'warn') {
  const b = $('banner');
  if (!text) { b.hidden = true; return; }
  b.textContent = text;
  b.className = `banner ${kind === 'error' ? 'error' : ''}`;
  b.hidden = false;
}

function addMessage(role, text, extra = {}) {
  $('emptyHint')?.remove();
  const el = document.createElement('div');
  el.className = `msg ${role}${extra.pending ? ' pending' : ''}${extra.error ? ' error' : ''}`;
  el.textContent = text;
  $('messages').appendChild(el);
  el.scrollIntoView({ block: 'end', behavior: 'smooth' });
  return el;
}

function addMeta(el, result) {
  const meta = document.createElement('span');
  meta.className = 'meta';
  if (result.projectName) meta.append(`${result.projectName}`);
  const seen = new Set();
  for (const e of result.edits || []) {
    const key = `${e.docId}|${e.heading}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = `${e.docTitle} › ${e.heading}${e.downgraded ? ' (kept old text)' : ''}`;
    chip.title = 'Open in the Document panel';
    chip.onclick = () => openDoc(result.projectId, e.docId, e.heading);
    meta.append(' · ', chip);
  }
  for (const err of result.errors || []) meta.append(` · ⚠ ${err}`);
  el.appendChild(meta);
}

// ---------- Projects & documents ----------
async function loadProjects() {
  const { projects } = await api('/api/projects');
  state.projects = projects;
  const sel = $('projectSelect');
  sel.innerHTML = '';
  sel.append(new Option('Auto (agent picks from what you say)', ''));
  for (const p of projects) sel.append(new Option(p.name, p.id));
  if (state.projectId && !projects.some((p) => p.id === state.projectId)) state.projectId = '';
  sel.value = state.projectId;
  await loadDocs();
}

async function loadDocs() {
  const sel = $('docSelect');
  sel.innerHTML = '';
  const p = state.projects.find((x) => x.id === state.projectId);
  if (!p) {
    sel.append(new Option('No project selected', ''));
    $('docView').innerHTML = '<p class="muted">Pick a project above, or just start talking. The agent will create or find the project.</p>';
    $('editDocBtn').hidden = true;
    renderTranscripts();
    return;
  }
  if (!p.docs.length) sel.append(new Option('No documents yet', ''));
  for (const d of p.docs) sel.append(new Option(d.title, d.id));
  if (!p.docs.some((d) => d.id === state.docId)) state.docId = p.docs[0] ? p.docs[0].id : '';
  sel.value = state.docId;
  await showDoc();
  renderTranscripts();
}

async function showDoc(flashHeading) {
  const view = $('docView');
  $('docEditor').hidden = true;
  view.hidden = false;
  if (!state.projectId || !state.docId) { view.innerHTML = '<p class="muted">No document yet. Start talking.</p>'; $('editDocBtn').hidden = true; return; }
  try {
    const { content } = await api(`/api/projects/${state.projectId}/docs/${state.docId}`);
    view.innerHTML = renderMarkdown(content);
    view.dataset.raw = content;
    $('editDocBtn').hidden = false;
    if (flashHeading) {
      const h = view.querySelector(`[data-heading="${CSS.escape(String(flashHeading).toLowerCase())}"]`);
      if (h) { h.classList.add('flash'); h.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    }
  } catch (e) {
    view.innerHTML = `<p class="muted">Could not load document: ${esc(e.message)}</p>`;
  }
}

async function openDoc(projectId, docId, heading) {
  if (projectId && projectId !== state.projectId) {
    state.projectId = projectId;
    store.set('projectId', projectId);
    $('projectSelect').value = projectId;
  }
  state.docId = docId;
  store.set('docId', docId);
  showTab('doc');
  $('screen').classList.remove('hidden');
  await loadProjects();
  await showDoc(heading);
}

async function renderTranscripts() {
  const box = $('transcriptView');
  try {
    const url = state.projectId ? `/api/projects/${state.projectId}/transcripts?limit=100` : '/api/transcripts?limit=100';
    const { entries } = await api(url);
    box.innerHTML = entries.length ? '' : '<p class="muted">Nothing yet.</p>';
    for (const t of entries) {
      const d = document.createElement('div');
      d.className = 't';
      d.innerHTML = `<small>${esc(new Date(t.ts).toLocaleString())} · ${esc(t.source || '')}</small>`;
      d.append(t.text);
      box.appendChild(d);
    }
  } catch (e) {
    box.innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-body').forEach((b) => { b.hidden = b.dataset.body !== name; });
  if (name === 'transcripts') renderTranscripts();
}

// ---------- Sending messages ----------
async function sendMessage(text, source = 'text') {
  text = text.trim();
  if (!text || state.busy) return;
  state.busy = true;
  setBusy(true);
  addMessage('user', text);
  const pending = addMessage('assistant', 'Thinking…', { pending: true });
  try {
    const result = await api('/api/message', {
      method: 'POST',
      body: { text, source, sessionId: state.sessionId, projectId: state.projectId || undefined, docId: state.docId || undefined },
    });
    pending.classList.remove('pending');
    pending.textContent = result.reply || '(no reply)';
    addMeta(pending, result);
    if (result.projectId && result.projectId !== state.projectId) {
      state.projectId = result.projectId;
      store.set('projectId', result.projectId);
    }
    if (result.focusDocId) { state.docId = result.focusDocId; store.set('docId', result.focusDocId); }
    await loadProjects();
    if (result.display) {
      $('shownView').innerHTML = (result.display.title ? `<h1>${esc(result.display.title)}</h1>` : '') + renderMarkdown(result.display.markdown);
      showTab('shown');
      $('screen').classList.remove('hidden');
    } else if (result.edits && result.edits.length) {
      showTab('doc');
      await showDoc(result.edits[0].heading);
    }
  } catch (e) {
    pending.classList.remove('pending');
    pending.classList.add('error');
    pending.textContent = `Could not process that: ${e.message}\nYour words are saved in Transcripts.`;
    const retry = document.createElement('button');
    retry.className = 'btn small retry';
    retry.textContent = 'Retry';
    retry.onclick = () => { pending.remove(); state.busy = false; sendMessage(text, source); };
    pending.appendChild(document.createElement('br'));
    pending.appendChild(retry);
  } finally {
    state.busy = false;
    setBusy(false);
  }
}

function setBusy(b) {
  $('sendBtn').disabled = b;
}

// ---------- Recording (push-to-talk with pause) ----------
const rec = { mr: null, stream: null, chunks: [], startedAt: 0, elapsed: 0, timer: null, paused: false, wakeLock: null, lastFailed: null };

function pickMime() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

async function startRecording() {
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    banner('Recording is not available here. On a phone the app must be opened over HTTPS (see README).', 'error');
    return;
  }
  try {
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    banner(`Microphone not available: ${e.message}`, 'error');
    return;
  }
  const mimeType = pickMime();
  rec.mr = new MediaRecorder(rec.stream, mimeType ? { mimeType } : undefined);
  rec.chunks = [];
  rec.mr.ondataavailable = (ev) => { if (ev.data && ev.data.size) rec.chunks.push(ev.data); };
  rec.mr.start(1000);
  rec.elapsed = 0;
  rec.startedAt = Date.now();
  rec.paused = false;
  rec.timer = setInterval(updateRecTime, 500);
  try { rec.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  $('recBar').hidden = false;
  $('micBtn').classList.add('recording');
  $('micBtn').title = 'Pause';
  $('pauseBtn').textContent = 'Pause';
  $('recDot').classList.remove('paused');
  $('recStatus').textContent = 'Recording';
  banner('');
}

function updateRecTime() {
  const ms = rec.elapsed + (rec.paused ? 0 : Date.now() - rec.startedAt);
  const s = Math.floor(ms / 1000);
  $('recTime').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function togglePause() {
  if (!rec.mr) return;
  if (rec.paused) {
    rec.mr.resume();
    rec.startedAt = Date.now();
    rec.paused = false;
    $('pauseBtn').textContent = 'Pause';
    $('recStatus').textContent = 'Recording';
    $('recDot').classList.remove('paused');
  } else {
    rec.mr.pause();
    rec.elapsed += Date.now() - rec.startedAt;
    rec.paused = true;
    $('pauseBtn').textContent = 'Resume';
    $('recStatus').textContent = 'Paused, take your time';
    $('recDot').classList.add('paused');
  }
}

function stopRecorder() {
  return new Promise((resolve) => {
    if (!rec.mr || rec.mr.state === 'inactive') return resolve();
    rec.mr.onstop = () => resolve();
    rec.mr.stop();
  });
}

function cleanupRecording() {
  clearInterval(rec.timer);
  rec.stream?.getTracks().forEach((t) => t.stop());
  rec.wakeLock?.release?.().catch(() => {});
  rec.mr = null; rec.stream = null; rec.wakeLock = null;
  $('recBar').hidden = true;
  $('micBtn').classList.remove('recording');
  $('micBtn').title = 'Start talking';
}

async function finishRecording() {
  if (!rec.mr) return;
  const type = rec.mr.mimeType || 'audio/webm';
  await stopRecorder();
  const blob = new Blob(rec.chunks, { type });
  cleanupRecording();
  await transcribeAndSend(blob);
}

async function transcribeAndSend(blob) {
  if (blob.size < 1000) { banner('That recording was empty. Try again.', 'warn'); return; }
  const pending = addMessage('user', 'Transcribing…', { pending: true });
  $('micBtn').disabled = true;
  try {
    const { text } = await api(`/api/transcribe?sessionId=${encodeURIComponent(state.sessionId)}`, {
      method: 'POST', body: blob, raw: true, headers: { 'Content-Type': blob.type.split(';')[0] || 'audio/webm' },
    });
    pending.remove();
    rec.lastFailed = null;
    if (!text.trim()) { banner('No speech was recognised in that recording.', 'warn'); return; }
    if (state.review) {
      $('textInput').value = text;
      autoGrow();
      $('textInput').focus();
    } else {
      await sendMessage(text, 'voice');
    }
  } catch (e) {
    rec.lastFailed = blob;
    pending.classList.remove('pending');
    pending.classList.add('error');
    pending.textContent = `Transcription failed: ${e.message}. The recording is kept on this page.`;
    const retry = document.createElement('button');
    retry.className = 'btn small retry';
    retry.textContent = 'Retry transcription';
    retry.onclick = () => { pending.remove(); transcribeAndSend(blob); };
    pending.appendChild(document.createElement('br'));
    pending.appendChild(retry);
  } finally {
    $('micBtn').disabled = false;
  }
}

async function discardRecording() {
  if (!rec.mr) return;
  if (!confirm('Discard this recording?')) return;
  await stopRecorder();
  rec.chunks = [];
  cleanupRecording();
}

// ---------- Wiring ----------
function autoGrow() {
  const t = $('textInput');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, window.innerHeight * 0.4)}px`;
}

function wire() {
  $('micBtn').onclick = () => (rec.mr ? togglePause() : startRecording());
  $('pauseBtn').onclick = togglePause;
  $('doneBtn').onclick = finishRecording;
  $('cancelRecBtn').onclick = discardRecording;
  $('sendBtn').onclick = () => { const t = $('textInput').value; $('textInput').value = ''; autoGrow(); sendMessage(t, state.review && t ? 'voice-reviewed' : 'text'); };
  $('textInput').addEventListener('input', autoGrow);
  $('textInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('sendBtn').click(); } });
  $('projectSelect').onchange = async (e) => { state.projectId = e.target.value; store.set('projectId', state.projectId); state.docId = ''; await loadDocs(); };
  $('docSelect').onchange = async (e) => { state.docId = e.target.value; store.set('docId', state.docId); await showDoc(); };
  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
  $('toggleScreen').onclick = () => $('screen').classList.toggle('hidden');
  $('editDocBtn').onclick = () => { $('docEditText').value = $('docView').dataset.raw || ''; $('docView').hidden = true; $('docEditor').hidden = false; };
  $('cancelEditBtn').onclick = () => showDoc();
  $('saveEditBtn').onclick = async () => {
    try {
      await api(`/api/projects/${state.projectId}/docs/${state.docId}`, { method: 'PUT', body: { content: $('docEditText').value } });
      await showDoc();
    } catch (e) { banner(`Save failed: ${e.message}`, 'error'); }
  };
  $('openSettings').onclick = () => { $('tokenInput').value = state.token; $('reviewInput').checked = state.review; $('settings').showModal(); };
  $('settings').addEventListener('close', async () => {
    state.token = $('tokenInput').value.trim(); store.set('token', state.token);
    state.review = $('reviewInput').checked; store.set('review', state.review);
    await init(false);
  });
  window.addEventListener('beforeunload', (e) => { if (rec.mr) { e.preventDefault(); e.returnValue = ''; } });
}

async function init(first = true) {
  try {
    const h = await api('/api/health');
    $('serverInfo').textContent = `Models: ${h.models.chat} (chat), ${h.models.transcribe} (speech).`;
    if (!h.openaiConfigured) banner('The server has no OpenAI API key yet. Add OPENAI_API_KEY to .env and restart the server.', 'error');
    else banner('');
    await loadProjects();
  } catch (e) {
    if (/token/i.test(e.message)) { banner('This server needs an access token. Open ⚙ Settings.', 'error'); if (first) $('openSettings').click(); }
    else banner(`Cannot reach the server: ${e.message}`, 'error');
  }
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
wire();
init();
