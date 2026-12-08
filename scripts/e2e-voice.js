'use strict';
// Real end-to-end voice test: the whole path a phone recording takes, against the real OpenAI API.
//   fixture text → OpenAI text-to-speech (stands in for the user's voice) → POST /api/transcribe (the
//   app's real HTTP server, in-process) → POST /api/message (router + compile) → project documents
//   → POST /api/speak on the reply (spoken answer).
// Reports the transcription word error rate per message (against what was "said"), the compile score
// (same scorer as scripts/eval-compile.js) and token use.
//
// Costs real money (TTS + transcription + chat, about $0.01–0.03 per fixture), so it only runs with
// OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env.
// Usage: node scripts/e2e-voice.js [fixtureName ...] [--keep]
//   default fixtures: story-character-en, unsure-facts-sv (one English, one Swedish).

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { loadConfig, parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');
const { createApp } = require('../server/server');
const { score, fixtures } = require('./eval-compile');

/** Normalized words for WER: lower case, letters/digits only (punctuation and case don't count). */
const wordsOf = (s) => (String(s).toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) || []);

/** Word error rate (Levenshtein over words) of `hyp` against `ref`. */
function wer(ref, hyp) {
  const r = wordsOf(ref);
  const h = wordsOf(hyp);
  if (!r.length) return h.length ? 1 : 0;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length] / r.length;
}

async function request(port, method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { ...(data && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}), ...headers, ...(data ? { 'Content-Length': data.length } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const type = String(res.headers['content-type'] || '');
        let json = null;
        if (type.includes('json')) try { json = JSON.parse(buf.toString('utf8')); } catch { /* not json */ }
        if (res.statusCode >= 400) return reject(new Error(`${method} ${pathname} → ${res.statusCode}: ${buf.toString('utf8').slice(0, 300)}`));
        resolve({ status: res.statusCode, type, json, buf });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function runFixture(f, { keep }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `aic-e2e-${f.name}-`));
  const config = loadConfig({ DATA_DIR: dataDir, HOST: '127.0.0.1' });
  const storage = new LocalStorage(config.dataDir);
  const llm = createOpenAI(config.openai);
  const agent = createAgent({ storage, llm, config });
  const server = http.createServer(createApp({ config, storage, llm, agent, google: null, localStorage: storage }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const auth = config.appToken ? { Authorization: `Bearer ${config.appToken}` } : {};
  const sessionId = `s-e2e-${Date.now()}`;
  let projectId;
  const perMessage = [];
  let lastReply = '';
  try {
    for (const said of f.messages) {
      const t0 = Date.now();
      const audio = await llm.speak(said); // the "user's voice"
      const mime = audio.subarray(0, 4).toString('latin1') === 'RIFF' ? 'audio/wav' : 'audio/mpeg';
      const t1 = Date.now();
      const tr = await request(port, 'POST', `/api/transcribe?sessionId=${sessionId}${projectId ? `&projectId=${projectId}` : ''}`, audio, { 'Content-Type': mime, ...auth });
      const heard = tr.json.text;
      const t2 = Date.now();
      const msg = await request(port, 'POST', '/api/message', { text: heard, source: 'voice', sessionId, projectId, clientMsgId: `e2e-${Date.now()}-${perMessage.length}` }, auth);
      const t3 = Date.now();
      projectId = msg.json.projectId || projectId;
      lastReply = msg.json.reply || '';
      perMessage.push({ wer: wer(said, heard), heard, ttsMs: t1 - t0, transcribeMs: t2 - t1, compileMs: t3 - t2, reply: lastReply });
    }
    // The spoken answer (what the phone plays back).
    let speakBytes = 0;
    if (lastReply) speakBytes = (await request(port, 'POST', '/api/speak', { text: lastReply.slice(0, 300) }, auth)).buf.length;
    let docsText = '';
    for (const p of await storage.listProjects()) for (const d of p.docs) docsText += `\n\n<!-- ${p.name} / ${d.title} -->\n${(await storage.getDoc(p.id, d.id)).content}`;
    // Score against what was actually SAID (the fixture), so transcription errors count too.
    const s = score(f, docsText);
    return { name: f.name, ...s, perMessage, speakBytes, docsText, usage: llm.usage(), dataDir };
  } finally {
    server.close();
    if (!keep) fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const keep = args.includes('--keep');
  const names = args.filter((a) => !a.startsWith('--'));
  const chosen = (names.length ? names : ['story-character-en', 'unsure-facts-sv']).map((n) => {
    const f = fixtures.find((x) => x.name === n);
    if (!f) throw new Error(`No fixture "${n}". Known: ${fixtures.map((x) => x.name).join(', ')}`);
    return f;
  });
  let pass = 0;
  for (const f of chosen) {
    const r = await runFixture(f, { keep });
    if (r.pass) pass++;
    console.log(`\n=== ${r.name}: ${r.pass ? 'PASS' : 'FAIL'}  ratio=${r.ratio.toFixed(2)}${r.missing.length ? `  missing=${JSON.stringify(r.missing)}` : ''}${r.leaked.length ? `  leaked=${JSON.stringify(r.leaked)}` : ''}${r.unsureWrong.length ? `  unsureWrong=${JSON.stringify(r.unsureWrong)}` : ''}${r.markWrong.length ? `  tentativeWrong=${JSON.stringify(r.markWrong)}` : ''}`);
    r.perMessage.forEach((m, i) => console.log(`  msg ${i + 1}: WER ${(m.wer * 100).toFixed(1)}%  tts ${m.ttsMs} ms, transcribe ${m.transcribeMs} ms, message ${m.compileMs} ms\n    heard: ${m.heard}\n    reply: ${m.reply}`));
    console.log(`  spoken reply: ${r.speakBytes} bytes`);
    console.log(r.docsText.trim());
    for (const [m, u] of Object.entries(r.usage)) console.log(`  tokens ${m}: ${u.calls} calls, ${u.input} in, ${u.output} out`);
    if (keep) console.log(`  (data: ${r.dataDir})`);
  }
  console.log(`\n${pass}/${chosen.length} end-to-end fixtures passed.`);
  return pass === chosen.length;
}

if (require.main === module) {
  const cfg = loadConfig();
  const envFile = path.join(cfg.root, '.env');
  const allow = String(process.env.ALLOW_AGENT_API_CALLS || parseDotEnv(fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '').ALLOW_AGENT_API_CALLS || '') === 'true';
  if (!cfg.openai.apiKey || !allow) {
    console.log('End-to-end voice test skipped: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env.');
    process.exit(0);
  }
  main().then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.message || e); process.exit(2); });
}

module.exports = { wer, wordsOf };
