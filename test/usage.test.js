'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UsageLog, estimate, priceFor } = require('../server/usage');
const { createOpenAI } = require('../server/openai');

test('estimate: tokens, audio minutes, spoken characters and searches; .env price override; unknown model errs high', () => {
  assert.equal(estimate({ 'gpt-6.1-terra': { input: 1e6, output: 1e6 } }), 3);
  assert.equal(estimate({ 'gpt-transcribe': { audioSeconds: 600 } }), 0.06);
  assert.equal(estimate({ 'gpt-4o-mini-tts': { speechChars: 1e6 } }), 15);
  assert.equal(estimate({ 'gpt-6.2-astra': { searches: 3 } }), 0.03);
  assert.deepEqual(priceFor('gpt-6.1-terra', { PRICE_GPT_6_1_TERRA: '1/4' }), [1, 4]);
  assert.deepEqual(priceFor('gpt-6.1-terra-2026-10-26'), [0.5, 2.5]);
  assert.deepEqual(priceFor('some-new-model'), [8, 40]);
});

test('UsageLog: per month and model, survives a restart, summary has the estimate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-usage-'));
  let now = new Date(2026, 11, 8);
  const log = new UsageLog(dir, { now: () => now });
  log.record({ model: 'gpt-6.1-terra', input: 1000, output: 200 });
  log.record({ model: 'gpt-6.1-terra', input: 1000, output: 200 });
  log.record({ model: null });
  log.save();
  const again = new UsageLog(dir, { now: () => now });
  const s = again.summary();
  assert.equal(s.month, '2026-12');
  assert.deepEqual(s.byModel['gpt-6.1-terra'], { calls: 2, input: 2000, output: 400, audioSeconds: 0, speechChars: 0, searches: 0 });
  assert.equal(s.estimateUsd, 0.002);
  now = new Date(2027, 0, 2);
  assert.deepEqual(again.summary().byModel, {}); // a new month starts at zero
  fs.writeFileSync(path.join(dir, 'usage.json'), '{broken');
  assert.deepEqual(new UsageLog(dir).summary().byModel, {}); // unreadable file → fresh start, no crash
});

test('createOpenAI reports every call to onUsage (chat tokens, transcription, speech, search); a throwing hook is ignored', async () => {
  const events = [];
  const f = async (url) => {
    if (url.endsWith('/chat/completions')) return new Response(JSON.stringify({ model: 'gpt-6.1-terra', usage: { prompt_tokens: 10, completion_tokens: 2 }, choices: [{ message: { content: '{}' } }] }));
    if (url.endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'hi', usage: { type: 'duration', seconds: 42 } }));
    if (url.endsWith('/audio/speech')) return new Response(Buffer.alloc(10));
    return new Response(JSON.stringify({ model: 'gpt-6.2-astra', usage: { input_tokens: 5, output_tokens: 1 }, output: [] }));
  };
  const llm = createOpenAI({ apiKey: 'sk', baseUrl: 'https://x', chatModel: 'gpt-6.1-terra', transcribeModel: 'gpt-transcribe', ttsModel: 'gpt-4o-mini-tts', searchModel: 'gpt-6.2-astra' }, f, { onUsage: (e) => events.push(e) });
  await llm.chatJSON({ system: 's', user: 'u' });
  await llm.transcribe(Buffer.alloc(200), { mimeType: 'audio/webm' });
  await llm.speak('Hello there');
  await llm.webSearch({ instructions: 'i', input: 'q' });
  assert.deepEqual(events.map((e) => [e.model, e.input || 0, e.output || 0, e.audioSeconds || 0, e.speechChars || 0, e.searches || 0]), [
    ['gpt-6.1-terra', 10, 2, 0, 0, 0], ['gpt-transcribe', 0, 0, 42, 0, 0], ['gpt-4o-mini-tts', 0, 0, 0, 11, 0], ['gpt-6.2-astra', 5, 1, 0, 0, 1],
  ]);
  const bad = createOpenAI({ apiKey: 'sk', baseUrl: 'https://x', chatModel: 'gpt-6.1-terra' }, f, { onUsage: () => { throw new Error('x'); } });
  assert.deepEqual(await bad.chatJSON({ system: 's', user: 'u' }), {});
});

test('estimate: Fast-mode tokens ("<model> (fast)") cost 2x the base price unless PRICE_<MODEL>_FAST overrides', () => {
  const { estimate } = require('../server/usage');
  const base = estimate({ 'gpt-6.1-terra': { input: 1e6, output: 1e6 } });
  const fast = estimate({ 'gpt-6.1-terra (fast)': { input: 1e6, output: 1e6 } });
  assert.ok(base > 0);
  assert.equal(fast, Math.round(base * 2 * 10000) / 10000);
  assert.equal(estimate({ 'gpt-6.1-terra (fast)': { input: 1e6, output: 0 } }, { PRICE_GPT_6_1_TERRA_FAST: '3/9' }), 3);
});
