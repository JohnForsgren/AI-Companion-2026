'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalStorage } = require('../server/storage/local');
const { createAgent } = require('../server/agent');
const prompts = require('../server/prompts');
const { findProjects, exportProject } = require('../scripts/export-feedback');

// From the owner's first real session (2026-12-09): he took the new document's title for the project's
// name, and asked that his talk-about-the-app sessions reach git as text.

function mockLLM(router) {
  return {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return router;
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Idea', content: '- something' }], docSummary: 's', notes: '' };
      if (system === prompts.ACK_EARLY) return { addedTo: 'Added to', remark: '' };
      return { reply: 'ok' };
    },
  };
}
const config = { maxDocCharsInContext: 40000, openai: {}, speculativeCompile: false };

test('a project created by this message is flagged newProject; an existing one (even named again) is not', async () => {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-fb-')));
  const r1 = await createAgent({ storage, llm: mockLLM({ project: { action: 'create', name: 'AI companion' }, intent: 'capture', targets: [{ newDocTitle: 'Test notes' }] }), config }).handleMessage({ text: 'Create a project called AI companion.', sessionId: 's' });
  assert.equal(r1.newProject, true);
  assert.equal(r1.projectName, 'AI companion');
  const r2 = await createAgent({ storage, llm: mockLLM({ project: { action: 'create', name: 'ai companion' }, intent: 'capture', targets: [{ newDocTitle: 'Test notes' }] }), config }).handleMessage({ text: 'More notes.', sessionId: 's' });
  assert.equal(r2.newProject, false, 'same name = the existing project, not a new one');
  const pid = r1.projectId;
  const r3 = await createAgent({ storage, llm: mockLLM({ project: { action: 'use', id: pid }, intent: 'capture', targets: [{ newDocTitle: 'Test notes' }] }), config }).handleMessage({ text: 'Even more.', sessionId: 's', projectId: pid });
  assert.equal(r3.newProject, false);
  assert.equal(storage.listProjects().length, 1);
});

test('export-feedback: only the feedback project, its documents and every message of its sessions with replies', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-fbx-'));
  const storage = new LocalStorage(dataDir);
  const p = storage.createProject({ name: 'AI companion' });
  storage.createDoc(p.id, { title: 'Test notes', content: '# Test notes\n\n## Idea\n\n- keep more when unsure\n' });
  const other = storage.createProject({ name: 'Private diary' });
  storage.createDoc(other.id, { title: 'Secrets', content: '# Secrets\n\n- never export me\n' });
  // Session s1 touched the feedback project; its first message was only a test (not routed there).
  storage.appendTranscript(null, { source: 'voice-raw', sessionId: 's1', text: 'Testing my mic.' });
  storage.appendTranscript(null, { source: 'voice', sessionId: 's1', text: 'Testing my mic.' });
  storage.appendTranscript(null, { source: 'voice', sessionId: 's1', text: 'Make a project called AI companion.' });
  storage.appendTranscript(p.id, { source: 'voice', sessionId: 's1', intent: 'capture', text: 'Make a project called AI companion.' });
  storage.appendTranscript(null, { source: 'voice', sessionId: 's2', text: 'Dear diary, secret stuff.' });
  storage.appendTranscript(other.id, { source: 'voice', sessionId: 's2', intent: 'capture', text: 'Dear diary, secret stuff.' });
  storage.appendConversation('s1', { role: 'user', text: 'Testing my mic.' });
  storage.appendConversation('s1', { role: 'assistant', text: 'Recording works!' });
  storage.appendConversation('s1', { role: 'user', text: 'Make a project called AI companion.' });
  storage.appendConversation('s1', { role: 'assistant', text: 'Added to Test notes › Idea.' });

  const found = findProjects(dataDir, 'AI-Companion');
  assert.deepEqual(found.map((x) => x.name), ['AI companion']);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-fbo-'));
  const r = exportProject(dataDir, out, found[0]);
  const date = new Date().toISOString().slice(0, 10);
  assert.deepEqual(r.written.sort(), ['documents/test-notes.md', `sessions/${date}.md`].sort());
  assert.match(fs.readFileSync(path.join(out, p.id, 'documents', 'test-notes.md'), 'utf8'), /keep more when unsure/);
  const s = fs.readFileSync(path.join(out, p.id, 'sessions', `${date}.md`), 'utf8');
  assert.match(s, /Testing my mic\.\n\n> \*\*App:\*\* Recording works!/);
  assert.match(s, /Make a project called AI companion\.\n\n> \*\*App:\*\* Added to Test notes › Idea\./);
  assert.equal((s.match(/Testing my mic/g) || []).length, 1, 'voice-raw duplicates are left out');
  const all = fs.readdirSync(out, { recursive: true }).join('\n') + s;
  assert.doesNotMatch(all, /diary|Secrets|secret/i, 'other projects and sessions are never exported');
});
