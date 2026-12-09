'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const { createOpenAI } = require('../server/openai');

const cfg = { apiKey: 'sk-x', baseUrl: 'https://api.openai.com/v1', chatModel: 'gpt-6.1-terra', transcribeModel: 'gpt-transcribe' };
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
  await assert.rejects(createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), /"gpt-6.1-terra" isn't available.*OPENAI_CHAT_MODEL/);
});

test('JSON wrapped in prose or code fences is still parsed', async () => {
  const f = seq([{ status: 200, body: { choices: [{ message: { content: 'Here you go:\n```json\n{"reply":"hi"}\n```' } }] } }]);
  assert.deepEqual(await createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), { reply: 'hi' });
});

test('speak returns MP3 bytes and sends the configured voice/model', async () => {
  let sent;
  const f = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response(Buffer.from([0xff, 0xfb, 1, 2]), { status: 200 }); };
  const buf = await createOpenAI({ ...cfg, ttsModel: 'gpt-4o-mini-tts', ttsVoice: 'alloy' }, f).speak('Saved to Characters.');
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf[0], 0xff);
  assert.match(sent.url, /\/audio\/speech$/);
  assert.deepEqual([sent.body.model, sent.body.voice, sent.body.input], ['gpt-4o-mini-tts', 'alloy', 'Saved to Characters.']);
  await assert.rejects(createOpenAI(cfg, f).speak('  '), /Nothing to say/);
});

test('transcription fields follow the model generation (gpt-transcribe vs legacy gpt-4o/whisper)', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push(init.body); return new Response(JSON.stringify({ text: 'hej' }), { status: 200 }); };
  await createOpenAI({ ...cfg, transcribeModel: 'gpt-transcribe', transcribeLanguage: 'sv,en' }, f).transcribe(Buffer.from('a'), { prompt: 'Names: Jessica' });
  await createOpenAI({ ...cfg, transcribeModel: 'gpt-4o-transcribe', transcribeLanguage: 'sv,en' }, f).transcribe(Buffer.from('a'), { prompt: 'Names: Jessica' });
  const [modern, legacy] = seen;
  assert.deepEqual(modern.getAll('languages[]'), ['sv', 'en']);
  assert.equal(modern.get('language'), null);
  assert.equal(modern.get('response_format'), null);
  assert.equal(modern.get('prompt'), 'Names: Jessica');
  assert.equal(legacy.get('language'), 'sv');
  assert.equal(legacy.get('response_format'), 'json');
  assert.equal(legacy.getAll('languages[]').length, 0);
});

test('transcription: a rejected optional field → one retry with only file + model', async () => {
  const seen = [];
  const f = async (url, init) => {
    seen.push(init.body);
    if (seen.length === 1) return new Response(JSON.stringify({ error: { message: "Unknown parameter: 'languages[]'.", type: 'invalid_request_error', param: 'languages[]', code: 'unknown_parameter' } }), { status: 400 });
    return new Response(JSON.stringify({ text: 'hej då' }), { status: 200 });
  };
  const warn = console.warn; console.warn = () => {};
  try {
    const text = await createOpenAI({ ...cfg, transcribeLanguage: 'sv' }, f).transcribe(Buffer.from('a'), { prompt: 'Names: Jessica' });
    assert.equal(text, 'hej då');
  } finally { console.warn = warn; }
  assert.equal(seen.length, 2);
  assert.equal(seen[1].get('prompt'), null);
  assert.equal(seen[1].getAll('languages[]').length, 0);
  assert.equal(seen[1].get('model'), 'gpt-transcribe');
});

test('transcription: a 400 about the audio itself is not retried', async () => {
  const f = seq([{ status: 400, body: { error: { message: 'Audio file might be corrupted or unsupported', type: 'invalid_request_error', code: 'invalid_value' } } }]);
  await assert.rejects(createOpenAI(cfg, f).transcribe(Buffer.from('a')), /corrupted/);
  assert.equal(f.calls.length, 1);
});

