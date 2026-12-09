'use strict';
// Session eval: a realistic stretch of use, message after message, on ONE workspace (VISION §2.5
// zero-friction switching between projects, §2.3 corrections of earlier messages, §2.6 "show me",
// to-dos ticked by voice). The single-message evals (eval-compile/-router/-answers) can't see bugs that
// only appear across turns: the client's current project travelling with the next message, a correction
// landing in the wrong project, a second project swallowing the first, a question answered from the wrong
// project. Each step is sent like the phone sends it: same sessionId, the project of the previous reply
// as the current project.
// Live mode needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env (about 2-4 cents per session on
// gpt-6.1-terra); otherwise it only validates the fixtures.
// --voice: every step is first spoken with OpenAI TTS and transcribed through the app's real
// /api/transcribe (with the current project's names as a spelling hint), so transcription errors count too
// (about +1 cent per session).
// Usage: node scripts/eval-session.js [sessionName ...] [--verbose] [--keep] [--voice]

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig, parseDotEnv } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');
const http = require('http');

const suite = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'sessions.json'), 'utf8'));
const INTENTS = ['capture', 'question', 'show', 'chat', 'navigate', 'reorganize', 'move', 'lookup', 'check_unsure', 'todos', 'undo', 'split', 'meeting'];

function validate(s = suite) {
  const names = new Set();
  for (const sess of s.sessions) {
    if (!sess.name || names.has(sess.name)) throw new Error(`Session needs a unique name: ${sess.name}`);
    names.add(sess.name);
    if (!Array.isArray(sess.steps) || !sess.steps.length) throw new Error(`${sess.name}: no steps`);
    for (const st of sess.steps) {
      if (!st.say || typeof st.say !== 'string') throw new Error(`${sess.name}: step without "say"`);
      if (st.intent && (!Array.isArray(st.intent) || !st.intent.every((i) => INTENTS.includes(i)))) throw new Error(`${sess.name}: bad intent in "${st.say.slice(0, 40)}"`);
      for (const k of ['docsHave', 'docsLack', 'replyHas']) for (const re of st[k] || []) new RegExp(re, 'i'); // throws on a bad pattern
      for (const c of [...(st.docChecks || []), ...(st.projectChecks || [])]) for (const re of [c.doc || c.project, ...(c.have || []), ...(c.lack || [])]) new RegExp(re, 'i');
      for (const re of [st.project, st.inDoc].filter(Boolean)) new RegExp(re, 'i');
    }
  }
}

/**
 * Score one step. `got` = { intent, projectName, reply, display, docs: [{ title, content }] }. Returns a
 * list of problems (empty = pass). All patterns are case-insensitive regular expressions.
 */
function scoreStep(st, got) {
  const problems = [];
  const rx = (p) => new RegExp(p, 'i');
  const docs = got.docs || [];
  const textOf = (titleRe) => docs.filter((d) => !titleRe || rx(titleRe).test(d.title)).map((d) => d.content).join('\n\n');
  if (st.intent && !st.intent.includes(got.intent)) problems.push(`intent ${got.intent} (expected ${st.intent.join('/')})`);
  if (st.project && !rx(st.project).test(got.projectName || '')) problems.push(`project "${got.projectName || 'none'}" (expected /${st.project}/)`);
  const where = st.inDoc ? ` (doc /${st.inDoc}/: ${docs.filter((d) => rx(st.inDoc).test(d.title)).map((d) => d.title).join(', ') || 'none'})` : '';
  const main = textOf(st.inDoc);
  for (const p of st.docsHave || []) if (!rx(p).test(main)) problems.push(`documents lack /${p}/${where}`);
  for (const p of st.docsLack || []) if (rx(p).test(main)) problems.push(`documents still have /${p}/${where}`);
  for (const c of st.projectChecks || []) {
    const ps = (got.projects || []).filter((x) => rx(c.project).test(x.name));
    if (!ps.length) { problems.push(`no project /${c.project}/`); continue; }
    const t = ps.flatMap((x) => x.docs.map((d) => d.content)).join('\n\n');
    for (const p of c.have || []) if (!rx(p).test(t)) problems.push(`project /${c.project}/ lacks /${p}/`);
    for (const p of c.lack || []) if (rx(p).test(t)) problems.push(`project /${c.project}/ has /${p}/`);
  }
  for (const c of st.docChecks || []) {
    const t = textOf(c.doc);
    for (const p of c.have || []) if (!rx(p).test(t)) problems.push(`doc /${c.doc}/ lacks /${p}/`);
    for (const p of c.lack || []) if (rx(p).test(t)) problems.push(`doc /${c.doc}/ has /${p}/`);
  }
  const said = `${got.reply || ''}\n${got.display ? `${got.display.title || ''}\n${got.display.markdown || ''}` : ''}`;
  for (const p of st.replyHas || []) if (!rx(p).test(said)) problems.push(`reply lacks /${p}/`);
  if (st.display && !got.display) problems.push('nothing shown on screen');
  return problems;
}

