'use strict';
// Review findings (server/openai.js, server/search.js, server/config.js). Each test documents one bug.
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOpenAI } = require('../server/openai');
const { parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { searchAll } = require('../server/search');

const cfg = { apiKey: 'sk-x', baseUrl: 'https://api.openai.com/v1', chatModel: 'gpt-6.1-terra', transcribeModel: 'gpt-transcribe', searchModel: 'gpt-6.2-astra', ttsModel: 'gpt-4o-mini-tts' };
const json = (status, body) => new Response(JSON.stringify(body), { status });
const SEARCH_OK = { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer.', annotations: [] }] }] };
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test('webSearch: an unsupported optional field (tool_choice / user_location) is retried with the minimum, not reported as "model can\'t search"', async () => {
  for (const err of [
    { message: "Unsupported value: 'tool_choice' does not support 'required' with this model.", param: 'tool_choice', code: 'unsupported_value' },
    { message: "Unsupported parameter: 'tools[0].user_location'.", param: 'tools[0].user_location', code: 'unsupported_parameter' },
  ]) {
    const bodies = [];
    const f = async (url, init) => { bodies.push(JSON.parse(init.body)); return bodies.length === 1 ? json(400, { error: err }) : json(200, SEARCH_OK); };
    const r = await quiet(() => createOpenAI(cfg, f).webSearch({ instructions: 'I', input: 'x', country: 'SE' }));
    assert.equal(r.text, 'Answer.', `fell into the "can't search" branch for: ${err.message}`);
    assert.equal(bodies.length, 2);
  }
});

test('model_not_found on a web search names the search model and OPENAI_SEARCH_MODEL, not the chat model', async () => {
  const f = async () => json(404, { error: { message: 'The model `gpt-6.2-astra` does not exist', code: 'model_not_found' } });
  await assert.rejects(createOpenAI(cfg, f).webSearch({ instructions: 'I', input: 'x' }), (e) => {
    assert.match(e.message, /gpt-6\.2-astra/);
    assert.doesNotMatch(e.message, /OPENAI_CHAT_MODEL/);
    return true;
  });
});

test('model_not_found on text-to-speech names the TTS model, not the transcription model', async () => {
  const f = async () => json(404, { error: { message: 'The model `gpt-4o-mini-tts` does not exist', code: 'model_not_found' } });
  await assert.rejects(createOpenAI({ ...cfg, ttsModel: 'gpt-4o-mini-tts' }, f).speak('hello'), (e) => {
    assert.match(e.message, /gpt-4o-mini-tts/);
    assert.doesNotMatch(e.message, /gpt-transcribe/);
    return true;
  });
});

test('chatJSON: prose containing a brace (e.g. a "{AI: …}" marker) before a fenced JSON object still parses', async () => {
  const content = 'Done. I kept your {AI: …} markers as they were.\n```json\n{"reply":"Saved to Characters."}\n```';
  const f = async () => json(200, { choices: [{ message: { content } }] });
  assert.deepEqual(await createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), { reply: 'Saved to Characters.' });
});

test('every OpenAI request carries an AbortSignal (a hung connection must time out, not block the message)', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push(init.signal); return json(200, { choices: [{ message: { content: '{"a":1}' } }] }); };
  await createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' });
  assert.ok(seen[0] instanceof AbortSignal, 'chatJSON fetch has no signal/timeout');
});

test('.env: an inline comment after an unquoted value is not part of the value', () => {
  const env = parseDotEnv('WEB_SEARCH=off   # costs money, keep off\nOPENAI_TRANSCRIBE_LANGUAGE=sv # Swedish\n');
  assert.equal(env.WEB_SEARCH, 'off');
  assert.equal(env.OPENAI_TRANSCRIBE_LANGUAGE, 'sv');
});

function store() {
  return new LocalStorage(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-review-')));
}

test('search: the snippet of a long transcript / long paragraph contains the matched word', async () => {
  const s = store();
  const p = s.createProject({ name: 'Trip' });
  const filler = 'and then we talked about the route and the weather and the food for a long while '.repeat(10); // ~830 chars
  s.createDoc(p.id, { title: 'Notes', content: `# Notes\n\n## Plan\n\n${filler}we end in Whitby.\n` });
  s.appendTranscript(p.id, { source: 'voice', text: `${filler}and finally Whitby harbour` });
  const hits = await searchAll(s, 'whitby');
  assert.equal(hits.length, 2);
  for (const h of hits) assert.match(h.line || h.text, /Whitby/, `${h.kind} snippet does not show the match`);
});

test('search: Unicode-normalization-insensitive (decomposed "Åsa" in a document is found by typed "åsa")', async () => {
  const s = store();
  const p = s.createProject({ name: 'Saga' });
  s.createDoc(p.id, { title: 'Characters', content: `# Characters\n\n## ${'Åsa'.normalize('NFD')}\n\n- ${'Åsa'.normalize('NFD')} lives in Malmö\n` });
  const hits = await searchAll(s, 'åsa'.normalize('NFC'));
  assert.ok(hits.length >= 1, 'no hit for åsa');
});
