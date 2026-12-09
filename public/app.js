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
  web: store.get('web', true),
  speak: store.get('speak', false),
  voiceSource: store.get('voiceSource', 'openai'), // 'openai' | 'device'
  micId: store.get('micId', ''), // '' = the system's default microphone
  meeting: store.get('meeting', false),
  projects: [],
  busy: false,
};
store.set('sessionId', state.sessionId);

// ---------- API ----------
async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  if (state.token) h['x-app-token'] = state.token;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(path, { method, headers: h, body });
  } catch (e) {
    // fetch only throws when the server can't be reached at all (phone offline, PC asleep, tunnel down).
    markOffline();
    throw Object.assign(new Error('No connection to the server'), { offline: true });
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------- Markdown (small, safe renderer) ----------
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function inline(s) {
  // Code spans and links are finished first and parked behind placeholders, so the later markers (*, {AI: …},
  // [tentative], …) can never rewrite a code span or reach into an href attribute.
  const kept = [];
  const park = (html) => `\u0000${kept.push(html) - 1}\u0001`;
  const unpark = (x) => x.replace(/\u0000(\d+)\u0001/g, (_, k) => unpark(kept[k]));
  return unpark(esc(String(s).replace(/[\u0000\u0001]/g, '\uFFFD'))
    .replace(/`([^`]+)`/g, (_, c) => park(`<code>${c}</code>`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `${park(`<a href="${u}" target="_blank" rel="noopener noreferrer">`)}${t}${park('</a>')}`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\{(AI:[^{}]*)\}/g, '<span class="ai" title="Written by the AI, not by you">{$1}</span>')
    .replace(/\[(unsure:[^\]]*)\]/gi, '<span class="unsure" title="Needs checking">[$1]</span>')
    .replace(/\[tentative\]/gi, '<span class="tentative" title="An idea you have not decided on yet">tentative</span>')
    .replace(/\s*\[prio:\s*(high|medium|low)\]\s*$/i, (_, p) => ` <span class="prio-badge ${p.toLowerCase()}">${p.toLowerCase()}</span>`));
}
// Blocks the documents actually contain: headings, nested lists, checkboxes (meeting action items),
// tables, block quotes, code blocks and rules. Everything goes through esc()/inline(), never raw HTML.
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const tableCells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
function renderMarkdown(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let list = null;
  let para = [];
  let quote = [];
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(' '))}</p>`; para = []; } };
  const flushQuote = () => { if (quote.length) { html += `<blockquote>${inline(quote.join(' '))}</blockquote>`; quote = []; } };
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  const closeAll = () => { flushPara(); flushQuote(); closeList(); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = line.match(/^\s*(```|~~~)/))) {
      closeAll();
      const fence = m[1];
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) code.push(lines[i]);
      html += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
      continue;
    }
    if (!line.trim()) { closeAll(); continue; }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      closeAll();
      const n = Math.min(m[1].length, 4);
      html += `<h${n} data-heading="${esc(m[2].trim().toLowerCase())}">${inline(m[2])}</h${n}>`;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { closeAll(); html += '<hr>'; continue; }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      closeAll();
      const head = tableCells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(tableCells(lines[i]));
      i--;
      const cols = Array.from({ length: Math.max(head.length, ...rows.map((r) => r.length)) }, (_, k) => k); // extra cells are shown, not dropped
      html += `<div class="table-wrap"><table><thead><tr>${cols.map((k) => `<th>${inline(head[k] || '')}</th>`).join('')}</tr></thead><tbody>`;
      html += rows.map((r) => `<tr>${cols.map((k) => `<td>${inline(r[k] || '')}</td>`).join('')}</tr>`).join('');
      html += '</tbody></table></div>';
      continue;
    }
    if ((m = line.match(/^>\s?(.*)$/))) { flushPara(); closeList(); quote.push(m[1]); continue; }
    if ((m = line.match(/^(\s*)[-*+]\s+(.*)$/)) || (m = line.match(/^(\s*)\d+[.)]\s+(.*)$/))) {
      flushPara(); flushQuote();
      const kind = /^\s*\d/.test(line) ? 'ol' : 'ul';
      if (list !== kind) { closeList(); html += `<${kind}>`; list = kind; }
      const lvl = Math.min(Math.floor(m[1].replace(/\t/g, '  ').length / 2), 6);
      let text = m[2];
      let cls = lvl ? `lvl-${lvl}` : '';
      const box = text.match(/^\[( |x|X)\]\s+(.*)$/);
      if (box) { text = box[2]; cls += `${cls ? ' ' : ''}task${box[1] === ' ' ? '' : ' done'}`; }
      html += `<li${cls ? ` class="${cls}"` : ''}${box ? ` data-line="${i}" title="Tap to tick or untick"` : ''}>${box ? `<span class="box" aria-hidden="true">${box[1] === ' ' ? '☐' : '☑'}</span> ` : ''}${inline(text)}</li>`;
      continue;
    }
    flushQuote();
    // An indented line right after a list item continues that item (e.g. a wrapped sentence).
    if (list && /^\s{2,}\S/.test(line) && !para.length) { const more = inline(line.trim()); html = html.replace(/<\/li>$/, () => ` ${more}</li>`); continue; }
    closeList();
    para.push(line.trim());
  }
  closeAll();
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

function addMeta(el, result, msgId = null) {
  const meta = document.createElement('span');
  meta.className = 'meta';
  if (result.projectName) {
    if (result.newProject) {
      const b = document.createElement('b');
      b.className = 'new-project';
      b.textContent = `New project: ${result.projectName}`;
      meta.append(b);
    } else meta.append(`${result.projectName}`);
  }
  const seen = new Set();
  for (const e of result.edits || []) {
    const key = `${e.docId}|${e.heading}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = `${e.projectName && e.projectId !== result.projectId ? `${e.projectName} › ` : ''}${e.docTitle} › ${e.heading}${e.downgraded ? ' (kept old text)' : ''}`;
    chip.title = 'Open in the Document panel';
    chip.onclick = () => openDoc(e.projectId || result.projectId, e.docId, e.heading);
    meta.append(' · ', chip);
  }
  for (const err of result.errors || []) meta.append(` · ⚠ ${err}`);
  const undo = Object.entries(result.undo || {}).map(([docId, version]) => ({ projectId: result.projectId, docId, version }))
    .concat(result.undoOther || []); // e.g. the destination of a move into another project
  if (undo.length && result.projectId) {
    const b = document.createElement('span');
    b.className = 'chip';
    b.textContent = '↶ Undo';
    if (msgId) b.dataset.undoFor = msgId;
    b.title = 'Put the documents back to how they were before this message';
    b.onclick = async () => {
      if (b.dataset.done) return;
      if (!confirm('Undo this message\'s changes? Documents go back to how they were before it. Later changes to the same documents are undone too, but everything stays in History.')) return;
      try {
        for (const u of undo) await api(`/api/projects/${u.projectId}/docs/${u.docId}/restore`, { method: 'POST', body: { version: u.version } });
        b.textContent = 'Undone ✓';
        b.dataset.done = '1';
        await loadProjects();
      } catch (e) { banner(`Undo failed: ${e.message}`, 'error'); }
    };
    meta.append(' · ', b);
  }
  el.appendChild(meta);
  if (result.sources && result.sources.length) addSources(el, result);
  if (result.possiblyMissing && result.possiblyMissing.length && result.projectId) addMissingNotice(el, result);
  keepLatestVisible(el);
}

/** A reply grows after it was first shown (text, chips, notices): keep the newest message fully in view. */
function keepLatestVisible(el) {
  const box = $('messages');
  if (box.lastElementChild === el) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
}

/**
 * Web lookup: clickable sources under the reply, and "Add to project as AI note". Looked-up content is
 * never the user's own words, so it goes into a "Research" document wrapped in {AI: …} markers
 * (VISION §2.3: AI content visibly separated), with the question, the date and the sources.
 */
function addSources(el, result) {
  const box = document.createElement('div');
  box.className = 'sources';
  box.append('Sources: ');
  result.sources.slice(0, 6).forEach((src, i) => {
    const a = document.createElement('a');
    a.href = src.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    let host = src.url;
    try { host = new URL(src.url).hostname.replace(/^www\./, ''); } catch { /* keep url */ }
    a.textContent = host;
    a.title = src.title;
    if (i) box.append(' · ');
    box.append(a);
  });
  if (result.projectId && result.lookup && result.lookup.text) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'link-btn';
    add.textContent = 'Add to project as AI note';
    add.title = 'Saved in a "Research" document, marked as AI content with its sources';
    add.onclick = async () => {
      add.disabled = true;
      try {
        await api(`/api/projects/${result.projectId}/edit`, { method: 'POST', body: lookupNote(result) });
        add.replaceWith('Added to “Research” ✓');
        await loadProjects();
      } catch (e) {
        add.disabled = false;
        banner(`Could not add: ${e.message}`, 'error');
      }
    };
    box.append(' ', add);
  }
  el.appendChild(box);
}

