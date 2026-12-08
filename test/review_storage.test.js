'use strict';
// Strict review (storage / MCP / markdown). Every test here FAILS on the current code and documents a bug.
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFakeGoogle } = require('./helpers/fake-google');
const { createGoogleAuth } = require('../server/google/auth');
const { DriveStorage } = require('../server/storage/drive');
const { LocalStorage } = require('../server/storage/local');
const { createMcpHandler } = require('../server/mcp');
const { parseDoc, applyEdit } = require('../server/markdown');

function setup(wrap = (f) => f) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-review-'));
  const g = createFakeGoogle();
  const tokenFile = path.join(dir, 'google-tokens.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: 'rt-1' }));
  const fetchImpl = wrap(g.fetchImpl);
  const auth = createGoogleAuth({ clientId: 'cid', clientSecret: 'secret', redirectUri: 'http://localhost:8787/auth/google/callback', tokenFile }, fetchImpl);
  const local = new LocalStorage(dir);
  const storage = new DriveStorage({ auth, local, fetchImpl });
  const another = (f = fetchImpl) => new DriveStorage({ auth, local, fetchImpl: f });
  return { g, auth, storage, local, another, fetchImpl };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('drive: a save racing a read of a deleted document is not lost (getDoc recreation is unlocked)', async () => {
  let delayNextUpload = false;
  const { storage, g } = setup((f) => async (url, init = {}) => {
    if (delayNextUpload && String(url).includes('uploadType=multipart')) { delayNextUpload = false; await sleep(50); }
    return f(url, init);
  });
  const p = await storage.createProject({ name: 'P' });
  const d = await storage.createDoc(p.id, { title: 'Doc', content: '# Doc\n\nold\n' });
  g.files.delete(d.fileId); // user deleted the .md in Drive
  delayNextUpload = true; // the reader's re-create upload is slow
  await Promise.all([
    storage.getDoc(p.id, d.id), // e.g. the phone opens the document
    storage.saveDoc(p.id, d.id, '# Doc\n\nold\n\nNEW WORDS\n'), // meanwhile a message is compiled into it
  ]);
  const { content } = await storage.getDoc(p.id, d.id);
  assert.match(content, /NEW WORDS/, 'the saved text must be what the document now shows');
});

test('drive: createDoc never reuses the id of an un-healed orphan document file (orphan would stay invisible forever)', async () => {
  const { storage, g, another } = setup();
  const p = await storage.createProject({ name: 'Story' });
  await storage.createDoc(p.id, { title: 'Ideas', content: '# Ideas\n\nThe salt-money idea.\n' });
  // Lost project.json update (crash between the two writes / another process writing project.json).
  const metaFile = [...g.files.values()].find((f) => f.name === 'project.json');
  const pj = JSON.parse(metaFile.content);
  pj.docs = [];
  metaFile.content = JSON.stringify(pj);
  // A fresh process (e.g. the MCP server: list_projects + write_to_document never call _healOnce) creates "Ideas".
  const mcpProcess = another();
  await mcpProcess.listProjects();
  await mcpProcess.createDoc(p.id, { title: 'Ideas', content: '# Ideas\n\nA new note.\n' });
  // Any process, any time later:
  const later = another();
  const docs = await later.listDocs(p.id);
  const texts = await Promise.all(docs.map(async (d) => (await later.getDoc(p.id, d.id)).content));
  assert.ok(texts.some((t) => /salt-money/.test(t)), `orphaned text must stay reachable; docs: ${JSON.stringify(docs.map((d) => d.id))}`);
});

test('drive: a project.json that fails to download must not let createProject reuse its id (the old project vanishes)', async () => {
  let failMeta = null;
  const { storage, another, fetchImpl } = setup();
  const p = await storage.createProject({ name: 'Story' });
  await storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\nBrave.\n' });
  failMeta = (await storage._entry(p.id)).metaFileId;
  const flaky = async (url, init = {}) => {
    if (failMeta && String(url).includes(`/files/${failMeta}?alt=media`)) return new Response('{"error":{"message":"backend"}}', { status: 500 });
    return fetchImpl(url, init);
  };
  // A fresh server process sees a Drive hiccup on that one download; the user says "new project Story".
  const s2 = another(flaky);
  // Either refused (503, retry later) or created under a different id; never a second "story".
  let created = true;
  await s2.createProject({ name: 'Story' }).catch((e) => { assert.equal(e.status, 503); created = false; });
  failMeta = null;
  const later = another();
  const projects = await later.listProjects();
  assert.equal(projects.length, created ? 2 : 1, `every project in Drive must be listed: ${JSON.stringify(projects.map((x) => x.id))}`);
  assert.ok(projects.some((x) => x.id === p.id && x.docs.length === 1), 'the original project is intact');
});

test('drive: concurrent first calls on an empty Drive create only one "AI Companion" root folder', async () => {
  const { storage, g } = setup();
  await Promise.all([storage.listProjects(), storage.listProjects()]);
  const roots = [...g.files.values()].filter((f) => f.appProperties && f.appProperties.aicRoot === '1');
  assert.equal(roots.length, 1);
});

test('markdown: a CRLF edit that opens a fence and never closes it cannot hide later sections', () => {
  const doc = '# T\n\n## A\n\nx\n\n## B\n\nimportant\n\n## C\n\n```\ny\n```\n';
  // e.g. a Windows MCP client / model output with CRLF line endings and a forgotten closing fence
  const md = applyEdit(doc, { op: 'append', heading: 'A', content: '```js\r\nconst a = 1;' }).markdown;
  assert.deepStrictEqual(parseDoc(md).sections.map((s) => s.heading), ['A', 'B', 'C'], md);
  // consequence: an explicit rewrite of A also wipes B and C
  const after = applyEdit(md, { op: 'replace', heading: 'A', content: 'rewritten', allowShrink: true }).markdown;
  assert.match(after, /important/);
});

test('markdown: a UTF-8 BOM (Windows editors) does not hide the title or the first section', () => {
  const md = '﻿## Ideas\n\n- one\n';
  assert.deepStrictEqual(parseDoc(md).sections.map((s) => s.heading), ['Ideas']);
  const out = applyEdit(md, { op: 'append', heading: 'Ideas', content: '- two' }).markdown;
  assert.equal((out.match(/## Ideas/g) || []).length, 1, out);
  assert.equal(parseDoc('﻿# Title\n\n## A\n').title, 'Title');
});

function mcpSetup() {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-review-mcp-')));
  const p = storage.createProject({ name: 'Fantasy Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Grew up in York\n- Left-handed\n' });
  const agent = { handleMessage: async () => ({}) };
  return { storage, p, d, handle: createMcpHandler({ storage, agent }) };
}
const call = (handle, name, args) => handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

test('mcp: write_to_document without the required "content" is rejected, not a silent section wipe', async () => {
  const { handle, storage, p, d } = mcpSetup();
  const r = await call(handle, 'write_to_document', { projectId: p.id, docId: d.id, op: 'replace', heading: 'Jessica' });
  assert.match(storage.getDoc(p.id, d.id).content, /Grew up in York/, 'the user\'s words must still be there');
  assert.ok(r.error || r.result.isError, JSON.stringify(r));
});

test('mcp: read_document finds a section with the same heading matching write_to_document uses', async () => {
  const { handle, p, d } = mcpSetup();
  // write_to_document matches " Jessica " / "jessica" (normalizeHeading); reading must find the same section
  const w = await call(handle, 'write_to_document', { projectId: p.id, docId: d.id, heading: ' Jessica ', content: '- Brave' });
  assert.equal(JSON.parse(w.result.content[0].text).applied.heading, 'Jessica');
  const r = await call(handle, 'read_document', { projectId: p.id, docId: d.id, section: ' Jessica ' });
  assert.match(r.result.content[0].text, /^## Jessica/, r.result.content[0].text);
});
