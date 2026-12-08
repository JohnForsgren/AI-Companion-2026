'use strict';
require('./helpers/tmp-cleanup');
const test = require('node:test');
const assert = require('node:assert');
const { createOpenAI, pcmToWav, REALTIME_TTS_MODEL } = require('../server/openai');
const { startFakeWsServer } = require('./helpers/fake-ws-server');

const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
// A Realtime server that answers a response.create with two audio deltas and response.done.
const speaker = (eventName = 'response.output_audio.delta') => (msg, send) => {
  if (msg.type === 'response.create') {
    send({ type: 'response.created', response: { status: 'in_progress' } });
    send({ type: eventName, delta: pcm.subarray(0, 4).toString('base64') });
    send({ type: eventName, delta: pcm.subarray(4).toString('base64') });
    send({ type: 'response.done', response: { status: 'completed' } });
  }
};
const noFetch = async () => { throw new Error('/audio/speech must not be called'); };

test('Realtime voice: real Node WebSocket client, Bearer header, audio-only session, verbatim text → WAV', async () => {
  const srv = await startFakeWsServer(speaker());
  try {
    const llm = createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, ttsModel: REALTIME_TTS_MODEL, ttsVoice: 'marin' }, noFetch);
    const wav = await llm.speak('  Sparat i Karaktärer.  ');
    assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
    assert.equal(wav.subarray(8, 12).toString(), 'WAVE');
    assert.equal(wav.readUInt32LE(24), 24000);
    assert.deepEqual(wav.subarray(44), pcm);
    const up = srv.seen.upgrades[0];
    assert.equal(up.url, `/v1/realtime?model=${REALTIME_TTS_MODEL}`);
    assert.equal(up.headers.authorization, 'Bearer sk-x');
    const [session, item, create] = srv.seen.messages;
    assert.equal(session.type, 'session.update');
    assert.deepEqual(session.session.output_modalities, ['audio']);
    assert.equal(session.session.audio.output.voice, 'marin');
    assert.match(session.session.instructions, /exactly as written/);
    assert.equal(item.item.content[0].text, 'Sparat i Karaktärer.');
    assert.equal(create.type, 'response.create');
  } finally { await srv.close(); }
});

test('Realtime voice: older beta event names (response.audio.delta) work too', async () => {
  const srv = await startFakeWsServer(speaker('response.audio.delta'));
  try {
    const wav = await createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, ttsModel: REALTIME_TTS_MODEL }, noFetch).speak('Hi');
    assert.deepEqual(wav.subarray(44), pcm);
  } finally { await srv.close(); }
});

test('Realtime voice: an error event becomes a plain-language error naming OPENAI_TTS_MODEL', async () => {
  const srv = await startFakeWsServer((msg, send) => {
    if (msg.type === 'session.update') send({ type: 'error', error: { type: 'invalid_request_error', code: 'model_not_found', message: 'The model `gpt-realtime-2.1-mini` does not exist' } });
  });
  try {
    await assert.rejects(createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, ttsModel: REALTIME_TTS_MODEL }, noFetch).speak('Hi'), (e) => {
      assert.match(e.message, /OPENAI_TTS_MODEL/);
      assert.equal(e.status, 502);
      return true;
    });
  } finally { await srv.close(); }
});

test('Realtime voice: a refused connection, a response without audio and a silent server all fail cleanly', async () => {
  const refused = await startFakeWsServer(() => {}, { reject: 401 });
  try {
    await assert.rejects(createOpenAI({ apiKey: 'sk-x', baseUrl: refused.baseUrl, ttsModel: REALTIME_TTS_MODEL }, noFetch).speak('Hi'), /voice/);
  } finally { await refused.close(); }
  const empty = await startFakeWsServer((msg, send) => { if (msg.type === 'response.create') send({ type: 'response.done', response: { status: 'failed', status_details: { error: { message: 'boom' } } } }); });
  try {
    await assert.rejects(createOpenAI({ apiKey: 'sk-x', baseUrl: empty.baseUrl, ttsModel: REALTIME_TTS_MODEL }, noFetch).speak('Hi'), /without audio \(boom\)/);
  } finally { await empty.close(); }
  const silent = await startFakeWsServer(() => {});
  try {
    await assert.rejects(createOpenAI({ apiKey: 'sk-x', baseUrl: silent.baseUrl, ttsModel: REALTIME_TTS_MODEL, realtimeTimeoutMs: 300 }, noFetch).speak('Hi'), /didn't answer/);
  } finally { await silent.close(); }
});

test('automatic TTS model: gpt-4o-mini-tts before 2027-01-06, the Realtime voice after; no WebSocket before', async () => {
  let sent;
  const f = async (url, init) => { sent = JSON.parse(init.body); return new Response(Buffer.from([0xff, 0xfb]), { status: 200 }); };
  const NoWs = function () { throw new Error('WebSocket must not be used'); };
  await createOpenAI({ apiKey: 'sk-x', baseUrl: 'https://api.openai.com/v1', now: () => Date.UTC(2027, 0, 5, 23) }, f, { WebSocket: NoWs }).speak('Hi');
  assert.equal(sent.model, 'gpt-4o-mini-tts');
  const srv = await startFakeWsServer(speaker());
  try {
    const wav = await createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, now: () => Date.UTC(2027, 0, 6, 1) }, noFetch).speak('Hi');
    assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
    assert.match(srv.seen.upgrades[0].url, /model=gpt-realtime-2\.1-mini/);
  } finally { await srv.close(); }
});

