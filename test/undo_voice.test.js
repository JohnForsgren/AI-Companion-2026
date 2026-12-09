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

// "Undo that" by voice (VISION §1: talking while cooking, no hands for the ↶ button).
const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-undo-')));
const config = { maxDocCharsInContext: 40000, openai: {} };

function llmFor(pid, docId, { routerUndo } = {}) {
  const calls = [];
  let n = 0;
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      calls.push(system === prompts.ROUTER ? 'router' : system === prompts.COMPILE ? 'compile' : 'other');
      if (system === prompts.ROUTER) {
        if (routerUndo && routerUndo.test(user.split('NEW MESSAGE:')[1] || '')) return { project: { action: 'use', id: pid }, intent: 'undo', targets: [] };
        return { project: { action: 'use', id: pid }, intent: 'capture', targets: [{ docId }] };
      }
      if (system === prompts.COMPILE) { n++; return { edits: [{ op: 'append', heading: 'Ideas', content: `- idea ${n}` }], docSummary: 'Ideas', notes: '' }; }
      if (system === prompts.REPAIR) return { edits: [], leftOut: [] };
      return { reply: 'Added.', addedTo: 'Added to', remark: '' };
    },
  };
}

async function setup(opts) {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n\n## Ideas\n\n- idea 0\n' });
  const llm = llmFor(p.id, d.id, opts);
  return { storage, p, d, llm, agent: createAgent({ storage, llm, config }) };
}

test('"undo that" takes back the last message (no router call for a bare undo); a second undo takes back the one before', async () => {
  const { storage, p, d, llm, agent } = await setup();
  await agent.handleMessage({ text: 'first idea', sessionId: 's1', projectId: p.id });
  await agent.handleMessage({ text: 'second idea', sessionId: 's1', projectId: p.id });
  assert.match(storage.getDoc(p.id, d.id).content, /idea 1[\s\S]*idea 2/);
  const routerCalls = llm.calls.filter((c) => c === 'router').length;
  const r = await agent.handleMessage({ text: 'Undo that.', sessionId: 's1', projectId: p.id });
  assert.equal(r.intent, 'undo');
  assert.equal(llm.calls.filter((c) => c === 'router').length, routerCalls, 'bare undo skips the router');
  assert.match(r.reply, /^Undone: Notes is back/);
  assert.deepEqual(r.undone.map((x) => x.docId), [d.id]);
  assert.equal(r.focusDocId, d.id);
  assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /idea 2/);
  assert.match(storage.getDoc(p.id, d.id).content, /idea 1/);
  const r2 = await agent.handleMessage({ text: 'ångra det', sessionId: 's1', projectId: p.id });
  assert.match(r2.reply, /^Ångrat: Notes/);
  assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /idea 1/);
  assert.match(storage.getDoc(p.id, d.id).content, /idea 0/);
  const r3 = await agent.handleMessage({ text: 'Hmm, no, undo that.', sessionId: 's1', projectId: p.id });
  assert.equal(llm.calls.filter((c) => c === 'router').length, routerCalls, 'filler before a bare undo still skips the router');
  assert.match(r3.reply, /nothing to undo/);
  assert.match(storage.getDoc(p.id, d.id).content, /idea 0/, 'never goes back past the conversation');
});

test('undo refuses (restores nothing) when the document changed since, e.g. a manual edit', async () => {
  const { storage, p, d, agent } = await setup();
  await agent.handleMessage({ text: 'first idea', sessionId: 's2', projectId: p.id });
  const edited = `${storage.getDoc(p.id, d.id).content}\n- typed by hand\n`;
  storage.saveDoc(p.id, d.id, edited);
  const r = await agent.handleMessage({ text: 'undo that', sessionId: 's2', projectId: p.id });
  assert.match(r.reply, /didn't undo anything: Notes has changed/);
  assert.equal(storage.getDoc(p.id, d.id).content, edited);
  assert.equal(r.undone, undefined);
});

test('undo phrased in a sentence goes through the router; undo history is per conversation', async () => {
  const { storage, p, d, agent } = await setup({ routerUndo: /take that back/ });
  await agent.handleMessage({ text: 'first idea', sessionId: 'phone', projectId: p.id });
  const other = await agent.handleMessage({ text: 'undo that', sessionId: 'laptop', projectId: p.id });
  assert.match(other.reply, /nothing to undo/);
  assert.match(storage.getDoc(p.id, d.id).content, /idea 1/);
  const r = await agent.handleMessage({ text: 'No, that went in wrong, take that back please', sessionId: 'phone', projectId: p.id });
  assert.equal(r.intent, 'undo');
  assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /idea 1/);
  // The restore is itself a version: History still has the undone text.
  const hist = storage.listHistory(p.id, d.id);
  assert.ok(hist.length >= 2);
});

test('BARE_UNDO only matches a bare undo (content that mentions undo is routed normally)', async () => {
  const { p, llm, agent } = await setup();
  await agent.handleMessage({ text: 'The app needs an undo button for every edit.', sessionId: 's4', projectId: p.id });
  assert.ok(llm.calls.includes('compile'), 'a feature idea about undo is captured');
});

test('the undo result names the client message it took back (its Undo button shows "Undone")', async () => {
  const { p, agent } = await setup();
  await agent.handleMessage({ text: 'first idea', sessionId: 's9', projectId: p.id, clientMsgId: 'm-111111' });
  const r = await agent.handleMessage({ text: 'undo that', sessionId: 's9', projectId: p.id, clientMsgId: 'm-222222' });
  assert.equal(r.undidMsgId, 'm-111111');
});

test('a message already undone with its button is skipped: "undo that" takes back the one before', async () => {
  const { storage, p, d, agent } = await setup();
  await agent.handleMessage({ text: 'first idea', sessionId: 's10', projectId: p.id });
  const second = await agent.handleMessage({ text: 'second idea', sessionId: 's10', projectId: p.id });
  storage.restoreVersion(p.id, d.id, second.undo[d.id]); // the ↶ Undo button
  assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /idea 2/);
  const r = await agent.handleMessage({ text: 'undo that', sessionId: 's10', projectId: p.id });
  assert.match(r.reply, /^Undone/);
  assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /idea 1/);
  assert.match(storage.getDoc(p.id, d.id).content, /idea 0/);
});
