'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { validate, scoreStep, suite } = require('../scripts/eval-session');

test('session fixtures are consistent', () => {
  validate();
  assert.ok(suite.sessions.length >= 3);
  assert.throws(() => validate({ sessions: [{ name: 'x', steps: [{ say: 'hi', intent: ['nonsense'] }] }] }), /bad intent/);
  assert.throws(() => validate({ sessions: [{ name: 'x', steps: [{ say: 'hi', docsHave: ['('] }] }] }));
});

test('scoreStep: intent, project, document checks per document, reply and shown panel', () => {
  const docs = [{ title: 'Story / Characters', content: '- Jessica, 34, York' }, { title: 'Story / Plot', content: 'Chapter three: the father [tentative]' }];
  const base = { intent: 'capture', projectName: 'The Story', reply: 'Added to Characters.', display: null, docs };
  assert.deepEqual(scoreStep({ intent: ['capture'], project: 'story', docsHave: ['york', 'father'] }, base), []);
  assert.equal(scoreStep({ inDoc: 'character', docsHave: ['father'] }, base).length, 1); // scoped to the character sheet
  assert.deepEqual(scoreStep({ docChecks: [{ doc: 'character', lack: ['chapter'] }, { doc: 'plot', have: ['tentative'] }] }, base), []);
  assert.equal(scoreStep({ docChecks: [{ doc: 'missing doc', have: ['x'] }] }, base).length, 1);
  assert.equal(scoreStep({ docsLack: ['jessica'] }, base).length, 1);
  assert.equal(scoreStep({ intent: ['question'], project: 'other' }, base).length, 2);
  assert.deepEqual(scoreStep({ replyHas: ['list'], display: true }, { ...base, display: { title: 'A list', markdown: '- a' } }), []);
  assert.equal(scoreStep({ display: true }, base).length, 1);
  const projects = [{ name: 'DesignJoy', docs: [{ title: 'x', content: '1080 by 1920' }] }, { name: 'Nattskiftet', docs: [{ title: 'y', content: 'Tom, garage' }] }];
  assert.deepEqual(scoreStep({ projectChecks: [{ project: 'design', have: ['1080'], lack: ['garage'] }, { project: 'natt', have: ['tom'] }] }, { ...base, projects }), []);
  assert.equal(scoreStep({ projectChecks: [{ project: 'design', have: ['tom'] }, { project: 'nope', have: ['x'] }] }, { ...base, projects }).length, 2);
});
