'use strict';
// One-command check of the OpenAI setup (run it once after putting the key in .env):
//   node scripts/check-openai.js        → chat model + JSON mode, transcription model + fields
//   node scripts/check-openai.js --tts  → also the text-to-speech model and the Realtime voice that replaces it
//   node scripts/check-openai.js --search → also a web lookup (OPENAI_SEARCH_MODEL, ~$0.01)
//   node scripts/check-openai.js --all  → everything
// Costs a fraction of a cent. Prints which .env setting to change if something fails.
// Unattended agent sessions may only run it with ALLOW_AGENT_API_CALLS=true in .env.

const fs = require('fs');
const path = require('path');
const { loadConfig, parseDotEnv } = require('../server/config');
const { createOpenAI, REALTIME_TTS_MODEL } = require('../server/openai');

/** 1 s mono 16 kHz WAV with a soft tone (enough for the API to accept the file; there is no speech). */
function makeWav(seconds = 1, rate = 16000) {
  const n = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 3000), 44 + i * 2);
  return buf;
}

async function step(name, fn) {
  const t = Date.now();
  try {
    const detail = await fn();
    console.log(`OK    ${name} (${Date.now() - t} ms)${detail ? `: ${detail}` : ''}`);
    return true;
  } catch (e) {
    console.log(`FAIL  ${name}: ${e.message}`);
    return false;
  }
}

async function main() {
  const cfg = loadConfig();
  if (!cfg.openai.apiKey) { console.log('No OPENAI_API_KEY in .env yet. Add it, then run this again.'); return 1; }
  const envFile = path.join(cfg.root, '.env');
  const allow = String(process.env.ALLOW_AGENT_API_CALLS || (fs.existsSync(envFile) ? parseDotEnv(fs.readFileSync(envFile, 'utf8')).ALLOW_AGENT_API_CALLS : '') || '') === 'true';
  if (!allow && !process.stdout.isTTY) { console.log('Skipped: unattended runs need ALLOW_AGENT_API_CALLS=true in .env.'); return 0; }
  const llm = createOpenAI(cfg.openai);
  const results = [];
  results.push(await step(`chat + JSON mode (${cfg.openai.chatModel}, OPENAI_CHAT_MODEL)`, async () => {
    const r = await llm.chatJSON({ system: 'Return ONLY a JSON object {"ok": true, "lang": "<language of the user message>"}.', user: 'Hej, hör du mig?' });
    if (r.ok !== true) throw new Error(`unexpected answer ${JSON.stringify(r).slice(0, 200)}`);
    return `answered ${JSON.stringify(r)}`;
  }));
  results.push(await step(`transcription (${cfg.openai.transcribeModel}, OPENAI_TRANSCRIBE_MODEL)`, async () => {
    const text = await llm.transcribe(makeWav(), { mimeType: 'audio/wav', prompt: 'Names that may appear: Jessica, DesignJoy.' });
    return `accepted the request (a tone, so the text is meaningless: ${JSON.stringify(text.slice(0, 60))})`;
  }));
  const all = process.argv.includes('--all');
  if (all || process.argv.includes('--tts')) {
    results.push(await step(`text-to-speech (${cfg.openai.ttsModel || 'automatic'}, OPENAI_TTS_MODEL)`, async () => `${(await llm.speak('Hello')).length} bytes of audio`));
    // The Realtime voice that replaces gpt-4o-mini-tts on 2027-01-06 (a few seconds of audio, fractions of a cent).
    const rt = createOpenAI({ ...cfg.openai, ttsModel: REALTIME_TTS_MODEL });
    results.push(await step(`Realtime voice (${REALTIME_TTS_MODEL}, used after 2027-01-06)`, async () => `${(await rt.speak('Hello, this is the new voice.')).length} bytes of WAV audio`));
  }
  if ((all || process.argv.includes('--search')) && cfg.openai.webSearch) {
    results.push(await step(`web lookup (${cfg.openai.searchModel}, OPENAI_SEARCH_MODEL)`, async () => {
      const r = await llm.webSearch({ instructions: 'Answer in one short sentence and cite your source.', input: 'What is the capital of Sweden?', contextSize: 'low' });
      if (!r.text) throw new Error('empty answer');
      return `${JSON.stringify(r.text.slice(0, 80))}, ${r.citations.length} source(s)`;
    }));
  }
  const ok = results.every(Boolean);
  console.log(ok ? '\nAll good: the app can talk to OpenAI.' : '\nSomething failed: see the message above (it names the .env setting to change). The server log may show a [openai] warning with details.');
  return ok ? 0 : 1;
}

if (require.main === module) main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
module.exports = { makeWav };
