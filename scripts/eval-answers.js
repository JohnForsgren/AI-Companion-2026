'use strict';
// Answer eval: questions about a seeded workspace (test/fixtures/routing.json) through the full message
// path (router → answer/show/todos). An answer must come from the documents (mustContain, all; or
// mustContainAny, at least one), and must not invent (mustNotMatch: regexes, case-insensitive). Reply
// and on-screen display are checked together.
// Live mode needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env; about 3–6k tokens per case.
// Usage: node scripts/eval-answers.js [--verbose]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig, parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');
const { seed } = require('./eval-router');

const suite = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'answers.json'), 'utf8'));

function scoreAnswer(c, text) {
  const t = String(text).replace(/[\u2018\u2019]/g, "'"); // curly apostrophes: "can’t" = "can't"
  const problems = [];
  for (const fact of c.mustContain || []) if (!fact.split('|').some((a) => t.toLowerCase().includes(a.toLowerCase()))) problems.push(`missing "${fact}"`);
  if (c.mustContainAny && !c.mustContainAny.some((a) => t.toLowerCase().includes(a.toLowerCase()))) problems.push(`none of ${JSON.stringify(c.mustContainAny)}`);
  for (const re of c.mustNotMatch || []) if (new RegExp(re, 'iu').test(t)) problems.push(`invented/forbidden /${re}/`);
  return problems;
}

async function runLive({ verbose }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-answers-'));
  try {
    const config = loadConfig({ DATA_DIR: dataDir });
    const storage = new LocalStorage(config.dataDir);
    const llm = createOpenAI(config.openai);
    const agent = createAgent({ storage, llm, config });
    const ids = await seed(storage);
    const results = await Promise.all(suite.cases.map(async (c, i) => {
      try {
        const r = await agent.handleMessage({ text: c.text, sessionId: `s-ans-${i}`, projectId: c.current ? ids[c.current].id : undefined });
        const shown = `${r.reply || ''}\n${r.display ? `${r.display.title || ''}\n${r.display.markdown || ''}` : ''}`;
        // A question must not change the documents.
        const problems = scoreAnswer(c, shown);
        if (r.edits && r.edits.length) problems.push(`changed documents (${r.edits.map((e) => e.docTitle).join(', ')})`);
        return { c, r, shown, problems };
      } catch (e) {
        return { c, shown: '', problems: [`error: ${e.message}`] };
      }
    }));
    for (const x of results) {
      const ok = !x.problems.length;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${x.c.text}${ok ? '' : `  → ${x.problems.join('; ')}`}`);
      if (verbose || !ok) console.log(`      ${x.shown.replace(/\n/g, '\n      ')}`);
    }
    const passed = results.filter((x) => !x.problems.length).length;
    console.log(`\n${passed}/${results.length} answer cases passed.`);
    for (const [m, u] of Object.entries(llm.usage())) console.log(`tokens ${m}: ${u.calls} calls, ${u.input} in, ${u.output} out`);
    return passed === results.length;
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const cfg = loadConfig();
  const envFile = path.join(cfg.root, '.env');
  const allow = String(process.env.ALLOW_AGENT_API_CALLS || parseDotEnv(fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '').ALLOW_AGENT_API_CALLS || '') === 'true';
  if (!cfg.openai.apiKey || !allow) {
    console.log(`Answer cases OK (${suite.cases.length}). Live eval skipped: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env.`);
    process.exit(0);
  }
  runLive({ verbose: process.argv.includes('--verbose') }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e); process.exit(2); });
}

module.exports = { scoreAnswer, suite };