function lookupNote(result) {
  const clean = (t) => String(t).replace(/[{}]/g, '').trim();
  const lines = [];
  for (const raw of String(result.lookup.text).split('\n')) {
    const line = raw.trim();
    if (!line || /^-{3,}$/.test(line)) continue;
    const bullet = /^([-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (/^#+\s/.test(line)) lines.push(`**${clean(line.replace(/^#+\s*/, ''))}**`);
    else if (bullet) lines.push(`- {AI: ${clean(bullet[2])}}`);
    else lines.push(`{AI: ${clean(line)}}`);
  }
  const src = (result.sources || []).map((x, i) => `${i + 1}. [${String(x.title).replace(/[[\]]/g, '')}](${x.url})`);
  const day = new Date().toISOString().slice(0, 10);
  return {
    newDocTitle: 'Research',
    op: 'append',
    heading: `${result.lookup.question || 'Web lookup'} (${day})`.slice(0, 120),
    content: `${lines.join('\n')}${src.length ? `\n\nSources:\n${src.join('\n')}` : ''}`,
  };
}

/**
 * Detail guard: numbers/names from the message that the compile step did not put into any document.
 * The user sees them and can add the original sentences verbatim with one click (nothing is lost either
 * way: the transcript always has them).
 */
function addMissingNotice(el, result) {
  const box = document.createElement('div');
  box.className = 'missing-notice';
  const items = result.possiblyMissing;
  box.append(`⚠ Maybe not in the documents yet: ${items.map((m) => m.detail).join(', ')}. `);
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'link-btn';
  add.textContent = 'Add the original sentences';
  add.title = items.map((m) => `“${m.sentence}”`).filter((v, i, a) => a.indexOf(v) === i).join('\n');
  add.onclick = async () => {
    add.disabled = true;
    try {
      const byDoc = new Map();
      for (const m of items) {
        const list = byDoc.get(m.docId) || [];
        if (!list.includes(m.sentence)) list.push(m.sentence);
        byDoc.set(m.docId, list);
      }
      for (const [docId, sentences] of byDoc) {
        await api(`/api/projects/${result.projectId}/edit`, { method: 'POST', body: { docId, op: 'append', heading: 'Unsorted (verbatim)', content: sentences.map((x) => `- ${x}`).join('\n') } });
      }
      add.replaceWith('Added under “Unsorted (verbatim)” ✓');
      await loadDocs();
    } catch (e) {
      add.disabled = false;
      banner(`Could not add: ${e.message}`, 'error');
    }
  };
  box.append(add);
  el.appendChild(box);
}

// ---------- Projects & documents ----------
async function loadProjects() {
  const { projects } = await api('/api/projects');
  state.projects = projects;
  const sel = $('projectSelect');
  sel.innerHTML = '';
  sel.append(new Option('Auto (by topic)', ''));
  for (const p of projects) sel.append(new Option(p.name, p.id));
  if (state.projectId && !projects.some((p) => p.id === state.projectId)) state.projectId = '';
  sel.value = state.projectId;
  await loadDocs();
}

async function loadDocs() {
  $('projectSettingsBtn').hidden = !state.projectId;
  $('auditBtn').hidden = !state.projectId;
  $('importBtn').hidden = !state.projectId;
  const sel = $('docSelect');
  sel.innerHTML = '';
  const p = state.projects.find((x) => x.id === state.projectId);
  // Which project this document belongs to: the big heading is the DOCUMENT's title, which the owner took
  // for the project's name in his first session (2026-12-09).
  $('docCrumb').textContent = p ? `Project: ${p.name}` : '';
  $('docCrumb').hidden = !p;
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

function versionLabel(v) {
  // 2026-12-07T21-30-00-000Z.md -> local date/time
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/);
  if (!m) return v;
  return new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`).toLocaleString();
}

async function loadHistory() {
  const sel = $('historySelect');
  sel.innerHTML = '';
  if (!state.projectId || !state.docId) { sel.hidden = true; return; }
  try {
    const { versions } = await api(`/api/projects/${state.projectId}/docs/${state.docId}/history`);
    sel.hidden = !versions.length;
    sel.append(new Option(`History (${versions.length})`, ''));
    for (const v of versions) sel.append(new Option(versionLabel(v), v));
  } catch { sel.hidden = true; }
}

async function showVersion(version) {
  if (!version) return showDoc();
  try {
    const { content } = await api(`/api/projects/${state.projectId}/docs/${state.docId}/history/${encodeURIComponent(version)}`);
    $('docEditor').hidden = true;
    $('docView').hidden = false;
    $('docView').innerHTML = renderMarkdown(content);
    $('versionBar').hidden = false;
    $('versionBar').dataset.version = version;
    $('versionLabel').textContent = `Viewing the version saved before ${versionLabel(version)}`;
    $('cardsBar').hidden = true; $('cardsView').hidden = true;
    $('editDocBtn').hidden = true;
  } catch (e) { banner(`Could not load that version: ${e.message}`, 'error'); }
}

async function restoreVersion() {
  const version = $('versionBar').dataset.version;
  if (!version || !confirm('Restore this version? The current text is kept in History, so you can undo this.')) return;
  try {
    await api(`/api/projects/${state.projectId}/docs/${state.docId}/restore`, { method: 'POST', body: { version } });
    await showDoc();
  } catch (e) { banner(`Restore failed: ${e.message}`, 'error'); }
}

async function showDoc(flashHeading, { force = false } = {}) {
  const view = $('docView');
  // Never throw away an open edit: a reply arriving meanwhile must not close the editor.
  if (!force && !$('docEditor').hidden) {
    if ($('docEditText').value !== (view.dataset.raw || '')) {
      banner('The document was just updated while you are editing. Your edit is still open; saving checks that nothing gets overwritten.', 'warn');
      return;
    }
  }
  $('docEditor').hidden = true;
  $('versionBar').hidden = true;
  view.hidden = false;
  loadHistory();
  if (!state.projectId || !state.docId) { delete view.dataset.doc; view.innerHTML = '<p class="muted">No document yet. Start talking.</p>'; $('unsureBtn').hidden = true; $('editDocBtn').hidden = true; $('cardsBtn').hidden = true; $('tidyBtn').hidden = true; $('gdocBtn').hidden = true; $('wordBtn').hidden = true; $('cardsView').hidden = true; $('cardsBar').hidden = true; view.hidden = false; return; }
  // Responses can arrive out of order (slow network, quick switching): only the latest request may render.
  const ticket = (showDoc.ticket = (showDoc.ticket || 0) + 1);
  const want = `${state.projectId}/${state.docId}`;
  try {
    const { content, rev } = await api(`/api/projects/${state.projectId}/docs/${state.docId}`);
    if (ticket !== showDoc.ticket || want !== `${state.projectId}/${state.docId}`) return;
    view.innerHTML = renderMarkdown(content);
    view.dataset.raw = content;
    view.dataset.rev = rev || '';
    view.dataset.doc = want;
    $('editDocBtn').hidden = false;
    $('cardsBtn').hidden = false;
    $('tidyBtn').hidden = false;
    $('unsureBtn').hidden = !state.web || !/\[unsure:[^\]]*\]/i.test(content.replace(/\[unsure:[^\]]*\]\s*\{AI: checked:/gi, ''));
    $('gdocBtn').hidden = !state.driveConnected;
    $('wordBtn').hidden = false;
    applyCardsMode();
    if (flashHeading) {
      const h = view.querySelector(`[data-heading="${CSS.escape(String(flashHeading).toLowerCase())}"]`);
      if (h) { h.classList.add('flash'); h.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    }
  } catch (e) {
    if (ticket !== showDoc.ticket) return;
    delete view.dataset.doc;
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
  if (name === 'search') setTimeout(() => $('searchInput').focus(), 0);
}

// ---------- Check unsure facts (VISION §2.3: corrections allowed, but visibly marked) ----------
async function checkUnsureFacts() {
  const pid = state.projectId;
  const docId = state.docId;
  if (!pid || !docId) return;
  const box = $('shownView');
  $('unsureBtn').disabled = true;
  box.innerHTML = '<p class="muted">Looking up the facts you marked as unsure…</p>';
  showTab('shown');
  $('screen').classList.remove('hidden');
  try {
    renderUnsure(pid, docId, await api(`/api/projects/${pid}/docs/${docId}/check-unsure`, { method: 'POST' }));
  } catch (e) {
    box.innerHTML = `<p class="muted">Could not check: ${esc(e.message)}</p>`;
  } finally {
    $('unsureBtn').disabled = false;
  }
}

/** Suggestions for unsure facts (from the button or the voice command) with per-item "Add as AI note". */
function renderUnsure(pid, docId, r) {
  const box = $('shownView');
  showTab('shown');
  $('screen').classList.remove('hidden');
  box.innerHTML = '<h1>Unsure facts</h1><p class="muted small">Suggestions from a web search. Nothing changes until you press Add; it is then added next to the marker as an AI note with its source.</p>';
  if (!r.items.length) box.insertAdjacentHTML('beforeend', '<p>No unsure facts left in this document.</p>');
  for (const it of r.items) {
    const el = document.createElement('div');
    el.className = 'audit-item';
    el.innerHTML = `<div class="quote">${inline(it.line)}</div>`;
    if (!it.suggestion) {
      el.insertAdjacentHTML('beforeend', '<div class="muted small">Not found: the sources did not settle this one.</div>');
    } else {
      el.insertAdjacentHTML('beforeend', `<div><b>${esc(it.suggestion)}</b>${it.url ? ` · <a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.title || it.url)}</a>` : ''}</div>`);
      const add = document.createElement('button');
      add.className = 'btn small primary';
      add.textContent = 'Add as AI note';
      add.onclick = async () => {
        add.disabled = true;
        try {
          await api(`/api/projects/${pid}/docs/${docId}/accept-unsure`, { method: 'POST', body: it });
          add.replaceWith('Added ✓');
          el.classList.add('done');
          if (state.projectId === pid && state.docId === docId) await showDoc(null, { force: false });
        } catch (e) { add.disabled = false; banner(`Could not add: ${e.message}`, 'error'); }
      };
      el.append(add);
    }
    box.append(el);
  }
}

// ---------- Card view (prioritise list items) ----------
// Same rule as server/markdown.js fenceMask: only closed fences count; ```x``` on one line is inline code.
function fenceMask(lines) {
  const mask = new Array(lines.length).fill(false);
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    if (!open) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) open = { ch: m[1][0], len: m[1].length, start: i };
      continue;
    }
    const c = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
    if (c && c[1][0] === open.ch && c[1].length >= open.len) { mask.fill(true, open.start, i + 1); open = null; }
  }
  return mask;
}
let cardsMode = false;
function clientListItems(md) {
  const groups = [];
  let cur = null;
  const lines = String(md).split('\n');
  const fence = fenceMask(lines);
  for (const [i, line] of lines.entries()) {
    if (fence[i]) continue;
    if (/^##\s+/.test(line)) { cur = { section: line.replace(/^##\s+/, '').trim(), items: [] }; groups.push(cur); continue; }
    const m = /^\s*[-*]\s+(\S.*)$/.exec(line);
    if (m && cur) {
      const p = /\s*\[prio:\s*(high|medium|low)\]\s*$/i.exec(m[1]);
      const text = m[1].replace(/\s*\[prio:\s*(high|medium|low)\]\s*$/i, '');
      // nth: which of several items with the same text in this section (e.g. "Budget" under two parents).
      const nth = cur.items.filter((x) => x.text.trim() === text.trim()).length;
      cur.items.push({ text, nth, prio: p ? p[1].toLowerCase() : null });
    }
  }
  return groups.filter((g) => g.items.length);
}

function renderCards() {
  const box = $('cardsView');
  const md = $('docView').dataset.raw || '';
  const filter = $('prioFilter').value;
  const rank = { high: 0, medium: 1, low: 2, null: 3 };
  box.innerHTML = '';
  const groups = clientListItems(md);
  if (!groups.length) { box.innerHTML = '<p class="muted">This document has no list items yet. Cards show bullet points (like ideas or options) so you can prioritise them.</p>'; return; }
  for (const g of groups) {
    let items = g.items.filter((it) => filter === 'all' || (filter === 'high' && it.prio === 'high') || (filter === 'medium+' && (it.prio === 'high' || it.prio === 'medium')) || (filter === 'none' && !it.prio));
    if ($('prioSort').checked) items = [...items].sort((a, b) => rank[a.prio] - rank[b.prio]);
    if (!items.length) continue;
    const h = document.createElement('h3');
    h.textContent = g.section;
    const grid = document.createElement('div');
    grid.className = 'card-grid';
    for (const it of items) {
      const c = document.createElement('div');
      c.className = `card${it.prio ? ` p-${it.prio}` : ''}`;
      c.innerHTML = `<div>${inline(it.text)}</div>`;
      const bar = document.createElement('div');
      bar.className = 'prio';
      for (const p of ['high', 'medium', 'low']) {
        const b = document.createElement('button');
        b.textContent = p;
        if (it.prio === p) b.classList.add('on');
        b.onclick = async () => {
          try {
            await api(`/api/projects/${state.projectId}/docs/${state.docId}/priority`, { method: 'POST', body: { section: g.section, text: it.text, nth: it.nth, prio: it.prio === p ? null : p } });
            await showDoc();
          } catch (e) { banner(e.message, 'error'); }
        };
        bar.appendChild(b);
      }
      c.appendChild(bar);
      grid.appendChild(c);
    }
    box.append(h, grid);
  }
  if (!box.children.length) box.innerHTML = '<p class="muted">No items match this filter.</p>';
}

function applyCardsMode() {
  $('cardsBtn').textContent = cardsMode ? 'Document' : 'Cards';
  $('cardsBar').hidden = !cardsMode;
  $('cardsView').hidden = !cardsMode;
  $('docView').hidden = cardsMode;
  if (cardsMode) renderCards();
}

// ---------- Search & export ----------
function highlight(text, q) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return esc(text);
  return `${esc(text.slice(0, i))}<mark>${esc(text.slice(i, i + q.length))}</mark>${esc(text.slice(i + q.length))}`;
}

async function runSearch(e) {
  if (e) e.preventDefault();
  const q = $('searchInput').value.trim();
  const box = $('searchResults');
  if (!q) { box.innerHTML = ''; return; }
  const scope = !$('searchAllProjects').checked && state.projectId ? `&projectId=${encodeURIComponent(state.projectId)}` : '';
  box.innerHTML = '<p class="muted">Searching…</p>';
  try {
    const { hits } = await api(`/api/search?q=${encodeURIComponent(q)}${scope}`);
    box.innerHTML = hits.length ? '' : '<p class="muted">No matches.</p>';
    for (const h of hits) {
      const el = document.createElement('div');
      el.className = 'hit';
      if (h.kind === 'document') {
        el.innerHTML = `<small>${esc(h.project)} › ${esc(h.document)}${h.section ? ` › ${esc(h.section)}` : ''}</small>${highlight(h.line, q)}`;
        el.onclick = () => openDoc(h.projectId, h.docId, h.section || undefined);
      } else {
        el.innerHTML = `<small>${esc(h.project)} · you said, ${esc(new Date(h.ts).toLocaleString())}</small>${highlight(h.text, q)}`;
      }
      box.appendChild(el);
    }
  } catch (err) { box.innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}

// Open to-dos: unticked checkboxes across this project (or all projects), grouped hits like Search.
async function showTodos() {
  const box = $('searchResults');
  const scope = !$('searchAllProjects').checked && state.projectId ? `?projectId=${encodeURIComponent(state.projectId)}` : '';
  box.innerHTML = '<p class="muted">Collecting open to-dos…</p>';
  try {
    const { items } = await api(`/api/todos${scope}`);
    box.innerHTML = items.length ? `<p class="muted small">${items.length} open to-do${items.length === 1 ? '' : 's'}. Tap one to open it; tick it there when done.</p>` : '<p class="muted">No open to-dos (unticked checkboxes) here.</p>';
    for (const t of items) {
      const el = document.createElement('div');
      el.className = 'hit';
      el.innerHTML = `<small>${esc(t.project)} › ${esc(t.document)}${t.section ? ` › ${esc(t.section)}` : ''}</small>☐ ${inline(t.text)}`;
      el.onclick = () => openDoc(t.projectId, t.docId, t.section || undefined);
      box.appendChild(el);
    }
  } catch (err) { box.innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}

async function downloadExport(withTranscripts, format = 'md', docId = '') {
  if (!state.projectId) return;
  try {
    const h = {};
    if (state.token) h['x-app-token'] = state.token;
    const q = new URLSearchParams();
    if (withTranscripts) q.set('transcripts', '1');
    if (format === 'docx') q.set('format', 'docx');
    const res = await fetch(`/api/projects/${state.projectId}${docId ? `/docs/${docId}` : ''}/export${q.toString() ? `?${q}` : ''}`, { headers: h });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    const name = decodeURIComponent((/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') || '') || [, 'project.md'])[1]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  } catch (e) { banner(`Download failed: ${e.message}`, 'error'); }
}

// ---------- Completeness check ----------
async function runAudit() {
  if (!state.projectId) return;
  const pid = state.projectId;
  const view = $('shownView');
  showTab('shown');
  $('screen').classList.remove('hidden');
  view.innerHTML = '<p class="muted">Comparing everything you said in this project with the documents…</p>';
  $('auditBtn').disabled = true;
  try {
    const r = await api(`/api/projects/${pid}/audit`, { method: 'POST' });
    const docs = (state.projects.find((p) => p.id === pid) || { docs: [] }).docs;
    const docTitle = (id) => (docs.find((d) => d.id === id) || {}).title || id;
    view.innerHTML = `<h1>Completeness check</h1><p class="muted small">Checked ${r.checkedTranscripts || 0} of ${r.totalTranscripts || 0} transcript entries${r.notChecked ? ` (the ${r.notChecked} oldest not checked this time: the check looks at the newest ~180,000 characters)` : ''}.</p>`;
    if (!r.missing.length) { view.innerHTML += '<p>Nothing missing: everything you said is in the documents. ✓</p>'; return; }
    const addAll = document.createElement('button');
    addAll.className = 'btn primary small';
    addAll.textContent = `Add all ${r.missing.length}`;
    view.appendChild(addAll);
    const adders = [];
    for (const m of r.missing) {
      const el = document.createElement('div');
      el.className = 'audit-item';
      el.innerHTML = `<b>${esc(m.fact)}</b><div class="quote">"${esc(m.quote)}"</div><div class="where">→ ${esc(m.docId ? docTitle(m.docId) : `${m.newDocTitle} (new)`)} › ${esc(m.heading)}</div><pre>${esc(m.content)}</pre>`;
      const add = document.createElement('button');
      add.className = 'btn small';
      add.textContent = 'Add';
      const skip = document.createElement('button');
      skip.className = 'btn ghost small';
      skip.textContent = 'Skip';
      let adding = null; // the in-flight add, so "Add all" + a single "Add" never post the same item twice
      const doAdd = async () => {
        if (el.classList.contains('done')) return;
        if (adding) return adding;
        add.disabled = skip.disabled = true;
        adding = (async () => {
          try {
            await api(`/api/projects/${pid}/edit`, { method: 'POST', body: m });
            el.classList.add('done');
            add.textContent = 'Added ✓';
          } catch (e) { add.disabled = skip.disabled = false; banner(`Could not add: ${e.message}`, 'error'); }
          finally { adding = null; }
        })();
        return adding;
      };
      add.onclick = async () => { await doAdd(); await loadProjects(); };
      skip.onclick = () => { el.classList.add('done'); add.disabled = skip.disabled = true; skip.textContent = 'Skipped'; };
      adders.push(doAdd);
      el.append(add, ' ', skip);
      view.appendChild(el);
    }
    addAll.onclick = async () => { addAll.disabled = true; for (const f of adders) await f(); await loadProjects(); addAll.textContent = 'Done ✓'; };
  } catch (e) {
    view.innerHTML = `<p class="muted">Completeness check failed: ${esc(e.message)}</p>`;
  } finally {
    $('auditBtn').disabled = false;
  }
}

// ---------- Spoken replies ----------
let currentAudio = null;
function stopSpeaking() {
  if (currentAudio) { currentAudio.pause(); URL.revokeObjectURL(currentAudio.src); currentAudio = null; }
  try { window.speechSynthesis?.cancel(); } catch { /* not supported */ }
}

/** Best-effort language of a reply, for the device voice (the app is used in Swedish and English). */
function guessLang(text) {
  const t = ` ${String(text).toLowerCase()} `;
  if (/[åäö]/.test(t) || / (och|jag|det|att|inte|är|som|för) /.test(t)) return 'sv-SE';
  if (/[äöüß]/.test(t) || / (und|ich|nicht|ist) /.test(t)) return 'de-DE';
  return 'en-US';
}

/** The browser's built-in speech: free, offline, no API. Returns false if the device has none. */
function speakWithDevice(text) {
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return false;
  // Same as the server's speechText(): "Characters › Jessica" must not be read as "greater than".
  const spoken = String(text).replace(/\s*[›»→]\s*/g, ', ').replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, '');
  const u = new SpeechSynthesisUtterance(spoken);
  u.lang = guessLang(text);
  const voice = synth.getVoices().find((v) => v.lang && v.lang.toLowerCase().startsWith(u.lang.slice(0, 2).toLowerCase()));
  if (voice) u.voice = voice;
  synth.cancel();
  synth.speak(u);
  return true;
}

async function speakReply(text) {
  if (!state.speak || !text) return;
  stopSpeaking();
  if (state.voiceSource === 'device') {
    if (!speakWithDevice(text)) banner('This device has no built-in voice. Choose the OpenAI voice in Settings.', 'warn');
    return;
  }
  try {
    const h = { 'Content-Type': 'application/json' };
    if (state.token) h['x-app-token'] = state.token;
    const res = await fetch('/api/speak', { method: 'POST', headers: h, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    currentAudio = new Audio(URL.createObjectURL(await res.blob()));
    await currentAudio.play();
  } catch (e) {
    // OpenAI TTS can fail (no credit, model retired, offline): read it with the device voice instead.
    if (speakWithDevice(text)) {
      if (!state.voiceFallbackNoted) banner(`The OpenAI voice failed (${e.message}), so replies are read with this device's voice.`, 'warn');
      state.voiceFallbackNoted = true;
    } else {
      banner(`Could not read the reply aloud: ${e.message}`, 'warn');
    }
  }
}

// ---------- Sending messages ----------
// Unsent messages survive reloads: kept in localStorage until the server has accepted them.
const pendingTexts = {
  all: () => store.get('pendingTexts', []),
  // ctx = where/how it was said (project, open doc, meeting mode), so a later resend means the same thing.
  add(text, source, reuseId = null, ctx = {}) { const id = reuseId || `t-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`; store.set('pendingTexts', [...this.all().filter((x) => x.id !== id), { id, text, source, ctx, at: new Date().toISOString() }]); return id; },
  remove(id) { store.set('pendingTexts', this.all().filter((x) => x.id !== id)); },
  queue(id) { store.set('pendingTexts', this.all().map((x) => (x.id === id ? { ...x, queued: true } : x))); },
};

function offerUnsentTexts() {
  for (const p of pendingTexts.all().filter((x) => !x.queued)) {
    $('emptyHint')?.remove();
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.textContent = `Unsent message from ${new Date(p.at).toLocaleString()}: "${p.text.slice(0, 160)}${p.text.length > 160 ? '…' : ''}" `;
    const go = document.createElement('button');
    go.className = 'btn small primary';
    go.textContent = 'Send now';
    go.onclick = () => { el.remove(); pendingTexts.remove(p.id); sendMessage(p.text, p.source, p.id, p.ctx || null); };
    const drop = document.createElement('button');
    drop.className = 'btn small ghost';
    drop.textContent = 'Discard';
    drop.onclick = () => { if (confirm('Discard this message?')) { pendingTexts.remove(p.id); el.remove(); } };
    el.append(document.createElement('br'), go, ' ', drop);
    $('messages').appendChild(el);
  }
}

// `msgId` keeps the same id across resends (Retry, outbox, "Send now"), so the server can recognise a
// message it already processed when only the response was lost.
// Messages are sent one at a time, in the order they were made. A message made while another one is
// still being processed (a voice note recorded while a reply loads, "Send now", the outbox) waits its
// turn; it is never dropped. Its text is in pendingTexts (localStorage) from the first moment, so the
// caller may delete its own copy (e.g. the recording's audio) as soon as this returns.
let sendChain = Promise.resolve();
let sendsWaiting = 0;

/**
 * Small chip above the input: how many messages wait their turn, and how many are kept on this device
 * for later (offline outbox). Tapping it while items are kept tries to send them now.
 */
async function updateQueueStatus() {
  const el = $('queueStatus');
  if (!el) return;
  const waiting = Math.max(0, sendsWaiting - 1); // the one being processed isn't "waiting"
  const kept = pendingTexts.all().filter((x) => x.queued).length + (await audioDb.listRecs().catch(() => [])).filter((r) => r.state === 'queued').length;
  const parts = [];
  if (waiting) parts.push(`${waiting} waiting`);
  if (kept) parts.push(`${kept} kept offline · tap to send`);
  el.hidden = !parts.length;
  el.textContent = parts.join(' · ');
  el.classList.toggle('offline', Boolean(kept));
  el.title = kept ? 'Saved on this device; sent automatically when the server is reachable. Tap to try now.' : 'Messages are processed one at a time, in order.';
  el.onclick = kept ? () => flushOutbox() : null;
}

function sendMessage(text, source = 'text', msgId = null, ctx = null, { fromOutbox = false } = {}) {
  text = String(text || '').trim();
  if (!text) return Promise.resolve(false);
  // Context of the original message (on resends) or the current one.
  const c = ctx || { projectId: state.projectId || undefined, docId: state.docId || undefined, mode: state.meeting ? 'meeting' : undefined, web: state.web };
  const pendingId = pendingTexts.add(text, source, msgId, c);
  addMessage('user', text);
  const pending = addMessage('assistant', sendsWaiting ? 'Waiting for the previous message…' : 'Thinking…', { pending: true });
  sendsWaiting += 1;
  updateQueueStatus();
  state.busy = true;
  setBusy(true);
  const run = sendChain.then(() => deliverMessage(text, source, pendingId, c, pending, fromOutbox));
  sendChain = run.catch(() => {});
  return run.finally(() => {
    sendsWaiting -= 1;
    updateQueueStatus();
    if (!sendsWaiting) {
      state.busy = false;
      setBusy(false);
      // Messages that queued up behind the outbox (see deliverMessage) go out as soon as we're idle.
      if (!outbox.flushing && pendingTexts.all().some((x) => x.queued)) setTimeout(() => flushOutbox(), 50);
    }
  });
}

/**
 * While a message is processed, show what the server is doing ("Writing part 2 of 3 into Bakery Plan…")
 * instead of a bare "Thinking…" for up to a minute. Polls quietly: a failed poll changes nothing (the
 * message request itself reports real connection problems). Returns a stop function.
 */
function watchProgress(id, el) {
  let stopped = false;
  let timer = null;
  const tick = async () => {
    if (stopped) return;
    try {
      const h = {};
      if (state.token) h['x-app-token'] = state.token;
      const res = await fetch(`/api/progress/${encodeURIComponent(id)}`, { headers: h });
      const data = res.ok ? await res.json() : {};
      if (!stopped && data && typeof data.text === 'string' && data.text && el.classList.contains('pending')) el.textContent = data.text;
    } catch { /* quiet */ }
    if (!stopped) timer = setTimeout(tick, 1200);
  };
  timer = setTimeout(tick, 900);
  return () => { stopped = true; clearTimeout(timer); };
}

/** The phone's time zone (meeting headings are stamped in the speaker's local time, not the PC's). */
function phoneTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}

