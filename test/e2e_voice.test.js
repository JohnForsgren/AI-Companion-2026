'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { wer } = require('../scripts/e2e-voice');

test('wer: identical text (case/punctuation ignored) is 0', () => {
  assert.equal(wer('Jessica is from York, Great Britain.', 'jessica is from york great britain'), 0);
});
test('wer: one substitution and one deletion out of 5 words', () => {
  assert.equal(wer('we launch on march fourteenth', 'we lunch on march'), 2 / 5);
});
test('wer: Swedish letters count as letters', () => {
  assert.equal(wer('fem nätter i Montmartre', 'fem natter i Montmartre'), 1 / 4);
});
test('wer: empty reference', () => {
  assert.equal(wer('', ''), 0);
  assert.equal(wer('', 'x'), 1);
});
