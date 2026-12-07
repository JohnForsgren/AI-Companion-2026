'use strict';
// The agent pipeline for one user message (spoken or typed):
//   1. Save the raw text to the master transcript log (before any LLM call, so nothing is lost).
//   2. ROUTER: which project, which kind of message, which documents.
//   3a. capture  -> COMPILE into each target document (scoped context), then a short ACK reply.
//   3b. question/show/chat -> ANSWER from the relevant documents only, optionally with an on-screen display.
//   4. Save the conversation turn.

const prompts = require('./prompts');
const { applyEdit, contextView } = require('./markdown');
const { createLocks } = require('./lock');

const MAX_TARGETS = 3;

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

function createAgent({ storage, llm, config }) {
  const maxChars = config.maxDocCharsInContext || 40000;
  const withLock = createLocks();

  async function projectsText() {
    const ps = await storage.listProjects();
    if (!ps.length) return '(no projects yet)';
    return ps.map((p) => `- id=${p.id} | name=${p.name} | ${p.description || ''} | docs: ${p.docs.map((d) => d.title).join(', ') || 'none'}`).join('\n');
  }

  async function docsText(pid) {
    const docs = await storage.listDocs(pid);
    if (!docs.length) return '(no documents yet)';
    return docs
      .map((d) => `- docId=${d.id} | title=${d.title} | summary=${d.summary || ''}${d.sections && d.sections.length ? ` | sections: ${d.sections.join('; ').slice(0, 600)}` : ''}`)
      .join('\n');
  }

  async function route({ text, conv, projectId, docId }) {
    let current = '(none)';
    if (projectId && await storage.hasProject(projectId)) {
      const p = await storage.getProject(projectId);
      current = `id=${p.id} name=${p.name}\nIts documents:\n${await docsText(projectId)}`;
      if (docId) current += `\nThe user currently has document "${docId}" open.`;
    }
    const user = `ALL PROJECTS:\n${await projectsText()}\n\nCURRENT PROJECT:\n${current}\n\nRECENT CONVERSATION:\n${recentTurnsText(conv, 6)}\n\nNEW MESSAGE:\n${text}`;
    return llm.chatJSON({ system: prompts.ROUTER, user });
  }

  async function resolveProject(decision, fallbackPid) {
    const p = decision.project || {};
    if (p.action === 'use' && p.id && await storage.hasProject(p.id)) return await storage.getProject(p.id);
    if (p.action === 'create' && p.name) {
      const existing = (await storage.listProjects()).find((x) => x.name.toLowerCase() === String(p.name).trim().toLowerCase());
      return existing || await storage.createProject({ name: p.name, description: p.description || '' });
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

  async function compileInto(project, docId, text, conv, sectionHints) {
    const { meta, content } = await storage.getDoc(project.id, docId);
    const view = contextView(content, maxChars, sectionHints || []);
    const user = `PROJECT: ${project.name}\n${instructionsBlock(project)}DOCUMENT: ${meta.title}${view.partial ? ' (partial view)' : ''}\n-----\n${view.text}\n-----\n\nRECENT CONVERSATION (for corrections/context only; do not re-add content that is already in the document):\n${recentTurnsText(conv, 6)}\n\nNEW MESSAGE FROM THE USER (compile this):\n${text}`;
    const result = await llm.chatJSON({ system: prompts.COMPILE, user });
    let md = content;
    const applied = [];
    for (const e of Array.isArray(result.edits) ? result.edits : []) {
      if (!e || !String(e.content || '').trim()) continue;
      const r = applyEdit(md, e);
      md = r.markdown;
      applied.push({ docId, docTitle: meta.title, ...r.applied });
    }
    if (applied.length || (result.docSummary && result.docSummary !== meta.summary)) {
      await storage.saveDoc(project.id, docId, md, { summary: result.docSummary || meta.summary });
    }
    return { applied, notes: result.notes || '' };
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
      docsBlock = parts.join('\n\n');
      docsBlock += `\n\nOther documents in this project: ${project.docs.filter((d) => !ids.includes(d.id)).map((d) => d.title).join(', ') || 'none'}`;
    }
    const user = `PROJECT: ${project ? project.name : '(none)'}\n${instructionsBlock(project)}ALL PROJECTS:\n${await projectsText()}\n\nDOCUMENTS:\n${docsBlock}\n\nRECENT CONVERSATION:\n${recentTurnsText(conv, 8)}\n\nUSER (${intent}):\n${text}`;
    const r = await llm.chatJSON({ system: prompts.ANSWER, user, model: config.openai && config.openai.answerModel });
    const display = r.display && r.display.markdown ? { title: String(r.display.title || ''), markdown: String(r.display.markdown) } : null;
    return { reply: String(r.reply || ''), display, captureSuggested: r.captureSuggested === true };
  }

  /** Compile `text` into the decision's target docs (or a fallback doc). Fills result.edits/notes/errors. */
  async function captureInto(project, decision, text, conv, docId, result) {
    let targets = await withLock('__structure__', () => resolveTargets(project, decision, true));
    if (!targets.length) {
      // Router gave nothing usable: use the open doc, or a default "Notes" doc. Never drop content.
      targets = [await withLock('__structure__', async () => {
        const fresh = await storage.getProject(project.id);
        const fallback = (docId && fresh.docs.find((d) => d.id === docId)) || fresh.docs.find((d) => d.title === 'Notes') || (await storage.createDoc(project.id, { title: 'Notes' }));
        return fallback.id;
      })];
    }
    const fresh = await storage.getProject(project.id);
    const notes = [];
    for (const t of targets) {
      try {
        // Read → compile → write must not interleave with another message editing the same doc.
        const r = await withLock(`${fresh.id}/${t}`, () => compileInto(fresh, t, text, conv, decision.sectionHints));
        result.edits.push(...r.applied);
        if (r.notes) notes.push(r.notes);
      } catch (e) {
        result.errors.push(`Could not update ${t}: ${e.message}`);
      }
    }
    result.notes = notes.join(' ');
    result.focusDocId = result.edits[0] ? result.edits[0].docId : targets[0];
  }

  async function handleMessage({ text, source = 'text', sessionId, projectId, docId }) {
    text = String(text || '').trim();
    if (!text) throw Object.assign(new Error('Empty message'), { status: 400 });
    if (!sessionId) throw Object.assign(new Error('sessionId required'), { status: 400 });

    // 1. Raw text first: the master log never depends on the LLM succeeding.
    await storage.appendTranscript(null, { source, sessionId, projectId: projectId || null, text });

    const conv = await storage.getConversation(sessionId);
    const decision = await route({ text, conv, projectId, docId });
    const intent = ['capture', 'question', 'show', 'chat', 'navigate'].includes(decision.intent) ? decision.intent : 'capture';
    const project = await withLock('__structure__', () => resolveProject(decision, projectId));
    if (project) await storage.appendTranscript(project.id, { source, sessionId, intent, text });

    const result = { intent, projectId: project ? project.id : null, projectName: project ? project.name : null, edits: [], display: null, notes: '', errors: [] };

    if (intent === 'navigate') {
      // "Open the character sheet" / "switch to DesignJoy": no LLM answer needed, the UI follows focus.
      const firstTarget = project && (decision.targets || []).find((t) => t.docId && project.docs.some((d) => d.id === t.docId));
      result.focusDocId = firstTarget ? firstTarget.docId : null;
      const docTitle = firstTarget ? project.docs.find((d) => d.id === firstTarget.docId).title : null;
      result.focusHeading = (decision.sectionHints || [])[0] || null;
      result.reply = project ? `Opened ${docTitle ? `${docTitle} in ` : ''}${project.name}.` : "I couldn't find that project.";
    } else if (intent === 'capture' && project) {
      await captureInto(project, decision, text, conv, docId, result);
      try {
        const editsText = result.edits.map((e) => `${e.docTitle} > ${e.heading} (${e.op})`).join('; ') || 'nothing was changed';
        const ack = await llm.chatJSON({
          system: prompts.ACK,
          user: `PROJECT: ${project.name}\nEDITS: ${editsText}\nUNSURE POINTS: ${result.notes || 'none'}\nERRORS: ${result.errors.join('; ') || 'none'}\nRECENT CONVERSATION:\n${recentTurnsText(conv, 4)}\nUSER MESSAGE:\n${text}`,
        });
        result.reply = String(ack.reply || '');
      } catch (e) {
        result.reply = result.edits.length ? `Saved to ${[...new Set(result.edits.map((x) => x.docTitle))].join(', ')}.` : 'Saved your message to the transcript.';
      }
    } else {
      const r = await answer(project, decision, text, conv, intent === 'capture' ? 'chat' : intent);
      result.reply = r.reply;
      result.display = r.display;
      const firstTarget = (decision.targets || []).find((t) => t.docId);
      result.focusDocId = firstTarget ? firstTarget.docId : docId || null;
      // Safety net: the router may misclassify real content as chat/question. If the answering model
      // flags new project content in the message, compile it too, so nothing the user said is lost.
      if (r.captureSuggested && project) {
        const focus = result.focusDocId;
        await captureInto(project, { ...decision, targets: (decision.targets || []).filter((t) => t.docId) }, text, conv, docId, result);
        result.capturedAlso = true;
        if (focus && !result.display) result.focusDocId = result.edits[0] ? result.edits[0].docId : focus;
      }
    }

    await storage.appendConversation(sessionId, { role: 'user', text, projectId: result.projectId });
    await storage.appendConversation(sessionId, { role: 'assistant', text: result.reply, projectId: result.projectId });
    return result;
  }

  return { handleMessage };
}

module.exports = { createAgent };