/** Settings: this month's estimated OpenAI spend (the owner's key has a monthly limit). */
async function showUsage() {
  const el = $('usageInfo');
  if (!el) return;
  try {
    const u = await api('/api/usage');
    if (u.estimateUsd == null) { el.textContent = ''; return; }
    const calls = Object.values(u.byModel || {}).reduce((n, m) => n + (m.calls || 0), 0);
    el.textContent = `OpenAI use this month (estimate): about $${u.estimateUsd < 0.01 && u.estimateUsd > 0 ? '0.01' : u.estimateUsd.toFixed(2)} · ${calls} call${calls === 1 ? '' : 's'}`;
  } catch {
    el.textContent = '';
  }
}

/** Returns true when the server accepted the message. */
async function deliverMessage(text, source, pendingId, c, pending, fromOutbox = false) {
  // Order matters ("no wait, scrap that" must come after what it corrects): while older messages wait in
  // the offline outbox, a new one joins the queue behind them instead of overtaking them.
  // (Also during a flush: only the outbox's own items go ahead, in order; anything new waits behind them.)
  if (!fromOutbox && pendingId && (await outboxHasItems(pendingId))) {
    pendingTexts.queue(pendingId);
    pending.classList.remove('pending');
    pending.dataset.outboxText = pendingId;
    pending.textContent = 'Waiting: earlier unsent messages go first. This one is kept on this device and sent right after them.';
    setTimeout(() => flushOutbox(), 100);
    return false;
  }
  pending.textContent = 'Thinking…';
  const stopProgress = pendingId ? watchProgress(pendingId, pending) : () => {};
  let result;
  try {
    result = await api('/api/message', {
      method: 'POST',
      body: { text, source, clientMsgId: pendingId, sessionId: state.sessionId, projectId: c.projectId, docId: c.docId, mode: c.mode, web: c.web !== false, timeZone: phoneTimeZone() },
    });
  } catch (e) {
    stopProgress();
    return deliveryFailed(e, text, source, pendingId, c, pending);
  }
  stopProgress();
  pendingTexts.remove(pendingId);
  pending.classList.remove('pending');
  pending.textContent = result.reply || '(no reply)';
  addMeta(pending, result, pendingId);
  // "Undo that" by voice: the message it took back shows "Undone ✓" instead of an Undo button.
  if (result.undidMsgId) {
    const chip = [...document.querySelectorAll('.chip[data-undo-for]')].find((x) => x.dataset.undoFor === result.undidMsgId);
    if (chip) { chip.textContent = 'Undone ✓'; chip.dataset.done = '1'; }
  }
  speakReply(result.reply);
  // The message is processed from here on. A failing screen refresh must not turn the reply into an
  // error with Retry (that would invite sending it twice); it only gets a note.
  try {
    if (result.projectId && result.projectId !== state.projectId) {
      state.projectId = result.projectId;
      store.set('projectId', result.projectId);
    }
    if (result.focusDocId) { state.docId = result.focusDocId; store.set('docId', result.focusDocId); }
    await loadProjects();
    if (result.unsureCheck && result.projectId) {
      renderUnsure(result.projectId, result.unsureCheck.docId, result.unsureCheck);
    } else if (result.display) {
      $('shownView').innerHTML = (result.display.title ? `<h1>${esc(result.display.title)}</h1>` : '') + renderMarkdown(result.display.markdown);
      // "What's still open?": each shown item opens its document at its section.
      if (Array.isArray(result.todos)) {
        $('shownView').querySelectorAll('li.task').forEach((li, n) => {
          const t = result.todos[n];
          if (!t) return;
          li.title = 'Open it in its document';
          li.style.cursor = 'pointer';
          li.onclick = () => openDoc(t.projectId, t.docId, t.section || undefined);
        });
      }
      showTab('shown');
      $('screen').classList.remove('hidden');
    } else if (result.edits && result.edits.length) {
      showTab('doc');
      // Phone: the panel started closed only because there was nothing to show; now there is.
      if (isPhone() && store.get('phoneScreenHidden', null) === null) $('screen').classList.remove('hidden');
      await showDoc(result.edits[0].heading);
    } else if (result.intent === 'undo' && result.undone && result.undone.length) {
      showTab('doc');
      await showDoc();
    } else if (result.intent === 'navigate') {
      showTab('doc');
      $('screen').classList.remove('hidden');
      await showDoc(result.focusHeading);
    }
  } catch (e) {
    banner(`Saved. The screen could not refresh (${e.message}); reload to see the latest documents.`, 'warn');
  }
  return true;
}

