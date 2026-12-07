'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createOpenAI } = require('../server/openai');

const cfg = { apiKey: 'sk-x', baseUrl: 'https://api.openai.com/v1', chatModel: 'gpt-5-mini', transcribeModel: 'gpt-4o-transcribe' };
function seq(responses) {
  let i = 0;
  const calls = [];
  const f = async (url) => { calls.push(url); const r = responses[Math.min(i++, responses.length - 1)]; return new Response(JSON.stringify(r.body), { status: r.status }); };
  f.calls = calls;
  return f;
}
const ok = { status: 200, body: { choices: [{ message: { content: '{"a":1}' } }] } };

test('wrong key → plain message, no retry', async () => {
  const f = seq([{ status: 401, body: { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } } }]);
  await assert.rejects(createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), /rejected the API key/);
  assert.equal(f.calls.length, 1);
});

test('no credit (insufficient_quota) → billing message, no retry', async () => {
  const f = seq([{ status: 429, body: { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } } }]);
  await assert.rejects(createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), /no credit left/);
  assert.equal(f.calls.length, 1);
});

test('rate limit is retried and can recover', async () => {
  const f = seq([{ status: 429, body: { error: { message: 'Rate limit', code: 'rate_limit_exceeded' } } }, ok]);
  assert.deepEqual(await createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), { a: 1 });
  assert.equal(f.calls.length, 2);
});

test('unknown model → tells which setting to change', async () => {
  const f = seq([{ status: 404, body: { error: { message: 'The model `gpt-9` does not exist', code: 'model_not_found' } } }]);
  await assert.rejects(createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), /"gpt-5-mini" isn't available.*OPENAI_CHAT_MODEL/);
});

test('JSON wrapped in prose or code fences is still parsed', async () => {
  const f = seq([{ status: 200, body: { choices: [{ message: { content: 'Here you go:\n```json\n{"reply":"hi"}\n```' } }] } }]);
  assert.deepEqual(await createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), { reply: 'hi' });
});
