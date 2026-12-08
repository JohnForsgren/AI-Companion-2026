'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { scoreAnswer, suite } = require('../scripts/eval-answers');
const { suite: routing } = require('../scripts/eval-router');

test('answer cases name existing projects', () => {
  const names = new Set(routing.workspace.map((p) => p.name));
  for (const c of suite.cases) assert.ok(!c.current || names.has(c.current), c.current);
  for (const c of suite.cases) for (const re of c.mustNotMatch || []) new RegExp(re, 'iu');
});

test('scoreAnswer: alternatives, any-of, forbidden regexes', () => {
  const c = { mustContain: ['thirty|30'], mustContainAny: ['maybe', 'possibly'], mustNotMatch: ['\\b(?!500\\b)\\d+ ?(€|euros?)'] };
  assert.deepEqual(scoreAnswer(c, 'He is possibly 30. Budget 500 euros.'), []);
  assert.equal(scoreAnswer(c, 'He is 31. Price 12 euros.').length, 3);
});

test('scoreAnswer: curly apostrophes count as straight ones', () => {
  assert.deepEqual(scoreAnswer({ mustContainAny: ["can't"] }, 'I can’t see that.'), []);
});