/** Are there older messages/recordings waiting in the outbox (other than `exceptId`)? */
async function outboxHasItems(exceptId) {
  if (pendingTexts.all().some((x) => x.queued && x.id !== exceptId)) return true;
  const recs = await audioDb.listRecs().catch(() => []);
  return recs.some((r) => r.state === 'queued');
}

function deliveryFailed(e, text, source, pendingId, c, pending) {
  pending.classList.remove('pending');
  pending.classList.add('error');
  if (e.offline) {
    // Never reached the server: keep it on this device and send it automatically later (outbox).
    pendingTexts.queue(pendingId);
    updateQueueStatus();
    pending.dataset.outboxText = pendingId;
    pending.textContent = 'No connection right now. Your message is kept on this device and will be sent automatically when the server is reachable.';
    pending.appendChild(document.createElement('br'));
    const retryNow = document.createElement('button');
    retryNow.className = 'btn small retry';
    retryNow.textContent = 'Try now';
    retryNow.onclick = () => flushOutbox();
    pending.appendChild(retryNow);
    return false;
  }
  pending.textContent = `Could not process that: ${e.message}\nYour words are saved in Transcripts.`;
  const retry = document.createElement('button');
  retry.className = 'btn small retry';
  retry.textContent = 'Retry';
  retry.onclick = () => { pending.remove(); pendingTexts.remove(pendingId); sendMessage(text, source, pendingId, c); };
  pending.appendChild(document.createElement('br'));
  pending.appendChild(retry);
  return false;
}

function setBusy(b) {
  // Send stays usable: a message typed meanwhile simply waits its turn (see sendMessage).
  $('sendBtn').title = b ? 'Send (waits until the current message is done)' : 'Send (Ctrl+Enter)';
}

