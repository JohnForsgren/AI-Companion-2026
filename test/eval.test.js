'use strict';
require('./helpers/tmp-cleanup');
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

test('score: mustOrder checks the final order of a reordered list', () => {
  const f = fixtures.find((x) => x.name === 'list-then-reorder-en');
  const base = 'Template gallery with two hundred templates. Brand kits: upload your logo once. One-click resize for Instagram, LinkedIn and posters. Team comments, maybe not in version one.';
  const good = `# Features\n\n## Main features (in order)\n\n1. Brand kits (upload your logo and colours once), the real selling point\n2. One-click resize for Instagram, LinkedIn and posters\n3. Template gallery with two hundred templates\n4. Team comments [prio: low], maybe not even in version one\n`;
  assert.equal(score(f, good).orderOk, true);
  assert.equal(score(f, good).pass, true);
  const s = score(f, `# F\n\n${base}`);
  assert.equal(s.orderOk, false);
  assert.equal(s.pass, false);
});

test('score: tentative ideas must carry [tentative], decided requirements must not', () => {
  const f = fixtures.find((x) => x.name === 'spec-decided-vs-tentative-en');
  const good = "# Requirements\n\n## Requirements\n\n- Must work offline, because people cook in kitchens with bad wifi\n- Login with Google is definitely needed (decided)\n- Dark mode [tentative]\n- A home screen widget that shows today's recipe [tentative], just an idea\n";
  assert.deepEqual(score(f, good).markWrong, []);
  assert.equal(score(f, good).pass, true);
  const flat = good.replace(/ \[tentative\]/g, '');
  assert.deepEqual(score(f, flat).markWrong, ['dark mode', 'widget']);
  const over = good.replace('Login with Google is definitely needed (decided)', 'Login with Google [tentative]');
  assert.deepEqual(score(f, over).markWrong, ['Google']);
});

test('eval score: mustHaveAINote requires {AI: …} content and a source link', () => {
  const { score } = require('../scripts/eval-compile');
  const f = { messages: ['we stay four nights, add the dates'], mustContain: ['four nights'], mustHaveAINote: true, minRatio: 0 };
  assert.equal(score(f, '# Plan\n\n- We stay four nights').pass, false);
  assert.equal(score(f, '# Plan\n\n- We stay four nights\n- {AI: Oktoberfest runs 19 Sep to 4 Oct} [source](https://example.org)').pass, true);
});

test('mustBeUnsure: the unsure fact must stay and carry [unsure: …] on its line', () => {
  const { score } = require('../scripts/eval-compile');
  const f = { name: 'u', messages: ['A festival in Paris, 2023 or 2024? We stayed with Camille.'], mustContain: ['Paris', 'Camille'], mustBeUnsure: ['2023'], minRatio: 0 };
  assert.equal(score(f, '## Trips\n- A festival in Paris [unsure: 2023 or 2024?]\n- We stayed with Camille.').pass, true);
  const silent = score(f, '## Trips\n- A festival in Paris in 2023.\n- We stayed with Camille.');
  assert.deepEqual(silent.unsureWrong, ['2023']);
  assert.equal(silent.pass, false);
  assert.deepEqual(score(f, '## Trips\n- A festival in Paris {AI: it was 2024}\n- We stayed with Camille.').unsureWrong, ['2023']);
});

test('mustBeUnsure: a later unmarked restatement (a to-do) does not hide the marked line', () => {
  const { score } = require('../scripts/eval-compile');
  const f = { name: 'u2', messages: ['Outdoor seating might need a permit, not sure. I should ask the city about outdoor seating.'], mustContain: [], mustBeUnsure: ['outdoor seating'], minRatio: 0 };
  assert.deepEqual(score(f, '[unsure: Outdoor seating might need a permit.]\n- [ ] Ask the city about outdoor seating.').unsureWrong, []);
  assert.deepEqual(score(f, 'Outdoor seating might need a permit.\n- [ ] Ask the city about outdoor seating.').unsureWrong, ['outdoor seating']);
});

test('eval scorer: a document much longer than what was said (the same passage in several docs) fails', () => {
  const { score } = require('../scripts/eval-compile');
  const said = 'We open in June and the rent is 32000 a month, near the river.';
  const f = { name: 'x', messages: [said], mustContain: ['June'], mustNotContain: [] };
  const docs = (body) => `# A\n\n${body}\n`;
  assert.equal(score(f, docs(said)).pass, true);
  assert.equal(score(f, docs(`${said}\n\n${said}\n\n${said}`)).pass, false);
  assert.equal(score({ ...f, maxRatio: 5 }, docs(`${said}\n\n${said}\n\n${said}`)).pass, true);
});
