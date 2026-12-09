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

// Review run 3: bugs found in the recently added agent features, each proven by a test first.
const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-rev3-')));
const config = { maxDocCharsInContext: 40000, openai: {} };
const until = async (cond) => { for (let i = 0; i < 2000 && !cond(); i++) await new Promise((r) => setImmediate(r)); };

test('voice undo never takes back a change made by someone else between this message\'s save and its reply', async () => {
  // Message A saves, then (while A's reply is still being written) another device adds to the same
  // document. "Undo that" for A must not restore the pre-A version: that would delete the other change.
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n\n## Ideas\n\n- idea 0\n' });
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Ideas', content: '- idea from A' }], docSummary: 'Ideas', notes: '' };
      if (system === prompts.ACK_EARLY) {
        await until(() => /idea from A/.test(storage.getDoc(p.id, d.id).content));
        storage.saveDoc(p.id, d.id, `${storage.getDoc(p.id, d.id).content}\n- typed on the laptop meanwhile\n`);
        return { addedTo: 'Added to', remark: '' };
      }
      return { edits: [], leftOut: [], reply: 'ok' };
    },
  };
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'idea from A', sessionId: 'phone', projectId: p.id });
  assert.match(storage.getDoc(p.id, d.id).content, /typed on the laptop meanwhile/);
  const r = await agent.handleMessage({ text: 'undo that', sessionId: 'phone', projectId: p.id });
  assert.match(storage.getDoc(p.id, d.id).content, /typed on the laptop meanwhile/, 'the other change survives');
  assert.match(r.reply, /didn't undo anything/);
});

test('voice undo refuses when another change landed between two saves of the same message (compile, then detail repair)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n\n## Ideas\n\n- idea 0\n' });
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      // The compile drops the price, so the detail guard runs a repair (a second save of the same message).
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Ideas', content: '- a loyalty card' }], docSummary: 'Ideas', notes: '' };
      if (system === prompts.REPAIR) {
        storage.saveDoc(p.id, d.id, `${storage.getDoc(p.id, d.id).content}\n- typed on the laptop meanwhile\n`);
        return { edits: [{ op: 'append', heading: 'Ideas', content: '- the card costs 450 kronor' }], leftOut: [] };
      }
      return { addedTo: 'Added to', remark: '', reply: 'ok' };
    },
  };
  const agent = createAgent({ storage, llm, config });
  await agent.handleMessage({ text: 'A loyalty card that costs 450 kronor.', sessionId: 'phone', projectId: p.id });
  assert.match(storage.getDoc(p.id, d.id).content, /typed on the laptop meanwhile[\s\S]*450 kronor/);
  await agent.handleMessage({ text: 'undo that', sessionId: 'phone', projectId: p.id });
  assert.match(storage.getDoc(p.id, d.id).content, /typed on the laptop meanwhile/, 'the other change survives');
});

test('a bare voice "undo that" starts no speculative compile (it never compiles, so the call was paid for nothing)', async () => {
  const storage = tmpStorage();
  const p = storage.createProject({ name: 'DesignJoy' });
  const d = storage.createDoc(p.id, { title: 'Notes', content: '# Notes\n\n## Ideas\n\n- idea 0\n' });
  const calls = [];
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      calls.push(system === prompts.COMPILE ? 'compile' : system === prompts.ACK_EARLY ? 'ackEarly' : system === prompts.ROUTER ? 'router' : 'other');
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Ideas', content: '- idea 1' }], docSummary: 'Ideas', notes: '' };
      return { addedTo: 'Added to', remark: '', reply: 'ok', edits: [], leftOut: [] };
    },
  };
  const agent = createAgent({ storage, llm, config: { ...config, speculativeCompile: true } });
  await agent.handleMessage({ text: 'idea 1', sessionId: 's', projectId: p.id, docId: d.id });
  calls.length = 0;
  const r = await agent.handleMessage({ text: 'Undo that.', sessionId: 's', projectId: p.id, docId: d.id });
  assert.equal(r.intent, 'undo');
  assert.deepEqual(calls, [], 'a bare undo needs no model call at all');
});