// ---------- Recording (push-to-talk with pause; crash-safe; long recordings in segments) ----------
// Every 1-second audio chunk is written to IndexedDB as it arrives, so a reload, a crashed tab or a
// failed upload never loses speech. Long recordings are split into segments (a new MediaRecorder on
// the same stream every SEGMENT_MS of recorded time): each segment is a complete audio file well under
// the 25 MB transcription limit. Segments are transcribed in order, and texts are cached per segment
// so a retry never pays twice.
const SEGMENT_MS = Number(store.get('segmentMs', 0)) || 10 * 60 * 1000; // override only for tests
const rec = { mr: null, stream: null, mime: '', recId: null, seg: 0, chunkNo: 0, segStartedRecMs: 0, startedAt: 0, elapsed: 0, timer: null, paused: false, wakeLock: null, rotating: false };

// --- IndexedDB: store "chunks" {recId, seg, i, blob, mime}; store "recs" {recId, createdAt, mime, segs, texts, state}
const audioDb = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB not available'));
    const r = indexedDB.open('ai-companion-audio', 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      const c = db.createObjectStore('chunks', { autoIncrement: true });
      c.createIndex('recId', 'recId');
      db.createObjectStore('recs', { keyPath: 'recId' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
  const tx = async (stores, mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let out;
      Promise.resolve(fn(t)).then((v) => { out = v; });
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  };
  const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  return {
    putRec: (recObj) => tx(['recs'], 'readwrite', (t) => { t.objectStore('recs').put(recObj); }),
    getRec: (recId) => tx(['recs'], 'readonly', (t) => req(t.objectStore('recs').get(recId))),
    listRecs: () => tx(['recs'], 'readonly', (t) => req(t.objectStore('recs').getAll())),
    addChunk: (chunk) => tx(['chunks'], 'readwrite', (t) => { t.objectStore('chunks').add(chunk); }),
    segments: (recId) => tx(['chunks'], 'readonly', async (t) => {
      const rows = await req(t.objectStore('chunks').index('recId').getAll(recId));
      const bySeg = new Map();
      for (const r of rows.sort((a, b) => a.seg - b.seg || a.i - b.i)) {
        if (!bySeg.has(r.seg)) bySeg.set(r.seg, []);
        bySeg.get(r.seg).push(r);
      }
      return [...bySeg.entries()].map(([seg, list]) => ({ seg, blob: new Blob(list.map((x) => x.blob), { type: list[0].mime }) }));
    }),
    remove: (recId) => tx(['chunks', 'recs'], 'readwrite', async (t) => {
      const keys = await req(t.objectStore('chunks').index('recId').getAllKeys(recId));
      for (const k of keys) t.objectStore('chunks').delete(k);
      t.objectStore('recs').delete(recId);
    }),
  };
})();

// Live microphone level: RMS of the signal (0..1), measured every 100 ms. Used for the level bar while
// recording, for Settings → Test microphone, and to catch a near-silent recording (wrong input device,
// muted mic) before paying for a transcription that comes back empty.
const SILENT_RMS = 0.006; // ≈ -44 dBFS: well below quiet speech after the browser's automatic gain
function watchLevel(stream, onLevel) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  let ctx, src;
  try {
    ctx = new Ctx();
    src = ctx.createMediaStreamSource(stream);
  } catch { try { ctx?.close(); } catch { /* ignore */ } return null; }
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  ctx.resume?.().catch(() => {});
  const timer = setInterval(() => {
    if (ctx.state !== 'running') return; // a suspended context reads zeros: that is not silence
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    onLevel(Math.sqrt(sum / buf.length));
  }, 100);
  return { stop() { clearInterval(timer); try { src.disconnect(); } catch { /* ignore */ } ctx.close().catch(() => {}); } };
}

/** Level bar width: -60 dBFS → 0 %, -10 dBFS → 100 %. */
function levelPct(rms) {
  if (!(rms > 0)) return 0;
  return Math.max(0, Math.min(100, ((20 * Math.log10(rms) + 60) / 50) * 100));
}

/** The microphone chosen in Settings, or the default one if it isn't connected (fellBack: true). */
async function getMicStream(deviceId = state.micId) {
  const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (deviceId) {
    try {
      return { stream: await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } } }), fellBack: false };
    } catch (e) {
      if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
    }
    return { stream: await navigator.mediaDevices.getUserMedia({ audio: base }), fellBack: true };
  }
  return { stream: await navigator.mediaDevices.getUserMedia({ audio: base }), fellBack: false };
}

function pickMime() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

function recordedMs() {
  return rec.elapsed + (rec.paused ? 0 : Date.now() - rec.startedAt);
}

function startSegment() {
  const mr = new MediaRecorder(rec.stream, rec.mime ? { mimeType: rec.mime } : undefined);
  const seg = rec.seg;
  const recId = rec.recId; // this recorder's chunks always belong to the recording it was made for
  let i = 0;
  mr.ondataavailable = (ev) => {
    if (!ev.data || !ev.data.size) return;
    audioDb.addChunk({ recId, seg, i: i++, blob: ev.data, mime: mr.mimeType || rec.mime || 'audio/webm' })
      .catch((e) => banner(`Could not save audio locally (${e.message}). Keep this tab open until you press Done.`, 'error'));
  };
  mr.start(1000);
  rec.mr = mr;
  rec.segStartedRecMs = recordedMs();
}

function stopRecorder(mr = rec.mr) {
  return new Promise((resolve) => {
    if (!mr || mr.state === 'inactive') return resolve();
    mr.addEventListener('stop', () => setTimeout(resolve, 50), { once: true }); // let the last dataavailable write land
    mr.stop();
  });
}

async function rotateSegmentIfDue() {
  if (!rec.mr || rec.paused || rec.rotating) return;
  if (recordedMs() - rec.segStartedRecMs < SEGMENT_MS) return;
  rec.rotating = true;
  const old = rec.mr;
  rec.seg += 1;
  startSegment(); // start the new one first so no speech falls in a gap
  await stopRecorder(old);
  await audioDb.putRec({ ...(await audioDb.getRec(rec.recId)), segs: rec.seg + 1 }).catch(() => {});
  rec.rotating = false;
}

// One start at a time: getUserMedia can take a while (first permission prompt), and a second press
// meanwhile used to start a second recorder whose microphone was never released.
async function startRecording() {
  if (rec.starting || rec.mr) return;
  rec.starting = true;
  try { await startRecordingNow(); } finally { rec.starting = false; }
}

async function startRecordingNow() {
  stopSpeaking(); // never record the app's own voice
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    banner('Recording is not available here. On a phone the app must be opened over HTTPS (see README).', 'error');
    return;
  }
  let fellBack = false;
  try {
    ({ stream: rec.stream, fellBack } = await getMicStream());
  } catch (e) {
    banner(`Microphone not available: ${e.message}`, 'error');
    return;
  }
  rec.mime = pickMime();
  rec.recId = `r-${Date.now()}`;
  rec.seg = 0;
  rec.elapsed = 0;
  rec.startedAt = Date.now();
  rec.paused = false;
  await audioDb.putRec({ recId: rec.recId, createdAt: new Date().toISOString(), mime: rec.mime, segs: 1, texts: {}, state: 'recording', projectId: state.projectId || null, ctx: { projectId: state.projectId || undefined, docId: state.docId || undefined, mode: state.meeting ? 'meeting' : undefined } }).catch(() => {});
  startSegment();
  rec.maxLevel = 0;
  rec.levelSamples = 0;
  rec.meter = watchLevel(rec.stream, (v) => {
    if (rec.paused) return;
    rec.levelSamples += 1;
    if (v > rec.maxLevel) rec.maxLevel = v;
    $('recLevel').style.width = `${levelPct(v)}%`;
  });
  rec.timer = setInterval(() => { updateRecTime(); rotateSegmentIfDue(); }, 500);
  try { rec.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  $('recBar').hidden = false;
  $('micBtn').classList.add('recording');
  $('micBtn').title = 'Pause';
  $('pauseBtn').textContent = 'Pause';
  $('recDot').classList.remove('paused');
  $('recStatus').textContent = 'Recording';
  banner(fellBack ? 'The microphone chosen in Settings is not connected, so the default microphone is recording.' : '');
}

function updateRecTime() {
  const s = Math.floor(recordedMs() / 1000);
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  $('recTime').textContent = h ? `${h}:${String(mm).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${mm}:${String(s % 60).padStart(2, '0')}`;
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

function cleanupRecording() {
  clearInterval(rec.timer);
  rec.meter?.stop();
  rec.meter = null;
  $('recLevel').style.width = '0%';
  rec.stream?.getTracks().forEach((t) => t.stop());
  rec.wakeLock?.release?.().catch(() => {});
  rec.mr = null; rec.stream = null; rec.wakeLock = null;
  $('recBar').hidden = true;
  $('micBtn').classList.remove('recording');
  $('micBtn').title = 'Start talking';
}

async function finishRecording() {
  // rec.mr is cleared only after stopRecorder() resolves, so a double tap on Done would pass this check
  // twice and send the same recording twice: the `finishing` flag closes that gap.
  if (!rec.mr || rec.finishing) return;
  rec.finishing = true;
  const recId = rec.recId;
  try {
    await stopRecorder();
  } finally {
    rec.finishing = false;
  }
  // Measured for at least ~1 s and never above the silence level: the microphone delivered (almost) nothing.
  const quiet = rec.levelSamples >= 10 && rec.maxLevel < SILENT_RMS;
  cleanupRecording();
  const r = await audioDb.getRec(recId).catch(() => null);
  if (r) await audioDb.putRec({ ...r, state: 'stopped' }).catch(() => {});
  if (quiet) { offerQuietRecording(recId); return; }
  await processRecording(recId);
}

/** A near-silent recording is not transcribed automatically (it would come back empty and still cost);
 *  it stays saved, so a false alarm costs one click. */
function offerQuietRecording(recId) {
  const el = addMessage('assistant', 'Your microphone picked up almost nothing, so this recording was not sent. Check ⚙ Settings → Microphone: pick another input and use Test microphone. ');
  el.classList.add('error', 'quiet-rec');
  const go = document.createElement('button');
  go.className = 'btn small';
  go.textContent = 'Transcribe anyway';
  go.onclick = () => { el.remove(); processRecording(recId); };
  const open = document.createElement('button');
  open.className = 'btn small primary';
  open.textContent = 'Open Settings';
  open.onclick = () => $('openSettings').click();
  const drop = document.createElement('button');
  drop.className = 'btn small ghost';
  drop.textContent = 'Discard';
  drop.onclick = async () => { await audioDb.remove(recId).catch(() => {}); el.remove(); };
  el.append(document.createElement('br'), open, ' ', go, ' ', drop);
}

// Settings → Microphone
const micTest = { stream: null, meter: null, timer: null, max: 0, n: 0 };

async function fillMicList() {
  const sel = $('micInput');
  const cur = sel.dataset.filled ? sel.value : state.micId;
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* not available */ }
  sel.replaceChildren(new Option('System default', ''));
  let n = 0;
  for (const d of devs) {
    if (!d.deviceId || d.deviceId === 'default' || d.deviceId === 'communications') continue; // Windows aliases of real devices
    n += 1;
    sel.append(new Option(d.label || `Microphone ${n}`, d.deviceId));
  }
  if (cur && ![...sel.options].some((o) => o.value === cur)) sel.append(new Option('Chosen microphone (not connected now)', cur));
  sel.value = cur || '';
  sel.dataset.filled = '1';
}

