'use strict';
// Loads configuration from environment variables and an optional .env file.
// Zero dependencies: a tiny .env parser (KEY=VALUE, # comments, optional quotes).

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function parseDotEnv(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const q = value[0];
    const close = q === '"' || q === "'" ? value.indexOf(q, 1) : -1;
    if (close > 0 && /^(\s+#.*)?\s*$/.test(value.slice(close + 1))) {
      // Quoted, optionally followed by a comment: WEB_SEARCH="off"  # costs money → off
      value = value.slice(1, close);
    } else {
      // Unquoted: " # comment" after the value is a comment (dotenv convention), so
      // "WEB_SEARCH=off  # costs money" means off. A '#' without a space before it stays (e.g. in a URL).
      value = value.replace(/\s+#.*$/, '');
    }
    out[key] = value;
  }
  return out;
}

function loadConfig(overrides = {}) {
  let fileEnv = {};
  const envPath = path.join(ROOT, '.env');
  if (fs.existsSync(envPath)) fileEnv = parseDotEnv(fs.readFileSync(envPath, 'utf8'));
  // The app's own .env wins over environment variables: a Windows-wide OPENAI_API_KEY set up for another
  // tool (an old or different key) silently overrode the key in .env and every call failed with "rejected
  // the API key" (owner, 2026-12-09). Environment variables still fill in what .env doesn't set.
  const env = { ...process.env, ...fileEnv, ...overrides };
  return {
    root: ROOT,
    port: Number(env.PORT || 8787),
    host: env.HOST || '127.0.0.1',
    dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
    appToken: env.APP_TOKEN || '',
    openai: {
      apiKey: env.OPENAI_API_KEY || '',
      baseUrl: (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
      // Router/compile/answer model. gpt-5-mini shuts down 2026-12-11; OpenAI's recommended replacement
      // is gpt-6.1-terra (Chat Completions + structured output; checked 2026-12-07, see docs/INSIGHTS.md).
      chatModel: env.OPENAI_CHAT_MODEL || 'gpt-6.1-terra',
      // Optional different model for answering questions / discussion. Defaults to chatModel.
      answerModel: env.OPENAI_ANSWER_MODEL || env.OPENAI_CHAT_MODEL || 'gpt-6.1-terra',
      // Optional cheaper model for the routing step only (which project/doc). Defaults to chatModel.
      routerModel: env.OPENAI_ROUTER_MODEL || env.OPENAI_CHAT_MODEL || 'gpt-6.1-terra',
      // Web lookups (OpenAI's built-in web_search tool, ~$0.01 per lookup). WEB_SEARCH=off disables them.
      searchModel: env.OPENAI_SEARCH_MODEL || 'gpt-6.2-astra',
      webSearch: !/^(off|false|0|no)$/i.test(String(env.WEB_SEARCH || 'on').trim()),
      searchCountry: env.WEB_SEARCH_COUNTRY || '',
      // gpt-4o-transcribe shuts down 2027-02-26; gpt-transcribe is the recommended replacement.
      transcribeModel: env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe',
      // Deadline per OpenAI request (seconds); a stalled connection then fails with Retry instead of hanging.
      timeoutMs: (Number(env.OPENAI_TIMEOUT_SECONDS) || 180) * 1000,
      transcribeTimeoutMs: (Number(env.OPENAI_TRANSCRIBE_TIMEOUT_SECONDS) || 300) * 1000,
      // Optional ISO-639-1 hint(s), comma-separated, e.g. "sv,en". Empty = auto-detect.
      transcribeLanguage: env.OPENAI_TRANSCRIBE_LANGUAGE || '',
      // Spoken replies (optional, off by default in the app's settings).
      // Empty = automatic: gpt-4o-mini-tts until its shutdown (2027-01-06), then gpt-realtime-2.1-mini (Realtime API).
      ttsModel: env.OPENAI_TTS_MODEL || '',
      ttsVoice: env.OPENAI_TTS_VOICE || 'alloy',
      // Optional OpenAI service tier for router/compile/answer calls: "fast" (= "priority") is faster and
      // steadier at peak times but billed at a premium. Empty = standard. See docs/INSIGHTS.md.
      serviceTier: String(env.OPENAI_SERVICE_TIER || '').trim().toLowerCase(),
    },
    // 'local' (default) or 'drive' (Google Drive, drive.file scope; needs GOOGLE_CLIENT_ID/SECRET).
    storage: (env.STORAGE || 'local').toLowerCase() === 'drive' ? 'drive' : 'local',
    google: {
      clientId: env.GOOGLE_CLIENT_ID || '',
      clientSecret: env.GOOGLE_CLIENT_SECRET || '',
      redirectUri: env.GOOGLE_REDIRECT_URI || `http://localhost:${Number(env.PORT || 8787)}/auth/google/callback`,
    },
    // A meeting-mode recording within this many minutes of the previous one (same session + project)
    // continues the same meeting section instead of starting a new one. 0 = every recording is its own.
    meetingContinueMinutes: env.MEETING_CONTINUE_MINUTES === undefined || env.MEETING_CONTINUE_MINUTES === '' ? 30 : Number(env.MEETING_CONTINUE_MINUTES),
    // Start the compile for the open (or only) document while the router runs; used only if the router
    // agrees. Saves ~2-3 s per voice message, costs one wasted compile call when it doesn't. Default on.
    speculativeCompile: !/^(off|false|0|no)$/i.test(String(env.SPECULATIVE_COMPILE || 'on').trim()),
    // Documents larger than this are sent to the compile step as outline + relevant sections only.
    maxDocCharsInContext: Number(env.MAX_DOC_CHARS_IN_CONTEXT || 40000),
    // PRICE_<MODEL>=in/out overrides for the spend estimate (server/usage.js).
    prices: Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('PRICE_'))),
  };
}

module.exports = { loadConfig, parseDotEnv, ROOT };