test('chat: response_format rejected by the model → one retry without JSON mode', async () => {
  const bodies = [];
  const f = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return new Response(JSON.stringify({ error: { message: "Invalid parameter: 'response_format' of type 'json_object' is not supported with this model.", param: 'response_format', code: null } }), { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Sure: {"ok":true}' } }] }), { status: 200 });
  };
  const warn = console.warn; console.warn = () => {};
  try {
    assert.deepEqual(await createOpenAI(cfg, f).chatJSON({ system: 's', user: 'u' }), { ok: true });
  } finally { console.warn = warn; }
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].response_format && !bodies[1].response_format);
});

test('check-openai: the test WAV is a valid 16-bit mono RIFF file', () => {
  const { makeWav } = require('../scripts/check-openai');
  const w = makeWav(1, 16000);
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.toString('ascii', 8, 12), 'WAVE');
  assert.equal(w.readUInt32LE(40), 32000);
  assert.equal(w.length, 44 + 32000);
});

// Shape from https://developers.openai.com/api/docs/guides/tools-web-search (Responses API, web_search tool).
const SEARCH_RESPONSE = {
  output: [
    { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'Oktoberfest 2026 dates', sources: [{ type: 'url', url: 'https://example.org/b' }, { type: 'url', url: 'https://example.org/a' }] } },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'It runs 19 Sep to 4 Oct 2026.\n---\n- 16 days', annotations: [
      { type: 'url_citation', start_index: 0, end_index: 10, url: 'https://example.org/a', title: 'Official site' },
      { type: 'url_citation', start_index: 11, end_index: 20, url: 'https://example.org/a', title: 'Official site' },
    ] }] },
  ],
};

test('webSearch: Responses API request with the web_search tool; text, de-duplicated citations, queries', async () => {
  const sent = [];
  const f = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify(SEARCH_RESPONSE), { status: 200 }); };
  const r = await createOpenAI({ ...cfg, searchModel: 'gpt-6.2-astra' }, f).webSearch({ instructions: 'I', input: 'when is oktoberfest', country: 'se' });
  assert.equal(sent[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(sent[0].body.model, 'gpt-6.2-astra');
  assert.deepEqual(sent[0].body.tools, [{ type: 'web_search', search_context_size: 'medium', user_location: { type: 'approximate', country: 'SE' } }]);
  assert.deepEqual(sent[0].body.include, ['web_search_call.action.sources']);
  assert.equal(sent[0].body.instructions, 'I');
  assert.match(r.text, /19 Sep to 4 Oct 2026/);
  assert.deepEqual(r.citations, [{ url: 'https://example.org/a', title: 'Official site' }, { url: 'https://example.org/b', title: 'https://example.org/b' }]);
  assert.deepEqual(r.queries, ['Oktoberfest 2026 dates']);
});

test('webSearch: a rejected optional field → one retry with the minimum; an unsupported model → says which setting', async () => {
  const bodies = [];
  const f = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) return new Response(JSON.stringify({ error: { message: "Unknown parameter: 'include'.", param: 'include', code: 'unknown_parameter' } }), { status: 400 });
    return new Response(JSON.stringify(SEARCH_RESPONSE), { status: 200 });
  };
  const warn = console.warn; console.warn = () => {};
  try {
    const r = await createOpenAI(cfg, f).webSearch({ instructions: 'I', input: 'x' });
    assert.match(r.text, /Oktoberfest|19 Sep/);
  } finally { console.warn = warn; }
  assert.deepEqual(bodies[1].tools, [{ type: 'web_search' }]);
  assert.equal(bodies[1].include, undefined);

  const unsupported = async () => new Response(JSON.stringify({ error: { message: "Tool 'web_search' is not supported with this model.", param: 'tools', code: 'unsupported_value' } }), { status: 400 });
  await assert.rejects(createOpenAI(cfg, unsupported).webSearch({ instructions: 'I', input: 'x' }), /OPENAI_SEARCH_MODEL/);
});