async function startMicTest() {
  stopMicTest();
  const note = $('micTestNote');
  if (!navigator.mediaDevices) { note.textContent = 'The microphone is not available here. On a phone the app must be opened over HTTPS (see README).'; return; }
  let got;
  try { got = await getMicStream($('micInput').value); } catch (e) { note.textContent = `Microphone not available: ${e.message}`; return; }
  micTest.stream = got.stream;
  await fillMicList(); // names are visible once the browser has microphone permission
  const label = got.stream.getAudioTracks()[0]?.label || 'the microphone';
  note.textContent = `${got.fellBack ? 'The chosen microphone is not connected. ' : ''}Listening on ${label}. Say something…`;
  $('micTestBtn').textContent = 'Stop test';
  micTest.max = 0; micTest.n = 0;
  micTest.meter = watchLevel(got.stream, (v) => {
    micTest.n += 1;
    if (v > micTest.max) micTest.max = v;
    $('micTestLevel').style.width = `${levelPct(v)}%`;
  });
  micTest.label = label;
  micTest.timer = setTimeout(() => stopMicTest(true), 6000);
}

function stopMicTest(report = false) {
  clearTimeout(micTest.timer);
  micTest.meter?.stop();
  micTest.stream?.getTracks().forEach((t) => t.stop());
  const wasRunning = Boolean(micTest.stream);
  micTest.meter = micTest.stream = micTest.timer = null;
  $('micTestLevel').style.width = '0%';
  $('micTestBtn').textContent = 'Test microphone';
  if (!report || !wasRunning) return;
  const note = $('micTestNote');
  if (micTest.n < 10) note.textContent = 'Could not measure the level in this browser. Try a short recording instead.';
  else if (micTest.max < SILENT_RMS) note.textContent = `Almost nothing came in from ${micTest.label}. Pick another microphone above, check that it isn't muted (Windows: Settings → System → Sound → Input), and test again.`;
  else if (micTest.max < 0.03) note.textContent = `${micTest.label} works but is quiet. Speak a little closer if words get missed.`;
  else note.textContent = `${micTest.label} sounds good.`;
}

/** Transcribe all segments of a stored recording (cached per segment), then send the joined text. */
async function processRecording(recId, { fromOutbox = false } = {}) {
  const pending = addMessage('user', 'Transcribing…', { pending: true });
  $('micBtn').disabled = true;
  try {
    const meta = (await audioDb.getRec(recId)) || { recId, texts: {} };
    const segs = await audioDb.segments(recId);
    if (!segs.length || segs.every((s) => s.blob.size < 1000)) {
      pending.remove();
      await audioDb.remove(recId);
      banner('That recording was empty. Try again.', 'warn');
      return;
    }
    const texts = { ...(meta.texts || {}) };
    for (const s of segs) {
      if (texts[s.seg] !== undefined || s.blob.size < 1000) continue;
      if (segs.length > 1) pending.textContent = `Transcribing part ${s.seg + 1} of ${segs.length}…`;
      const { text } = await api(`/api/transcribe?sessionId=${encodeURIComponent(state.sessionId)}${state.projectId ? `&projectId=${encodeURIComponent(state.projectId)}` : ''}`, {
        method: 'POST', body: s.blob, raw: true, headers: { 'Content-Type': s.blob.type.split(';')[0] || 'audio/webm' },
      });
      texts[s.seg] = text;
      await audioDb.putRec({ ...meta, texts, state: 'transcribing' }).catch(() => {});
    }
    const full = segs.map((s) => texts[s.seg] || '').join(' ').replace(/\s+/g, ' ').trim();
    pending.remove();
    if (!full) { await audioDb.remove(recId); banner('No speech was recognised in that recording.', 'warn'); return; }
    if (state.review) {
      const typed = $('textInput').value.trim(); // never overwrite something typed meanwhile
      $('textInput').value = typed ? `${typed}\n${full}` : full;
      autoGrow();
      $('textInput').focus();
      await audioDb.remove(recId); // the text is in the box and in the server's raw transcript log
    } else {
      // The server logs the transcript before any LLM call, so the audio can go now.
      await audioDb.remove(recId);
      await sendMessage(full, 'voice', null, meta.ctx || null, { fromOutbox }); // as it was recorded (project, meeting mode)
    }
  } catch (e) {
    pending.classList.remove('pending');
    pending.classList.add('error');
    if (e.offline) {
      const meta = await audioDb.getRec(recId).catch(() => null);
      if (meta) await audioDb.putRec({ ...meta, state: 'queued' }).catch(() => {});
      updateQueueStatus();
      pending.dataset.outboxRec = recId;
      pending.textContent = 'No connection right now. The recording is saved on this device and will be transcribed and sent automatically when the server is reachable.';
      pending.appendChild(document.createElement('br'));
      const retryNow = document.createElement('button');
      retryNow.className = 'btn small retry';
      retryNow.textContent = 'Try now';
      retryNow.onclick = () => flushOutbox();
      pending.appendChild(retryNow);
      return false;
    }
    // A server answer (not "offline"): the outbox must not retry this on every start, so it is no longer
    // "queued"; it stays saved, offered after a reload, and the user can retry or discard it.
    const meta = await audioDb.getRec(recId).catch(() => null);
    if (meta && meta.state === 'queued') await audioDb.putRec({ ...meta, state: 'stopped' }).catch(() => {});
    pending.textContent = `Transcription failed: ${e.message}. The recording is saved on this device.`;
    const retry = document.createElement('button');
    retry.className = 'btn small retry';
    retry.textContent = 'Retry transcription';
    retry.onclick = () => { pending.remove(); processRecording(recId); };
    const drop = document.createElement('button');
    drop.className = 'btn small ghost retry';
    drop.textContent = 'Discard';
    drop.onclick = async () => { if (confirm('Delete this recording permanently?')) { await audioDb.remove(recId).catch(() => {}); pending.remove(); } };
    pending.appendChild(document.createElement('br'));
    pending.append(retry, ' ', drop);
  } finally {
    $('micBtn').disabled = false;
  }
}

async function discardRecording() {
  if (!rec.mr) return;
  if (!confirm('Discard this recording?')) return;
  const recId = rec.recId;
  await stopRecorder();
  cleanupRecording();
  await audioDb.remove(recId).catch(() => {});
}

/** On start-up: offer recordings that were never transcribed (tab closed, crash, network failure). */
async function checkUnsentRecordings() {
  let recs = [];
  try { recs = await audioDb.listRecs(); } catch { return; }
  for (const r of recs) {
    if ((rec.recId === r.recId && rec.mr) || r.state === 'queued') continue; // queued ones are sent by the outbox
    const segs = await audioDb.segments(r.recId).catch(() => []);
    const bytes = segs.reduce((n, s) => n + s.blob.size, 0);
    if (bytes < 1000) { await audioDb.remove(r.recId).catch(() => {}); continue; }
    $('emptyHint')?.remove();
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.textContent = `You have an unsent recording from ${new Date(r.createdAt).toLocaleString()} (${Math.round(bytes / 1024)} KB). `;
    const go = document.createElement('button');
    go.className = 'btn small primary';
    go.textContent = 'Transcribe and send';
    go.onclick = () => { el.remove(); processRecording(r.recId); };
    const drop = document.createElement('button');
    drop.className = 'btn small ghost';
    drop.textContent = 'Discard';
    drop.onclick = async () => { if (confirm('Delete this recording permanently?')) { await audioDb.remove(r.recId); el.remove(); } };
    el.append(document.createElement('br'), go, ' ', drop);
    $('messages').appendChild(el);
  }
}

// Purpose templates for a project's standing instructions (VISION §1: custom prompts per purpose).
// They shape structure and the discussion partner's focus; the compile rules (keep every detail, never
// invent, mark AI text) always apply on top.
const INSTRUCTION_TEMPLATES = {
  story: 'This is a story I am writing. Keep separate documents for Characters (one section per character: looks, background, traits, relationships), Plot (by act or chapter, in story order), World (places, rules, history) and Manuscript notes. When I talk about a scene, note which chapter it belongs to if I say so. As a discussion partner, point out contradictions with what is already established (ages, timelines, who knows what) and ask about motivations.',
  spec: 'This is a software app I am specifying. Keep documents for Overview (problem, target users, positioning), Features (one section per feature: what it does, use cases, edge cases), Requirements (separate established requirements from tentative ideas), Tech notes and Open questions. Use short bullet lists. As a discussion partner, ask about the user, the edge cases and what is in or out of the first version.',
  business: 'This is a business idea. Keep documents for Idea and value proposition, Customers and market, Revenue model and pricing, Marketing and channels, Risks and Next steps. Keep every number I say exactly as I said it. As a discussion partner, ask who pays, how much and why now, and point out assumptions I have not checked.',
  reflection: 'These are my personal reflections. Write them in the first person, in my own words and tone; do not make them sound clinical or turn them into advice. Organize by theme (with the date when I mention one). As a discussion partner, listen more than you advise, reflect back what you hear, and ask at most one gentle question.',
  planning: 'This is work planning. Keep documents for Goals, Tasks (as checkboxes "- [ ]", with owner and deadline when I say them), Decisions (with the date) and Notes. Mark priorities with [prio: high|medium|low] when I state them. As a discussion partner, point out tasks without an owner or a deadline and conflicting priorities.',
};

// ---------- Outbox: send what was said offline, automatically ----------
// Only items that never reached the server are queued (network failure). Server-side errors keep their
// manual Retry, so a broken key or an empty account can never cause a retry loop.
const outbox = { offline: false, timer: null, flushing: false };

function markOffline() {
  if (outbox.offline) return;
  outbox.offline = true;
  document.body.classList.add('offline');
  banner('Offline: what you record or type is kept on this device and sent automatically when the server is reachable again.', 'warn');
  outbox.timer = setInterval(flushOutbox, 15000);
}

