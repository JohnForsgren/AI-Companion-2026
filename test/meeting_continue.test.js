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

// Found by the session eval (2026-12-09): a café meeting recorded while the birthday-present list was the
// open project landed in that list. Meetings are routed now; only a continuation skips the router.
function routedMeetingLLM(routerReply, meetingReplies) {
  const calls = { router: [], meeting: [] };
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.ROUTER) {
        calls.router.push(user);
        if (routerReply instanceof Error) throw routerReply;
        return typeof routerReply === 'function' ? routerReply(user) : routerReply;
      }
      if (system === prompts.MEETING) { calls.meeting.push(user); return meetingReplies[calls.meeting.length - 1]; }
      if (system === prompts.REPAIR) return { edits: [], leftOut: [] };
      return { reply: 'ok' };
    },
  };
}

test('meeting: a meeting about another project than the open one goes where the router puts it; the router is told it is a meeting', async () => {
  const storage = tmpStorage();
  const gift = storage.createProject({ name: 'Present till mamma' });
  const cafe = storage.createProject({ name: 'Kaféet i Uppsala' });
  const llm = routedMeetingLLM((user) => {
    assert.match(user, /NEW MESSAGE \(a recorded MEETING/);
    return { project: { action: 'use', id: cafe.id }, intent: 'question', targets: [] };
  }, [R1, R2]);
  const agent = createAgent({ storage, llm, config });
  const r1 = await agent.handleMessage({ text: 'möte om kaféet ...', sessionId: 's-route', projectId: gift.id, mode: 'meeting' });
  assert.equal(r1.projectId, cafe.id);
  assert.equal(r1.intent, 'meeting');
  assert.equal(storage.getProject(gift.id).docs.length, 0, 'nothing written into the open, unrelated project');
  // The next recording continues that meeting (the client now has the café open): no routing call.
  const r2 = await agent.handleMessage({ text: 'fortsättning ...', sessionId: 's-route', projectId: cafe.id, mode: 'meeting' });
  assert.equal(r2.projectId, cafe.id);
  assert.equal(llm.calls.router.length, 1, 'a continuation is not routed again');
  const doc = storage.getDoc(cafe.id, r2.focusDocId);
  assert.equal((doc.content.match(/^## /gm) || []).length, 1, 'still one meeting section');
});

test('meeting: router says none or fails → the open project (or Meetings when none is open); nothing is lost', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Atlas' });
  const none = createAgent({ storage, llm: routedMeetingLLM({ project: { action: 'none' }, intent: 'chat' }, [R1]), config });
  assert.equal((await none.handleMessage({ text: 'a', sessionId: 's-n', projectId: p.id, mode: 'meeting' })).projectId, p.id);
  const fail = createAgent({ storage, llm: routedMeetingLLM(new Error('OpenAI is down'), [R1, R1]), config });
  assert.equal((await fail.handleMessage({ text: 'b', sessionId: 's-f', projectId: p.id, mode: 'meeting' })).projectId, p.id);
  const noProject = await fail.handleMessage({ text: 'c', sessionId: 's-g', mode: 'meeting' });
  assert.equal(noProject.projectName, 'Meetings');
  const garbage = createAgent({ storage, llm: routedMeetingLLM('not an object', [R1]), config });
  assert.equal((await garbage.handleMessage({ text: 'd', sessionId: 's-h', projectId: p.id, mode: 'meeting' })).projectId, p.id);
});

test('meeting: a detail the check added to the section survives, and the next recording still continues the meeting', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Café' });
  const calls = [];
  const replies = [
    { title: 'Café opening', discussion: 'The lease starts 1 March.', decisions: [], actionItems: [], openQuestions: [] },
    { title: 'Café opening', discussion: 'Kitchen takes six weeks.', decisions: ['Open on April 12'], actionItems: [], openQuestions: [] },
  ];
  let repairs = 0;
  const llm = {
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.MEETING) { calls.push(user); return replies[calls.length - 1]; }
      if (system === prompts.REPAIR) { repairs += 1; return repairs === 1 ? { edits: [{ op: 'append', heading: 'x', content: 'Karin negotiated the lease.' }], leftOut: [] } : { edits: [], leftOut: [] }; }
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [] };
      return { reply: 'ok' };
    },
  };
  const agent = createAgent({ storage, llm, config });
  const a = await agent.handleMessage({ text: 'So then Karin says the lease starts 1 March.', sessionId: 's', projectId: p.id, mode: 'meeting' });
  assert.match(storage.getDoc(p.id, a.focusDocId).content, /Karin negotiated the lease\./);
  await agent.handleMessage({ text: 'Kitchen takes six weeks, we open April 12.', sessionId: 's', projectId: p.id, mode: 'meeting' });
  assert.match(calls[1], /MEETING IN PROGRESS/, 'still the same meeting');
  const doc = storage.getDoc(p.id, a.focusDocId).content;
  assert.equal((doc.match(/^## /gm) || []).length, 1, doc);
  assert.match(doc, /Karin negotiated the lease\./, 'the repaired detail is kept');
  assert.match(doc, /Open on April 12/);
});

test('undo by voice after a continued meeting brings the section back to the first recording; the next recording starts fresh', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'Café' });
  const llm = meetingLLM([R1, R2, R1]);
  const agent = createAgent({ storage, llm, config });
  const a = await agent.handleMessage({ text: 'part one', sessionId: 's', projectId: p.id, mode: 'meeting' });
  const afterFirst = storage.getDoc(p.id, a.focusDocId).content;
  await agent.handleMessage({ text: 'part two', sessionId: 's', projectId: p.id, mode: 'meeting' });
  const u = await agent.handleMessage({ text: 'undo that', sessionId: 's', projectId: p.id });
  assert.match(u.reply, /^Undone: /);
  assert.equal(storage.getDoc(p.id, a.focusDocId).content, afterFirst);
  await agent.handleMessage({ text: 'part three', sessionId: 's', projectId: p.id, mode: 'meeting' });
  assert.doesNotMatch(llm.calls[2], /MEETING IN PROGRESS/, 'after an undo the meeting is not silently continued');
  assert.match(storage.getDoc(p.id, a.focusDocId).content, /lease starts 1 March/);
});
