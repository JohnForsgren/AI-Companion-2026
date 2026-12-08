'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { LocalStorage } = require('../server/storage/local');
const { createMcpHandler } = require('../server/mcp');

function setup() {
  const storage = new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mcp-')));
  const p = storage.createProject({ name: 'Fantasy Story' });
  const d = storage.createDoc(p.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Grew up in York\n\n## Tom\n\n- Older brother\n' });
  storage.appendTranscript(p.id, { source: 'voice', text: 'uh so Jessica grew up in York, not Leeds' });
  const agent = { handleMessage: async (m) => ({ reply: `compiled: ${m.text}`, projectName: 'Fantasy Story', edits: [], display: null, errors: [] }) };
  return { storage, p, d, handle: createMcpHandler({ storage, agent }) };
}
const call = (handle, name, args) => handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const body = (r) => r.result.content[0].text;

test('initialize + tools/list', async () => {
  const { handle } = setup();
  const init = await handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.ok(init.result.capabilities.tools);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((t) => t.name), ['list_projects', 'read_document', 'search_documents', 'search_transcripts', 'list_open_todos', 'write_to_document', 'create_project', 'compile_speech']);
});

test('list, read (whole and one section), search docs and transcripts', async () => {
  const { handle, p, d } = setup();
  const projects = JSON.parse(body(await call(handle, 'list_projects', {})));
  assert.deepEqual(projects[0].documents[0].sections, ['Jessica', 'Tom']);
  assert.match(body(await call(handle, 'read_document', { projectId: p.id, docId: d.id })), /## Tom/);
  const sec = body(await call(handle, 'read_document', { projectId: p.id, docId: d.id, section: 'Jessica' }));
  assert.match(sec, /York/);
  assert.doesNotMatch(sec, /Older brother/);
  const hits = JSON.parse(body(await call(handle, 'search_documents', { query: 'york' })));
  assert.deepEqual([hits[0].document, hits[0].section], ['Characters', 'Jessica']);
  const tx = JSON.parse(body(await call(handle, 'search_transcripts', { query: 'leeds', projectId: p.id })));
  assert.match(tx[0].text, /not Leeds/);
});

test('write_to_document appends, creates docs, and refuses destructive replaces', async () => {
  const { handle, storage, p, d } = setup();
  await call(handle, 'write_to_document', { projectId: p.id, docId: d.id, heading: 'Jessica', content: '- Left-handed' });
  assert.match(storage.getDoc(p.id, d.id).content, /- Grew up in York\n\n- Left-handed/);
  const created = JSON.parse(body(await call(handle, 'write_to_document', { projectId: p.id, newDocTitle: 'Plot', heading: 'Chapter 1', content: 'Starts in Whitby.' })));
  assert.match(storage.getDoc(p.id, created.docId).content, /## Chapter 1\n\nStarts in Whitby\./);
  storage.saveDoc(p.id, d.id, `# Characters\n\n## Jessica\n\n${'Detail. '.repeat(60)}\n`);
  const r = JSON.parse(body(await call(handle, 'write_to_document', { projectId: p.id, docId: d.id, op: 'replace', heading: 'Jessica', content: 'short' })));
  assert.equal(r.applied.downgraded, true);
  assert.match(storage.getDoc(p.id, d.id).content, /Detail\./);
});

test('errors come back as tool errors, unknown tools as protocol errors', async () => {
  const { handle } = setup();
  const r = await call(handle, 'read_document', { projectId: 'nope', docId: 'x' });
  assert.equal(r.result.isError, true);
  assert.match(body(r), /Project not found/);
  const u = await call(handle, 'drop_database', {});
  assert.equal(u.error.code, -32602);
  const m = await handle({ jsonrpc: '2.0', id: 9, method: 'resources/list' });
  assert.equal(m.error.code, -32601);
});

test('stdio transport: real process answers initialize and tools/list', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mcp-proc-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'mcp.js')], { env: { ...process.env, DATA_DIR: dataDir, STORAGE: 'local' } });
  const lines = [];
  let buf = '';
  proc.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  proc.stdin.write('not json\n');
  const deadline = Date.now() + 5000;
  while (lines.length < 3 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  proc.kill();
  assert.equal(lines[0].result.serverInfo.name, 'ai-companion');
  assert.equal(lines[1].result.tools.length, 8);
  assert.equal(lines[2].error.code, -32700);
});

test('JSON-RPC notifications never get a response (a tools/call notification still runs); headings stay one line', async () => {
  const { handle, storage, p, d } = setup();
  assert.equal(await handle({ jsonrpc: '2.0', method: 'ping' }), null);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'write_to_document', arguments: { projectId: p.id, docId: d.id, heading: 'Tom', content: '- Plays the violin' } } }), null);
  assert.match(storage.getDoc(p.id, d.id).content, /Plays the violin/);
  const r = await call(handle, 'write_to_document', { projectId: p.id, docId: d.id, op: 'append', heading: 'Jessica\n# New title\n## B', content: '- Left-handed' });
  assert.ok(!r.result.isError, JSON.stringify(r));
  const md = storage.getDoc(p.id, d.id).content;
  assert.ok(!/^# New title$/m.test(md), md);
  assert.ok(!/^## B$/m.test(md), md);
  assert.equal((md.match(/^# /gm) || []).length, 1);
});

test('list_open_todos returns unticked checkboxes with document and section', async () => {
  const { handle, storage, p } = setup();
  storage.createDoc(p.id, { title: 'Meeting notes', content: '# Meeting notes\n\n## Action items\n- [ ] Anna: send the offer\n- [x] Ben: done\n' });
  const items = JSON.parse(body(await call(handle, 'list_open_todos', { projectId: p.id })));
  assert.deepEqual(items.map((x) => [x.todo, x.document, x.section]), [['Anna: send the offer', 'Meeting notes', 'Action items']]);
});
