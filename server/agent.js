'use strict';
// The agent pipeline for one user message (spoken or typed):
//   1. Save the raw text to the master transcript log (before any LLM call, so nothing is lost).
//   2. ROUTER: which project, which kind of message, which documents.
//   3a. capture  -> COMPILE into each target document (scoped context), then a short ACK reply.
//   3b. question/show/chat -> ANSWER from the relevant documents only, optionally with an on-screen display.
//   4. Save the conversation turn.

const prompts = require('./prompts');
const { applyEdit, contextView, setItemPriority, moveSections, parseDoc, serializeDoc, normalizeHeading } = require('./markdown');
const { createLocks } = require('./lock');
const { keyDetails, missingDetails, nameStem } = require('./details');
const { relatedSections, openTodos } = require('./search');

const MAX_TARGETS = 3;

/**
 * Text of one list item from the model: usually a string, sometimes an object ({decision: '…'},
 * {question: '…', owner: '…'}). Never "[object Object]": known text keys first, else all string values.
 */
function itemText(x) {
  if (x == null) return '';
  if (typeof x !== 'object') return String(x).trim();
  for (const k of ['text', 'decision', 'question', 'item', 'what', 'content', 'title', 'description']) if (typeof x[k] === 'string' && x[k].trim()) return x[k].trim();
  return Object.values(x).filter((v) => typeof v === 'string' || typeof v === 'number').join(' – ').trim();
}

/**
 * Index just after the closing bracket of the first `[unsure: …]` marker on a line, counting nested
 * brackets ("[unsure: [Gare du Nord] or Gare de l'Est?]"); -1 if there is no marker. An unclosed marker
 * ends at the end of the line.
 */