test('automatic TTS model: a shut-down /audio/speech model falls back to the Realtime voice once; an explicit model does not', async () => {
  const gone = async () => new Response(JSON.stringify({ error: { message: 'The model `gpt-4o-mini-tts` has been deprecated', code: 'model_not_found' } }), { status: 404 });
  const srv = await startFakeWsServer(speaker());
  try {
    const wav = await createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, now: () => Date.UTC(2026, 11, 8) }, gone).speak('Hi');
    assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
    await assert.rejects(createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, ttsModel: 'gpt-4o-mini-tts' }, gone).speak('Hi'), /gpt-4o-mini-tts/);
    assert.equal(srv.seen.upgrades.length, 1);
  } finally { await srv.close(); }
});

test('pcmToWav writes a valid 16-bit mono header', () => {
  const wav = pcmToWav(Buffer.alloc(10), 24000);
  assert.equal(wav.length, 54);
  assert.equal(wav.readUInt32LE(4), 46);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 10);
});

test('/api/speak labels WAV (Realtime voice) as audio/wav and MP3 as audio/mpeg', async (t) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const http = require('http');
  const { createApp } = require('../server/server');
  const { loadConfig } = require('../server/config');
  const { LocalStorage } = require('../server/storage/local');
  const config = loadConfig({ OPENAI_API_KEY: 'sk-test', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-speak-')), APP_TOKEN: '' });
  let out = pcmToWav(Buffer.alloc(4));
  const llm = { configured: () => true, speak: async () => out };
  const server = http.createServer(createApp({ config, storage: new LocalStorage(config.dataDir), llm, agent: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const speak = () => fetch(`http://127.0.0.1:${server.address().port}/api/speak`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hi' }) });
  assert.equal((await speak()).headers.get('content-type'), 'audio/wav');
  out = Buffer.from([0xff, 0xfb, 1]);
  assert.equal((await speak()).headers.get('content-type'), 'audio/mpeg');
});

test('Realtime voice: the deadline is for silence, not the whole reply (a long reply that keeps streaming finishes)', async () => {
  // A 4000-character reply is minutes of audio; OpenAI streams it over a while. As long as audio keeps
  // arriving, a fixed total deadline must not throw away a reply that is still coming in.
  const srv = await startFakeWsServer((msg, send) => {
    if (msg.type !== 'response.create') return;
    let n = 0;
    const iv = setInterval(() => {
      if (n < 8) { send({ type: 'response.output_audio.delta', delta: Buffer.from([n, 0]).toString('base64') }); n += 1; return; }
      clearInterval(iv);
      send({ type: 'response.done', response: { status: 'completed' } });
    }, 80);
  });
  try {
    const wav = await createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, ttsModel: REALTIME_TTS_MODEL, realtimeTimeoutMs: 300 }, noFetch).speak('Hi');
    assert.equal(wav.length, 44 + 16);
  } finally { await srv.close(); }
});

test('Realtime voice: an /audio/speech-only voice (nova, fable, onyx) is replaced by a Realtime voice', async () => {
  // The Realtime API rejects these voices with an error event, which would make every spoken reply fail
  // after the automatic switch on 2027-01-06 for anyone with OPENAI_TTS_VOICE=nova.
  const srv = await startFakeWsServer(speaker());
  try {
    for (const v of ['nova', 'fable', 'onyx']) {
      await createOpenAI({ apiKey: 'sk-x', baseUrl: srv.baseUrl, ttsModel: REALTIME_TTS_MODEL, ttsVoice: v }, noFetch).speak('Hi');
    }
    const voices = srv.seen.messages.filter((m) => m.type === 'session.update').map((m) => m.session.audio.output.voice);
    assert.deepEqual(voices, ['alloy', 'alloy', 'alloy']);
  } finally { await srv.close(); }
});