async function flushOutbox() {
  if (outbox.flushing || state.busy || rec.mr) return;
  outbox.flushing = true;
  try {
    try {
      const h = state.token ? { 'x-app-token': state.token } : {};
      const res = await fetch('/api/health', { headers: h, cache: 'no-store' });
      if (!res.ok) return;
    } catch { return; } // still offline
    const wasOffline = outbox.offline;
    outbox.offline = false;
    clearInterval(outbox.timer);
    document.body.classList.remove('offline');
    if (wasOffline) await init(!state.initDone);
    // Re-read the queue after every item: a message made DURING the flush queues up behind the items
    // still waiting (see deliverMessage) and must be sent in this same flush, after them.
    const tried = new Set(); // never the same item twice in one flush (no loop on a persistent error)
    let sent = 0;
    for (;;) {
      const r = (await audioDb.listRecs().catch(() => [])).filter((x) => x.state === 'queued' && !tried.has(x.recId)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0];
      if (!r) break;
      tried.add(r.recId);
      document.querySelectorAll(`[data-outbox-rec="${r.recId}"]`).forEach((el) => el.remove());
      await processRecording(r.recId, { fromOutbox: true });
      if (outbox.offline) return; // lost the connection again; the rest stays queued
      sent += 1;
    }
    for (;;) {
      const t = pendingTexts.all().find((x) => x.queued && !tried.has(x.id));
      if (!t) break;
      tried.add(t.id);
      document.querySelectorAll(`[data-outbox-text="${t.id}"]`).forEach((el) => el.remove());
      pendingTexts.remove(t.id);
      await sendMessage(t.text, t.source, t.id, t.ctx || null, { fromOutbox: true });
      if (outbox.offline) return;
      sent += 1;
    }
    if (wasOffline || sent) banner(sent ? `Back online: sent ${sent} saved item(s).` : 'Back online.');
  } finally {
    outbox.flushing = false;
    updateQueueStatus();
  }
}
window.addEventListener('online', () => flushOutbox());

// ---------- Wiring ----------
function autoGrow() {
  const t = $('textInput');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, window.innerHeight * 0.4)}px`;
}

function wire() {
  // Mic button: quick tap = start / pause-resume (then Done); press and HOLD (> 350 ms) = push-to-talk:
  // records while held and sends on release. Space bar does the same on a PC when not typing.
  let holdTimer = null;
  let holding = false;
  let pressed = false;
  let startedByPress = false;
  const press = async () => {
    pressed = true;
    holding = false;
    if (rec.starting) { startedByPress = true; return; } // the microphone is still starting: ignore extra presses
    startedByPress = !rec.mr;
    // Start the hold timer BEFORE awaiting the microphone (which can take a while the first time):
    // a quick tap that is released meanwhile must never turn into a "hold".
    clearTimeout(holdTimer);
    const markHold = () => { holding = true; $('recStatus').textContent = 'Recording, release to send'; };
    const pressedAt = Date.now();
    holdTimer = setTimeout(() => { if (pressed && rec.mr) markHold(); }, 350);
    if (startedByPress) {
      await startRecording();
      // A slow microphone (Bluetooth headset, first use) can start after the timer fired: if the button
      // is still held by then, it is a hold too, or releasing would do nothing and the recording run on.
      if (pressed && rec.mr && !holding && Date.now() - pressedAt >= 350) markHold();
    }
  };
  const release = async () => {
    pressed = false;
    clearTimeout(holdTimer);
    if (holding) { holding = false; await finishRecording(); return; }
    if (!startedByPress && rec.mr) togglePause(); // short tap on a running recording = pause/resume
  };
  $('micBtn').onclick = null;
  $('micBtn').addEventListener('pointerdown', (e) => { if (e.button === 0 && !$('micBtn').disabled) { e.preventDefault(); press(); } });
  $('micBtn').addEventListener('pointerup', (e) => { e.preventDefault(); release(); });
  $('micBtn').addEventListener('pointerleave', () => { if (holding) release(); });
  // A cancelled touch (incoming call, system gesture, the browser taking over the touch) is not "I'm done":
  // keep the recording, paused, so the user decides (Resume or Done). VISION §2.1: sending is explicit.
  $('micBtn').addEventListener('pointercancel', () => {
    pressed = false;
    clearTimeout(holdTimer);
    if (!holding) return;
    holding = false;
    if (rec.mr && !rec.paused) togglePause();
    $('recStatus').textContent = 'Paused (touch interrupted). Resume or Done';
  });
  $('micBtn').addEventListener('contextmenu', (e) => e.preventDefault()); // long-press menu on phones
  let spaceDown = false;
  const typing = () => ['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement?.tagName) || document.querySelector('dialog[open]');
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && !e.repeat && !typing()) { e.preventDefault(); if (!spaceDown) { spaceDown = true; press(); } } });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space' && spaceDown) { e.preventDefault(); spaceDown = false; release(); } });
  $('pauseBtn').onclick = togglePause;
  $('doneBtn').onclick = finishRecording;
  $('cancelRecBtn').onclick = discardRecording;
  $('sendBtn').onclick = () => { const t = $('textInput').value; $('textInput').value = ''; autoGrow(); sendMessage(t, state.review && t ? 'voice-reviewed' : 'text'); };
  $('textInput').addEventListener('input', autoGrow);
  $('textInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('sendBtn').click(); } });
  $('projectSelect').onchange = async (e) => { state.projectId = e.target.value; store.set('projectId', state.projectId); state.docId = ''; await loadDocs(); };
  $('docSelect').onchange = async (e) => {
    if (!$('docEditor').hidden && $('docEditText').value !== ($('docView').dataset.raw || '') && !confirm('Leave the editor? Your unsaved changes are discarded.')) { e.target.value = state.docId; return; }
    state.docId = e.target.value; store.set('docId', state.docId); await showDoc(undefined, { force: true });
  };
  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => showTab(t.dataset.tab); });
  $('toggleScreen').onclick = () => {
    const hidden = $('screen').classList.toggle('hidden');
    if (isPhone()) store.set('phoneScreenHidden', hidden); // remembered on the phone only
  };
  $('editDocBtn').onclick = () => {
    cardsMode = false; applyCardsMode();
    $('docEditText').value = $('docView').dataset.raw || '';
    $('docEditText').dataset.base = $('docView').dataset.rev || '';
    // The editor stays bound to THIS document, even if a reply switches the selected document meanwhile.
    $('docEditText').dataset.pid = state.projectId;
    $('docEditText').dataset.docId = state.docId;
    $('docView').hidden = true; $('docEditor').hidden = false;
  };
  $('cancelEditBtn').onclick = () => {
    if ($('docEditText').value !== ($('docView').dataset.raw || '') && !confirm('Discard your changes to this document?')) return;
    showDoc(undefined, { force: true });
  };
  $('historySelect').onchange = (e) => showVersion(e.target.value);
  $('restoreBtn').onclick = restoreVersion;
  $('backToCurrentBtn').onclick = () => showDoc();
  // Tick / untick a checkbox (meeting action items) right in the document view: flips that one line and
  // saves through the normal manual-save path (per-doc lock, version history, 409 if the doc changed).
  // Taps are saved one after another (a quick second tap waits for the first save instead of hitting a false
  // "changed meanwhile"); a tap on an item that is already being saved (double tap) is ignored.
  let tickChain = Promise.resolve();
  const ticking = new Set();
  $('docView').addEventListener('click', (e) => {
    const li = e.target.closest('li.task[data-line]');
    const view = $('docView');
    if (!li || !$('versionBar').hidden || !$('docEditor').hidden || !view.dataset.doc) return;
    const doc = view.dataset.doc; // the document this view shows (state may already point at another one)
    const n = Number(li.dataset.line);
    const key = `${doc}#${n}`;
    // Same line split as renderMarkdown (CRLF, lone CR, LF), keeping each line ending as it was.
    const lineOf = (raw) => raw.split(/(\r\n|\r|\n)/)[2 * n];
    const tapped = lineOf(view.dataset.raw || '');
    if (ticking.has(key) || tapped === undefined) return;
    ticking.add(key);
    tickChain = tickChain.then(async () => {
      // The view may have been reloaded by an earlier tick: only flip if it is still the same doc and line.
      if (view.dataset.doc !== doc || !$('versionBar').hidden || !$('docEditor').hidden) return;
      const parts = (view.dataset.raw || '').split(/(\r\n|\r|\n)/);
      const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\].*)$/.exec(parts[2 * n] || '');
      if (!m || parts[2 * n] !== tapped) {
        if (m) banner('The document changed meanwhile; it is reloaded now, tap again.', 'error');
        return;
      }
      parts[2 * n] = `${m[1]}${m[2] === ' ' ? 'x' : ' '}${m[3]}`;
      const [pid, docId] = doc.split('/');
      try {
        await api(`/api/projects/${pid}/docs/${docId}`, { method: 'PUT', body: { content: parts.join(''), baseRev: view.dataset.rev || undefined } });
      } catch (err) {
        banner(/changed|409/i.test(err.message) ? 'The document changed meanwhile; it is reloaded now, tap again.' : `Could not save the tick: ${err.message}`, 'error');
      }
      // Not forced: an editor opened meanwhile keeps its text (its save then gets the usual 409 check).
      if (state.projectId === pid && state.docId === docId) await showDoc();
    }).catch(() => {}).finally(() => ticking.delete(key));
  });
  $('saveEditBtn').onclick = async () => {
    try {
      const ed = $('docEditText');
      await api(`/api/projects/${ed.dataset.pid}/docs/${ed.dataset.docId}`, { method: 'PUT', body: { content: ed.value, baseRev: ed.dataset.base || undefined } });
      if (state.projectId !== ed.dataset.pid || state.docId !== ed.dataset.docId) {
        state.projectId = ed.dataset.pid; state.docId = ed.dataset.docId; store.set('projectId', state.projectId); store.set('docId', state.docId);
        $('docEditor').hidden = true;
        await loadProjects();
      }
      await showDoc(undefined, { force: true });
    } catch (e) { banner(`Save failed: ${e.message}`, 'error'); }
  };
  $('driveConnectBtn').onclick = async () => {
    try { location.href = (await api('/api/google/auth-url')).url; } catch (e) { banner(e.message, 'error'); }
  };
  $('driveDisconnectBtn').onclick = async () => {
    if (!confirm('Disconnect Google Drive? Your files stay in Drive; the app just loses access until you connect again.')) return;
    try { await api('/api/google/disconnect', { method: 'POST' }); await init(false); } catch (e) { banner(e.message, 'error'); }
  };
  $('driveImportBtn').onclick = async () => {
    try {
      const r = await api('/api/google/import-local', { method: 'POST' });
      banner(`Copied ${r.projects} project(s) and ${r.docs} document(s) to Drive${r.skipped.length ? `; skipped (already in Drive): ${r.skipped.join(', ')}` : ''}.`);
      await loadProjects();
    } catch (e) { banner(`Copy failed: ${e.message}`, 'error'); }
  };
  $('auditBtn').onclick = runAudit;
  $('unsureBtn').onclick = checkUnsureFacts;
  $('tidyBtn').onclick = async () => {
    if (!state.projectId || !state.docId) return;
    if (!confirm('Reorganize this document? Same content, better structure. It is only saved if nothing gets lost, and you can undo it from History.')) return;
    $('tidyBtn').disabled = true;
    banner('Reorganizing… (this can take a little while for long documents)');
    try {
      const r = await api(`/api/projects/${state.projectId}/docs/${state.docId}/reorganize`, { method: 'POST' });
      banner(r.ok ? `Tidied up: ${r.message} (Undo: History → newest version.)` : r.message, r.ok ? 'warn' : 'error');
      await showDoc();
    } catch (e) { banner(`Tidy up failed: ${e.message}`, 'error'); } finally { $('tidyBtn').disabled = false; }
  };
  $('instrTemplate').onchange = (e) => {
    const t = INSTRUCTION_TEMPLATES[e.target.value];
    e.target.value = '';
    if (!t) return;
    const box = $('projectInstrInput');
    if (box.value.trim() && !confirm('Replace the current instructions with this template? (You can edit it afterwards.)')) return;
    box.value = t;
  };
  $('gdocBtn').onclick = async () => {
    // Open the tab now (inside the click), so the browser doesn't block it as a popup after the wait.
    const tab = window.open('about:blank', '_blank');
    $('gdocBtn').disabled = true;
    try {
      const r = await api(`/api/projects/${state.projectId}/docs/${state.docId}/export-gdoc`, { method: 'POST' });
      if (tab) tab.location = r.url; else location.href = r.url;
      banner(r.created ? 'Google Doc created in your Drive folder. It is a snapshot for reading and sharing; press the button again after changes to update it.' : 'Google Doc updated with the current text.');
    } catch (e) {
      tab?.close();
      banner(`Google Doc export failed: ${e.message}`, 'error');
    } finally { $('gdocBtn').disabled = false; }
  };
  $('meetingToggle').checked = state.meeting;
  document.body.classList.toggle('meeting', state.meeting);
  $('meetingToggle').onchange = (e) => {
    state.meeting = e.target.checked;
    store.set('meeting', state.meeting);
    document.body.classList.toggle('meeting', state.meeting);
    if (state.meeting) banner('Meeting mode: record the discussion and press Done when the meeting (or a part of it) is over. It becomes dated meeting notes.');
    else banner('');
  };
  $('cardsBtn').onclick = () => { cardsMode = !cardsMode; applyCardsMode(); };
  $('prioFilter').onchange = renderCards;
  $('prioSort').onchange = renderCards;
  $('searchForm').onsubmit = runSearch;
  $('searchAllProjects').onchange = () => runSearch();
  $('todosBtn').onclick = () => { $('searchInput').value = ''; showTodos(); };
  $('exportBtn').onclick = () => downloadExport(false);
  $('exportTxBtn').onclick = () => downloadExport(true);
  $('exportDocxBtn').onclick = () => downloadExport(false, 'docx');
  $('wordBtn').onclick = () => state.docId && downloadExport(false, 'docx', state.docId);
  $('importBtn').onclick = () => $('importInput').click();
  $('importInput').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    let last = null;
    for (const f of files) {
      try {
        const h = { 'Content-Type': 'application/octet-stream' };
        if (state.token) h['x-app-token'] = state.token;
        const res = await fetch(`/api/projects/${state.projectId}/import?filename=${encodeURIComponent(f.name)}`, { method: 'POST', headers: h, body: f });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        last = data;
      } catch (err) { banner(`Could not import ${f.name}: ${err.message}`, 'error'); }
    }
    if (last) { banner(`Imported ${files.length === 1 ? `"${last.title}"` : `${files.length} files`}. You can now talk about it and the agent will add to it.`); await openDoc(state.projectId, last.id); }
  };
  $('projectSettingsBtn').onclick = () => {
    const p = state.projects.find((x) => x.id === state.projectId);
    if (!p) return;
    $('projectNameInput').value = p.name;
    $('projectDescInput').value = p.description || '';
    $('projectInstrInput').value = p.instructions || '';
    $('projectDialog').showModal();
  };
  $('projectDialog').addEventListener('close', async () => {
    if ($('projectDialog').returnValue !== 'save' || !state.projectId) return;
    try {
      await api(`/api/projects/${state.projectId}`, { method: 'PATCH', body: { name: $('projectNameInput').value, description: $('projectDescInput').value, instructions: $('projectInstrInput').value } });
      await loadProjects();
      banner('Project settings saved.');
    } catch (e) { banner(`Could not save project settings: ${e.message}`, 'error'); }
  });
  $('openSettings').onclick = () => { $('tokenInput').value = state.token; $('reviewInput').checked = state.review; $('webInput').checked = state.web; $('speakInput').checked = state.speak; $('voiceSourceInput').value = state.voiceSource; delete $('micInput').dataset.filled; fillMicList(); $('settings').showModal(); showUsage(); };
  $('micTestBtn').onclick = () => (micTest.stream ? stopMicTest(true) : startMicTest());
  $('micInput').onchange = () => { if (micTest.stream) startMicTest(); };
  $('settings').addEventListener('close', async () => {
    stopMicTest();
    state.micId = $('micInput').value; store.set('micId', state.micId);
    state.token = $('tokenInput').value.trim(); store.set('token', state.token);
    state.review = $('reviewInput').checked; store.set('review', state.review);
    state.web = $('webInput').checked; store.set('web', state.web);
    if (state.docId && $('docEditor').hidden) await showDoc(null).catch(() => {}); // show/hide 'Check unsure facts'
    state.speak = $('speakInput').checked; store.set('speak', state.speak);
    state.voiceSource = $('voiceSourceInput').value === 'device' ? 'device' : 'openai'; store.set('voiceSource', state.voiceSource);
    if (!state.speak) stopSpeaking();
    await init(false);
  });
  window.addEventListener('beforeunload', (e) => { if (rec.mr) { e.preventDefault(); e.returnValue = ''; } });
}

