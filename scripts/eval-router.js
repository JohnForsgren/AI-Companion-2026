'use strict';
// Router eval: is each spoken message sent to the right project, document and intent? (VISION §2.4
// scoped context, §2.5 zero-friction project switching.) Seeds the workspace from
// test/fixtures/routing.json, routes every case with the real router prompt and model, and checks
// intent, project and targets. Only router calls (no compile), about 2k tokens per case.
// Live mode needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env; otherwise it only validates.
// Usage: node scripts/eval-router.js [--verbose]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig, parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent, findRef } = require('../server/agent');

const suite = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'routing.json'), 'utf8'));
const INTENTS = ['capture', 'question', 'show', 'chat', 'navigate', 'reorganize', 'move', 'lookup', 'check_unsure', 'todos', 'undo', 'split'];

function validate(s = suite) {
  const names = new Set(s.workspace.map((p) => p.name));
  for (const c of s.cases) {
    if (!c.text || !Array.isArray(c.intent) || !c.intent.every((i) => INTENTS.includes(i))) throw new Error(`Bad case: ${c.text}`);
    if (c.current && !names.has(c.current)) throw new Error(`Unknown current project "${c.current}"`);
    if (c.project && !['none', 'new'].includes(c.project) && !names.has(c.project)) throw new Error(`Unknown project "${c.project}"`);
    for (const a of c.also || []) if (a !== 'new' && !names.has(a)) throw new Error(`Unknown also-project "${a}"`);
    const p = s.workspace.find((x) => x.name === c.project);
    for (const t of c.targets || []) if (!p || !p.docs.some((d) => d.title === t)) throw new Error(`Unknown target "${t}" in ${c.project}`);
  }
}

/** Create the workspace's projects and documents (first listed = least recently updated). */
async function seed(storage, s = suite) {
  const ids = {};
  for (const p of s.workspace) {
    const proj = await storage.createProject({ name: p.name, description: p.description || '' });
    ids[p.name] = { id: proj.id, docs: {} };
    for (const d of p.docs) {
      const meta = await storage.createDoc(proj.id, { title: d.title, summary: d.summary || '', content: d.content });
      ids[p.name].docs[d.title] = meta.id;
    }
  }
  return ids;
}

/** Score one router decision against a case. Returns a list of problems (empty = pass). */
function scoreCase(c, decision, ids) {
  const problems = [];
  const d = decision || {};
  if (!c.intent.includes(d.intent)) problems.push(`intent ${d.intent} (expected ${c.intent.join('/')})`);
  const p = d.project || {};
  const byId = Object.entries(ids).find(([, v]) => v.id === p.id);
  const gotName = p.action === 'use' ? (byId ? byId[0] : `unknown id ${p.id}`) : p.action === 'create' ? 'new' : 'none';
  // Creating a project that already exists by name is the same as using it (resolveProject matches names).
  const createdExisting = p.action === 'create' && ids[String(p.name || '').trim()] ? String(p.name).trim() : null;
  if (c.project && gotName !== c.project && createdExisting !== c.project) problems.push(`project ${gotName}${p.name ? ` "${p.name}"` : ''} (expected ${c.project})`);
  if (c.targets && c.targets.length) {
    const proj = ids[c.project] || {};
    const want = c.targets.map((t) => (proj.docs || {})[t]);
    // Near-miss ids count as the agent repairs them (findRef), e.g. "reseanteckningar" → "resanteckningar".
    const items = Object.entries(proj.docs || {}).map(([title, id]) => ({ id, title }));
    const got = (Array.isArray(d.targets) ? d.targets : []).map((t) => t && t.docId && (findRef(items, String(t.docId), 'title') || {}).id).filter(Boolean);
    if (!want.some((w) => got.includes(w))) problems.push(`targets ${JSON.stringify(d.targets || [])} (expected ${c.targets.join(' or ')})`);
  }
  // A message for two projects names the other one(s) in alsoProjects; any other message must not.
  const also = (Array.isArray(d.alsoProjects) ? d.alsoProjects : []).filter((a) => a && a.project && ['use', 'create'].includes(a.project.action))
    .map((a) => (a.project.action === 'use' ? (Object.entries(ids).find(([, v]) => v.id === a.project.id) || [`unknown id ${a.project.id}`])[0] : ids[String(a.project.name || '').trim()] ? String(a.project.name).trim() : 'new'));
  const wantAlso = c.also || [];
  if (also.slice().sort().join('|') !== wantAlso.slice().sort().join('|')) problems.push(`alsoProjects [${also.join(', ')}] (expected [${wantAlso.join(', ')}])`);
  if (c.moveToProject) {
    const dest = d.moveTo && d.moveTo.projectId;
    if (dest !== (ids[c.moveToProject] || {}).id) problems.push(`moveTo ${JSON.stringify(d.moveTo)} (expected project ${c.moveToProject})`);
  }
  return problems;
}

async function runLive({ verbose }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-route-'));
  try {
    const config = loadConfig({ DATA_DIR: dataDir });
    const storage = new LocalStorage(config.dataDir);
    const llm = createOpenAI(config.openai);
    const agent = createAgent({ storage, llm, config });
    const ids = await seed(storage);
    const results = [];
    // A few at a time: routing reads the workspace only, so cases are independent.
    for (let i = 0; i < suite.cases.length; i += 6) {
      const batch = suite.cases.slice(i, i + 6);
      results.push(...await Promise.all(batch.map(async (c) => {
        const projectId = c.current ? ids[c.current].id : undefined;
        try {
          const decision = await agent.route({ text: c.text, conv: { turns: [] }, projectId });
          return { c, decision, problems: scoreCase(c, decision, ids) };
        } catch (e) {
          return { c, decision: null, problems: [`error: ${e.message}`] };
        }
      })));
    }
    for (const r of results) {
      const ok = !r.problems.length;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.c.text.slice(0, 80)}${ok ? '' : `\n      → ${r.problems.join('; ')}`}${verbose || !ok ? `\n      reason: ${(r.decision && r.decision.reason) || ''}` : ''}`);
    }
    const passed = results.filter((r) => !r.problems.length).length;
    console.log(`\n${passed}/${results.length} routing cases passed.`);
    for (const [m, u] of Object.entries(llm.usage())) console.log(`tokens ${m}: ${u.calls} calls, ${u.input} in, ${u.output} out`);
    return passed === results.length;
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  validate();
  const cfg = loadConfig();
  const envFile = path.join(cfg.root, '.env');
  const allow = String(process.env.ALLOW_AGENT_API_CALLS || parseDotEnv(fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '').ALLOW_AGENT_API_CALLS || '') === 'true';
  if (!cfg.openai.apiKey || !allow) {
    console.log(`Routing cases OK (${suite.cases.length}). Live eval skipped: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env.`);
    process.exit(0);
  }
  runLive({ verbose: process.argv.includes('--verbose') }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e); process.exit(2); });
}

module.exports = { validate, seed, scoreCase, suite };
