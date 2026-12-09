'use strict';
// Owner feedback → git. The owner tests the app by TALKING to it about the app itself (project "AI
// companion"): what he sees, what's missing, what he pictures. Those sessions are both a real-use test and a
// product spec, so they belong in the repo where coding agents read them (owner request 2026-12-09).
// This copies that project's documents and every message of the sessions that touched it (verbatim, with
// the app's reply where the conversation log still has it) into docs/owner-feedback/<project id>/.
// Only the feedback project: the owner's other projects stay in data/ and are never committed.
// Safe to run any time; it only rewrites its own output files.
// Usage: node scripts/export-feedback.js [--data data] [--out docs/owner-feedback] [--project "AI companion"]

const fs = require('fs');
const path = require('path');

function arg(args, name, def) { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; }
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Projects whose name matches (case-, space- and dash-insensitive): "AI companion", "AI-Companion", "ai companion feedback". */
function findProjects(dataDir, wanted) {
  const dir = path.join(dataDir, 'projects');
  if (!fs.existsSync(dir)) return [];
  const key = (s) => String(s || '').toLowerCase().replace(/[\s_-]+/g, '');
  return fs.readdirSync(dir).map((id) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, id, 'project.json'), 'utf8')); } catch { return null; }
  }).filter((p) => p && key(p.name).includes(key(wanted)));
}

function exportProject(dataDir, outRoot, p) {
  const pdir = path.join(dataDir, 'projects', p.id);
  const out = path.join(outRoot, p.id);
  fs.mkdirSync(path.join(out, 'documents'), { recursive: true });
  fs.mkdirSync(path.join(out, 'sessions'), { recursive: true });
  const written = [];
  for (const d of p.docs || []) {
    const f = path.join(pdir, 'docs', `${d.id}.md`);
    if (!fs.existsSync(f)) continue;
    fs.writeFileSync(path.join(out, 'documents', `${d.id}.md`), fs.readFileSync(f, 'utf8'));
    written.push(`documents/${d.id}.md`);
  }
  // Sessions that touched this project, then ALL their messages (some were chat/tests, not routed here).
  const projT = fs.existsSync(path.join(pdir, 'transcripts')) ? fs.readdirSync(path.join(pdir, 'transcripts')).flatMap((f) => readJsonl(path.join(pdir, 'transcripts', f))) : [];
  const sessions = new Set(projT.map((e) => e.sessionId).filter(Boolean));
  const globalDir = path.join(dataDir, 'transcripts');
  const byDate = {};
  for (const f of fs.existsSync(globalDir) ? fs.readdirSync(globalDir).sort() : []) {
    for (const e of readJsonl(path.join(globalDir, f))) {
      if (e.source === 'voice-raw' || !sessions.has(e.sessionId) || !String(e.text || '').trim()) continue;
      (byDate[f.replace(/\.jsonl$/, '')] = byDate[f.replace(/\.jsonl$/, '')] || []).push(e);
    }
  }
  const convs = {};
  for (const s of sessions) {
    const f = path.join(dataDir, 'conversations', `${String(s).replace(/[^\w.-]/g, '_')}.json`);
    try { convs[s] = JSON.parse(fs.readFileSync(f, 'utf8')).turns || []; } catch { convs[s] = []; }
  }
  const replyTo = (e) => {
    const t = convs[e.sessionId] || [];
    const i = t.findIndex((x) => x.role === 'user' && norm(x.text) === norm(e.text));
    const a = i >= 0 ? t.slice(i + 1).find((x) => x.role === 'assistant') : null;
    return a && t.indexOf(a) === i + 1 ? a.text : null;
  };
  for (const [date, entries] of Object.entries(byDate)) {
    const lines = [`# ${p.name}: owner session ${date}`, '', `Exported by scripts/export-feedback.js. The owner's messages verbatim (as transcribed), each followed by the app's reply when the conversation log still has it.`, ''];
    entries.forEach((e, n) => {
      const time = String(e.ts || '').slice(11, 16);
      lines.push(`## ${n + 1}. ${time} UTC · ${e.source || 'message'}`, '', String(e.text).trim(), '');
      const r = replyTo(e);
      if (r) lines.push(`> **App:** ${String(r).trim().replace(/\n/g, '\n> ')}`, '');
    });
    fs.writeFileSync(path.join(out, 'sessions', `${date}.md`), lines.join('\n'));
    written.push(`sessions/${date}.md`);
  }
  return { out, written };
}

function main() {
  const args = process.argv.slice(2);
  const dataDir = path.resolve(arg(args, '--data', path.join(__dirname, '..', 'data')));
  const outRoot = path.resolve(arg(args, '--out', path.join(__dirname, '..', 'docs', 'owner-feedback')));
  const wanted = arg(args, '--project', 'AI companion');
  const projects = findProjects(dataDir, wanted);
  if (!projects.length) { console.log(`No project named like "${wanted}" in ${dataDir}. Nothing exported.`); return; }
  for (const p of projects) {
    const r = exportProject(dataDir, outRoot, p);
    console.log(`${p.name} → ${path.relative(process.cwd(), r.out) || r.out}: ${r.written.join(', ')}`);
  }
}

if (require.main === module) main();
module.exports = { findProjects, exportProject };
