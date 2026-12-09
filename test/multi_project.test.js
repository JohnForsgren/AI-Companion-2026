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

// Found by the session eval (2026-12-09): "For DesignJoy, exports in 1080 by 1920. And for the novel, Tom
// is nineteen" went into the novel only; the DesignJoy half was written nowhere.
const tmpStorage = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-multi-')));
const config = { maxDocCharsInContext: 40000, openai: {} };
const MSG = 'Two quick things. For DesignJoy, exports should support 1080 by 1920. And for the novel, Tom is 19.';

function setup(routerExtra, { failFor } = {}) {
  const storage = tmpStorage();
  const dj = storage.createProject({ name: 'DesignJoy' });
  const djDoc = storage.createDoc(dj.id, { title: 'Overview', content: '# Overview\n\n## Features\n\n- Brand kits\n' });
  const nov = storage.createProject({ name: 'Nattskiftet' });
  const novDoc = storage.createDoc(nov.id, { title: 'Översikt', content: '# Översikt\n\n## Personer\n\n- Jessica\n' });
  const seen = { compile: [], repair: 0 };
  const llm = {
    configured: () => true,
    async chatJSON({ system, user }) {
      if (system === prompts.ROUTER) return { project: { action: 'use', id: nov.id }, intent: 'capture', targets: [{ docId: novDoc.id }], ...routerExtra(dj, djDoc) };
      if (system === prompts.COMPILE) {
        seen.compile.push(user);
        if (/PROJECT: DesignJoy/.test(user)) {
          if (failFor === 'DesignJoy') throw new Error('model down');
          return { edits: [{ op: 'append', heading: 'Features', content: '- Exports in Instagram story size, 1080 by 1920' }], docSummary: 'DesignJoy', notes: '' };
        }
        return { edits: [{ op: 'append', heading: 'Personer', content: '- Tom, Jessicas bror, 19' }], docSummary: 'Romanen', notes: '' };
      }
      if (system === prompts.REPAIR) { seen.repair++; return { edits: [], leftOut: [] }; }
      if (system === prompts.ACK_EARLY) return { addedTo: 'Added to', remark: '' };
      return { reply: 'ok' };
    },
  };
  return { storage, dj, djDoc, nov, novDoc, seen, agent: createAgent({ storage, llm, config }) };
}

test('a message for two projects is written into both; each compile knows the other project gets its part; one undo covers both', async () => {
  const { storage, dj, djDoc, nov, novDoc, seen, agent } = setup((d, dd) => ({ alsoProjects: [{ project: { action: 'use', id: d.id }, targets: [{ docId: dd.id }] }] }));
  const r = await agent.handleMessage({ text: MSG, sessionId: 's', projectId: nov.id });
  assert.match(storage.getDoc(dj.id, djDoc.id).content, /1080 by 1920/);
  assert.match(storage.getDoc(nov.id, novDoc.id).content, /Tom, Jessicas bror, 19/);
  assert.equal(seen.compile.length, 2);
  assert.ok(seen.compile.some((u) => /PROJECT: Nattskiftet[\s\S]*also being compiled into: Overview \(in the separate project "DesignJoy"\)/.test(u)));
  assert.ok(seen.compile.some((u) => /PROJECT: DesignJoy[\s\S]*also being compiled into: Översikt \(in the separate project "Nattskiftet"\)/.test(u)));
  assert.equal(seen.repair, 0, 'details that landed in the other project are not "missing"');
  assert.equal(r.projectId, nov.id);
  const djEdit = r.edits.find((e) => e.projectId === dj.id);
  assert.ok(djEdit && djEdit.projectName === 'DesignJoy');
  assert.match(r.reply, /DesignJoy › Overview › Features/);
  assert.deepEqual(r.alsoProjects, [{ projectId: dj.id, projectName: 'DesignJoy' }]);
  assert.ok((r.undoOther || []).some((u) => u.projectId === dj.id && u.docId === djDoc.id));
  const u = await agent.handleMessage({ text: 'undo that', sessionId: 's', projectId: nov.id });
  assert.equal(u.undone.length, 2);
  assert.doesNotMatch(storage.getDoc(dj.id, djDoc.id).content, /1080/);
  assert.doesNotMatch(storage.getDoc(nov.id, novDoc.id).content, /Tom/);
});

