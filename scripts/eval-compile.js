'use strict';
// Compile-quality evaluation: feeds realistic rambling speech (test/fixtures/speech.json) through the
// real agent pipeline and checks the core product rule "compile, never summarize":
//   - every mustContain fact survives in the project documents (case-insensitive, word-start match; see
//     hasFact: short facts must be whole words, so "Ben" isn't found in "benefits"; "a|b" lists alternatives),
//   - abandoned/corrected content (mustNotContain) is gone,
//   - document words / spoken words >= minRatio (catches summarizing) and <= maxRatio (default 1.3;
//     catches the same passage written into several documents, seen 2026-12-09 at 1.4-1.78).
//
// Live mode costs real OpenAI money: it only runs with OPENAI_API_KEY set AND ALLOW_AGENT_API_CALLS=true
// in .env (the owner's explicit opt-in). Without them, the fixtures are validated and the script exits 0.
// Usage: node scripts/eval-compile.js [fixtureName] [--keep]   (--keep prints the data dir for inspection)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');

const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'speech.json'), 'utf8'));
const words = (s) => (String(s).match(/[\p{L}\p{N}]+/gu) || []).length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Is `fact` in `text`? A fact must start at a word boundary. Its end:
 *  - a number may carry an ordinal ending ("14" → "14th", "14:e"), nothing else ("14" ≠ "140");
 *  - a word of 1–3 letters must end there ("Tom" ≠ "tomorrow", "Ben" ≠ "benefits", "bro" ≠ "bror");
 *  - a longer word may carry up to 4 more letters (inflections: "café" → "caféer", "frisör" → "frisörer").
 * "a|b|c" lists alternatives (e.g. "bro|bron|broar" for Swedish forms of a short word).
 */
function hasFact(text, fact) {
  return String(fact).split('|').some((alt) => {
    const a = alt.trim();
    if (!a) return false;
    const start = /^[\p{L}\p{N}]/u.test(a) ? '(?<![\\p{L}\\p{N}])' : '';
    let end = '';
    if (/[\p{N}]$/u.test(a)) end = '(?:st|nd|rd|th|e|:e)?(?![\\p{L}\\p{N}])';
    else if (/\p{L}$/u.test(a)) end = /^[\p{L}]{1,3}$/u.test(a) ? '(?![\\p{L}\\p{N}])' : '\\p{L}{0,4}(?![\\p{L}\\p{N}])';
    return new RegExp(start + esc(a) + end, 'iu').test(text);
  });
}

