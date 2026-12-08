'use strict';
// Strict review of server/storage/local.js. Each test failed on the code before its fix.
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalStorage } = require('../server/storage/local');

const mk = () => new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-local-')));

test('transcripts: a torn last line (crash mid-append, no newline) does not swallow the next appended record', () => {
  const s = mk();
  const p = s.createProject({ name: 'P' });
  s.appendTranscript(p.id, { text: 'first' });
  const dir = path.join(s.dir, 'projects', p.id, 'transcripts');
  const file = path.join(dir, fs.readdirSync(dir)[0]);
  fs.appendFileSync(file, '{"ts":"2026-12-08T10:00:00.000Z","text":"half'); // interrupted write
  s.appendTranscript(p.id, { text: 'after crash' });
  const texts = s.listTranscripts(p.id).map((r) => r.text);
  assert.deepEqual(texts, ['after crash', 'first']);
});

test('transcripts: torn line in the unassigned transcripts folder is handled the same way', () => {
  const s = mk();
  s.appendTranscript(null, { text: 'a' });
  const dir = path.join(s.dir, 'transcripts');
  fs.appendFileSync(path.join(dir, fs.readdirSync(dir)[0]), '{"text":"tor');
  s.appendTranscript(null, { text: 'b' });
  assert.deepEqual(s.listTranscripts(null).map((r) => r.text), ['b', 'a']);
});

test('projects: one corrupt project.json does not make the whole project list fail', () => {
  const s = mk();
  s.createProject({ name: 'Good' });
  const bad = s.createProject({ name: 'Bad' });
  fs.writeFileSync(path.join(s.dir, 'projects', bad.id, 'project.json'), '{"id":"bad","na'); // e.g. sync-conflict / hand edit
  const names = s.listProjects().map((p) => p.name);
  assert.deepEqual(names, ['Good']);
  assert.throws(() => s.getProject(bad.id)); // the broken one still reports its error when opened directly
});