/** Every document of a project: [{ title, content }]. */
async function projectDocs(storage, projectId) {
  if (!projectId) return [];
  const p = await storage.getProject(projectId);
  const out = [];
  for (const d of p.docs) out.push({ title: `${p.name} / ${d.title}`, content: (await storage.getDoc(p.id, d.id)).content });
  return out;
}
const docsAsText = (docs) => docs.map((d) => `<!-- ${d.title} -->\n${d.content}`).join('\n\n');

/** POST raw audio to the app's /api/transcribe; returns the text. */
function transcribeVia(port, audio, projectId, token) {
  return new Promise((resolve, reject) => {
    const mime = audio.subarray(0, 4).toString('latin1') === 'RIFF' ? 'audio/wav' : 'audio/mpeg';
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/api/transcribe?sessionId=eval${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`, headers: { 'Content-Type': mime, 'Content-Length': audio.length, ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`transcribe ${res.statusCode}: ${body.slice(0, 200)}`));
        resolve(JSON.parse(body).text || '');
      });
    });
    req.on('error', reject);
    req.end(audio);
  });
}

async function runSession(sess, { verbose, keep, voice }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `aic-sess-${sess.name}-`));
  const config = loadConfig({ DATA_DIR: dataDir });
  const storage = new LocalStorage(config.dataDir);
  const llm = createOpenAI(config.openai);
  const agent = createAgent({ storage, llm, config });
  let server = null;
  let port = 0;
  if (voice) {
    const { createApp } = require('../server/server');
    server = http.createServer(createApp({ config, storage, llm, agent, google: null, localStorage: storage }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  }
  const { wer } = voice ? require('./e2e-voice') : {};
  const sessionId = `s-eval-${Date.now()}`;
  let projectId; // the client's current project: the project of the last reply
  let docId; // the client's open document, as public/app.js keeps it (focusDocId of the last reply, else the project's first doc)
  const steps = [];
  const specStats = {};
  try {
    for (const st of sess.steps) {
      const t0 = Date.now();
      let r;
      let heard = st.say;
      try {
        if (voice) heard = await transcribeVia(port, await llm.speak(st.say), projectId, config.appToken);
        r = await agent.handleMessage({ text: heard, source: 'voice', sessionId, projectId, docId, mode: st.mode, timeZone: 'Europe/Berlin' });
      } catch (e) {
        steps.push({ st, problems: [`error: ${e.message}`], ms: Date.now() - t0 });
        continue;
      }
      const ms = Date.now() - t0;
      if (r.projectId) projectId = r.projectId;
      if (r.focusDocId) docId = r.focusDocId;
      if (projectId) { const pd = (await storage.getProject(projectId)).docs; if (!pd.some((d) => d.id === docId)) docId = pd[0] ? pd[0].id : undefined; }
      if (r.speculative) specStats[r.speculative] = (specStats[r.speculative] || 0) + 1;
      const docs = await projectDocs(storage, r.projectId || projectId);
      const got = { intent: r.intent, projectName: r.projectName, reply: r.reply, display: r.display, docs };
      if (st.projectChecks) got.projects = await Promise.all((await storage.listProjects()).map(async (x) => ({ name: x.name, docs: await projectDocs(storage, x.id) })));
      const problems = scoreStep(st, got);
      if ((r.errors || []).length) problems.push(`errors: ${r.errors.map((e) => e.message || e).join('; ')}`);
      steps.push({ st, got, problems, ms, spec: r.speculative, edits: [...new Set((r.edits || []).map((e) => e.docTitle))].join('+'), ...(voice ? { heard, wer: wer(st.say, heard) } : {}) });
    }
    const projects = await storage.listProjects();
    const endProblems = [];
    if (sess.end && sess.end.projects != null && projects.length !== sess.end.projects) endProblems.push(`${projects.length} projects at the end (expected ${sess.end.projects}): ${projects.map((p) => p.name).join(', ')}`);
    let all = '';
    for (const p of projects) all += `${docsAsText(await projectDocs(storage, p.id))}\n\n`;
    return { name: sess.name, steps, specStats, endProblems, docs: all.trim(), usage: llm.usage(), dataDir };
  } finally {
    if (server) server.close();
    if (!keep) fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose');
  const keep = args.includes('--keep');
  const voice = args.includes('--voice');
  const names = args.filter((a) => !a.startsWith('--'));
  const chosen = names.length ? names.map((n) => suite.sessions.find((s) => s.name === n) || (() => { throw new Error(`No session "${n}"`); })()) : suite.sessions;
  let ok = true;
  for (const sess of chosen) {
    const r = await runSession(sess, { verbose, keep, voice });
    const passed = r.steps.filter((s) => !s.problems.length).length;
    console.log(`\n=== ${r.name}: ${passed}/${r.steps.length} steps${r.endProblems.length ? `, END: ${r.endProblems.join('; ')}` : ''}`);
    r.steps.forEach((s, i) => {
      const pass = !s.problems.length;
      console.log(`${pass ? 'PASS' : 'FAIL'} ${i + 1}. [${s.got ? s.got.intent : '?'} → ${s.got ? s.got.projectName : '?'}, ${s.ms} ms${s.spec ? `, spec ${s.spec}` : ''}${s.edits ? ` → ${s.edits}` : ''}] ${s.st.say.slice(0, 70)}${pass ? '' : `\n      → ${s.problems.join('; ')}`}${s.heard !== undefined && (verbose || !pass || s.wer > 0.1) ? `\n      heard (WER ${(s.wer * 100).toFixed(0)}%): ${s.heard}` : ''}${verbose || !pass ? `\n      reply: ${s.got ? String(s.got.reply || '').replace(/\s+/g, ' ').slice(0, 300) : ''}` : ''}`);
    });
    if (verbose || passed < r.steps.length || r.endProblems.length) console.log(`--- documents ---\n${r.docs}\n---`);
    console.log(`speculative compile: ${JSON.stringify(r.specStats || {})}`);
    for (const [m, u] of Object.entries(r.usage)) console.log(`tokens ${m}: ${u.calls} calls, ${u.input} in, ${u.output} out`);
    if (keep) console.log(`(data: ${r.dataDir})`);
    if (passed < r.steps.length || r.endProblems.length) ok = false;
  }
  return ok;
}

if (require.main === module) {
  validate();
  const cfg = loadConfig();
  const envFile = path.join(cfg.root, '.env');
  const allow = String(process.env.ALLOW_AGENT_API_CALLS || parseDotEnv(fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '').ALLOW_AGENT_API_CALLS || '') === 'true';
  if (!cfg.openai.apiKey || !allow) {
    console.log(`Session fixtures OK (${suite.sessions.length}). Live eval skipped: needs OPENAI_API_KEY and ALLOW_AGENT_API_CALLS=true in .env.`);
    process.exit(0);
  }
  main().then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e); process.exit(2); });
}

module.exports = { validate, scoreStep, suite };
