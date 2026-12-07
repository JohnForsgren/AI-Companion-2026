'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { score, validate, fixtures } = require('../scripts/eval-compile');

test('speech fixtures are well-formed (every required fact is actually spoken)', () => {
  assert.doesNotThrow(validate);
  assert.ok(fixtures.length >= 5);
});

test('score: a faithful compile passes, a summary fails, abandoned content is caught', () => {
  const f = fixtures.find((x) => x.name === 'abandoned-direction-en');
  const faithful = `# Storage\n\n## Storage\n\nStore everything in Google Drive with the restricted per-file permission, and keep a local copy of the raw transcripts as a backup because they are tiny.\n\n## Record button\n\nIt should never auto-send when I pause. I want to pause, think for about a minute, and continue. Only when I press done should it send.\n`;
  assert.equal(score(f, faithful).pass, true);
  const summary = '# S\n\nUse Google Drive per-file; raw transcripts backup; pause; done.';
  const s = score(f, summary);
  assert.equal(s.pass, false);
  assert.ok(s.ratio < f.minRatio);
  const leaked = score(f, faithful + '\nWe considered Dropbox.');
  assert.deepEqual(leaked.leaked, ['Dropbox']);
});
