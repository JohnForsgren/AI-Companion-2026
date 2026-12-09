'use strict';
// OpenAI spend estimate for the owner (his key has a hard monthly limit): every call's token counts,
// audio minutes, spoken characters and web searches are added up per calendar month and model in
// data/usage.json. Prices are ESTIMATES (USD) and can be overridden in .env (PRICE_<MODEL>=in/out per
// million tokens, e.g. PRICE_GPT_6_1_TERRA=0.5/2.5). The OpenAI dashboard remains the real bill.
const fs = require('fs');
const path = require('path');

// Per million tokens [input, output]; audio per minute; speech per million characters; search per call.
const DEFAULT_PRICES = {
  'gpt-6.1-terra': [0.5, 2.5],
  'gpt-6-luna': [0.05, 0.25],
  'gpt-6.2-astra': [8, 40],
  'gpt-5-mini': [0.25, 2],
};
const FALLBACK_TOKENS = [8, 40]; // unknown model: assume an expensive one, so the estimate errs high
const TRANSCRIBE_PER_MINUTE = 0.006;
const SPEECH_PER_MILLION_CHARS = 15;
const SEARCH_PER_CALL = 0.01;

const envKey = (model) => `PRICE_${String(model).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`;

// Fast mode (OPENAI_SERVICE_TIER=fast) is billed at a premium over standard rates; OpenAI doesn't publish one
// multiplier for all models, so the estimate assumes 2× (errs high). PRICE_<MODEL>_FAST overrides it.
const FAST_MULTIPLIER = 2;

function priceFor(model, env = {}) {
  const fast = / \(fast\)$/.exec(String(model));
  if (fast) {
    const o = env[envKey(model)];
    const m = o && /^\s*([\d.]+)\s*\/\s*([\d.]+)\s*$/.exec(o);
    if (m) return [Number(m[1]), Number(m[2])];
    return priceFor(String(model).slice(0, fast.index), env).map((x) => x * FAST_MULTIPLIER);
  }
  const o = env[envKey(model)];
  const m = o && /^\s*([\d.]+)\s*\/\s*([\d.]+)\s*$/.exec(o);
  if (m) return [Number(m[1]), Number(m[2])];
  const base = Object.keys(DEFAULT_PRICES).find((k) => model === k || String(model).startsWith(`${k}-`)); // dated snapshots
  return base ? DEFAULT_PRICES[base] : FALLBACK_TOKENS;
}

/** Estimated USD for one month's totals ({ model: { input, output, audioSeconds, speechChars, searches } }). */
function estimate(month, env = {}) {
  let usd = 0;
  for (const [model, u] of Object.entries(month || {})) {
    const [pin, pout] = priceFor(model, env);
    usd += ((u.input || 0) * pin + (u.output || 0) * pout) / 1e6;
    usd += ((u.audioSeconds || 0) / 60) * TRANSCRIBE_PER_MINUTE;
    usd += ((u.speechChars || 0) / 1e6) * SPEECH_PER_MILLION_CHARS;
    usd += (u.searches || 0) * SEARCH_PER_CALL;
  }
  return Math.round(usd * 10000) / 10000;
}

class UsageLog {
  constructor(dataDir, { env = {}, now = () => new Date() } = {}) {
    this.file = path.join(dataDir, 'usage.json');
    this.env = env;
    this.now = now;
    this.data = { months: {} };
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* new or unreadable: start fresh */ }
    if (!this.data || typeof this.data.months !== 'object') this.data = { months: {} };
    this.timer = null;
  }

  monthKey(d = this.now()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  /** evt: { model, input?, output?, audioSeconds?, speechChars?, searches? } */
  record(evt) {
    if (!evt || !evt.model) return;
    const month = (this.data.months[this.monthKey()] ||= {});
    const u = (month[evt.model] ||= { calls: 0, input: 0, output: 0, audioSeconds: 0, speechChars: 0, searches: 0 });
    u.calls += 1;
    for (const k of ['input', 'output', 'audioSeconds', 'speechChars', 'searches']) u[k] += Math.max(0, Number(evt[k]) || 0);
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.save(); }, 2000);
    if (this.timer.unref) this.timer.unref();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.warn(`[usage] could not save ${this.file}: ${e.message}`);
    }
  }

  summary() {
    const key = this.monthKey();
    const month = this.data.months[key] || {};
    return { month: key, estimateUsd: estimate(month, this.env), byModel: month, estimated: true };
  }
}

module.exports = { UsageLog, estimate, priceFor };