/** Text the scorer may look at: no eval separators, no agent-made date/time stamps (meeting headings). */
// (Stamps only in headings, e.g. "## 2026-12-14 10:30 · Team meeting": a date the user dictated stays.)
const scoringText = (docsText) => String(docsText).replace(/^<!--.*-->$/gm, '').replace(/^(#+ .*?)\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?/gm, '$1');

/** Content words only: no headings, {AI: …} notes, links/URLs or app markers ([prio: …], [tentative]). */
const contentText = (text) =>
  text
    .replace(/^#+ .*$/gm, '')
    .replace(/\{AI:[^}]*\}/g, '')
    .replace(/\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\[(?:prio:[^\]]*|tentative)\]/gi, '')
    .replace(/\[unsure:/gi, '[');

function validate() {
  for (const f of fixtures) {
    if (!f.name || !Array.isArray(f.messages) || !f.messages.length || !Array.isArray(f.mustContain)) throw new Error(`Bad fixture: ${f.name}`);
    const spoken = f.messages.join(' ');
    for (const fact of f.mustContain) if (!hasFact(spoken, fact)) throw new Error(`${f.name}: "${fact}" is not in the spoken text`);
    for (const fact of [...(f.mustOrder || []), ...(f.mustBeTentative || []), ...(f.mustNotBeTentative || []), ...(f.mustBeUnsure || [])]) if (!spoken.toLowerCase().includes(fact.toLowerCase())) throw new Error(`${f.name}: "${fact}" is not in the spoken text`);
  }
}

/** Score the documents of one project against a fixture. Exported for tests. */
function score(f, rawDocsText) {
  const docsText = scoringText(rawDocsText);
  const lower = docsText.toLowerCase();
  const missing = f.mustContain.filter((x) => !hasFact(docsText, x));
  const leaked = (f.mustNotContain || []).filter((x) => hasFact(docsText, x));
  // Compare against the user's content only (headings, AI notes, links and markers excluded).
  const body = contentText(docsText);
  const ratio = words(body) / Math.max(1, words(f.messages.join(' ')));
  // mustOrder: the LAST mention of each item must come in this order (e.g. after "reorder those features").
  const positions = (f.mustOrder || []).map((x) => lower.lastIndexOf(x.toLowerCase()));
  const orderOk = positions.every((pos, i) => pos >= 0 && (i === 0 || pos > positions[i - 1]));
  // VISION §2.3: tentative ideas must stay distinguishable from decided requirements ([tentative] marker
  // on the line that mentions them; decided ones must not carry it).
  const lines = docsText.split('\n');
  const lineOf = (x) => lines.filter((l) => l.toLowerCase().includes(x.toLowerCase())).pop() || '';
  const markWrong = [
    ...(f.mustBeTentative || []).filter((x) => !/\[tentative\]/i.test(lineOf(x))),
    ...(f.mustNotBeTentative || []).filter((x) => /\[tentative\]/i.test(lineOf(x))),
  ];
  // VISION §2.3: a fact the user was unsure about stays (never silently "corrected") and is marked
  // [unsure: …] on its line.
  // Any line that mentions it may carry the marker (a later to-do like "ask about X" restates it unmarked).
  const unsureWrong = (f.mustBeUnsure || []).filter((x) => !lines.some((l) => l.toLowerCase().includes(x.toLowerCase()) && /\[unsure:/i.test(l)));
  // Content the assistant looked up and the user asked to add must be marked as AI content with a source.
  // The source must be on the note itself (same line), not any URL somewhere else in the project.
  const aiNoteOk = !f.mustHaveAINote || lines.some((l) => /\{AI:[^}]*\}/.test(l) && /https?:\/\//.test(l));
  return { missing, leaked, ratio, orderOk, markWrong, unsureWrong, aiNoteOk, pass: !missing.length && !leaked.length && orderOk && !markWrong.length && !unsureWrong.length && aiNoteOk && ratio >= (f.minRatio ?? 0.4) && ratio <= (f.maxRatio ?? 1.3) };
}

async function runLive(filter, keep) {
  const results = [];
  const total = {};
  for (const f of fixtures.filter((x) => !filter || x.name === filter)) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `aic-eval-${f.name}-`));
    const config = loadConfig({ DATA_DIR: dataDir });
    const storage = new LocalStorage(config.dataDir);
    const llm = createOpenAI(config.openai);
    const agent = createAgent({ storage, llm, config });
    const sessionId = `s-eval-${Date.now()}`;
    let projectId;
    for (const text of f.messages) {
      const r = await agent.handleMessage({ text, sessionId, projectId, source: 'eval' });
      projectId = r.projectId || projectId;
    }
    for (const [m, u] of Object.entries(llm.usage())) {
      const t = (total[m] ||= { calls: 0, input: 0, output: 0 });
      t.calls += u.calls; t.input += u.input; t.output += u.output;
    }
    let docsText = '';
    for (const p of await storage.listProjects()) for (const d of p.docs) docsText += `\n\n<!-- ${p.name} / ${d.title} -->\n${(await storage.getDoc(p.id, d.id)).content}`;
    const s = score(f, docsText);
    results.push({ name: f.name, ...s });
    console.log(`\n=== ${f.name}: ${s.pass ? 'PASS' : 'FAIL'}  ratio=${s.ratio.toFixed(2)}${s.missing.length ? `  missing=${JSON.stringify(s.missing)}` : ''}${s.leaked.length ? `  leaked=${JSON.stringify(s.leaked)}` : ''}${s.orderOk ? '' : '  order=WRONG'}${s.markWrong.length ? `  tentativeWrong=${JSON.stringify(s.markWrong)}` : ''}${s.unsureWrong.length ? `  unsureWrong=${JSON.stringify(s.unsureWrong)}` : ''}${s.aiNoteOk ? '' : '  aiNote=MISSING'}${s.ratio > (f.maxRatio ?? 1.3) ? '  DUPLICATED (ratio too high)' : ''}`);
    console.log(docsText.trim());
    if (keep) console.log(`(data: ${dataDir})`);
    else fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} fixtures passed.`);
  for (const [m, t] of Object.entries(total)) console.log(`tokens ${m}: ${t.calls} calls, ${t.input} in, ${t.output} out`);
  return passed === results.length;
}

if (require.main === module) {
  validate();
  const cfg = loadConfig();
  const allow = String(process.env.ALLOW_AGENT_API_CALLS || require('../server/config').parseDotEnv(fs.existsSync(path.join(cfg.root, '.env')) ? fs.readFileSync(path.join(cfg.root, '.env'), 'utf8') : '').ALLOW_AGENT_API_CALLS || '') === 'true';
  if (!cfg.openai.apiKey || !allow) {
    console.log(`Fixtures OK (${fixtures.length}). Live eval skipped: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env.`);
    process.exit(0);
  }
  const args = process.argv.slice(2);
  runLive(args.find((a) => !a.startsWith('--')), args.includes('--keep')).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e); process.exit(2); });
}

module.exports = { score, validate, fixtures, hasFact };
