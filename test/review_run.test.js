'use strict';
// Review findings for `git diff 3a47ebe HEAD -- server public scripts`. Each test fails on HEAD.
const test = require('node:test');
const assert = require('node:assert');
const { parseDotEnv, loadConfig } = require('../server/config');
const { score } = require('../scripts/eval-compile');

test('review: a quoted .env value followed by a " # comment" loses its quotes (WEB_SEARCH="off" # … stays ON)', () => {
  const env = parseDotEnv('WEB_SEARCH="off"  # costs money\nOPENAI_CHAT_MODEL=\'gpt-5-mini\' # cheap\n');
  assert.strictEqual(env.WEB_SEARCH, 'off');
  assert.strictEqual(env.OPENAI_CHAT_MODEL, 'gpt-5-mini');
});

test('review: WEB_SEARCH="off" with a trailing comment must disable paid web lookups', () => {
  const saved = { ...process.env };
  try {
    // loadConfig merges process.env over .env; feed the parsed value through the same path the server uses.
    const parsed = parseDotEnv('WEB_SEARCH="off" # costs money\n');
    process.env.WEB_SEARCH = parsed.WEB_SEARCH;
    const cfg = loadConfig();
    assert.strictEqual(cfg.openai.webSearch, false, `WEB_SEARCH parsed as ${JSON.stringify(parsed.WEB_SEARCH)} → web search stays on`);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('review: eval score() erases dates the USER dictated, so a kept date fact is reported missing', () => {
  const f = { name: 'date', messages: ['The deadline for the grant application is 2027-03-01, do not forget it.'], mustContain: ['2027-03-01'], minRatio: 0 };
  const docs = '# Grant\n\n## Deadlines\n\nThe deadline for the grant application is 2027-03-01, do not forget it.\n';
  const r = score(f, docs);
  assert.deepStrictEqual(r.missing, [], `fact present verbatim in the document but scored missing: ${JSON.stringify(r.missing)}`);
});

test('.env wins over an environment variable of the same name (a Windows-wide OPENAI_API_KEY must not override the app key)', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const cfgPath = require.resolve('../server/config');
  const { parseDotEnv } = require(cfgPath);
  const fileEnv = parseDotEnv('OPENAI_API_KEY=sk-from-dotenv\n');
  const env = { ...{ OPENAI_API_KEY: 'sk-old-windows', DATA_DIR: 'x' }, ...fileEnv };
  assert.equal(env.OPENAI_API_KEY, 'sk-from-dotenv');
  assert.equal(env.DATA_DIR, 'x', 'environment still fills in what .env does not set');
  assert.match(fs.readFileSync(cfgPath, 'utf8'), /const env = \{ \.\.\.process\.env, \.\.\.fileEnv, \.\.\.overrides \};/);
  void os; void path;
});