function unsureMarkerEnd(line) {
  const start = line.search(/\[unsure:/i);
  if (start === -1) return -1;
  let depth = 0;
  for (let i = start; i < line.length; i++) {
    if (line[i] === '[') depth += 1;
    else if (line[i] === ']' && --depth === 0) return i + 1;
  }
  return line.length;
}

/** Split text into pieces of at most `max` chars, at sentence ends where possible (else at spaces). */
function splitByChars(text, max) {
  const out = [];
  let rest = String(text).trim();
  while (rest.length > max) {
    const win = rest.slice(0, max);
    let cut = Math.max(win.lastIndexOf('. '), win.lastIndexOf('? '), win.lastIndexOf('! '), win.lastIndexOf('\n'));
    if (cut < max * 0.5) cut = win.lastIndexOf(' ');
    if (cut < max * 0.5) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Short content hash of a document, for "did it change since the editor was opened?" checks. */
// "Undo", "undo that", "ångra", "ångra det där" alone: no routing call needed.
const BARE_UNDO = /^\s*(?:(?:hmm+|no|nej|oops|oj|wait|vänta)[,.!]?\s+)*(?:please\s+)?(?:undo|ångra)(?:\s+(?:that|it|the last (?:one|change|message)|det(?:\s+där)?|senaste))?\s*(?:please|tack)?\s*[.!]?\s*$/i;
const SWEDISH = /[åäö]|\b(?:det|och|jag|inte|där|tack)\b/i;

function docRev(content) {
  return require('crypto').createHash('sha1').update(String(content)).digest('hex').slice(0, 16);
}

/**
 * Remember what a document looked like right after this message's own save (for voice undo). If something
 * else changed it between two saves of the same message, undo must not restore over that change: 'changed'
 * never matches a real fingerprint, so undoLast refuses for that message.
 */
function noteSaved(result, pid, docId, before, after) {
  const k = `${pid}/${docId}`;
  result.revs = result.revs || {};
  result.revs[k] = k in result.revs && result.revs[k] !== docRev(before) ? 'changed' : docRev(after);
}

/**
 * Content words for the "nothing lost" check: lowercased words of ≥ 3 letters plus EVERY number (ages,
 * counts and prices are short but matter), without markdown syntax (heading hashes, list numbering).
 * Heading words count too, because headings often are content ("## Jessica"): a tidy-up that merges
 * "## Jessica" and "## Tom" into "## Traits" loses who each trait belongs to and must be refused.
 * Generic structure words ("## Notes", "## More", "## Övrigt") may be renamed freely, so they don't count.
 */
const GENERIC_HEADING_WORDS = new Set(('notes note more misc miscellaneous other others various general stuff things ideas idea ' +
  'todo todos details info information overview summary section sections part parts unsorted verbatim new old random ' +
  'anteckningar anteckning mer övrigt övriga diverse allmänt idéer idé saker detaljer översikt sammanfattning del delar ' +
  'osorterat ordagrant nytt nya gamla the and för och').split(' '));
function contentWords(md, { headingsAsContent = false } = {}) {
  const words = (t) => (t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length >= 3 || /\p{N}/u.test(w));
  const out = [];
  for (const raw of String(md).split('\n')) {
    const h = raw.match(/^#{1,6}\s+(.*)$/);
    if (h) out.push(...words(h[1]).filter((w) => headingsAsContent || !GENERIC_HEADING_WORDS.has(w)));
    else out.push(...words(raw.replace(/^\s*\d+[.)]\s+/, '')));
  }
  return out;
}

/**
 * How much of `before` survives in `after`: share of distinct content words of `before` still present,
 * plus total word ratio. Used to refuse a reorganization that drops content.
 */
function coverage(before, after) {
  // The new version is read whole (content may move INTO a heading, e.g. "## Jessica").
  const a = new Set(contentWords(after, { headingsAsContent: true }));
  const b = [...new Set(contentWords(before))];
  const kept = b.filter((w) => a.has(w)).length;
  return { distinct: b.length ? kept / b.length : 1, ratio: contentWords(after, { headingsAsContent: true }).length / Math.max(1, contentWords(before).length), missing: b.filter((w) => !a.has(w)).slice(0, 30) };
}
// Words that mark a sentence as changing something said before (English + Swedish, as spoken).
// (Letter lookarounds, not \b: \b treats å/ä/ö as non-letters, so it would never match "ändra".)
// Scrapping/removing counts too: "scrap the betrayal at Ost" removes Ost on purpose (COMPILE rule 4).
const CORRECTION_CUE = /(?<![\p{L}\p{N}])(?:not|no longer|instead|actually|rather|change|changed|make that|scratch that|correction|wrong|forget|scrap|scrapped|drop|dropped|remove|removed|delete|deleted|get rid of|inte|istället|i stället|egentligen|ändra|ändrat|ändrar|snarare|nej|glöm|fel|stryk|stryker|ta bort|skippa|skrota|släng)(?![\p{L}\p{N}])/iu;
// Content words for guessDoc: 4+ letters, a 6-letter prefix as a crude stem ("characters" = "character"),
// minus words that say nothing about where a message goes.
const GUESS_STOP = new Set(['that', 'this', 'with', 'there', 'about', 'would', 'should', 'have', 'from', 'what', 'when', 'where', 'they', 'them', 'their', 'also', 'just', 'like', 'idea', 'ideas', 'notes', 'some', 'more', 'other', 'into', 'then', 'than', 'actually', 'maybe', 'make', 'want', 'need', 'think', 'really', 'something', 'det', 'och', 'att', 'som', 'för', 'med', 'inte', 'också', 'kanske', 'idé', 'idén', 'eller', 'bara', 'ska', 'vill', 'har', 'den', 'detta', 'om']);
const guessWords = (t) => (String(t || '').toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length >= 4 && !GUESS_STOP.has(w)).map((w) => w.slice(0, 6));
// Short navigation commands ("open the character sheet", "byt till DesignJoy"): no content to compile.
// The message announces something new ("new project", "I'm starting a podcast", "ny idé", "jag funderar på att
// starta…"): with another project open, a compile into a blank document also starts with the router
// (startSpeculation), so a new project doesn't wait for a second round trip. Only a hint: the router decides.
const NEW_START = /\b(new (project|idea|story|novel|book|app|podcast|business|thing)|(i'?m|i am) (starting|planning|thinking (about|of) (starting|making|doing|planning))|i want to (start|make|write|build|plan|organi[sz]e)|let'?s (start|plan))\b|(nytt projekt|ny idé|nytt (förslag|påhitt)|jag (vill|ska|tänker|funderar på att|planerar att) (starta|göra|skriva|bygga|planera|ordna)|jag planerar)/i;
const NAV_COMMAND = /^\s*(?:please\s+)?(?:open|switch to|go to|show|öppna|byt till|gå till|visa)\b/iu;
const PART_WORDS = 900; // long monologues are compiled in parts so nothing gets compressed away

/** Split long text into parts of about maxWords at sentence boundaries (never inside a sentence if avoidable). */
function splitIntoParts(text, maxWords = PART_WORDS) {
  const words = String(text).trim().split(/\s+/);
  if (words.length <= maxWords * 1.2) return [String(text).trim()];
  const sentences = String(text).trim().match(/[^.!?…]+(?:[.!?…]+["'”)]*\s*|$)/g) || [text];
  const parts = [];
  let cur = '';
  let curWords = 0;
  for (const sent of sentences) {
    const n = sent.trim().split(/\s+/).filter(Boolean).length;
    if (curWords && curWords + n > maxWords) { parts.push(cur.trim()); cur = ''; curWords = 0; }
    // A single giant "sentence" (no punctuation in speech) is cut by words.
    if (n > maxWords * 1.5) {
      const w = sent.trim().split(/\s+/);
      for (let i = 0; i < w.length; i += maxWords) parts.push(w.slice(i, i + maxWords).join(' '));
      continue;
    }
    cur += sent;
    curWords += n;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function recentTurnsText(conv, n = 8) {
  const turns = conv.turns.slice(-n);
  if (!turns.length) return '(none)';
  return turns.map((t) => `${t.role === 'user' ? 'USER' : 'ASSISTANT'}: ${String(t.text).slice(0, 1500)}`).join('\n');
}

function instructionsBlock(project) {
  const t = project && String(project.instructions || '').trim();
  // The user's own standing instructions for this project. They shape tone and focus, but never
  // override the compile rules (keep every detail, never invent, mark AI text).
  return t ? `PROJECT INSTRUCTIONS FROM THE USER (follow them, within your hard rules):\n${t}\n` : '';
}

/** Lower case, no accents, letters/digits only: "Reseanteckningar" ≈ "reseanteckningar" ≈ "Rese-anteckningar". */
function refKey(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * The item a model-given id refers to: the exact id, else an id or name/title that is the same after
 * normalising (case, accents, separators), else the ONE item within 2 typos (names of 6+ characters).
 * Seen live: the router answered docId "reseanteckningar" for the doc "resanteckningar", and the
 * message went to a new "Notes" doc instead. Returns null when nothing (or more than one) matches.
 */
function findRef(items, ref, nameKey) {
  if (!ref) return null;
  const exact = items.find((x) => x.id === ref);
  if (exact) return exact;
  const k = refKey(ref);
  if (!k) return null;
  const same = items.filter((x) => refKey(x.id) === k || refKey(x[nameKey]) === k);
  if (same.length === 1) return same[0];
  if (same.length > 1 || k.length < 6) return null;
  const near = items.filter((x) => [x.id, x[nameKey]].some((v) => { const vk = refKey(v); return vk.length >= 6 && editDistance(vk, k) <= 2; }));
  return near.length === 1 ? near[0] : null;
}

/**
 * "YYYY-MM-DD HH:MM" in the given IANA time zone (the phone's, sent with each message), else the server's
 * local time. An unknown or malformed zone falls back to the server's time.
 */
function localStamp(date, timeZone) {
  if (typeof timeZone === 'string' && /^[A-Za-z_+\-/0-9]{1,64}$/.test(timeZone)) {
    try { return date.toLocaleString('sv-SE', { timeZone }).slice(0, 16); } catch { /* unknown zone */ }
  }
  return date.toLocaleString('sv-SE').slice(0, 16);
}

function createAgent({ storage, llm, config }) {
  const maxChars = config.maxDocCharsInContext || 40000;
  const withLock = createLocks();

  // The project list goes into every router call. With many projects it must stay bounded: the most
  // recently used ones are listed in full, older ones by id and name only (enough for "the DesignJoy app").
  const FULL_PROJECTS = 25;
  async function projectsText() {
    const ps = await storage.listProjects(); // most recently updated first
    if (!ps.length) return '(no projects yet)';
    const full = ps.slice(0, FULL_PROJECTS).map((p) => {
      const docs = p.docs.map((d) => d.title).join(', ') || 'none';
      return `- id=${p.id} | name=${p.name} | ${String(p.description || '').slice(0, 200)} | docs: ${docs.length > 300 ? `${docs.slice(0, 300)}…` : docs}`;
    });
    const rest = ps.slice(FULL_PROJECTS).map((p) => `- id=${p.id} | name=${p.name}`);
    return rest.length ? `${full.join('\n')}\nOlder projects (not used recently):\n${rest.join('\n')}` : full.join('\n');
  }

  async function docsText(pid) {
    const docs = await storage.listDocs(pid);
    if (!docs.length) return '(no documents yet)';
    return docs
      .map((d) => `- docId=${d.id} | title=${d.title} | summary=${d.summary || ''}${d.sections && d.sections.length ? ` | sections: ${d.sections.join('; ').slice(0, 600)}` : ''}`)
      .join('\n');
  }

  async function route({ text, conv, projectId, docId, meeting = false }) {
    let current = '(none)';
    if (projectId && await storage.hasProject(projectId)) {
      const p = await storage.getProject(projectId);
      current = `id=${p.id} name=${p.name}\n${String(p.instructions || '').trim() ? `The user's standing instructions for this project (use them to choose and name documents):\n${String(p.instructions).trim().slice(0, 1500)}\n` : ''}Its documents:\n${await docsText(projectId)}`;
      if (docId) current += `\nThe user currently has document "${docId}" open.`;
    }
    // The Inbox holds ideas not tied to a project yet; show its structure too, so "move the tea idea from
    // the inbox to DesignJoy" can name the exact section.
    const inbox = (await storage.listProjects()).find((x) => x.name === 'Inbox' && x.id !== projectId);
    if (inbox) current += `\n\nINBOX PROJECT (id=${inbox.id}) documents:\n${await docsText(inbox.id)}`;
    const user = `ALL PROJECTS:\n${await projectsText()}\n\nCURRENT PROJECT:\n${current}\n\nRECENT CONVERSATION:\n${recentTurnsText(conv, 6)}\n\n${meeting ? 'NEW MESSAGE (a recorded MEETING or group discussion; decide only which project it belongs to, the intent is ignored):' : 'NEW MESSAGE:'}\n${text}`;
    return llm.chatJSON({ system: prompts.ROUTER, user, model: config.openai && config.openai.routerModel });
  }

  /** Map near-miss document/project ids from the router onto the real ones (see findRef). */
  async function repairRefs(project, decision) {
    for (const t of Array.isArray(decision.targets) ? decision.targets : []) {
      if (!t || !t.docId || project.docs.some((d) => d.id === t.docId)) continue;
      const hit = findRef(project.docs, String(t.docId), 'title');
      if (hit) t.docId = hit.id;
    }
    const m = decision.moveTo;
    if (m && m.projectId && !(await storage.hasProject(m.projectId))) {
      const hit = findRef(await storage.listProjects(), String(m.projectId), 'name');
      if (hit) m.projectId = hit.id;
    }
    if (m && m.docId && !project.docs.some((d) => d.id === m.docId)) {
      const hit = findRef(project.docs, String(m.docId), 'title');
      if (hit) m.docId = hit.id;
    }
  }

  async function resolveProject(decision, fallbackPid) {
    const p = decision.project || {};
    if (p.action === 'use' && p.id && await storage.hasProject(p.id)) return await storage.getProject(p.id);
    if (p.action === 'use' && p.id) {
      // A slightly wrong id (typo, a name instead of the id): the one project it clearly means.
      const hit = findRef(await storage.listProjects(), String(p.id), 'name');
      if (hit) { p.id = hit.id; return await storage.getProject(hit.id); }
    }
    if (p.action === 'create' && p.name) {
      const existing = (await storage.listProjects()).find((x) => x.name.toLowerCase() === String(p.name).trim().toLowerCase());
      if (existing) return existing;
      decision.createdProject = true; // shown in the reply's meta line ("New project"): the owner mistook a new doc's title for the project (2026-12-09)
      return await storage.createProject({ name: p.name, description: p.description || '' });
    }
    if (fallbackPid && await storage.hasProject(fallbackPid)) return await storage.getProject(fallbackPid);
    return null;
  }

  async function resolveTargets(project, decision, create) {
    const out = [];
    for (const t of (decision.targets || []).slice(0, MAX_TARGETS)) {
      if (t.docId && project.docs.some((d) => d.id === t.docId)) {
        if (!out.includes(t.docId)) out.push(t.docId);
      } else if (create && t.newDocTitle) {
        // An unknown docId is ignored (hallucinated id); only an explicit newDocTitle creates a doc.
        const title = t.newDocTitle;
        const existing = (await storage.listDocs(project.id)).find((d) => d.title.toLowerCase() === String(title).toLowerCase());
        const meta = existing || await storage.createDoc(project.id, { title });
        if (!out.includes(meta.id)) out.push(meta.id);
      }
    }
    return out;
  }

  /** The model half of a compile: reads the doc, asks the model, saves nothing. */
  async function compileCall(project, docId, text, conv, sectionHints, otherTargets = []) {
    const { meta, content } = await storage.getDoc(project.id, docId);
    const view = contextView(content, maxChars, sectionHints || []);
    const others = otherTargets.length ? `\nThe same message is also being compiled into: ${otherTargets.join(', ')}. Write here only what belongs in "${meta.title}"; the other documents get their parts. Put each point in the ONE document where it fits best; repeat a point here only if it is essential to this document too, and then as one short line, not the whole passage. Never leave out a point that fits no other listed document better.\n` : '';
    const user = `PROJECT: ${project.name}\n${instructionsBlock(project)}DOCUMENT: ${meta.title}${view.partial ? ' (partial view)' : ''}\nCURRENT SUMMARY: ${meta.summary || '(none yet)'}\n-----\n${view.text}\n-----\n${others}\nRECENT CONVERSATION (for corrections/context only; do not re-add content that is already in the document):\n${recentTurnsText(conv, 6)}\n\nNEW MESSAGE FROM THE USER (compile this):\n${text}`;
    const result = await llm.chatJSON({ system: prompts.COMPILE, user });
    return { meta, content, result, partial: !!view.partial, seen: view.partial ? view.text : null };
  }

  /**
   * Compile `text` into one doc. `pre` is a compile started before routing (see handleMessage): it is
   * used only if it read exactly the document as it is now (same project, unchanged since), otherwise the
   * compile runs normally, so speculation can cost time or money but never correctness.
   */
  async function compileInto(project, docId, text, conv, sectionHints, otherTargets = [], pre = null) {
    let got = null;
    if (pre) {
      try {
        const p = await pre;
        if (p && p.blank) {
          // Compiled into a blank document before the project existed: valid only for a brand-new project
          // (one document, no standing instructions, which the compile never saw) whose document is still
          // exactly the empty template.
          const cur = await storage.getDoc(project.id, docId);
          if (project.docs.length === 1 && !instructionsBlock(project) && cur.content === `# ${cur.meta.title}\n`) got = { ...p, meta: cur.meta, content: cur.content };
        } else if (p && !p.partial && p.meta && p.meta.id === docId && (await storage.getDoc(project.id, docId)).content === p.content) got = p;
      } catch { /* speculative call failed: run the normal compile */ }
    }
    const { meta, content, result, seen } = got || await compileCall(project, docId, text, conv, sectionHints, otherTargets);
    // Large document: the model saw only the outline and some sections. A section it was not shown can't
    // be rewritten or scrapped from a guess at the outline (that would wipe text it never read).
    const unseen = (h) => { if (seen == null) return false; const b = sectionBody(parseDoc(content), h); return b !== null && !!b.trim() && !seen.includes(b); };
    // The model call takes seconds. If the document changed meanwhile from outside this process (the MCP
    // plugin, or an edit made directly in Google Drive), apply the same section edits to the fresh text
    // instead of overwriting that change.
    const fresh = (await storage.getDoc(project.id, docId)).content;
    // A "replace" was written from the OLD section text. If that section changed meanwhile, replacing it
    // would erase the outside change, so it becomes an append (worst case: some text twice, never lost).
    const before = fresh === content ? null : parseDoc(content);
    const after = fresh === content ? null : parseDoc(fresh);
    const sectionBody = (doc, h) => { const x = doc.sections.find((y) => normalizeHeading(y.heading) === normalizeHeading(h)); return x ? x.body : null; };
    let md = fresh;
    const applied = [];
    for (let e of Array.isArray(result.edits) ? result.edits : []) {
      // Empty content is skipped, except a replace with allowShrink: the user scrapped all of that section.
      const scrapSection = e && e.op === 'replace' && e.allowShrink === true && !String(e.content || '').trim();
      if (!e || (!String(e.content || '').trim() && !scrapSection)) continue;
      if (scrapSection && before && sectionBody(before, e.heading) !== sectionBody(after, e.heading)) continue; // changed elsewhere meanwhile: keep it
      if (e.op === 'replace' && unseen(e.heading)) { if (scrapSection) continue; e = { ...e, op: 'append' }; }
      if (before && e.op === 'replace' && sectionBody(before, e.heading) !== sectionBody(after, e.heading)) e = { ...e, op: 'append' };
      const r = applyEdit(md, e);
      if (r.applied.op === 'none') continue;
      md = r.markdown;
      applied.push({ docId, docTitle: meta.title, ...r.applied });
    }
    let undoVersion = null;
    let saved = null;
    // A compile that changed nothing must not reword the summary (or create an undo version for a no-op);
    // it may only fill in a summary the document doesn't have yet.
    const newSummary = result.docSummary && (applied.length || !meta.summary) ? String(result.docSummary) : meta.summary;
    if (applied.length || newSummary !== meta.summary) {
      saved = await storage.saveDoc(project.id, docId, md, { summary: newSummary });
      if (fresh !== content) result.notes = `${result.notes ? `${result.notes} ` : ''}(The document was changed elsewhere while this was being compiled; both changes were kept.)`;
      undoVersion = (saved && saved.savedVersion) || null;
    }
    return { applied, notes: result.notes || '', undoVersion, speculated: !!got, before: content, saved: saved ? { before: fresh, after: md } : null };
  }

  async function answer(project, decision, text, conv, intent) {
    let docsBlock = '(no documents)';
    if (project) {
      let ids = (decision.targets || []).map((t) => t.docId).filter((id) => id && project.docs.some((d) => d.id === id));
      if (!ids.length) ids = project.docs.slice(0, MAX_TARGETS).map((d) => d.id);
      const perDoc = Math.floor(maxChars / Math.max(1, ids.length));
      const parts = [];
      for (const id of ids) {
        const { meta, content } = await storage.getDoc(project.id, id);
        parts.push(`=== ${meta.title} ===\n${contextView(content, perDoc, decision.sectionHints || []).text}`);
      }
      // A small project is read whole: answers are read-only, so the only cost of more context is tokens,
      // and a router that picked the wrong document no longer leads to "that's not in your notes".
      let used = parts.reduce((n, x) => n + x.length, 0);
      if (project.docs.length <= 12) {
        for (const d of project.docs.filter((x) => !ids.includes(x.id))) {
          const { meta, content } = await storage.getDoc(project.id, d.id);
          if (used + content.length > Math.floor(maxChars / 2)) continue;
          parts.push(`=== ${meta.title} ===\n${content}`);
          used += content.length;
          ids.push(d.id);
        }
      }
      docsBlock = parts.join('\n\n');
      // Second look: sections elsewhere in the project that share key terms with the question, in case
      // the router picked the wrong document (big projects can't be loaded whole).
      const related = await relatedSections(storage, project.id, text, { excludeDocIds: ids, maxChars: Math.min(8000, Math.floor(maxChars / 4)) }).catch(() => []);
      if (related.length) docsBlock += `\n\nRELATED SECTIONS FROM OTHER DOCUMENTS (found by keyword search):\n${related.map((r) => `=== ${r.document} › ${r.section} ===\n${r.body}`).join('\n\n')}`;
      // With their section headings, so "it's not in the documents" is only said when no heading fits either
      // (seen live: "I can't see the Features document" for a question about pricing).
      const others = project.docs.filter((d) => !ids.includes(d.id)).map((d) => `${d.title}${d.sections && d.sections.length ? ` (sections: ${d.sections.join('; ').slice(0, 300)})` : ''}`);
      docsBlock += `\n\nOther documents in this project (not loaded): ${others.join(' | ') || 'none'}`;
    }
    // What the user said most recently in this project (any device/session), verbatim: lets the agent
    // answer "where were we?" / "what did I say last time about X?" beyond the compiled documents.
    let recentSaid = '';
    if (project) {
      const entries = (await storage.listTranscripts(project.id, 40)).filter((e) => e.source !== 'voice-raw' && e.text !== text);
      for (const e of entries) {
        const line = `[${e.ts}] ${String(e.text).slice(0, 1500)}\n`;
        if (recentSaid.length + line.length > 6000) break;
        recentSaid = line + recentSaid;
      }
    }
    const user = `PROJECT: ${project ? project.name : '(none)'}\n${instructionsBlock(project)}ALL PROJECTS:\n${await projectsText()}\n\nDOCUMENTS:\n${docsBlock}\n\nWHAT THE USER SAID RECENTLY IN THIS PROJECT (verbatim, oldest first):\n${recentSaid || '(nothing yet)'}\n\nRECENT CONVERSATION:\n${recentTurnsText(conv, 8)}\n\nUSER (${intent}):\n${text}`;
    const r = await llm.chatJSON({ system: prompts.ANSWER, user, model: config.openai && config.openai.answerModel });
    const display = r.display && r.display.markdown ? { title: String(r.display.title || ''), markdown: String(r.display.markdown) } : null;
    return { reply: String(r.reply || ''), display, captureSuggested: r.captureSuggested === true };
  }

  /**
   * Detail guard (after compiling one message part): numbers and names the user said must be somewhere in
   * the target documents. Missing ones get ONE targeted repair call; whatever is still missing (and not
   * deliberately left out as corrected/abandoned) is reported to the user with its verbatim sentence.
   */
  /**
   * The detail guard is a check on top of a compile that already happened. If it fails (e.g. Drive is
   * unreachable for the re-read), that must not abort the rest of a long message: the remaining parts
   * still get compiled, and a user's Retry would otherwise compile the first parts twice.
   */
  async function guardDetails(project, touched, partText, result, opts) {
    try {
      await guardDetailsUnsafe(project, touched, partText, result, opts);
    } catch (e) {
      result.errors.push(`Could not double-check the numbers and names in this message: ${e.message}`);
    }
  }

  async function guardDetailsUnsafe(project, touched, partText, result, { section = null, max = 40, extraText = '', extraNames = [], noRepair = false } = {}) {
    // Project and document names are how the user points somewhere ("for the DesignJoy app…", "on the
    // Character sheet…"), not content; they needn't appear in the body and must not trigger a repair.
    const routingWords = new Set(
      [project.name, ...(project.docs || []).map((d) => d.title), 'Meeting notes', 'Inbox', ...extraNames]
        .flatMap((t) => String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
        .map(nameStem),
    );
    const details = keyDetails(partText, { max }).filter((d) => d.kind === 'number' || !d.value.split(' ').every((w) => routingWords.has(nameStem(w))));
    if (!details.length) return;
    // With `section` (meeting notes), only that section counts: older meetings must not mask a dropped name.
    const scope = (md) => {
      if (!section) return md;
      const s = parseDoc(md).sections.find((x) => normalizeHeading(x.heading) === normalizeHeading(section));
      return s ? s.body : '';
    };
    // extraText: what the same message wrote into OTHER projects (a message for two projects); a detail
    // that landed there is not missing.
    const docsNow = async () => `${(await Promise.all(touched.map((t) => storage.getDoc(project.id, t.docId)))).map((d) => scope(d.content)).join('\n')}\n${extraText}`;
    let missing = missingDetails(details, await docsNow());
    // A correction ("make that 400, not 500"): the old value was in the document before this message and
    // the compile replaced it, as COMPILE rule 4 asks. That is not a dropped detail, so no repair call
    // (it cost ~2-4 s per correction) and no warning. Only when the sentence reads as a correction, so a
    // value the compile lost by accident is still caught.
    const before = touched.filter((t) => t.edited && typeof t.before === 'string').map((t) => scope(t.before)).join('\n');
    if (before) missing = missing.filter((d) => !(CORRECTION_CUE.test(d.sentence) && !missingDetails([d], before).length));
    if (!missing.length) return;
    const target = (touched.find((t) => t.edited) || touched[0]).docId;
    let leftOut = [];
    // noRepair (a message for several projects): a repair could only write into this project, maybe the
    // wrong one, so the missing details are only shown under the reply for the user to place.
    if (!noRepair) try {
      leftOut = await withLock(`${project.id}/${target}`, async () => {
        const { meta, content } = await storage.getDoc(project.id, target);
        const view = contextView(content, maxChars, []);
        const r = await llm.chatJSON({
          system: prompts.REPAIR,
          user: `PROJECT: ${project.name}\nDOCUMENT: ${meta.title}${view.partial ? ' (partial view)' : ''}\n-----\n${view.text}\n-----\n${section ? `\nAdd everything to the section "${section}".\n` : ''}\nUSER MESSAGE (verbatim):\n${partText}\n\nMISSING DETAILS:\n${missing.map((d) => `- ${d.value}  (said in: "${d.sentence.slice(0, 300)}")`).join('\n')}`,
        });
        const freshMd = (await storage.getDoc(project.id, target)).content; // fresh: see compileInto
        let md = freshMd;
        const applied = [];
        for (const e of Array.isArray(r.edits) ? r.edits : []) {
          if (!e || !String(e.content || '').trim()) continue;
          const x = applyEdit(md, section ? { op: 'append', heading: section, content: e.content } : { op: e.op === 'insert_section' ? 'insert_section' : 'append', heading: e.heading, content: e.content });
          md = x.markdown;
          applied.push({ docId: target, docTitle: meta.title, ...x.applied, repaired: true });
        }
        if (applied.length) {
          const saved = await storage.saveDoc(project.id, target, md, { summary: meta.summary });
          noteSaved(result, project.id, target, freshMd, md);
          result.undo = result.undo || {};
          if (saved && saved.savedVersion && !result.undo[target]) result.undo[target] = saved.savedVersion;
          result.edits.push(...applied);
        }
        return (Array.isArray(r.leftOut) ? r.leftOut : []).map((x) => String((x && x.detail) || '').toLowerCase()).filter(Boolean);
      });
    } catch (e) {
      // The repair is a bonus; if it fails, the user still gets the warning below.
    }
    missing = missingDetails(missing, await docsNow()).filter((d) => !leftOut.some((l) => l.includes(d.value.toLowerCase()) || d.value.toLowerCase().includes(l)));
    if (!missing.length) return;
    result.possiblyMissing = result.possiblyMissing || [];
    for (const d of missing) {
      if (result.possiblyMissing.some((m) => m.detail === d.value)) continue;
      result.possiblyMissing.push({ detail: d.value, sentence: d.sentence, docId: target });
    }
  }

  /** Compile `text` into the decision's target docs (or a fallback doc). Fills result.edits/notes/errors. */
  async function captureInto(project, decision, text, conv, docId, result, step = () => {}, spec = null, { crossTitles = [], deferGuard = false } = {}) {
    let targets = await withLock('__structure__', () => resolveTargets(project, decision, true));
    if (!targets.length) {
      // Router gave nothing usable: use the open doc, or a default "Notes" doc. Never drop content.
      targets = [await withLock('__structure__', async () => {
        const fresh = await storage.getProject(project.id);
        // The document the message names, the open one or the only one (guessDoc); "Notes" only as a last resort.
        const fallback = guessDoc(fresh, text, docId) || fresh.docs.find((d) => d.title === 'Notes') || (await storage.createDoc(project.id, { title: 'Notes' }));
        return fallback.id;
      })];
    }
    const fresh = await storage.getProject(project.id);
    const notes = [];
    const touchedAll = [];
    const parts = splitIntoParts(text);
    result.parts = parts.length;
    for (let i = 0; i < parts.length; i++) {
      const partText = parts.length > 1 ? `[Part ${i + 1} of ${parts.length} of one long message; earlier parts are already in the document]\n${parts[i]}` : parts[i];
      const titles = targets.map((x) => (fresh.docs.find((d) => d.id === x) || {}).title).filter(Boolean).join(', ') || 'the document';
      step(parts.length > 1 ? `Writing part ${i + 1} of ${parts.length} into ${titles}…` : `Writing into ${titles}…`);
      const touched = [];
      // Different documents compile in parallel (each under its own lock), so a message for three documents
      // takes about as long as one; results are applied in target order so replies and undo stay stable.
      const outcomes = await Promise.all(targets.map(async (t) => {
        try {
          // Read → compile → write must not interleave with another message editing the same doc.
          const otherTitles = targets.filter((x) => x !== t).map((x) => (fresh.docs.find((d) => d.id === x) || {}).title).filter(Boolean).concat(crossTitles);
          // A compile started before routing fits only a single-part message into exactly that one doc.
          // ...and only for the very text it was started with (a caller compiling part of a message must not get it).
          const pre = spec && (spec.blank || (spec.projectId === fresh.id && spec.docId === t)) && targets.length === 1 && parts.length === 1 && spec.text === partText ? spec.compile : null;
          const r = await withLock(`${fresh.id}/${t}`, () => compileInto(fresh, t, partText, conv, decision.sectionHints, otherTitles, pre));
          if (r.speculated) spec.used = true;
          return { t, r };
        } catch (e) {
          return { t, e };
        }
      }));
      for (const { t, r, e } of outcomes) {
        if (e) {
          result.errors.push(`Could not update ${t}${parts.length > 1 ? ` (part ${i + 1})` : ''}: ${e.message}`);
          continue;
        }
        result.edits.push(...r.applied);
        // Undo = restore the version saved before this message's FIRST change to the doc.
        result.undo = result.undo || {};
        if (r.undoVersion && !result.undo[t]) result.undo[t] = r.undoVersion;
        if (r.saved) noteSaved(result, fresh.id, t, r.saved.before, r.saved.after);
        if (r.notes) notes.push(r.notes);
        touched.push({ docId: t, edited: r.applied.length > 0, before: r.before });
      }
      for (const x of touched) if (!touchedAll.some((y) => y.docId === x.docId)) touchedAll.push(x);
      if (touched.length && !deferGuard) {
        step(parts.length > 1 ? `Checking names and numbers (part ${i + 1} of ${parts.length})…` : 'Checking names and numbers…');
        await guardDetails(fresh, touched, parts[i], result);
      }
    }
    result.notes = notes.join(' ');
    result.focusDocId = result.edits[0] ? result.edits[0].docId : targets[0];
    return { project: fresh, targets, touched: touchedAll };
  }

  /**
   * One message with content for two or three projects ("for DesignJoy, exports in story size; and for the
   * novel, Tom is nineteen"): the router names the extra projects in alsoProjects. Each project gets the
   * whole message with a note that the other projects' documents get their parts, so nothing is lost and
   * nothing lands in the wrong project. Found by the session eval: the DesignJoy half was written nowhere.
   */
  async function resolveAlso(decision, project) {
    const out = [];
    for (const a of (Array.isArray(decision.alsoProjects) ? decision.alsoProjects : []).slice(0, 2)) {
      if (!a || typeof a !== 'object' || !a.project || !['use', 'create'].includes(a.project.action)) continue;
      const p = await withLock('__structure__', () => resolveProject({ project: a.project }, null));
      if (!p || p.id === project.id || out.some((x) => x.project.id === p.id)) continue;
      const dec = { targets: Array.isArray(a.targets) ? a.targets : [], sectionHints: Array.isArray(a.sectionHints) ? a.sectionHints : [] };
      await repairRefs(p, dec);
      out.push({ project: p, decision: dec });
    }
    return out;
  }

  const plannedTitles = (project, decision) => (decision.targets || []).map((t) => (t.docId && (project.docs.find((d) => d.id === t.docId) || {}).title) || t.newDocTitle).filter(Boolean);

  async function captureMulti(project, decision, also, text, conv, docId, result, step) {
    const crossFor = (i) => [{ project, decision }, ...also].filter((_, j) => j !== i)
      .flatMap((x) => { const ts = plannedTitles(x.project, x.decision); return (ts.length ? ts : ['its documents']).map((tt) => `${tt} (in the separate project "${x.project.name}")`); });
    const subs = also.map(() => ({ edits: [], errors: [], notes: '' }));
    const runs = await Promise.all([
      captureInto(project, decision, text, conv, docId, result, step, null, { crossTitles: crossFor(0), deferGuard: true }),
      ...also.map((a, i) => captureInto(a.project, a.decision, text, conv, null, subs[i], () => {}, null, { crossTitles: crossFor(i + 1), deferGuard: true })
        .catch((e) => { subs[i].errors.push(`Could not update ${a.project.name}: ${e.message}`); return null; })),
    ]);
    also.forEach((a, i) => {
      const s = subs[i];
      result.edits.push(...s.edits.map((e) => ({ ...e, projectId: a.project.id, projectName: a.project.name })));
      result.errors.push(...s.errors);
      if (s.notes) result.notes = [result.notes, s.notes].filter(Boolean).join(' ');
      result.undoOther = (result.undoOther || []).concat(Object.entries(s.undo || {}).map(([d, version]) => ({ projectId: a.project.id, docId: d, version })));
      result.revs = { ...(result.revs || {}), ...(s.revs || {}) };
    });
    result.alsoProjects = also.map((a) => ({ projectId: a.project.id, projectName: a.project.name }));
    // One detail check over everything the message wrote, in all projects.
    const main = runs[0];
    if (main && main.touched.length) {
      let extraText = '';
      for (const r of runs.slice(1)) if (r) for (const x of r.touched) extraText += `${(await storage.getDoc(r.project.id, x.docId)).content}\n`;
      step('Checking names and numbers…');
      await guardDetails(main.project, main.touched, text, result, { extraText, extraNames: also.map((a) => a.project.name), noRepair: true });
    }
  }

  /**
   * Move whole sections between documents, verbatim (router names source, sections and destination).
   * The destination may be in another project (e.g. from the Inbox to DesignJoy): moveTo.projectId + docTitle.
   */
  /**
   * Move PART of a section ("the loyalty card idea"): a small model call picks the line numbers of that item
   * in the named section(s); code then moves exactly those lines, verbatim, to a section with the same heading
   * in the destination. Nothing is reworded, so nothing can be lost; the model only chooses lines.
   */
  async function moveItemLines(fromMd, toMd, headings, what) {
    const src = parseDoc(fromMd);
    for (const h of headings) {
      const sec = src.sections.find((x) => normalizeHeading(x.heading) === normalizeHeading(h));
      if (!sec) continue;
      const lines = String(sec.body).split('\n');
      const numbered = lines.map((l, i) => (l.trim() ? `${i + 1}: ${l}` : null)).filter(Boolean).join('\n');
      if (!numbered) continue;
      let pick;
      try {
        pick = await llm.chatJSON({ system: prompts.MOVE_PICK, user: `SECTION "${sec.heading}":\n${numbered}\n\nMOVE ONLY: ${what}` });
      } catch {
        continue;
      }
      const chosen = new Set((Array.isArray(pick && pick.lines) ? pick.lines : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= lines.length && lines[n - 1].trim()));
      if (!chosen.size) continue;
      // Everything chosen = the whole section: an ordinary section move.
      if (lines.every((l, i) => !l.trim() || chosen.has(i + 1))) return moveSections(fromMd, toMd, [sec.heading]);
      const moving = lines.filter((_, i) => chosen.has(i + 1));
      sec.body = lines.filter((_, i) => !chosen.has(i + 1)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      const to = applyEdit(toMd, { op: 'append', heading: sec.heading, content: moving.join('\n') }).markdown;
      // The reply is spoken: no list marker, checkbox, [tentative] or [prio: …] read aloud.
      const item = moving[0].replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '').replace(/\s*\[(?:tentative|prio:[^\]]*)\]/gi, '').trim();
      return { from: serializeDoc(src), to, moved: [sec.heading], item: item.length > 60 ? `${item.slice(0, 57)}…` : item };
    }
    return { from: fromMd, to: toMd, moved: [], notFound: true };
  }

  async function moveContent(project, decision, result) {
    const headings = (decision.sectionHints || []).filter(Boolean);
    const dest = decision.moveTo || {};
    let src = (decision.targets || []).find((t) => t.docId && project.docs.some((d) => d.id === t.docId));
    if (!src && headings.length) {
      // No (valid) source doc named: take the document that actually has one of the named sections.
      for (const d of project.docs) {
        const { content } = await storage.getDoc(project.id, d.id);
        if (parseDoc(content).sections.some((x) => headings.some((h) => normalizeHeading(h) === normalizeHeading(x.heading)))) { src = { docId: d.id }; break; }
      }
    }
    // "Move the loyalty card idea…" with no section named: look for it in every section of the source doc.
    if (src && !headings.length && decision.moveOnly && String(decision.moveOnly).trim()) {
      headings.push(...parseDoc((await storage.getDoc(project.id, src.docId)).content).sections.map((x) => x.heading));
    }
    const otherProject = dest.projectId && dest.projectId !== project.id && (await storage.hasProject(dest.projectId)) ? await storage.getProject(dest.projectId) : null;
    if (!src || !headings.length || !(dest.docId || dest.newDocTitle || (otherProject && dest.docTitle))) {
      result.reply = 'I couldn\'t tell exactly what to move where. Say which section, from which document, to which document.';
      return;
    }
    const destProject = otherProject || project;
    const destId = await withLock('__structure__', async () => {
      const docs = await storage.listDocs(destProject.id);
      // An existing doc named by id wins (the router sees the Inbox's docs by id, so this happens across projects too).
      if (dest.docId && docs.some((d) => d.id === dest.docId)) return dest.docId;
      const title = String(dest.newDocTitle || dest.docTitle || dest.docId || '').trim() || `Moved from ${project.name}`;
      const existing = docs.find((d) => d.title.toLowerCase() === String(title).trim().toLowerCase());
      return (existing || (await storage.createDoc(destProject.id, { title: String(title).trim() }))).id;
    });
    if (!otherProject && destId === src.docId) { result.reply = 'That content is already in that document.'; return; }
    // Lock both docs in a fixed order to avoid deadlocks with concurrent moves.
    const [a, b] = [`${project.id}/${src.docId}`, `${destProject.id}/${destId}`].sort();
    await withLock(a, () => withLock(b, async () => {
      const from = await storage.getDoc(project.id, src.docId);
      const to = await storage.getDoc(destProject.id, destId);
      const r = decision.moveOnly && String(decision.moveOnly).trim()
        ? await moveItemLines(from.content, to.content, headings, String(decision.moveOnly).trim())
        : moveSections(from.content, to.content, headings);
      if (r.notFound) {
        result.reply = `I didn't find "${decision.moveOnly}" in ${from.meta.title}, so nothing was moved.`;
        return;
      }
      if (!r.moved.length) {
        result.reply = `I didn't find ${headings.map((h) => `"${h}"`).join(', ')} in ${from.meta.title}.`;
        return;
      }
      // Write the destination first: if anything fails in between, content is duplicated, never lost.
      const savedTo = await storage.saveDoc(destProject.id, destId, r.to);
      const savedFrom = await storage.saveDoc(project.id, src.docId, r.from);
      noteSaved(result, destProject.id, destId, to.content, r.to);
      noteSaved(result, project.id, src.docId, from.content, r.from);
      if (otherProject) {
        result.undo = { [src.docId]: savedFrom.savedVersion };
        result.undoOther = [{ projectId: destProject.id, docId: destId, version: savedTo.savedVersion }];
      } else {
        result.undo = { [destId]: savedTo.savedVersion, [src.docId]: savedFrom.savedVersion };
      }
      for (const h of r.moved) result.edits.push({ docId: destId, docTitle: `${otherProject ? `${destProject.name} / ` : ''}${to.meta.title}`, op: 'move', heading: h, projectId: destProject.id });
      result.focusDocId = otherProject ? null : destId;
      result.reply = r.item
        ? `Moved "${r.item}" from ${from.meta.title} › ${r.moved[0]} to ${otherProject ? `${destProject.name} › ` : ''}${to.meta.title}.`
        : `Moved ${r.moved.map((h) => `"${h}"`).join(', ')} from ${from.meta.title} to ${otherProject ? `${destProject.name} › ` : ''}${to.meta.title}.`;
    }));
  }

  /**
   * A document that has grown big with many sections gets ONE spoken tip (per document and conversation)
   * that it can be split: VISION §2.4 wants a big project as several documents, but the router rightly
   * prefers adding to an existing one, so a novel can end up in one ever-growing "Overview". No model call.
   */
  const SPLIT_TIP_CHARS = 12000;
  const SPLIT_TIP_SECTIONS = 8;
  async function splitTip(project, result, conv, text) {
    try {
      const ids = [...new Set(result.edits.filter((e) => !e.projectId || e.projectId === project.id).map((e) => e.docId))];
      for (const id of ids) {
        const { meta, content } = await storage.getDoc(project.id, id);
        if (content.length < SPLIT_TIP_CHARS || parseDoc(content).sections.length < SPLIT_TIP_SECTIONS) continue;
        if (((conv && conv.turns) || []).some((x) => x.role === 'assistant' && x.splitTip === id)) continue;
        const sv = SWEDISH.test(text);
        result.reply = `${result.reply} ${sv ? `(${meta.title} börjar bli långt. Säg "dela upp ${meta.title}" så får dess ämnen egna dokument.)` : `(${meta.title} is getting long. Say "split ${meta.title} into separate documents" to give its topics their own documents.)`}`.trim();
        result.splitTip = id;
        return;
      }
    } catch { /* a tip is optional */ }
  }

  /**
   * "Split the overview into separate documents" (VISION §2.4: a big project is several documents, so each
   * message only loads the one it is about). A small model call only PLANS which sections go to which new
   * or existing document; code moves the sections verbatim (moveSections), so nothing is reworded or lost.
   * Sections the plan leaves out stay. All documents are written under their locks, destinations first
   * (a failure in between duplicates, never loses); one undo restores every document.
   */
  async function splitDoc(project, docId, text, result) {
    const { meta, content } = await storage.getDoc(project.id, docId);
    const sections = parseDoc(content).sections;
    if (sections.length < 2) { result.reply = `${meta.title} has fewer than two sections, so there is nothing to split.`; result.focusDocId = docId; return; }
    const listing = sections.map((s, i) => `${i + 1}. ${s.heading} (${s.body.length} chars): ${s.body.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n');
    const others = project.docs.filter((d) => d.id !== docId).map((d) => d.title);
    let plan;
    try {
      plan = await llm.chatJSON({ system: prompts.SPLIT_PLAN, user: `PROJECT: ${project.name}\nDOCUMENT: ${meta.title}\nOTHER DOCUMENTS: ${others.join(', ') || '(none)'}\n\nSECTIONS:\n${listing}\n\nUSER REQUEST:\n${text}` });
    } catch (e) {
      result.errors.push(`Could not plan the split: ${e.message}`);
      result.reply = `I couldn't split ${meta.title} just now; nothing was changed.`;
      return;
    }
    // Validate the plan: whole numbers in range, each section once, a real title, never the document itself.
    const used = new Set();
    const groups = [];
    for (const g of Array.isArray(plan && plan.documents) ? plan.documents.slice(0, 8) : []) {
      const title = String((g && g.title) || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
      if (!title || title.toLowerCase() === meta.title.toLowerCase()) continue;
      const nums = (Array.isArray(g.sections) ? g.sections : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= sections.length && !used.has(n));
      nums.forEach((n) => used.add(n));
      if (!nums.length) continue;
      const same = groups.find((x) => x.title.toLowerCase() === title.toLowerCase());
      if (same) same.nums.push(...nums);
      else groups.push({ title, nums });
    }
    if (!groups.length) { result.reply = `I didn't find a sensible way to split ${meta.title}; nothing was changed.`; result.focusDocId = docId; return; }
    if (used.size === sections.length && groups.length === 1) { result.reply = `That would just move everything into one document, so ${meta.title} stays as it is.`; result.focusDocId = docId; return; }
    // Destination documents (existing by title, else new), created under the structure lock.
    const dests = await withLock('__structure__', async () => {
      const docs = await storage.listDocs(project.id);
      const out = [];
      for (const g of groups) {
        const existing = docs.find((d) => d.id !== docId && d.title.toLowerCase() === g.title.toLowerCase());
        out.push({ ...g, id: (existing || (await storage.createDoc(project.id, { title: g.title }))).id });
      }
      return out;
    });
    const lockKeys = [...new Set([docId, ...dests.map((d) => d.id)])].map((id) => `${project.id}/${id}`).sort();
    const run = async () => {
      const from = await storage.getDoc(project.id, docId);
      const src = parseDoc(from.content);
      // Plan number → the live section object. A heading can repeat ("## Notes" under each topic), so the
      // n-th planned section is the same occurrence of its heading in the live doc, not the first one.
      // The doc may have changed since planning, so only sections still there move.
      const liveOf = (n) => {
        const key = normalizeHeading(sections[n - 1].heading);
        const k = sections.slice(0, n - 1).filter((s) => normalizeHeading(s.heading) === key).length;
        return src.sections.filter((s) => normalizeHeading(s.heading) === key)[k] || null;
      };
      const picks = dests.map((d) => [...new Set(d.nums.sort((a, b) => a - b).map(liveOf).filter(Boolean))]);
      const writes = [];
      for (let i = 0; i < dests.length; i++) {
        const d = dests[i];
        if (!picks[i].length) continue;
        const to = await storage.getDoc(project.id, d.id);
        let toMd = to.content;
        for (const sec of picks[i]) toMd = applyEdit(toMd, { op: 'append', heading: sec.heading, content: sec.body || '(empty section)' }).markdown;
        writes.push({ d, before: to.content, after: toMd, moved: picks[i].map((x) => x.heading), title: to.meta.title });
      }
      const movedSet = new Set(picks.flat());
      src.sections = src.sections.filter((x) => !movedSet.has(x));
      const fromMd = serializeDoc(src);
      if (!writes.length) { result.reply = `Nothing was moved: ${meta.title} changed while planning. Try again.`; return; }
      result.undo = result.undo || {};
      for (const w of writes) {
        const saved = await storage.saveDoc(project.id, w.d.id, w.after);
        noteSaved(result, project.id, w.d.id, w.before, w.after);
        if (saved && saved.savedVersion) result.undo[w.d.id] = saved.savedVersion;
        for (const h of w.moved) result.edits.push({ docId: w.d.id, docTitle: w.title, op: 'move', heading: h });
      }
      const savedFrom = await storage.saveDoc(project.id, docId, fromMd);
      noteSaved(result, project.id, docId, from.content, fromMd);
      if (savedFrom && savedFrom.savedVersion) result.undo[docId] = savedFrom.savedVersion;
      const kept = parseDoc(fromMd).sections.length;
      result.focusDocId = writes[0].d.id;
      result.reply = `Split ${meta.title}: ${writes.map((w) => `${w.title} (${w.moved.length} section${w.moved.length === 1 ? '' : 's'})`).join(', ')}${kept ? `; ${kept} section${kept === 1 ? '' : 's'} stayed in ${meta.title}` : ''}. Nothing was reworded.`;
    };
    await lockKeys.reduceRight((inner, key) => () => withLock(key, inner), run)();
  }

  /** Build the Markdown body of one meeting section from the MEETING prompt's JSON (deterministic). */
  function meetingMarkdown(m) {
    const arr = (xs) => (Array.isArray(xs) ? xs : xs ? [xs] : []); // models sometimes return one string instead of a list
    const list = (xs) => arr(xs).map(itemText).filter(Boolean);
    const parts = [String(m.discussion || '').trim() || '_(no discussion captured)_'];
    const dec = list(m.decisions);
    if (dec.length) parts.push(`**Decisions**\n\n${dec.map((d) => `- ${d}`).join('\n')}`);
    const acts = arr(m.actionItems).map((a) => (typeof a === 'string' ? { what: a } : a)).filter((a) => a && String(a.what || '').trim());
    if (acts.length) parts.push(`**Action items**\n\n${acts.map((a) => `- [ ] ${a.what}${a.who ? ` (${a.who})` : ''}${a.due ? ` (due: ${a.due})` : ''}`).join('\n')}`);
    const oq = list(m.openQuestions);
    if (oq.length) parts.push(`**Open questions**\n\n${oq.map((q) => `- ${q}`).join('\n')}`);
    return parts.join('\n\n');
  }

  const MEETING_PART_WORDS = 1200;

  /** Merge the MEETING results of several parts of one long recording (nothing dropped, exact duplicates once). */
  function mergeMeetingParts(rs) {
    const uniq = (xs, key = (x) => String(x).trim().toLowerCase()) => {
      const seen = new Set();
      return xs.filter((x) => { const k = key(x); if (!k || seen.has(k)) return false; seen.add(k); return true; });
    };
    return {
      title: (rs.find((r) => String(r.title || '').trim()) || {}).title || 'Meeting',
      discussion: rs.map((r) => String(r.discussion || '').trim()).filter(Boolean).join('\n\n'),
      decisions: uniq(rs.flatMap((r) => (Array.isArray(r.decisions) ? r.decisions : r.decisions ? [r.decisions] : [])).map(itemText)),
      actionItems: uniq(rs.flatMap((r) => (Array.isArray(r.actionItems) ? r.actionItems : r.actionItems ? [r.actionItems] : [])).map((a) => (typeof a === 'string' ? { what: a } : a)).filter((a) => a && String(a.what || '').trim()), (a) => `${String(a.what).trim().toLowerCase()}|${String(a.who || '').toLowerCase()}|${String(a.due || '').trim().toLowerCase()}`), // a changed deadline is kept, not dropped
      openQuestions: uniq(rs.flatMap((r) => (Array.isArray(r.openQuestions) ? r.openQuestions : r.openQuestions ? [r.openQuestions] : [])).map(itemText)),
    };
  }

  /**
   * The meeting this message continues, if any: on a phone one meeting arrives as several recordings, and
   * each one must not become a separate meeting section with its own heading and repeated decisions. A
   * meeting message continues the previous one when the session's LAST reply was a meeting in the same
   * project less than MEETING_CONTINUE_MINUTES (default 30) ago, and that section is still exactly what
   * was written (an edited or deleted section starts a new one, so nothing is overwritten).
   */
  /** The section body as it was left after the last recording (incl. details the check added), for comparison. */
  function meetingBodyOf(state) {
    return typeof state.body === 'string' ? state.body.trim() : meetingMarkdown(state.m).trim();
  }

  async function meetingToContinue(project, conv) {
    const windowMs = (config.meetingContinueMinutes == null ? 30 : Number(config.meetingContinueMinutes)) * 60000;
    const last = [...((conv && conv.turns) || [])].reverse().find((t) => t.role === 'assistant');
    const prev = last && last.meeting;
    if (!prev || prev.projectId !== project.id || !prev.m || !(windowMs > 0)) return null;
    if (!(Date.now() - Date.parse(last.ts) <= windowMs)) return null;
    try {
      if (!(await storage.getProject(project.id)).docs.some((d) => d.id === prev.docId)) return null;
      const { content } = await storage.getDoc(project.id, prev.docId);
      const sec = parseDoc(content).sections.find((x) => normalizeHeading(x.heading) === normalizeHeading(prev.heading));
      if (!sec || String(sec.body).trim() !== meetingBodyOf(prev)) return null;
      return prev;
    } catch {
      return null;
    }
  }

  /** Join the notes so far with a continuation (the indices in replacesDecisions etc. refer to the earlier lists). */
  function continueMeeting(old, add) {
    const arr = (xs) => (Array.isArray(xs) ? xs : xs ? [xs] : []);
    const drop = (xs, idx) => { const gone = new Set(arr(idx).map(Number).filter(Number.isInteger)); return arr(xs).filter((_, i) => !gone.has(i + 1)); };
    const neu = mergeMeetingParts([add]);
    return mergeMeetingParts([{
      title: old.title,
      discussion: [String(old.discussion || '').trim(), String(neu.discussion || '').trim()].filter(Boolean).join('\n\n'),
      decisions: [...drop(old.decisions, add.replacesDecisions), ...neu.decisions],
      actionItems: [...drop(old.actionItems, add.replacesActionItems), ...neu.actionItems],
      openQuestions: [...drop(old.openQuestions, add.resolvedQuestions), ...neu.openQuestions],
    }]);
  }

  async function handleMeeting({ text, project, conv, result, timeZone }) {
    // A long meeting is compiled part by part (like long monologues): one call over an hour of talk
    // compresses it into a summary, which is exactly what the product must not do.
    const parts = splitIntoParts(text, MEETING_PART_WORDS);
    result.parts = parts.length;
    const cont = await meetingToContinue(project, conv);
    const numbered = (xs, f = (x) => x) => (xs.length ? xs.map((x, i) => `${i + 1}. ${f(x)}`).join('\n') : '(none)');
    let m = cont ? cont.m : null;
    for (let i = 0; i < parts.length; i++) {
      const header = parts.length > 1
        ? `[Part ${i + 1} of ${parts.length} of one long recording. Compile only this part; it will be joined with the others.]\n`
        : '';
      const sofar = m ? `MEETING IN PROGRESS: this recording continues the meeting "${m.title}". Notes so far (context only; do not repeat them):\nDecisions so far:\n${numbered(m.decisions)}\nAction items so far:\n${numbered(m.actionItems, (a) => `${a.what}${a.who ? ` (${a.who})` : ''}${a.due ? ` (due: ${a.due})` : ''}`)}\nOpen questions so far:\n${numbered(m.openQuestions)}\n\n` : '';
      const r = await llm.chatJSON({ system: prompts.MEETING, user: `PROJECT: ${project.name}\n${instructionsBlock(project)}\n${sofar}RECORDED DISCUSSION (verbatim transcript${m ? ', the new part' : ''}):\n${header}${parts[i]}` });
      m = m ? continueMeeting(m, r) : mergeMeetingParts([r]); // also normalizes list fields (a model may return a string)
    }
    const docId = cont ? cont.docId : await withLock('__structure__', async () => {
      const existing = (await storage.listDocs(project.id)).find((d) => d.title === 'Meeting notes');
      return (existing || (await storage.createDoc(project.id, { title: 'Meeting notes' }))).id;
    });
    const stampText = localStamp(new Date(), timeZone); // the speaker's local time (phone's zone), e.g. 2026-12-07 23:24
    let heading = cont ? cont.heading : `${stampText} · ${String(m.title || 'Meeting').trim().slice(0, 80)}`;
    let continued = false;
    const applied = await withLock(`${project.id}/${docId}`, async () => {
      const { content, meta } = await storage.getDoc(project.id, docId);
      const sec = cont && parseDoc(content).sections.find((x) => normalizeHeading(x.heading) === normalizeHeading(heading));
      let r;
      if (sec && String(sec.body).trim() === meetingBodyOf(cont)) {
        // Details the check added after the generated notes (cont.extra) are carried along, never dropped.
        r = applyEdit(content, { op: 'replace', heading, content: `${meetingMarkdown(m)}${cont.extra ? `\n\n${cont.extra}` : ''}` });
        continued = true;
      } else {
        if (cont) { // edited while this was compiled: keep that edit, write the joined notes as a new section
          heading = `${stampText} · ${String(m.title || 'Meeting').trim().slice(0, 80)}`;
        }
        // Two meetings with the same title in the same minute must not merge into one section.
        for (let n = 2; parseDoc(content).sections.some((x) => normalizeHeading(x.heading) === normalizeHeading(heading)); n++) heading = `${stampText} · ${String(m.title || 'Meeting').trim().slice(0, 80)} (${n})`;
        r = applyEdit(content, { op: 'insert_section', heading, content: meetingMarkdown(m) });
      }
      const saved = await storage.saveDoc(project.id, docId, r.markdown);
      noteSaved(result, project.id, docId, content, r.markdown);
      if (saved && saved.savedVersion) result.undo = { ...(result.undo || {}), [docId]: saved.savedVersion };
      return { docId, docTitle: meta.title, ...r.applied };
    });
    result.edits.push(applied);
    result.focusDocId = docId;
    for (const part of parts) await guardDetails(project, [{ docId, edited: true }], part, result, { section: heading, max: 60 });
    // Remember what was written, so the next recording of the same meeting continues this section.
    // What the section looks like now: the generated notes plus anything the detail check appended (extra).
    // If the section doesn't start with the generated notes (unexpected), the next recording starts a new
    // meeting rather than rewrite text it can't account for.
    const nowBody = await (async () => {
      const sec = parseDoc((await storage.getDoc(project.id, docId)).content).sections.find((x) => normalizeHeading(x.heading) === normalizeHeading(heading));
      return sec ? String(sec.body).trim() : '';
    })().catch(() => '');
    const gen = meetingMarkdown(m).trim();
    if (nowBody.startsWith(gen)) result.meetingState = { projectId: project.id, docId, heading, m, body: nowBody, extra: nowBody.slice(gen.length).trim() };
    const n = (xs) => (Array.isArray(xs) ? xs.length : 0);
    result.reply = `Meeting notes ${continued ? 'updated' : 'saved'}: ${n(m.decisions)} decision(s), ${n((m.actionItems || []).filter((a) => a && a.what))} action item(s), ${n(m.openQuestions)} open question(s)${continued ? ' so far' : ''}.`;
  }


  /**
   * Latency: the router takes ~2.5 s and the compile ~3 s, one after the other. When the user is in a
   * project with one obvious document (the open one, or the only one), the compile for that document and
   * the early reply start at the same time as the router. They are used only if the router then picks
   * exactly that project and document for a capture (compileInto also checks the document is unchanged);
   * otherwise they are thrown away (one wasted call, never a wrong edit). SPECULATIVE_COMPILE=off disables it.
   */
  /**
   * Which document the message most likely goes to, without a model call: a document whose title or section
   * headings the message mentions ("on the character sheet…", "Jessica…") beats the open one; otherwise the
   * open document, or the only one. Measured on the session eval: in a story that switches between the
   * character sheet and the plot, the open document alone was wrong 4 times out of 4.
   */
  function guessDoc(project, text, openId) {
    const docs = project.docs || [];
    const open = (openId && docs.find((d) => d.id === openId)) || (docs.length === 1 ? docs[0] : null);
    if (docs.length < 2) return open;
    const said = new Set(guessWords(text));
    const hits = (t) => [...new Set(guessWords(t))].filter((w) => said.has(w)).length;
    const scored = docs.map((d) => ({ d, score: 3 * hits(d.title) + hits((d.sections || []).join(' ')) }));
    const best = Math.max(...scored.map((x) => x.score));
    const top = scored.filter((x) => x.score === best);
    if (best > 0 && top.length === 1) return top[0].d;
    if (best > 0 && open && top.some((x) => x.d.id === open.id)) return open;
    return best > 0 ? null : open; // a tie between other documents: no guess (a wasted call helps no one)
  }

  async function startSpeculation({ text, conv, projectId, docId, mode }) {
    if (!config.speculativeCompile || mode === 'meeting') return null;
    if (/\?\s*$/.test(text) || splitIntoParts(text).length !== 1) return null; // questions and long monologues: no
    if (BARE_UNDO.test(text)) return null; // "undo that" never compiles (see handleMessage)
    if (NAV_COMMAND.test(text) && text.split(/\s+/).length <= 8) return null; // "open the character sheet": navigation, no content
    if (!projectId || !(await Promise.resolve().then(() => storage.hasProject(projectId)).catch(() => false))) return startNewSpeculation({ text, conv });
    const main = await startOpenSpeculation({ text, conv, projectId, docId });
    if (!NEW_START.test(text)) return main;
    // Something new while a project is open: both guesses run; handleMessage keeps the one the router confirms.
    const alt = startNewSpeculation({ text, conv });
    if (!main) return alt;
    if (alt) main.alt = alt;
    return main;
  }

  async function startOpenSpeculation({ text, conv, projectId, docId }) {
    try {
      if (!(await storage.hasProject(projectId))) return null;
      const project = await storage.getProject(projectId);
      const doc = guessDoc(project, text, docId);
      if (!doc) return null;
      const { content } = await storage.getDoc(project.id, doc.id);
      if (content.length > maxChars) return null; // a partial view depends on the router's section hints
      const compile = compileCall(project, doc.id, text, conv, [], []);
      const ack = llm.chatJSON({
        system: prompts.ACK_EARLY,
        user: `PROJECT: ${project.name}\nPLANNED DOCUMENTS: ${doc.title}\nRECENT CONVERSATION:\n${recentTurnsText(conv, 4)}\nUSER MESSAGE:\n${text}`,
      });
      // Unused results must never surface as unhandled rejections.
      compile.catch(() => {}); ack.catch(() => {});
      return { projectId: project.id, docId: doc.id, docTitle: doc.title, text, compile, ack: ack.catch(() => null), used: false };
    } catch {
      return null;
    }
  }

  /**
   * Nothing is open: the message most often starts a new project (or Inbox). The compile into a blank
   * document and the early reply start at the same time as the router; they are used only if the router
   * then creates a brand-new project whose one document is still the blank template (see compileInto),
   * otherwise discarded. Saves one model round trip (~4–6 s) on the slowest common path.
   */
  function startNewSpeculation({ text, conv }) {
    try {
      const user = `PROJECT: (a new project started by this message; its name is chosen separately)\nDOCUMENT: (a new, empty document; its title is chosen separately)\nCURRENT SUMMARY: (none yet)\n-----\n(empty document)\n-----\n\nRECENT CONVERSATION (for corrections/context only; do not re-add content that is already in the document):\n${recentTurnsText(conv, 6)}\n\nNEW MESSAGE FROM THE USER (compile this):\n${text}`;
      const compile = llm.chatJSON({ system: prompts.COMPILE, user }).then((result) => ({ blank: true, result, partial: false, seen: null }));
      const ack = llm.chatJSON({
        system: prompts.ACK_EARLY,
        user: `PROJECT: (a new project for this message)\nPLANNED DOCUMENTS: (a new document)\nRECENT CONVERSATION:\n${recentTurnsText(conv, 4)}\nUSER MESSAGE:\n${text}`,
      });
      compile.catch(() => {}); ack.catch(() => {});
      return { blank: true, projectId: null, docId: null, docTitle: null, text, compile, ack: ack.catch(() => null), used: false };
    } catch {
      return null;
    }
  }

  async function handleMessage({ text, source = 'text', sessionId, projectId, docId, mode, web = true, timeZone, clientMsgId }, { onProgress } = {}) {
    // What the server is doing right now, for the "Thinking…" line (the phone polls it): a long
    // monologue can take a minute, and silence for that long feels like a hang.
    // Each step is also timestamped (ms since the message arrived) into result.timings, so slow steps
    // show up in measurements (scripts/measure-latency.js) without a profiler.
    const t0 = Date.now();
    const marks = [];
    const step = (t) => { marks.push([t, Date.now() - t0]); try { if (typeof onProgress === 'function') onProgress(t); } catch { /* display only */ } };
    text = String(text || '').trim();
    if (!text) throw Object.assign(new Error('Empty message'), { status: 400 });
    if (!sessionId) throw Object.assign(new Error('sessionId required'), { status: 400 });

    // 1. Raw text first: the master log never depends on the LLM succeeding.
    await storage.appendTranscript(null, { source, sessionId, projectId: projectId || null, text });

    const conv = await storage.getConversation(sessionId);
    let spec = await startSpeculation({ text, conv, projectId, docId, mode });
    // A meeting recording that continues the meeting just recorded (see meetingToContinue) stays in its
    // project without a routing call. Any other meeting is routed like a message: the open project is only
    // the project of the last reply, and a meeting about something else (the café, while the birthday list
    // was open) must not land in it. The router keeps the open project when the meeting is about it.
    const currentProject = projectId && (await storage.hasProject(projectId)) ? await storage.getProject(projectId) : null;
    const continuing = mode === 'meeting' && currentProject && (await meetingToContinue(currentProject, conv));
    let decision;
    if (continuing) decision = { project: { action: 'use', id: projectId }, intent: 'capture', targets: [] };
    else if (mode !== 'meeting' && BARE_UNDO.test(text)) decision = { project: currentProject ? { action: 'use', id: currentProject.id } : { action: 'none' }, intent: 'undo', targets: [] };
    else {
      step('Finding where this belongs…');
      // A meeting is never lost to a failed routing call: it then goes to the open project (or "Meetings").
      decision = mode === 'meeting' ? await route({ text, conv, projectId, docId, meeting: true }).catch(() => null) : await route({ text, conv, projectId, docId });
    }
    if (!decision || typeof decision !== 'object') decision = {};
    if (mode === 'meeting') {
      decision.intent = 'capture';
      // No project named: the open project if there is one (as before routing existed for meetings), else "Meetings".
      if (!decision.project || decision.project.action === 'none') decision.project = currentProject ? { action: 'use', id: currentProject.id } : { action: 'create', name: 'Meetings', description: 'Recorded meetings and group discussions' };
    }
    marks.push(['(routed)', Date.now() - t0]);
    // Content that belongs to no project goes to an Inbox project, never only into the transcript.
    if (decision.intent === 'capture' && (!decision.project || decision.project.action === 'none') && !(projectId && (await storage.hasProject(projectId)))) {
      decision.project = { action: 'create', name: 'Inbox', description: 'Ideas and notes not tied to a project yet' };
    }
    const intent = ['capture', 'question', 'show', 'chat', 'navigate', 'reorganize', 'move', 'lookup', 'check_unsure', 'todos', 'undo', 'split'].includes(decision.intent) ? decision.intent : 'capture';
    let project = await withLock('__structure__', () => resolveProject(decision, projectId));
    // The router named a project that doesn't exist (a made-up id, "create" without a name) and no project
    // is open: content and meetings still go to Inbox/Meetings, never only into the transcript.
    if (!project && (mode === 'meeting' || intent === 'capture')) {
      decision.project = mode === 'meeting'
        ? { action: 'create', name: 'Meetings', description: 'Recorded meetings and group discussions' }
        : { action: 'create', name: 'Inbox', description: 'Ideas and notes not tied to a project yet' };
      project = await withLock('__structure__', () => resolveProject(decision, null));
    }
    // Two guesses ran (see startSpeculation): the router created a project → the blank-document one fits.
    if (spec && spec.alt && project && project.id !== spec.projectId) spec = spec.alt;
    if (project) await storage.appendTranscript(project.id, { source, sessionId, intent, text });
    if (project) await repairRefs(project, decision);

    const result = { intent, projectId: project ? project.id : null, projectName: project ? project.name : null, newProject: Boolean(project && decision.createdProject), edits: [], display: null, notes: '', errors: [] };

    if (mode === 'meeting' && project) {
      result.intent = 'meeting';
      step('Writing the meeting notes…');
      await handleMeeting({ text, project, conv, result, timeZone });
    } else if (intent === 'undo') {
      step('Undoing…');
      await undoLast(conv, text, result);
    } else if (intent === 'move' && project) {
      step('Moving it…');
      await moveContent(project, decision, result);
    } else if (intent === 'split' && project) {
      const target = (decision.targets || []).find((t) => t.docId && project.docs.some((d) => d.id === t.docId));
      const tid = target ? target.docId : docId && project.docs.some((d) => d.id === docId) ? docId : project.docs.length === 1 ? project.docs[0].id : null;
      if (!tid) result.reply = 'Which document should I split up?';
      else {
        step('Splitting it into documents…');
        await splitDoc(project, tid, text, result);
      }
    } else if (intent === 'reorganize' && project) {
      const target = (decision.targets || []).find((t) => t.docId && project.docs.some((d) => d.id === t.docId));
      const tid = target ? target.docId : docId && project.docs.some((d) => d.id === docId) ? docId : null;
      if (!tid) {
        result.reply = 'Which document should I tidy up?';
      } else {
        step(`Tidying up ${(project.docs.find((d) => d.id === tid) || {}).title || 'the document'}…`);
        const r = await reorganizeDoc(project.id, tid);
        result.focusDocId = tid;
        result.reply = r.ok ? `Tidied up ${r.title}: ${r.message}` : r.message;
        if (r.ok) {
          result.edits.push({ docId: tid, docTitle: r.title, op: 'reorganize', heading: '(whole document)' });
          if (r.undoVersion) result.undo = { [tid]: r.undoVersion };
        }
      }
    } else if (intent === 'todos') {
      // "What's still open?": every unticked checkbox, read straight from the documents (no answer call,
      // so nothing can be left out or invented). Shown on screen; tap through in Search → Open to-dos.
      // No project open and none named: the open to-dos of all projects (never an answer from no documents).
      const MAX_TODOS = 200;
      const found = await openTodos(storage, { projectId: project ? project.id : undefined, limit: MAX_TODOS + 1 });
      const more = found.length > MAX_TODOS;
      const items = found.slice(0, MAX_TODOS);
      // Consecutive items of the same document + section form one group, so the shown list keeps the
      // documents' order (the UI maps the n-th shown item to todos[n] to open it). Every to-do is exactly
      // one "- [ ]" line and a heading is one line, so names/titles are flattened to one line.
      const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
      const groups = [];
      for (const t of items) {
        const key = oneLine(`${project ? '' : `${t.project} › `}${t.document}${t.section ? ` › ${t.section}` : ''}`);
        if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, lines: [] });
        groups[groups.length - 1].lines.push(`- [ ] ${oneLine(t.text)}`);
      }
      const where = project ? project.name : 'all projects';
      result.display = items.length ? { title: `Open to-dos · ${where}`, markdown: groups.map((g) => `### ${g.key}\n${g.lines.join('\n')}`).join('\n\n') } : null;
      result.todos = items.map(({ projectId, docId, section }) => ({ projectId, docId, section }));
      result.reply = more ? `More than ${MAX_TODOS} open to-dos in ${where}; the first ${MAX_TODOS} are on screen.`
        : items.length ? `${items.length} open to-do${items.length === 1 ? ' in ' + where + '; it is' : 's in ' + where + '; they are'} on screen.` : `No open to-dos in ${where}.`;
    } else if (intent === 'navigate') {
      // "Open the character sheet" / "switch to DesignJoy": no LLM answer needed, the UI follows focus.
      const firstTarget = project && (decision.targets || []).find((t) => t.docId && project.docs.some((d) => d.id === t.docId));
      result.focusDocId = firstTarget ? firstTarget.docId : null;
      const docTitle = firstTarget ? project.docs.find((d) => d.id === firstTarget.docId).title : null;
      result.focusHeading = (decision.sectionHints || [])[0] || null;
      result.reply = project ? `Opened ${docTitle ? `${docTitle} in ` : ''}${project.name}.` : "I couldn't find that project.";
    } else if ((intent === 'lookup' || intent === 'check_unsure') && web === false) {
      result.reply = 'Web lookups are switched off in Settings on this device, so I can only answer from your documents.';
    } else if (intent === 'check_unsure' && project) {
      const target = (decision.targets || []).find((t) => t.docId && project.docs.some((d) => d.id === t.docId));
      const tid = target ? target.docId : docId && project.docs.some((d) => d.id === docId) ? docId : null;
      if (!tid) {
        result.reply = 'Which document should I check?';
      } else {
        try {
          step('Checking the unsure facts online…');
          const r = await checkUnsure(project.id, tid);
          const found = r.items.filter((x) => x.suggestion).length;
          result.focusDocId = tid;
          result.unsureCheck = { docId: tid, items: r.items };
          result.reply = !r.items.length ? 'There are no unsure facts left in that document.' : `I checked ${r.items.length} unsure fact(s) and found ${found} suggestion(s). They are on screen; nothing changes until you add them.`;
        } catch (e) {
          result.errors.push(`Check failed: ${e.message}`);
          result.reply = `I couldn't check them just now: ${e.message}`;
        }
      }
    } else if (intent === 'lookup') {
      step('Searching the web…');
      await lookup(project, decision, text, conv, result);
    } else if (intent === 'capture' && project) {
      // The reply is written while the documents are compiled (one model round trip less to wait for).
      // It is only used when the compile went cleanly; otherwise the full ACK below sees the real outcome.
      const planned = (decision.targets || []).map((t) => (t.docId && (project.docs.find((d) => d.id === t.docId) || {}).title) || t.newDocTitle).filter(Boolean);
      const specFits = spec && planned.length <= 1 && (spec.blank ? project.docs.length <= 1 : spec.projectId === project.id && planned[0] === spec.docTitle);
      const early = specFits ? spec.ack : llm.chatJSON({
        system: prompts.ACK_EARLY,
        user: `PROJECT: ${project.name}
PLANNED DOCUMENTS: ${planned.join(', ') || '(a document of this project)'}
RECENT CONVERSATION:
${recentTurnsText(conv, 4)}
USER MESSAGE:
${text}`,
      }).catch(() => null);
      // A question asked along with new content ("what's the pricing again? and there will also be a yearly
      // plan…") is answered from the documents while they are compiled (no extra wait), then put first.
      const asks = typeof decision.alsoAsks === 'string' ? decision.alsoAsks.trim() : '';
      const asked = asks ? answer(project, { ...decision, targets: (decision.targets || []).filter((t) => t.docId) }, `${asks}\n(The rest of this message is being added to the documents right now. Answer only this question, briefly, from what is already there; don't comment on the new content or on whether it is in the documents yet.)`, conv, 'question').catch(() => null) : null;
      const also = await resolveAlso(decision, project);
      if (also.length) await captureMulti(project, decision, also, text, conv, docId, result, step);
      else await captureInto(project, decision, text, conv, docId, result, step, spec);
      marks.push(['(compiled + checked)', Date.now() - t0]);
      if (spec) result.speculative = spec.used ? 'used' : 'discarded';
      const quick = result.edits.length && !result.notes && !result.errors.length ? await early : null;
      if (quick && typeof quick.addedTo === 'string' && quick.addedTo.trim()) {
        const where = [...new Set(result.edits.map((e) => `${e.projectName ? `${e.projectName} › ` : ''}${e.heading ? `${e.docTitle} › ${e.heading}` : e.docTitle}`))].slice(0, 4).join(', ');
        const remark = asks ? '' : typeof quick.remark === 'string' ? quick.remark.trim() : '';
        result.reply = `${quick.addedTo.trim().replace(/[:.]$/, '')} ${where}.${remark ? ` ${remark}` : ''}`;
      } else {
        try {
        step('Writing the reply…');
        const editsText = result.edits.map((e) => `${e.projectName ? `${e.projectName} > ` : ''}${e.docTitle} > ${e.heading} (${e.op})`).join('; ') || 'nothing was changed';
        const ack = await llm.chatJSON({
          system: prompts.ACK,
          user: `PROJECT: ${project.name}\nEDITS: ${editsText}\nUNSURE POINTS: ${result.notes || 'none'}\nERRORS: ${result.errors.join('; ') || 'none'}\nRECENT CONVERSATION:\n${recentTurnsText(conv, 4)}\nUSER MESSAGE:\n${text}`,
        });
        result.reply = String(ack.reply || '');
      } catch (e) {
        result.reply = result.edits.length ? `Saved to ${[...new Set(result.edits.map((x) => x.docTitle))].join(', ')}.` : 'Saved your message to the transcript.';
        }
      }
      const a = asked ? await asked : null;
      if (a && String(a.reply || '').trim()) {
        result.reply = `${String(a.reply).trim()} ${result.reply}`.trim();
        if (a.display && !result.display) result.display = a.display;
        result.answeredAlso = true;
      }
      await splitTip(project, result, conv, text);
    } else {
      const lookIn = (decision.targets || []).map((t) => t.docId && project && (project.docs.find((d) => d.id === t.docId) || {}).title).filter(Boolean);
      step(lookIn.length ? `Looking in ${lookIn.join(', ')}…` : 'Thinking…');
      const r = await answer(project, decision, text, conv, intent === 'capture' ? 'chat' : intent);
      result.reply = r.reply;
      result.display = r.display;
      const firstTarget = (decision.targets || []).find((t) => t.docId);
      result.focusDocId = firstTarget ? firstTarget.docId : docId || null;
      // Safety net: the router may misclassify real content as chat/question. If the answering model
      // flags new project content in the message, compile it too, so nothing the user said is lost.
      if (r.captureSuggested && project) {
        const focus = result.focusDocId;
        await captureInto(project, { ...decision, targets: (decision.targets || []).filter((t) => t.docId) }, text, conv, docId, result, step);
        result.capturedAlso = true;
        if (focus && !result.display) result.focusDocId = result.edits[0] ? result.edits[0].docId : focus;
      }
    }

    marks.push(['done', Date.now() - t0]);
    result.timings = marks.map(([label, ms]) => ({ step: label, ms }));
    await storage.appendConversation(sessionId, { role: 'user', text, projectId: result.projectId });
    const sourcesLine = result.sources && result.sources.length ? `\n(Sources: ${result.sources.map((x) => x.url).join(', ')})` : '';
    const undoable = await undoEntries(result);
    await storage.appendConversation(sessionId, { role: 'assistant', text: `${result.reply}${sourcesLine}`, projectId: result.projectId, ...(result.meetingState ? { meeting: result.meetingState } : {}), ...(undoable.length ? { undo: undoable } : {}), ...(result.undid ? { undid: result.undid } : {}), ...(typeof clientMsgId === 'string' && clientMsgId ? { msgId: clientMsgId.slice(0, 80) } : {}), ...(result.splitTip ? { splitTip: result.splitTip } : {}) });
    delete result.splitTip;
    delete result.undid;
    delete result.meetingState; // internal (holds the whole meeting); not part of the API response
    delete result.revs; // internal (undo fingerprints)
    return result;
  }

  /**
   * What a message changed, for "undo that" by voice: the version before the message (as the ↶ Undo
   * button uses it) plus a fingerprint of each document right after it, so a later undo only restores a
   * document nothing else has touched since.
   */
  async function undoEntries(result) {
    const list = Object.entries(result.undo || {}).map(([docId, version]) => ({ projectId: result.projectId, docId, version }))
      .concat(result.undoOther || []);
    const out = [];
    for (const u of list) {
      if (!u || !u.projectId || !u.docId || !u.version) continue;
      // The fingerprint right after this message's own last save: a change by anything else since then
      // (another device while the reply was written) makes undo refuse instead of restoring over it.
      const rev = result.revs && result.revs[`${u.projectId}/${u.docId}`];
      try {
        const { content } = await storage.getDoc(u.projectId, u.docId);
        out.push({ projectId: u.projectId, docId: u.docId, version: u.version, rev: rev || docRev(content) });
      } catch { /* doc gone: nothing to undo there */ }
    }
    return out;
  }

  /**
   * "Undo that" / "ångra det" (voice-first: hands busy, no button). Takes back the most recent message in
   * this conversation that changed documents and wasn't undone yet, all its documents or none: if any of
   * them changed since (an edit, a later message), nothing is restored and the user is pointed to History.
   * The restore itself is a new version, so it can be undone from History too.
   */
  async function undoLast(conv, text, result) {
    const sv = SWEDISH.test(text);
    const turns = (conv && conv.turns) || [];
    const undone = new Set(turns.map((x) => x.undid).filter(Boolean));
    // A message already taken back with its ↶ Undo button: every doc is exactly its pre-message version.
    // That one counts as undone, so "undo that" goes on to the message before it.
    const alreadyRestored = async (turn) => {
      for (const u of turn.undo) {
        try {
          const [cur, prev] = await Promise.all([storage.getDoc(u.projectId, u.docId), storage.getVersion(u.projectId, u.docId, u.version)]);
          if (cur.content !== prev) return false;
        } catch { return false; }
      }
      return true;
    };
    let last = null;
    for (const x of [...turns].reverse()) {
      if (x.role !== 'assistant' || !Array.isArray(x.undo) || !x.undo.length || undone.has(x.ts)) continue;
      if (await alreadyRestored(x)) continue;
      last = x;
      break;
    }
    if (!last) {
      result.reply = sv ? 'Det finns inget att ångra i den här konversationen.' : "There's nothing to undo in this conversation.";
      return;
    }
    const titles = [];
    for (const u of last.undo) {
      let current;
      try { current = await storage.getDoc(u.projectId, u.docId); } catch { current = null; }
      if (!current || docRev(current.content) !== u.rev) {
        const name = current ? current.meta.title : u.docId;
        result.reply = sv
          ? `Jag ångrade inget: ${name} har ändrats sedan dess. Öppna dokumentets historik om du vill gå tillbaka.`
          : `I didn't undo anything: ${name} has changed since then. Open the document's History if you want to go back.`;
        result.focusDocId = current ? u.docId : null;
        return;
      }
      titles.push({ u, title: current.meta.title });
    }
    // All documents' locks at once (sorted, like moves, so no deadlock), check every fingerprint again
    // inside them, then restore: all or nothing, even if an edit arrives while undoing.
    const keys = [...new Set(titles.map(({ u }) => `${u.projectId}/${u.docId}`))].sort();
    let changed = null;
    await keys.reduceRight((inner, key) => () => withLock(key, inner), async () => {
      for (const { u, title } of titles) {
        const { content } = await storage.getDoc(u.projectId, u.docId);
        if (docRev(content) !== u.rev) { changed = title; return; }
      }
      for (const { u } of titles) await storage.restoreVersion(u.projectId, u.docId, u.version);
    })();
    if (changed) {
      result.reply = sv
        ? `Jag ångrade inget: ${changed} ändrades just nu. Öppna dokumentets historik om du vill gå tillbaka.`
        : `I didn't undo anything: ${changed} changed just now. Open the document's History if you want to go back.`;
      return;
    }
    result.undid = last.ts;
    if (last.msgId) result.undidMsgId = last.msgId; // the client marks that message's Undo button as done
    result.undone = titles.map(({ u, title }) => ({ projectId: u.projectId, docId: u.docId, docTitle: title }));
    if (!result.projectId) result.projectId = titles[0].u.projectId;
    result.focusDocId = titles[0].u.projectId === result.projectId ? titles[0].u.docId : null;
    const names = titles.map((x) => x.title).join(sv ? ' och ' : ' and ');
    result.reply = sv ? `Ångrat: ${names} är som före ditt förra meddelande.` : `Undone: ${names} ${titles.length > 1 ? 'are' : 'is'} back to how ${titles.length > 1 ? 'they were' : 'it was'} before your last message.`;
  }

  /**
   * "Look up …": OpenAI's built-in web search answers with citations. Nothing is written into the
   * documents (web content is not the user's own words); the UI offers to add it as a marked AI note.
   */
  async function lookup(project, decision, text, conv, result) {
    const oa = config.openai || {};
    if (oa.webSearch === false || typeof llm.webSearch !== 'function') {
      result.reply = 'Web lookups are turned off (WEB_SEARCH=off in .env), so I can only answer from your documents.';
      return;
    }
    let context = '';
    if (project) {
      const outline = project.docs.slice(0, 12).map((d) => `- ${d.title}${d.summary ? `: ${d.summary}` : ''}${(d.sections || []).length ? ` (sections: ${d.sections.slice(0, 12).join(', ')})` : ''}`).join('\n');
      context = `PROJECT: ${project.name}${project.description ? ` (${project.description})` : ''}\n${instructionsBlock(project)}DOCUMENTS:\n${outline || '(none yet)'}\n\n`;
    }
    const input = `${context}RECENT CONVERSATION:\n${recentTurnsText(conv, 6)}\n\nLOOK THIS UP:\n${text}`;
    try {
      const r = await llm.webSearch({ instructions: prompts.LOOKUP, input, model: oa.searchModel, country: oa.searchCountry });
      const raw = String(r.text || '').trim();
      const cut = raw.search(/^\s*---\s*$/m);
      const spoken = (cut > 0 ? raw.slice(0, cut) : raw.split(/\n\s*\n/)[0]).trim();
      const details = cut > 0 ? raw.slice(cut).replace(/^\s*---\s*$/m, '').trim() : raw.slice(spoken.length).trim();
      result.reply = spoken || 'I searched but found nothing I can rely on.';
      result.sources = r.citations || [];
      result.lookup = { question: text.slice(0, 100), queries: r.queries || [], text: [spoken, details].filter(Boolean).join('\n\n') };
      if (details || result.sources.length) {
        const src = result.sources.map((x, i) => `${i + 1}. [${x.title.replace(/[[\]]/g, '')}](${x.url})`).join('\n');
        result.display = { title: `Looked up: ${text.slice(0, 80)}`, markdown: `${spoken}\n\n${details}${src ? `\n\n**Sources**\n\n${src}` : ''}`.trim() };
      }
    } catch (e) {
      result.errors.push(`Web lookup failed: ${e.message}`);
      result.reply = `I couldn't search the web just now: ${e.message}`;
    }
  }

  /**
   * Completeness check: compare the project's raw transcripts with its documents and list what was said
   * but never made it into a document. Read-only; the user decides what to add (applyEdit endpoint).
   */
  /**
   * Completeness check: compare the project's raw transcripts with its documents and list what's missing.
   * Newest transcripts first, in batches of ~maxTranscriptChars (one model call each, at most maxCalls).
   * An entry longer than a batch (an hour-long monologue or meeting) is split into parts at sentence
   * boundaries, so long recordings are checked too instead of being skipped.
   */
  async function auditProject(projectId, { maxTranscriptChars = 60000, maxCalls = 3 } = {}) {
    const project = await storage.getProject(projectId);
    const entries = (await storage.listTranscripts(projectId, 2000)).filter((e) => e.source !== 'voice-raw').reverse(); // oldest first
    if (!entries.length) return { missing: [], checkedTranscripts: 0, totalTranscripts: 0, notChecked: 0 };
    // Pieces, newest entry first; each piece knows its entry (to count fully checked entries).
    const pieces = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      const line = `[${e.ts}] ${e.text}\n`;
      if (line.length <= maxTranscriptChars) { pieces.push({ entry: i, text: line, last: true }); continue; }
      const parts = splitByChars(String(e.text), maxTranscriptChars - 200);
      // Newest first overall, but the parts of one entry stay in reading order inside a batch.
      parts.forEach((t, k) => pieces.push({ entry: i, text: `[${e.ts}, part ${k + 1} of ${parts.length}] ${t}\n`, last: k === parts.length - 1 }));
    }
    const batches = [];
    let cur = [];
    let size = 0;
    for (const pc of pieces) {
      if (size + pc.text.length > maxTranscriptChars && cur.length) { batches.push(cur); cur = []; size = 0; }
      cur.push(pc);
      size += pc.text.length;
    }
    if (cur.length) batches.push(cur);
    const run = batches.slice(0, Math.max(1, maxCalls));

    const perDoc = Math.max(4000, Math.floor(maxChars / Math.max(1, project.docs.length)));
    const docParts = [];
    for (const d of project.docs) {
      const { content } = await storage.getDoc(projectId, d.id);
      docParts.push(`=== docId=${d.id} | ${d.title} ===\n${contextView(content, perDoc).text}`);
    }
    const known = (docId) => docId && project.docs.some((d) => d.id === docId);
    const missing = [];
    const seen = new Set();
    for (const batch of run) {
      // Oldest first inside the batch (entries descending → reverse; parts of one entry keep their order).
      const ordered = [...batch].sort((x, y) => x.entry - y.entry);
      const r = await llm.chatJSON({
        system: prompts.AUDIT,
        user: `PROJECT: ${project.name}\n${instructionsBlock(project)}\nDOCUMENTS:\n${docParts.join('\n\n') || '(no documents yet)'}\n\nRAW TRANSCRIPTS (part of the project's ${entries.length} entries, oldest first):\n${ordered.map((x) => x.text).join('')}`,
        model: config.openai && config.openai.answerModel,
      });
      for (const m of Array.isArray(r.missing) ? r.missing : []) {
        if (!m || !String(m.content || '').trim() || !String(m.heading || '').trim()) continue;
        const key = String(m.content).toLowerCase().replace(/\s+/g, ' ').trim();
        if (seen.has(key)) continue;
        seen.add(key);
        missing.push({
          fact: String(m.fact || '').slice(0, 300),
          quote: String(m.quote || '').slice(0, 500),
          docId: known(m.docId) ? m.docId : null,
          newDocTitle: known(m.docId) ? null : String(m.newDocTitle || 'Notes'),
          heading: String(m.heading),
          content: String(m.content),
        });
      }
    }
    // An entry counts as checked when all of its parts were in a batch that ran.
    const ranPieces = run.flat();
    const checked = new Set(ranPieces.filter((x) => x.last).map((x) => x.entry));
    for (const x of ranPieces) if (!x.last && !ranPieces.some((y) => y.entry === x.entry && y.last)) checked.delete(x.entry);
    return { missing: missing.slice(0, 40), checkedTranscripts: checked.size, totalTranscripts: entries.length, notChecked: entries.length - checked.size, calls: run.length };
  }

  /** Apply one edit chosen by the user (from the completeness check or elsewhere), with the same guards. */
  async function applyUserEdit(projectId, { docId, newDocTitle, op = 'append', heading, content, allowShrink = false }) {
    if (!String(heading || '').trim() || !String(content || '').trim()) throw Object.assign(new Error('heading and content are required'), { status: 400 });
    if (!docId) {
      if (!newDocTitle) throw Object.assign(new Error('docId or newDocTitle required'), { status: 400 });
      docId = await withLock('__structure__', async () => {
        const existing = (await storage.listDocs(projectId)).find((d) => d.title.toLowerCase() === String(newDocTitle).toLowerCase());
        return (existing || (await storage.createDoc(projectId, { title: newDocTitle }))).id;
      });
    }
    return withLock(`${projectId}/${docId}`, async () => {
      const { content: md } = await storage.getDoc(projectId, docId);
      const r = applyEdit(md, { op, heading, content, allowShrink });
      await storage.saveDoc(projectId, docId, r.markdown);
      return { docId, applied: r.applied };
    });
  }

  /** Card view: set the priority of one list item (locked, history kept like any save). */
  async function setPriority(projectId, docId, { section, text, prio, nth = 0 }) {
    return withLock(`${projectId}/${docId}`, async () => {
      const { content } = await storage.getDoc(projectId, docId);
      await storage.saveDoc(projectId, docId, setItemPriority(content, section, text, prio || null, Number(nth) || 0));
      return { ok: true };
    });
  }

  /** Tidy up a document under a hard "nothing lost" check; saves (undoable) only if the check passes. */
  async function reorganizeDoc(projectId, docId) {
    const project = await storage.getProject(projectId);
    return withLock(`${projectId}/${docId}`, async () => {
      const { meta, content } = await storage.getDoc(projectId, docId);
      const r = await llm.chatJSON({ system: prompts.REORGANIZE, user: `PROJECT: ${project.name}\n${instructionsBlock(project)}DOCUMENT "${meta.title}":\n-----\n${content}\n-----`, model: config.openai && config.openai.answerModel });
      const next = String(r.markdown || '').trim();
      const cov = coverage(content, next);
      if (!next || cov.distinct < 0.97 || cov.ratio < 0.7) {
        return { ok: false, docId, title: meta.title, coverage: cov, message: `Not saved: the tidied version would have lost content (${Math.round(cov.distinct * 100)}% of words kept${cov.missing.length ? `, e.g. missing: ${cov.missing.slice(0, 8).join(', ')}` : ''}). Your document is unchanged.` };
      }
      // A whole-document rewrite can't be merged: if the text changed elsewhere meanwhile, don't overwrite it.
      if ((await storage.getDoc(projectId, docId)).content !== content) {
        return { ok: false, docId, title: meta.title, coverage: cov, message: 'Not saved: the document was changed elsewhere while it was being tidied. Try again.' };
      }
      const saved = await storage.saveDoc(projectId, docId, `${next}\n`);
      return { ok: true, docId, title: meta.title, coverage: cov, undoVersion: saved.savedVersion || null, message: String(r.changes || 'Reorganized.') };
    });
  }

  /**
   * The user's own edit from the editor. Locked like every agent write, and refused (409) if the document
   * changed after the editor was opened (e.g. a voice message was compiled meanwhile), so neither side's
   * text is silently overwritten. The client keeps the user's text and offers to reload.
   */
  async function saveDocManual(projectId, docId, { content, baseRev } = {}) {
    if (typeof content !== 'string') throw Object.assign(new Error('content (string) required'), { status: 400 });
    return withLock(`${projectId}/${docId}`, async () => {
      const current = await storage.getDoc(projectId, docId);
      if (baseRev && baseRev !== docRev(current.content)) {
        throw Object.assign(new Error('The document changed while you were editing (probably a message was compiled into it). Your text is still in the editor: copy what you need, reload, and apply it again.'), { status: 409 });
      }
      return storage.saveDoc(projectId, docId, content);
    });
  }

  /** Restore an old version (locked, so it can't interleave with a compile of the same document). */
  async function restoreDocVersion(projectId, docId, version) {
    return withLock(`${projectId}/${docId}`, () => storage.restoreVersion(projectId, docId, version));
  }

  /**
   * VISION §2.3: facts the user was unsure about can be corrected, but visibly. Finds the document's
   * [unsure: …] markers, looks them up on the web (one search call for up to 8), and returns suggestions.
   * Nothing is changed here; acceptUnsure() adds an accepted suggestion as {AI: …} next to the marker.
   */
  async function checkUnsure(projectId, docId) {
    const oa = config.openai || {};
    if (oa.webSearch === false || typeof llm.webSearch !== 'function') throw Object.assign(new Error('Web lookups are turned off (WEB_SEARCH=off in .env).'), { status: 400 });
    const { content } = await storage.getDoc(projectId, docId);
    const items = [];
    for (const line of content.split('\n')) {
      if (!/\[unsure:[^\]]*\]/i.test(line) || /\{AI: checked:/.test(line)) continue;
      items.push(line.trim());
      if (items.length >= 8) break;
    }
    if (!items.length) return { items: [] };
    const r = await llm.webSearch({ instructions: prompts.CHECK_UNSURE, input: items.map((l, i) => `${i + 1}. ${l}`).join('\n'), model: oa.searchModel, country: oa.searchCountry });
    const answers = new Map();
    for (const raw of String(r.text || '').split('\n')) {
      const m = /^\s*(\d+)[.)]\s*(.+?)\s*(?:\|\s*(\S+))?\s*$/.exec(raw);
      if (m) answers.set(Number(m[1]), { suggestion: m[2].trim(), url: m[3] && /^https?:\/\//.test(m[3]) ? m[3] : null });
    }
    return {
      items: items.map((line, i) => {
        const a = answers.get(i + 1) || { suggestion: 'not found', url: null };
        const found = !/^not found$/i.test(a.suggestion);
        const cited = a.url ? (r.citations || []).find((c) => c.url === a.url) : null;
        return { line, suggestion: found ? a.suggestion : null, url: found ? a.url : null, title: cited ? cited.title : a.url };
      }),
      sources: r.citations || [],
    };
  }

  /** Add an accepted suggestion right after the [unsure: …] marker on that exact line (marker kept). */
  async function acceptUnsure(projectId, docId, { line, suggestion, url }) {
    if (!String(line || '').trim() || !String(suggestion || '').trim()) throw Object.assign(new Error('line and suggestion are required'), { status: 400 });
    const clean = String(suggestion).replace(/[{}\r\n]+/g, ' ').trim().slice(0, 300);
    const link = url && /^https?:\/\/\S+$/.test(url) ? ` [source](${url})` : '';
    return withLock(`${projectId}/${docId}`, async () => {
      const { content } = await storage.getDoc(projectId, docId);
      const lines = content.split('\n');
      const i = lines.findIndex((l) => l.trim() === String(line).trim());
      if (i === -1) throw Object.assign(new Error('That line changed in the meantime. Check the document again.'), { status: 409 });
      const end = unsureMarkerEnd(lines[i]);
      if (end === -1) throw Object.assign(new Error('That line has no [unsure: …] marker any more. Check the document again.'), { status: 409 });
      // Slice, not String.replace: "$1"/"$&" in a suggestion ("US$1.5 billion") must stay literal.
      lines[i] = `${lines[i].slice(0, end)} {AI: checked: ${clean}}${link}${lines[i].slice(end)}`;
      const saved = await storage.saveDoc(projectId, docId, lines.join('\n'));
      return { ok: true, undoVersion: (saved && saved.savedVersion) || null };
    });
  }

  return { handleMessage, route, auditProject, applyUserEdit, setPriority, reorganizeDoc, saveDocManual, restoreDocVersion, checkUnsure, acceptUnsure };
}

module.exports = { CORRECTION_CUE, localStamp, findRef, createAgent, splitIntoParts, coverage, docRev };
