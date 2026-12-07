'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalStorage } = require('../server/storage/local');

const tmp = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-st-')));

test('every save keeps the previous version, even several within one millisecond', () => {
  const s = tmp();
  const p = s.createProject({ name: 'P' });
  const d = s.createDoc(p.id, { title: 'Doc', content: 'v1' });
  s.saveDoc(p.id, d.id, 'v2');
  s.saveDoc(p.id, d.id, 'v3');
  s.saveDoc(p.id, d.id, 'v4');
  const versions = s.listHistory(p.id, d.id);
  assert.equal(versions.length, 3);
  assert.deepEqual(versions.map((v) => s.getVersion(p.id, d.id, v)).sort(), ['v1', 'v2', 'v3']);
});

test('restore brings back an old version and keeps the current one in history', () => {
  const s = tmp();
  const p = s.createProject({ name: 'P' });
  const d = s.createDoc(p.id, { title: 'Doc', content: 'original' });
  s.saveDoc(p.id, d.id, 'bad edit');
  const [v] = s.listHistory(p.id, d.id);
  s.restoreVersion(p.id, d.id, v);
  assert.equal(s.getDoc(p.id, d.id).content, 'original');
  const all = s.listHistory(p.id, d.id).map((x) => s.getVersion(p.id, d.id, x));
  assert.ok(all.includes('bad edit'), 'restore is undoable');
});

test('version names are validated (no path traversal)', () => {
  const s = tmp();
  const p = s.createProject({ name: 'P' });
  const d = s.createDoc(p.id, { title: 'Doc' });
  assert.throws(() => s.getVersion(p.id, d.id, '../../project.json'), /Invalid version/);
  assert.throws(() => s.getVersion(p.id, d.id, '2026-01-01T00-00-00-000Z.md'), /not found/);
});

test('saving identical content does not create a history entry', () => {
  const s = tmp();
  const p = s.createProject({ name: 'P' });
  const d = s.createDoc(p.id, { title: 'Doc', content: 'same' });
  s.saveDoc(p.id, d.id, 'same');
  assert.equal(s.listHistory(p.id, d.id).length, 0);
});

test('project ids are unique and slugged (Swedish characters)', () => {
  const s = tmp();
  const a = s.createProject({ name: 'Bok om Åsa & Jessica' });
  const b = s.createProject({ name: 'Bok om Åsa & Jessica' });
  assert.equal(a.id, 'bok-om-asa-jessica');
  assert.equal(b.id, 'bok-om-asa-jessica-2');
});

test('writeFileAtomic retries a rename that Windows refuses while another program holds the file', () => {
  const { writeFileAtomic } = require('../server/storage/local');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-atomic-'));
  const file = path.join(dir, 'doc.md');
  let n = 0;
  const flaky = (a, b) => { n += 1; if (n < 3) throw Object.assign(new Error('locked'), { code: 'EPERM' }); fs.renameSync(a, b); };
  writeFileAtomic(file, 'hello', { renameImpl: flaky });
  assert.equal(fs.readFileSync(file, 'utf8'), 'hello');
  assert.equal(n, 3);
  // A permanent failure throws and leaves no temp file behind.
  assert.throws(() => writeFileAtomic(file, 'x', { renameImpl: () => { throw Object.assign(new Error('nope'), { code: 'EBUSY' }); }, attempts: 2 }), /nope/);
  assert.deepEqual(fs.readdirSync(dir), ['doc.md']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'hello');
});