test('usage(): token counts per model add up over chat and web-search calls', async () => {
  const f = seq([
    { status: 200, body: { model: 'gpt-6.1-terra', usage: { prompt_tokens: 100, completion_tokens: 20 }, choices: [{ message: { content: '{"a":1}' } }] } },
    { status: 200, body: { model: 'gpt-6.1-terra', usage: { prompt_tokens: 50, completion_tokens: 5 }, choices: [{ message: { content: '{"a":2}' } }] } },
    { status: 200, body: { model: 'gpt-6.2-astra', usage: { input_tokens: 900, output_tokens: 40 }, output: [] } },
  ]);
  const llm = createOpenAI({ ...cfg, searchModel: 'gpt-6.2-astra' }, f);
  await llm.chatJSON({ system: 's', user: 'u' });
  await llm.chatJSON({ system: 's', user: 'u' });
  await llm.webSearch({ instructions: 'i', input: 'q' });
  assert.deepEqual(llm.usage(), { 'gpt-6.1-terra': { calls: 2, input: 150, output: 25 }, 'gpt-6.2-astra': { calls: 1, input: 900, output: 40 } });
  llm.usage()['gpt-6.1-terra'].calls = 99; // a copy: callers can't corrupt the counters
  assert.equal(llm.usage()['gpt-6.1-terra'].calls, 2);
});

test('speechText: path arrows become pauses, Markdown marks are not read aloud', () => {
  const { speechText } = require('../server/openai');
  assert.equal(speechText('Added to Characters › Jessica, Overview → Story. **Note**'), 'Added to Characters, Jessica, Overview, Story. Note');
  assert.equal(speechText('## Heading\n`code`'), 'Heading\ncode');
  assert.equal(speechText('5 > 3'), '5 > 3');
});

test('OPENAI_SERVICE_TIER: sent with chat calls; a model that rejects it gets the call on the standard tier; fast usage logged apart', async () => {
  const bodies = [];
  const responses = [
    { status: 400, body: { error: { message: "Unsupported value: 'service_tier' does not support 'fast' with this model.", type: 'invalid_request_error', param: 'service_tier' } } },
    { status: 200, body: { model: 'gpt-6.1-terra', service_tier: 'default', usage: { prompt_tokens: 10, completion_tokens: 2 }, choices: [{ message: { content: '{"a":1}' } }] } },
  ];
  let i = 0;
  const f = async (url, init) => { bodies.push(JSON.parse(init.body)); const r = responses[i++]; return new Response(JSON.stringify(r.body), { status: r.status }); };
  const oa = createOpenAI({ ...cfg, serviceTier: 'fast' }, f);
  assert.deepEqual(await oa.chatJSON({ system: 's', user: 'u' }), { a: 1 });
  assert.equal(bodies[0].service_tier, 'fast');
  assert.equal(bodies[1].service_tier, undefined);
  assert.ok(bodies[1].response_format, 'JSON mode kept on the retry');
  const f2 = async () => new Response(JSON.stringify({ model: 'gpt-6.1-terra', service_tier: 'fast', usage: { prompt_tokens: 7, completion_tokens: 1 }, choices: [{ message: { content: '{"b":2}' } }] }), { status: 200 });
  const oa2 = createOpenAI({ ...cfg, serviceTier: 'fast' }, f2);
  await oa2.chatJSON({ system: 's', user: 'u' });
  assert.deepEqual(Object.keys(oa2.usage()), ['gpt-6.1-terra (fast)']);
  const f3 = async (url, init) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify(ok.body), { status: 200 }); };
  await createOpenAI(cfg, f3).chatJSON({ system: 's', user: 'u' });
  assert.equal(bodies[bodies.length - 1].service_tier, undefined, 'standard tier by default');
});