test('alsoProjects: the main project again, unknown ids, junk and a failing compile in the other project never break the main capture', async () => {
  const { storage, nov, novDoc, agent } = setup((d) => ({ alsoProjects: [null, 'x', { project: { action: 'use', id: 'nope' } }, { project: { action: 'none' } }] }));
  const r = await agent.handleMessage({ text: MSG, sessionId: 's2', projectId: nov.id });
  assert.match(storage.getDoc(nov.id, novDoc.id).content, /Tom/);
  assert.equal(r.alsoProjects, undefined);
  const f = setup((d, dd) => ({ alsoProjects: [{ project: { action: 'use', id: d.id }, targets: [{ docId: dd.id }] }] }), { failFor: 'DesignJoy' });
  const r2 = await f.agent.handleMessage({ text: MSG, sessionId: 's3', projectId: f.nov.id });
  assert.match(f.storage.getDoc(f.nov.id, f.novDoc.id).content, /Tom/);
  assert.ok(r2.errors.some((e) => /model down/.test(e)), 'the failure is shown, not hidden');
});

test('alsoProjects can create a new project (by name) for the other half', async () => {
  const { storage, nov, agent } = setup(() => ({ alsoProjects: [{ project: { action: 'create', name: 'Podcast' }, targets: [{ newDocTitle: 'Episodes' }] }] }));
  const r = await agent.handleMessage({ text: MSG, sessionId: 's4', projectId: nov.id });
  const pod = storage.listProjects().find((p) => p.name === 'Podcast');
  assert.ok(pod, 'created');
  assert.equal(storage.getProject(pod.id).docs[0].title, 'Episodes');
  assert.deepEqual(r.alsoProjects.map((x) => x.projectName), ['Podcast']);
});

test('a detail missing from every project after a two-project message is shown, never repaired into the main project', async () => {
  const { storage, nov, novDoc, seen, agent } = setup((d, dd) => ({ alsoProjects: [{ project: { action: 'use', id: d.id }, targets: [{ docId: dd.id }] }] }));
  const r = await agent.handleMessage({ text: `${MSG} The launch is on 14 March.`, sessionId: 's5', projectId: nov.id });
  assert.ok((r.possiblyMissing || []).some((m) => /14/.test(m.detail)), 'shown under the reply');
  assert.doesNotMatch(storage.getDoc(nov.id, novDoc.id).content, /14 March/);
  assert.equal(seen.repair, 0, 'no repair call');
});

test('voice undo is all-or-nothing even when an edit lands between its check and its restore', async () => {
  const { storage, dj, djDoc, nov, novDoc, agent } = setup((d, dd) => ({ alsoProjects: [{ project: { action: 'use', id: d.id }, targets: [{ docId: dd.id }] }] }));
  await agent.handleMessage({ text: MSG, sessionId: 'race', projectId: nov.id });
  const novAfter = storage.getDoc(nov.id, novDoc.id).content;
  const realGet = storage.getDoc.bind(storage);
  let djReads = 0;
  storage.getDoc = (pid, id) => {
    if (id === djDoc.id && ++djReads === 2) storage.saveDoc(dj.id, djDoc.id, `${realGet(pid, id).content}\n- typed on the laptop\n`); // after the first check
    return realGet(pid, id);
  };
  const r = await agent.handleMessage({ text: 'undo that', sessionId: 'race', projectId: nov.id });
  storage.getDoc = realGet;
  assert.match(r.reply, /didn't undo anything/);
  assert.equal(storage.getDoc(nov.id, novDoc.id).content, novAfter, 'the other document was not restored either');
  assert.match(storage.getDoc(dj.id, djDoc.id).content, /typed on the laptop/);
});
