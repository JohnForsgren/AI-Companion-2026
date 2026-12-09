'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { validate, scoreCase, suite } = require('../scripts/eval-router');

const ids = { DesignJoy: { id: 'designjoy', docs: { Features: 'features', Marketing: 'marketing' } }, Inbox: { id: 'inbox', docs: { Notes: 'notes' } } };

test('routing fixtures are consistent', () => {
  validate();
  assert.ok(suite.cases.length >= 20);
});

test('scoreCase: intent, project, targets (near-miss ids accepted), moveTo', () => {
  const c = { intent: ['capture'], project: 'DesignJoy', targets: ['Marketing'] };
  assert.deepEqual(scoreCase(c, { intent: 'capture', project: { action: 'use', id: 'designjoy' }, targets: [{ docId: 'marketing' }] }, ids), []);
  assert.deepEqual(scoreCase(c, { intent: 'capture', project: { action: 'use', id: 'designjoy' }, targets: [{ docId: 'marketting' }] }, ids), []);
  assert.deepEqual(scoreCase(c, { intent: 'capture', project: { action: 'create', name: 'DesignJoy' }, targets: [{ docId: 'marketing' }] }, ids), []);
  const bad = scoreCase(c, { intent: 'question', project: { action: 'create', name: 'Other' }, targets: [{ newDocTitle: 'Marketing' }] }, ids);
  assert.equal(bad.length, 3);
  const mv = { intent: ['move'], project: 'Inbox', moveToProject: 'DesignJoy' };
  assert.deepEqual(scoreCase(mv, { intent: 'move', project: { action: 'use', id: 'inbox' }, moveTo: { projectId: 'designjoy', docTitle: 'Ideas' } }, ids), []);
  assert.equal(scoreCase(mv, { intent: 'move', project: { action: 'use', id: 'inbox' }, moveTo: null }, ids).length, 1);
  assert.deepEqual(scoreCase({ intent: ['chat'], project: 'none' }, { intent: 'chat', project: { action: 'none' } }, ids), []);
  assert.deepEqual(scoreCase({ intent: ['capture'], project: 'Inbox', also: ['DesignJoy'] }, { intent: 'capture', project: { action: 'use', id: 'inbox' }, alsoProjects: [{ project: { action: 'use', id: 'designjoy' } }] }, ids), []);
  assert.equal(scoreCase({ intent: ['capture'], project: 'Inbox' }, { intent: 'capture', project: { action: 'use', id: 'inbox' }, alsoProjects: [{ project: { action: 'use', id: 'designjoy' } }] }, ids).length, 1, 'unexpected alsoProjects');
});
