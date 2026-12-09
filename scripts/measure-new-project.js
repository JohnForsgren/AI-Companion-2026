'use strict';
// Live latency of the slowest common path: a message that starts a NEW project (nothing open, a few
// unrelated projects exist). Prints each step's time (result.timings) so the slow step is visible.
// Live only: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env (~$0.01–0.02 per run).
// --open: send each message with another project's document open (as the phone does after a reply).
// Usage: node scripts/measure-new-project.js [--rounds 1] [--tier fast] [--spec on|off] [--open] [--docs]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig, parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');

const MESSAGES = [
  'New idea: a podcast about Swedish design history, maybe ten episodes, I could interview old furniture designers.',
  'I want to plan a hiking trip to Kebnekaise in August with Erik and Sara, we need a tent and to book the mountain station.',
  'Jag funderar på att starta en liten keramikkurs hemma, kanske fyra personer per gång, tisdagkvällar.',
];

async function seed(storage) {
  const a = await storage.createProject({ name: 'DesignJoy', description: 'An app that turns sketches into finished designs' });
  const mkt = await storage.createDoc(a.id, { title: 'Marketing', content: '# Marketing\n\n## Channels\n\n- Instagram posts twice a week\n' });
  const b = await storage.createProject({ name: 'Fantasy novel', description: 'A fantasy story about Jessica' });
  await storage.createDoc(b.id, { title: 'Characters', content: '# Characters\n\n## Jessica\n\n- Grew up in Leeds\n' });
  return { projectId: a.id, docId: mkt.id };
}

async function main() {
  const args = process.argv.slice(2);
  const rounds = Number(args[args.indexOf('--rounds') + 1]) || 1;
  const tier = args.includes('--tier') ? args[args.indexOf('--tier') + 1] : '';
  const spec = args.includes('--spec') ? args[args.indexOf('--spec') + 1] : 'on';
  const env = parseDotEnv(fs.existsSync(path.join(__dirname, '..', '.env')) ? fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8') : '');
  if (!/^true$/i.test(String(env.ALLOW_AGENT_API_CALLS || process.env.ALLOW_AGENT_API_CALLS || ''))) {
    console.log('Live mode needs ALLOW_AGENT_API_CALLS=true and OPENAI_API_KEY in .env.');
    process.exit(2);
  }
  const all = [];
  let usage = {};
  for (let round = 0; round < rounds; round++) {
    for (const text of MESSAGES) {
      // A fresh workspace per message, so every message really starts a new project.
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-newp-'));
      const config = loadConfig({ DATA_DIR: dataDir, SPECULATIVE_COMPILE: spec, ...(tier ? { OPENAI_SERVICE_TIER: tier } : {}) });
      const storage = new LocalStorage(config.dataDir);
      const llm = createOpenAI(config.openai);
      const agent = createAgent({ storage, llm, config });
      const open = await seed(storage);
      const t0 = Date.now();
      const r = await agent.handleMessage({ text, sessionId: `s-newp-${Date.now()}`, ...(args.includes('--open') ? open : {}) });
      const ms = Date.now() - t0;
      all.push(ms);
      const steps = (r.timings || []).map((x) => `${x.ms}ms ${x.step}`).join(" | ");
      console.log(`\n${ms} ms  spec=${r.speculative || "-"}  ${r.intent} → ${r.projectName} › ${[...new Set(r.edits.map((e) => e.docTitle))].join(', ')}${r.errors.length ? `  ERRORS: ${r.errors.join('; ')}` : ''}\n  steps: ${steps}\n  reply: ${r.reply}`);
      if (args.includes('--docs')) for (const p of await storage.listProjects()) for (const d of (await storage.getProject(p.id)).docs) if (!['Marketing', 'Characters'].includes(d.title)) console.log(`--- ${p.name} › ${d.title} ---\n${(await storage.getDoc(p.id, d.id)).content}`);
      for (const [m, u] of Object.entries(llm.usage())) { usage[m] = usage[m] || { calls: 0, input: 0, output: 0 }; usage[m].calls += u.calls; usage[m].input += u.input; usage[m].output += u.output; }
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }
  const s = [...all].sort((x, y) => x - y);
  console.log(`\nSUMMARY new-project messages (speculation ${spec}${args.includes('--open') ? ', another project open' : ''}): n=${all.length} mean ${Math.round(all.reduce((x, y) => x + y, 0) / all.length)} ms, median ${s[Math.floor(s.length / 2)]} ms`);
  for (const [m, u] of Object.entries(usage)) console.log(`tokens ${m}: ${u.calls} calls, ${u.input} in, ${u.output} out`);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { MESSAGES };