function renderStorage(st) {
  state.driveConnected = Boolean(st && st.mode === 'drive' && st.driveConnected);
  const info = $('storageInfo');
  $('driveConnectBtn').hidden = $('driveImportBtn').hidden = $('driveDisconnectBtn').hidden = true;
  if (!st || st.mode !== 'drive') {
    info.textContent = 'On this computer (the data folder). To use Google Drive: set STORAGE=drive and your Google client values in .env (see docs/QUESTIONS.md Q3), then restart.';
    return;
  }
  if (!st.googleConfigured) { info.textContent = 'Google Drive is selected, but GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are missing in .env.'; return; }
  if (!st.driveConnected) {
    info.textContent = 'Google Drive is selected but not connected yet. The app only gets access to files it creates itself, never the rest of your Drive.';
    $('driveConnectBtn').hidden = false;
    return;
  }
  info.textContent = 'Google Drive, folder "AI Companion" (the app can only see files it created). Raw transcripts are also kept on this computer.';
  $('driveImportBtn').hidden = false;
  $('driveDisconnectBtn').hidden = false;
}

const isPhone = () => window.matchMedia('(max-width: 820px)').matches;

/**
 * On a phone the document panel takes ~half the screen. With nothing to show yet (no project) it starts
 * closed, so the conversation and the mic get the room; later the user's own ▤ choice is remembered.
 * It still opens by itself when there is something to see ("show me…", "open the character sheet").
 */
function applyPhoneScreenDefault() {
  if (!isPhone()) return;
  const pref = store.get('phoneScreenHidden', null);
  const hide = pref === null ? !state.projectId : pref;
  $('screen').classList.toggle('hidden', Boolean(hide));
}

// Launched from a home-screen shortcut (long-press the app icon: "Record" / "Type a note") or from
// another app's Share menu (Web Share Target: GET /?title=…&text=…&url=…; the spec replaces the action's
// query, so a share is recognised by these parameters). A share only fills the
// text box (sending stays explicit, so the user can pick the project first); "Record" starts recording
// right away, as a tap would (tap again to pause, Done to send).
let launchActionDone = false;
function handleLaunchAction(qp) {
  // Once per page load: init() runs again when an offline start reaches the server later, and a
  // shortcut must not start a recording by itself then (or a share be pasted twice).
  if (launchActionDone) return;
  launchActionDone = true;
  const action = qp.get('action');
  const isShare = ['title', 'text', 'url'].some((k) => qp.has(k));
  const shared = isShare ? [qp.get('title'), qp.get('text'), qp.get('url')].map((x) => String(x || '').trim()).filter(Boolean) : [];
  if (!action && !isShare) return;
  history.replaceState(null, '', '/'); // a reload must not record or paste again
  if (shared.length) {
    // Some apps put the link inside the text as well: don't paste it twice.
    const parts = shared.filter((x, i) => !shared.some((y, j) => j !== i && y !== x && y.includes(x)));
    const t = $('textInput');
    t.value = (t.value ? `${t.value}\n\n` : '') + [...new Set(parts)].join('\n');
    autoGrow();
    t.focus();
    banner('Shared text is in the message box. Pick the project if needed, then Send.', 'info');
  } else if (isShare) {
    banner('Nothing to add from that share (only text and links can be shared here).', 'warn');
  } else if (action === 'record') {
    startRecording();
  } else if (action === 'type') {
    $('textInput').focus();
  }
}

async function init(first = true) {
  try {
    const h = await api('/api/health');
    $('serverInfo').textContent = `Models: ${h.models.chat} (chat), ${h.models.transcribe} (speech).`;
    renderStorage(h.storage);
    const qp = new URLSearchParams(location.search);
    if (first && (qp.has('drive') || qp.has('drive_error'))) history.replaceState(null, '', '/');
    if (!h.openaiConfigured) banner('The server has no OpenAI API key yet. Add OPENAI_API_KEY to .env and restart the server.', 'error');
    else if (qp.get('drive_error')) banner(`Google Drive was not connected: ${qp.get('drive_error')}`, 'error');
    else if (h.storage && h.storage.mode === 'drive' && !h.storage.driveConnected) {
      banner('Connect Google Drive to load and save your documents (Settings ⚙ → Connect Google Drive).', 'error');
      return;
    } else banner(qp.get('drive') === 'connected' ? 'Google Drive connected.' : '');
    await loadProjects();
    if (first) { checkUnsentRecordings(); offerUnsentTexts(); updateQueueStatus(); applyPhoneScreenDefault(); }
    if (first) handleLaunchAction(qp);
    state.initDone = true;
    // Items queued in an earlier offline session (the app was closed meanwhile) go out now.
    if (first) setTimeout(flushOutbox, 0);
  } catch (e) {
    if (e.offline) {
      banner('Offline: what you record or type is kept on this device and sent automatically when the server is reachable again.', 'warn');
      // Recording and typing work offline (outbox): a shortcut or share opened now is handled now.
      if (first) handleLaunchAction(new URLSearchParams(location.search));
    }
    else if (/token/i.test(e.message)) { banner('This server needs an access token. Open ⚙ Settings.', 'error'); if (first) $('openSettings').click(); }
    else banner(`Cannot reach the server: ${e.message}`, 'error');
  }
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
wire();
init();
