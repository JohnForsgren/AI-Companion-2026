'use strict';
// Live latency A/B for the message path: the same short voice-style messages, sent one after another into
// a seeded project with a document open, once with SPECULATIVE_COMPILE on and once off. Prints the time
// per message, whether the speculative compile was used, the edits and the token use of each mode.
// Live only: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env (~$0.02–0.05 per run on terra).
// Usage: node scripts/measure-latency.js [--rounds 1] [--only on|off] [--tier fast]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig, parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');

// open = the document the user has open while saying it. The last two go elsewhere on purpose (another
// doc; a question), so the cost of a discarded speculation shows up too.
const MESSAGES = [
  { open: 'Marketing', text: 'For the launch we should also try TikTok, short videos showing the app in use.' },
  { open: 'Marketing', text: 'Budget for ads is around 500 euros a month to start with.' },
  { open: 'Marketing', text: 'Actually make that 400 euros, not 500.' },
  { open: 'Marketing', text: 'Anna will handle the influencer contacts, she knows three people in Stockholm.' },
  { open: 'Marketing', text: 'We could do a launch event at the café on Götgatan, maybe in March.' },
  { open: 'Marketing', text: 'The backend should move to Postgres before launch, SQLite will not scale.' },
  { open: 'Marketing', text: 'What did we decide about the ad budget?' },
];

async function seed(storage) {
  const p = await storage.createProject({ name: 'DesignJoy', description: 'An app that turns sketches into finished designs' });
  const docs = {
    Marketing: await storage.createDoc(p.id, { title: 'Marketing', content: '# Marketing\n\n## Channels\n\n- Instagram posts twice a week\n\n## Audience\n\n- Hobby designers, 20–35\n' }),
    Tech: await storage.createDoc(p.id, { title: 'Tech', content: '# Tech\n\n## Stack\n\n- Node.js server\n- SQLite for now\n' }),
  };
  return { p, docs };
}

async function runMode(on, tier) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `aic-lat-${on ? 'on' : 'off'}-`));
  const config = loadConfig({ DATA_DIR: dataDir, SPECULATIVE_COMPILE: on ? 'on' : 'off', ...(tier ? { OPENAI_SERVICE_TIER: tier } : {}) });
  const storage = new LocalStorage(config.dataDir);
  const llm = createOpenAI(config.openai);
  const agent = createAgent({ storage, llm, config });
  const { p, docs } = await seed(storage);
  const sessionId = `s-lat-${on ? 'on' : 'off'}-${Date.now()}`;
  const rows = [];
  for (const m of MESSAGES) {
    const t0 = Date.now();
    const r = await agent.handleMessage({ text: m.text, sessionId, projectId: p.id, docId: docs[m.open].id });
    rows.push({ timings: r.timings, ms: Date.now() - t0, intent: r.intent, spec: r.speculative || '-', edits: [...new Set(r.edits.map((e) => `${e.docTitle} › ${e.heading}`))].join(', ') || '-', reply: r.reply, errors: r.errors });
  }
  const finalDocs = {};
  for (const [k, d] of Object.entries(docs)) finalDocs[k] = (await storage.getDoc(p.id, d.id)).content;
  fs.rmSync(dataDir, { recursive: true, force: true });
  return { rows, usage: llm.usage(), finalDocs };
}

async function main() {
  const args = process.argv.slice(2);
  const rounds = Number(args[args.indexOf('--rounds') + 1]) || 1;
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
  const env = parseDotEnv(fs.existsSync(path.join(__dirname, '..', '.env')) ? fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8') : '');
  if (!/^true$/i.test(String(env.ALLOW_AGENT_API_CALLS || process.env.ALLOW_AGENT_API_CALLS || ''))) {
    console.log('Live mode needs ALLOW_AGENT_API_CALLS=true and OPENAI_API_KEY in .env.');
    process.exit(2);
  }
  const modes = only ? [only === 'on'] : [true, false];
  const tier = args.includes('--tier') ? args[args.indexOf('--tier') + 1] : '';
  const totals = {};
  for (let round = 0; round < rounds; round++) {
    for (const on of modes) {
      const label = `${on ? 'speculation ON' : 'speculation OFF'}${tier ? ` · tier ${tier}` : ''}`;
      const r = await runMode(on, tier);
      console.log(`\n=== ${label} (round ${round + 1}) ===`);
      r.rows.forEach((x, i) => console.log(`${String(i + 1).padStart(2)}. ${String(x.ms).padStart(6)} ms  ${x.intent.padEnd(8)} spec=${x.spec.padEnd(9)} ${x.edits}${x.errors.length ? `  ERRORS: ${x.errors.join('; ')}` : ''}\n      reply: ${x.reply}`));
      const capture = r.rows.filter((x) => x.intent === 'capture');
      const avg = (a) => Math.round(a.reduce((s, x) => s + x.ms, 0) / Math.max(a.length, 1));
      console.log(`avg capture ${avg(capture)} ms over ${capture.length}; avg all ${avg(r.rows)} ms`);
      for (const [m, u] of Object.entries(r.usage)) console.log(`tokens ${m}: ${u.calls} calls, ${u.input} in, ${u.output} out`);
      if (args.includes('--docs')) for (const [k, c] of Object.entries(r.finalDocs)) console.log(`--- ${k} ---\n${c}`);
      (totals[label] = totals[label] || []).push(...capture.map((x) => x.ms));
    }
  }
  console.log('\nSUMMARY');
  for (const [k, a] of Object.entries(totals)) {
    const s = [...a].sort((x, y) => x - y);
    console.log(`${k}: n=${a.length} mean ${Math.round(a.reduce((x, y) => x + y, 0) / a.length)} ms, median ${s[Math.floor(s.length / 2)]} ms`);
  }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { MESSAGES };
