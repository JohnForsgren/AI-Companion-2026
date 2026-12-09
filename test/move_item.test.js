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

// "Move the loyalty card idea to the café plan" must move that idea, not its whole section (found live
// 2026-12-09: the tea-corner idea in the same section moved too). The model only picks line numbers;
// code moves those lines verbatim.

const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mv-')));
const config = { maxDocCharsInContext: 40000, openai: {} };

function setup() {
  const storage = tmpStorage();
  const inbox = storage.createProject({ name: 'Inbox' });
  const src = storage.createDoc(inbox.id, { title: 'Ideas', content: '# Ideas\n\n## Café\n\n- A loyalty card: the tenth coffee is free. [tentative] [prio: high]\n  - Stamps on the phone, not paper.\n- A small tea corner with Japanese teas.\n\n## Other\n\n- Learn Rust\n' });
  const cafe = storage.createProject({ name: 'Café Project' });
  const plan = storage.createDoc(cafe.id, { title: 'Plan', content: '# Plan\n\n## Location\n\n- Götgatan\n' });
  return { storage, inbox, src, cafe, plan };
}

function llmFor(router, pick) {
  const calls = [];
  return {
    calls,
    configured: () => true,
    async chatJSON({ system, user }) {
      calls.push({ system, user });
      if (system === prompts.ROUTER) return router;
      if (system === prompts.MOVE_PICK) return typeof pick === 'function' ? pick(user) : pick;
      return { reply: 'ok' };
    },
  };
}

test('move part of a section: only the picked lines move (verbatim, with sub-items), the rest stays', async () => {
  const { storage, inbox, src, cafe, plan } = setup();
  const llm = llmFor({ project: { action: 'use', id: inbox.id }, intent: 'move', targets: [{ docId: src.id }], sectionHints: ['Café'], moveTo: { projectId: cafe.id, docTitle: 'Plan' }, moveOnly: 'the loyalty card idea' },
    (user) => { assert.match(user, /1: - A loyalty card: the tenth coffee is free\. \[tentative\] \[prio: high\]\n2:   - Stamps on the phone, not paper\.\n3: - A small tea corner/); assert.match(user, /MOVE ONLY: the loyalty card idea/); return { lines: [1, 2] }; });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move the loyalty card idea to the café plan', sessionId: 's' });
  const from = storage.getDoc(inbox.id, src.id).content;
  const to = storage.getDoc(cafe.id, plan.id).content;
  assert.match(from, /## Café\n\n- A small tea corner with Japanese teas\.\n\n## Other/);
  assert.doesNotMatch(from, /loyalty|Stamps/);
  assert.match(to, /## Café\n\n- A loyalty card: the tenth coffee is free\. \[tentative\] \[prio: high\]\n {2}- Stamps on the phone, not paper\.\n?$/);
  assert.equal(r.reply, 'Moved "A loyalty card: the tenth coffee is free." from Ideas › Café to Café Project › Plan.');
  assert.ok(r.undo[src.id] && r.undoOther[0].version, 'undo covers both documents');
});

test('move part: item not found (or the pick call fails, or bad numbers) moves nothing', async () => {
  for (const pick of [{ lines: [] }, new Error('down'), { lines: [99, 'x', 0] }, { lines: [4] /* blank line */ }]) {
    const { storage, inbox, src, cafe, plan } = setup();
    const before = [storage.getDoc(inbox.id, src.id).content, storage.getDoc(cafe.id, plan.id).content];
    const llm = llmFor({ project: { action: 'use', id: inbox.id }, intent: 'move', targets: [{ docId: src.id }], sectionHints: ['Café'], moveTo: { projectId: cafe.id, docTitle: 'Plan' }, moveOnly: 'the bakery idea' },
      () => { if (pick instanceof Error) throw pick; return pick; });
    const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move the bakery idea to the café plan', sessionId: 's' });
    assert.equal(r.reply, 'I didn\'t find "the bakery idea" in Ideas, so nothing was moved.');
    assert.deepEqual([storage.getDoc(inbox.id, src.id).content, storage.getDoc(cafe.id, plan.id).content], before);
  }
});

test('move part: picking every line of the section is an ordinary section move; no moveOnly = no pick call', async () => {
  const { storage, inbox, src, cafe, plan } = setup();
  const llm = llmFor({ project: { action: 'use', id: inbox.id }, intent: 'move', targets: [{ docId: src.id }], sectionHints: ['Café'], moveTo: { projectId: cafe.id, docTitle: 'Plan' }, moveOnly: 'all café ideas' }, { lines: [1, 2, 3] });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move the café ideas', sessionId: 's' });
  assert.equal(r.reply, 'Moved "Café" from Ideas to Café Project › Plan.');
  assert.doesNotMatch(storage.getDoc(inbox.id, src.id).content, /## Café/);
  const s2 = setup();
  const llm2 = llmFor({ project: { action: 'use', id: s2.inbox.id }, intent: 'move', targets: [{ docId: s2.src.id }], sectionHints: ['Café'], moveTo: { projectId: s2.cafe.id, docTitle: 'Plan' }, moveOnly: '' }, { lines: [1] });
  await createAgent({ storage: s2.storage, llm: llm2, config }).handleMessage({ text: 'move the café section', sessionId: 's' });
  assert.ok(!llm2.calls.some((c) => c.system === prompts.MOVE_PICK));
  assert.match(s2.storage.getDoc(s2.cafe.id, s2.plan.id).content, /tea corner/);
});

test('move part: no section named → the item is looked for in every section of the source document', async () => {
  const { storage, inbox, src, cafe, plan } = setup();
  const seen = [];
  const llm = llmFor({ project: { action: 'use', id: inbox.id }, intent: 'move', targets: [{ docId: src.id }], sectionHints: [], moveTo: { projectId: cafe.id, docTitle: 'Plan' }, moveOnly: 'learn Rust' },
    (user) => { seen.push(user.split('\n')[0]); return /Learn Rust/.test(user) ? { lines: [1] } : { lines: [] }; });
  const r = await createAgent({ storage, llm, config }).handleMessage({ text: 'move learn rust to the café plan', sessionId: 's' });
  assert.deepEqual(seen, ['SECTION "Café":', 'SECTION "Other":']);
  assert.match(storage.getDoc(cafe.id, plan.id).content, /## Other\n\n- Learn Rust/);
  assert.match(r.reply, /^Moved "Other"|^Moved "Learn Rust"/);
});

test('undo by voice after a partial move into another project restores BOTH documents', async () => {
  const { storage, inbox, src, cafe, plan } = setup();
  const before = [storage.getDoc(inbox.id, src.id).content, storage.getDoc(cafe.id, plan.id).content];
  const llm = llmFor({ project: { action: 'use', id: inbox.id }, intent: 'move', targets: [{ docId: src.id }], sectionHints: ['Café'], moveTo: { projectId: cafe.id, docTitle: 'Plan' }, moveOnly: 'the loyalty card idea' }, { lines: [1, 2] });
  const agent = createAgent({ storage, llm, config });
  const r1 = await agent.handleMessage({ text: 'move the loyalty card idea to the café plan', sessionId: 'su' });
  assert.match(r1.reply, /^Moved "A loyalty card/);
  const r2 = await agent.handleMessage({ text: 'undo that', sessionId: 'su', projectId: r1.projectId });
  assert.match(r2.reply, /^Undone: /);
  assert.deepEqual([storage.getDoc(inbox.id, src.id).content, storage.getDoc(cafe.id, plan.id).content], before);
});
