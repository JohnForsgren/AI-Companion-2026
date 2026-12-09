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

// "Split the overview into separate documents" (VISION §2.4): sections move verbatim; the model only plans.
const config = { maxDocCharsInContext: 40000, openai: {}, speculativeCompile: false };
const DOC = '# Overview\n\nA fantasy novel.\n\n## Premise\n\nMira carries salt to Karth.\n\n## Mira\n\nSeventeen, left-handed.\n\n## Tamsin\n\nA disgraced monk, forty.\n\n## The world\n\nSalt is magic. The Hollow speak in questions.\n\n## Chapter one\n\nMira leaves Vell with ten sacks.\n\n## Chapter two\n\nThe Grey Marsh.\n';

function setup(plan, { extraDoc } = {}) {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-split-')));
  const p = storage.createProject({ name: 'The Salt Road' });
  const d = storage.createDoc(p.id, { title: 'Overview', content: DOC });
  const other = extraDoc ? storage.createDoc(p.id, { title: extraDoc, content: `# ${extraDoc}\n\n## Old notes\n\nKeep me.\n` }) : null;
  const seen = [];
  const llm = {
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'split', targets: [{ docId: d.id }] };
      if (system === prompts.SPLIT_PLAN) { seen.push(user); if (plan instanceof Error) throw plan; return typeof plan === 'function' ? plan(user) : plan; }
      return { reply: 'ok' };
    },
  };
  return { storage, p, d, other, seen, agent: createAgent({ storage, llm, config }) };
}

const words = (s) => s.replace(/^#.*$/gm, '').split(/\s+/).filter(Boolean).sort().join(' ');

test('split: sections move verbatim into new documents; unplanned ones stay; nothing lost; one undo restores all', async () => {
  const { storage, p, d, seen, agent } = setup({ documents: [{ title: 'Characters', sections: [2, 3] }, { title: 'World', sections: [4] }, { title: 'Chapters', sections: [5, 6] }] });
  const r = await agent.handleMessage({ text: 'Split the overview into separate documents', sessionId: 's', projectId: p.id });
  assert.equal(r.intent, 'split');
  assert.match(seen[0], /1\. Premise \(\d+ chars\): Mira carries salt/);
  const docs = storage.getProject(p.id).docs;
  const text = (title) => storage.getDoc(p.id, docs.find((x) => x.title === title).id).content;
  assert.match(text('Characters'), /## Mira\n\nSeventeen, left-handed\.\n\n## Tamsin\n\nA disgraced monk, forty\./);
  assert.match(text('World'), /Salt is magic\. The Hollow speak in questions\./);
  assert.match(text('Chapters'), /## Chapter one[\s\S]*## Chapter two/);
  assert.match(text('Overview'), /A fantasy novel\.\n\n## Premise\n\nMira carries salt to Karth\.\n?$/);
  const all = ['Overview', 'Characters', 'World', 'Chapters'].map(text).join('\n');
  for (const w of words(DOC).split(' ')) assert.ok(all.includes(w), `kept: ${w}`);
  assert.match(r.reply, /^Split Overview: Characters \(2 sections\), World \(1 section\), Chapters \(2 sections\); 1 section stayed in Overview\./);
  const u = await agent.handleMessage({ text: 'undo that', sessionId: 's', projectId: p.id });
  assert.equal(u.undone.length, 4);
  assert.equal(storage.getDoc(p.id, d.id).content, DOC);
});

test('split: a bad plan (out of range, duplicates, junk, the doc itself, no groups) never loses or duplicates anything', async () => {
  const { storage, p, d, agent } = setup({ documents: [{ title: 'Overview', sections: [2] }, { title: 'People', sections: [2, 2, 99, -1, 'x', 3.5] }, { title: 'People', sections: [3] }, null, { title: '', sections: [4] }, { title: 'Nope', sections: [] }] });
  const r = await agent.handleMessage({ text: 'split it', sessionId: 's2', projectId: p.id });
  const docs = storage.getProject(p.id).docs;
  assert.deepEqual(docs.map((x) => x.title).sort(), ['Overview', 'People']);
  const people = storage.getDoc(p.id, docs.find((x) => x.title === 'People').id).content;
  assert.equal((people.match(/## Mira/g) || []).length, 1);
  assert.match(people, /## Tamsin/);
  assert.doesNotMatch(storage.getDoc(p.id, d.id).content, /## Mira|## Tamsin/);
  assert.match(r.reply, /People \(2 sections\)/);

  for (const bad of [{ documents: [] }, 'junk', { documents: [{ title: 'All', sections: [1, 2, 3, 4, 5, 6] }] }, new Error('model down')]) {
    const s = setup(bad);
    const rr = await s.agent.handleMessage({ text: 'split it', sessionId: 's3', projectId: s.p.id });
    assert.equal(s.storage.getDoc(s.p.id, s.d.id).content, DOC, 'unchanged');
    assert.equal(s.storage.getProject(s.p.id).docs.length, 1, 'no empty docs created');
    assert.match(rr.reply, /nothing was changed|stays as it is/);
  }
});

test('split: an existing document with the planned title receives its sections after its own content', async () => {
  const { storage, p, other, agent } = setup({ documents: [{ title: 'characters', sections: [2, 3] }] }, { extraDoc: 'Characters' });
  await agent.handleMessage({ text: 'give the characters their own doc', sessionId: 's4', projectId: p.id });
  assert.equal(storage.getProject(p.id).docs.length, 2);
  assert.match(storage.getDoc(p.id, other.id).content, /## Old notes\n\nKeep me\.\n\n## Mira[\s\S]*## Tamsin/);
});

test('a capture into a big document with many sections gets one split tip per conversation', async () => {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-tip-')));
  const p = storage.createProject({ name: 'Novel' });
  const big = `# Overview\n\n${Array.from({ length: 9 }, (_, i) => `## Part ${i + 1}\n\n${'Lorem ipsum dolor sit amet. '.repeat(55)}`).join('\n\n')}\n`;
  const d = storage.createDoc(p.id, { title: 'Overview', content: big });
  const llm = {
    configured: () => true,
    async chatJSON({ system }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: p.id }, intent: 'capture', targets: [{ docId: d.id }] };
      if (system === prompts.COMPILE) return { edits: [{ op: 'append', heading: 'Part 1', content: 'More.' }], docSummary: 'x', notes: '' };
      if (system === prompts.ACK_EARLY) return { addedTo: 'Added to', remark: '' };
      return { reply: 'ok', edits: [], leftOut: [] };
    },
  };
  const agent = createAgent({ storage, llm, config });
  const r1 = await agent.handleMessage({ text: 'more about part one', sessionId: 't', projectId: p.id });
  assert.match(r1.reply, /Overview is getting long\. Say "split Overview into separate documents"/);
  assert.equal(r1.splitTip, undefined, 'internal');
  const r2 = await agent.handleMessage({ text: 'and more', sessionId: 't', projectId: p.id });
  assert.doesNotMatch(r2.reply, /getting long/, 'only once per conversation');
  const small = setup({ documents: [] });
  const r3 = await small.agent.handleMessage({ text: 'x', sessionId: 'u', projectId: small.p.id });
  assert.doesNotMatch(String(r3.reply), /getting long/);
});
