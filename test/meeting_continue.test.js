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

// One meeting spoken as several recordings (the phone sends each one separately) must stay ONE meeting
// section: later decisions replace earlier ones instead of being listed twice. Found live 2026-12-09:
// three recordings of one café meeting became three sections, "open April 12" listed twice.

const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-meet-')));
const config = { maxDocCharsInContext: 40000, openai: {} };

function meetingLLM(replies) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.MEETING) { calls.push(user); return replies[calls.length - 1]; }
      if (system === prompts.REPAIR) return { edits: [], leftOut: [] };
      if (system === prompts.ROUTER) return { project: { action: 'none' }, intent: 'chat', targets: [] };
      return { reply: 'ok' };
    },
  };
}

const R1 = { title: 'Café opening', discussion: 'Anna: lease starts 1 March, rent 32,000 kronor.', decisions: ['Open in March'], actionItems: [{ what: 'Call the landlord', who: 'Anna', due: 'Friday' }], openQuestions: ['Who does the kitchen?'] };
const R2 = { title: 'Café opening', discussion: 'Ben: kitchen takes six weeks, so April 12.', decisions: ['Open on April 12'], actionItems: [{ what: 'Call the landlord', who: 'Anna', due: 'Monday' }, { what: 'Get three kitchen quotes', who: 'Ben', due: '' }], openQuestions: [], replacesDecisions: [1], replacesActionItems: [1], resolvedQuestions: [1] };

test('meeting: a second recording in the same session continues the same section; changed items replace the old ones', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Café' });
  const llm = meetingLLM([R1, R2]);
  const agent = createAgent({ storage, llm, config });
  const a = await agent.handleMessage({ text: 'Anna says the lease starts first of March, rent 32,000 kronor.', sessionId: 's', projectId: p.id, mode: 'meeting' });
  const b = await agent.handleMessage({ text: 'Ben says kitchen takes six weeks, open April 12.', sessionId: 's', projectId: p.id, mode: 'meeting' });
  // The second call saw the notes so far, numbered.
  assert.match(llm.calls[1], /MEETING IN PROGRESS: this recording continues the meeting "Café opening"/);
  assert.match(llm.calls[1], /Decisions so far:\n1\. Open in March/);
  assert.match(llm.calls[1], /Action items so far:\n1\. Call the landlord \(Anna\) \(due: Friday\)/);
  assert.match(llm.calls[1], /Open questions so far:\n1\. Who does the kitchen\?/);
  const doc = storage.getDoc(p.id, a.focusDocId).content;
  assert.equal((doc.match(/^## /gm) || []).length, 1, doc);
  assert.match(doc, /lease starts 1 March[\s\S]*kitchen takes six weeks/, 'both parts of the discussion, in order');
  assert.doesNotMatch(doc, /Open in March/);
  assert.match(doc, /- Open on April 12/);
  assert.doesNotMatch(doc, /due: Friday/);
  assert.match(doc, /Call the landlord \(Anna\) \(due: Monday\)/);
  assert.doesNotMatch(doc, /Who does the kitchen/);
  assert.equal(b.reply, 'Meeting notes updated: 1 decision(s), 2 action item(s), 0 open question(s) so far.');
  assert.ok(b.undo && b.undo[a.focusDocId], 'the continuation is undoable');
  assert.equal(b.meetingState, undefined, 'internal state is not sent to the client');
});

test('meeting: a section edited by hand in between is not overwritten (new section instead)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Café' });
  const agent = createAgent({ storage, llm: meetingLLM([R1, R2]), config });
  const a = await agent.handleMessage({ text: 'part one', sessionId: 's', projectId: p.id, mode: 'meeting' });
  const { content } = storage.getDoc(p.id, a.focusDocId);
  storage.saveDoc(p.id, a.focusDocId, content.replace('rent 32,000 kronor.', 'rent 32,000 kronor. MY OWN NOTE'));
  await agent.handleMessage({ text: 'part two', sessionId: 's', projectId: p.id, mode: 'meeting' });
  const doc = storage.getDoc(p.id, a.focusDocId).content;
  assert.match(doc, /MY OWN NOTE/);
  assert.equal((doc.match(/^## /gm) || []).length, 2, doc);
});

test('meeting: other sessions, other projects, a normal message in between, or too much time start a new meeting', async () => {
  const variants = [
    async (agent, p) => { await agent.handleMessage({ text: 'b', sessionId: 'other-phone', projectId: p.id, mode: 'meeting' }); },
    async (agent, p, storage) => { const q = storage.createProject({ name: 'Other' }); await agent.handleMessage({ text: 'b', sessionId: 's', projectId: q.id, mode: 'meeting' }); },
    async (agent, p) => { await agent.handleMessage({ text: 'hello', sessionId: 's', projectId: p.id }); await agent.handleMessage({ text: 'b', sessionId: 's', projectId: p.id, mode: 'meeting' }); },
  ];
  for (const v of variants) {
    const storage = tmpStorage();
    const p = storage.createProject({ name: 'Café' });
    const llm = meetingLLM([R1, R1]);
    const agent = createAgent({ storage, llm, config });
    await agent.handleMessage({ text: 'a', sessionId: 's', projectId: p.id, mode: 'meeting' });
    await v(agent, p, storage);
    assert.doesNotMatch(llm.calls[1], /MEETING IN PROGRESS/);
  }
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Café' });
  const llm = meetingLLM([R1, R1]);
  const agent = createAgent({ storage, llm, config: { ...config, meetingContinueMinutes: 0.0002 } }); // 12 ms
  await agent.handleMessage({ text: 'a', sessionId: 's', projectId: p.id, mode: 'meeting' });
  await new Promise((r) => setTimeout(r, 40));
  await agent.handleMessage({ text: 'b', sessionId: 's', projectId: p.id, mode: 'meeting' });
  assert.doesNotMatch(llm.calls[1], /MEETING IN PROGRESS/);
  const off = meetingLLM([R1, R1]);
  const agentOff = createAgent({ storage: tmpStorage(), llm: off, config: { ...config, meetingContinueMinutes: 0 } });
  await agentOff.handleMessage({ text: 'a', sessionId: 's', mode: 'meeting' });
  await agentOff.handleMessage({ text: 'b', sessionId: 's', mode: 'meeting' });
  assert.doesNotMatch(off.calls[1], /MEETING IN PROGRESS/);
});

test('meeting: bad indices from the model never drop items they do not name', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Café' });
  const R2bad = { ...R2, decisions: [], actionItems: [], replacesDecisions: ['x', 7, null], replacesActionItems: 'nope', resolvedQuestions: [0] };
  const agent = createAgent({ storage, llm: meetingLLM([R1, R2bad]), config });
  const a = await agent.handleMessage({ text: 'a', sessionId: 's', projectId: p.id, mode: 'meeting' });
  await agent.handleMessage({ text: 'b', sessionId: 's', projectId: p.id, mode: 'meeting' });
  const doc = storage.getDoc(p.id, a.focusDocId).content;
  assert.match(doc, /- Open in March/);
  assert.match(doc, /Call the landlord \(Anna\) \(due: Friday\)/);
  assert.match(doc, /Who does the kitchen\?/);
});
