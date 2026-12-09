'use strict';
// Minimal OpenAI client (no SDK). fetch is injectable so tests can mock the API.

class OpenAIError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status >= 400 && status < 600 ? 502 : 500;
    this.upstreamStatus = status;
    this.body = body;
  }
}

/** A 400 that says a request parameter is unknown/unsupported/invalid (not a problem with the content). */
function isParamError(e) {
  if (!e || e.upstreamStatus !== 400) return false;
  const body = String(e.body || '');
  let param = '';
  let code = '';
  try { const err = JSON.parse(body).error || {}; param = err.param || ''; code = err.code || ''; } catch { /* raw */ }
  return Boolean(param) || /unknown_parameter|unsupported_parameter|unsupported_value|invalid_parameter/.test(code) || /(unknown|unrecognized|unsupported|invalid)[^.]{0,40}(parameter|field|argument)/i.test(body);
}

const LEGACY_TTS_MODEL = 'gpt-4o-mini-tts';
const REALTIME_TTS_MODEL = 'gpt-realtime-2.1-mini';
const TTS_SHUTDOWN = Date.UTC(2027, 0, 6); // gpt-4o-mini-tts / tts-1 shutdown (OpenAI deprecations page)
const isRealtimeModel = (m) => /realtime/i.test(String(m || ''));
// Voices the Realtime API accepts (fable, nova and onyx exist only for /audio/speech).
const REALTIME_VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);

/** Wrap raw 16-bit little-endian mono PCM in a WAV header (browsers play WAV natively). */
function pcmToWav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/**
 * Text as it should be SPOKEN: replies name places as "Characters › Jessica", which a voice reads as
 * "Characters greater than Jessica" (heard live with gpt-realtime-2.1-mini), so path arrows become a
 * pause; Markdown emphasis/heading marks are dropped.
 */
function speechText(text) {
  return String(text || '')
    .replace(/\s*[›»→]\s*/g, ', ')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function createOpenAI(cfg, fetchImpl = globalThis.fetch, opts = {}) {
  // Token usage per model since start (for cost estimates in evals/checks; never sent anywhere).
  const usageByModel = {};
  // opts.onUsage(evt) also gets every call (the server's monthly spend estimate, server/usage.js).
  const report = (evt) => { try { if (typeof opts.onUsage === 'function') opts.onUsage(evt); } catch { /* never breaks a call */ } };
  const addUsage = (model, u, extra = {}) => {
    if (!u || !model) return;
    const m = (usageByModel[model] ||= { calls: 0, input: 0, output: 0 });
    m.calls += 1;
    const input = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
    const output = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
    m.input += input;
    m.output += output;
    report({ model, input, output, ...extra });
  };
  const headers = () => {
    if (!cfg.apiKey) throw Object.assign(new Error('OPENAI_API_KEY is not set. Add it to .env and restart the server.'), { status: 503 });
    return { Authorization: `Bearer ${cfg.apiKey}` };
  };

  /** Turn an OpenAI error into a message the owner can act on. */
  function friendly(status, code, msg, pathname, model) {
    if (status === 401) return 'OpenAI rejected the API key. Check OPENAI_API_KEY in .env and restart the server.';
    if (code === 'insufficient_quota') return 'Your OpenAI account has no credit left. Add credit at platform.openai.com → Billing; your words are saved in Transcripts.';
    if (status === 429) return 'OpenAI is rate-limiting right now. Wait a minute and press Retry; your words are saved in Transcripts.';
    if (code === 'model_not_found' || (status === 404 && /model/i.test(msg))) return `The model "${model}" isn't available for this API key. Set another one in .env (${settingFor(pathname, model)}).`;
    if (status === 413 || /too large|maximum.*size/i.test(msg)) return 'That recording is too large for transcription. Shorter recordings, or segments, work.';
    if (status >= 500) return 'OpenAI is having problems right now. Press Retry in a moment; your words are saved in Transcripts.';
    return `OpenAI ${status}: ${String(msg).slice(0, 300)}`;
  }

  /** Which .env setting chose `model` for this endpoint (for "model not available" messages). */
  function settingFor(pathname, model) {
    if (pathname.includes('/audio/speech') || pathname.includes('/realtime')) return 'OPENAI_TTS_MODEL';
    if (pathname.includes('/audio/')) return 'OPENAI_TRANSCRIBE_MODEL';
    if (pathname.includes('/responses')) return 'OPENAI_SEARCH_MODEL';
    const names = [];
    if (model === cfg.chatModel) names.push('OPENAI_CHAT_MODEL');
    if (model === cfg.answerModel && model !== cfg.chatModel) names.push('OPENAI_ANSWER_MODEL');
    if (model === cfg.routerModel && model !== cfg.chatModel) names.push('OPENAI_ROUTER_MODEL');
    return names.join(' / ') || 'OPENAI_CHAT_MODEL / OPENAI_ANSWER_MODEL / OPENAI_ROUTER_MODEL';
  }

  /** The model a request asks for (JSON body or multipart form), for error messages. */
  function modelOf(init) {
    try {
      if (typeof init.body === 'string') return JSON.parse(init.body).model || '';
      if (init.body && typeof init.body.get === 'function') return String(init.body.get('model') || '');
    } catch { /* not JSON */ }
    return '';
  }

  // A stalled connection must not block a message for minutes: each attempt has a deadline
  // (transcribing a 10-minute segment can legitimately take a while, so audio gets longer).
  const timeoutFor = (pathname) => (pathname.includes('/audio/transcriptions') ? cfg.transcribeTimeoutMs || 300000 : cfg.timeoutMs || 180000);

  async function call(pathname, init, attempt = 0, binary = false) {
    let res;
    const ms = timeoutFor(pathname);
    try {
      res = await fetchImpl(`${cfg.baseUrl}${pathname}`, { ...init, signal: AbortSignal.timeout(ms) });
    } catch (e) {
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        // Not retried: the request may still be running at OpenAI, and a retry would wait just as long.
        throw new OpenAIError(`OpenAI didn't answer within ${Math.round(ms / 1000)} s. Press Retry; your words are saved in Transcripts.`, 504);
      }
      if (attempt < 2) return call(pathname, init, attempt + 1, binary);
      throw new OpenAIError(`Could not reach OpenAI (${e.message}). Check the internet connection; your words are saved in Transcripts.`, 0);
    }
    if (res.ok && binary) return Buffer.from(await res.arrayBuffer());
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      let code = '';
      try {
        const err = JSON.parse(text).error || {};
        msg = err.message || text;
        code = err.code || err.type || '';
      } catch {
        /* keep raw */
      }
      // Retry only transient problems (rate limit, server errors), never an empty account.
      if ((res.status === 429 || res.status >= 500) && code !== 'insufficient_quota' && attempt < 2) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        return call(pathname, init, attempt + 1, binary);
      }
      const e = new OpenAIError(friendly(res.status, code, msg, pathname, modelOf(init)), res.status, text);
      e.code = code || undefined;
      throw e;
    }
    return text;
  }

  /**
   * Transcribe an audio Buffer. `prompt` carries names/terms to spell correctly.
   * gpt-transcribe (current) takes `prompt` + `languages`; the older gpt-4o and whisper models take
   * `prompt` + `language` + response_format=json. Both return JSON with `text`.
   */
  async function transcribe(audio, { mimeType = 'audio/webm', filename, prompt, language } = {}) {
    const model = cfg.transcribeModel;
    const legacy = /^(gpt-4o|whisper)/.test(model);
    const ext = (mimeType.split('/')[1] || 'webm').split(';')[0].replace('x-', '').replace('mpeg', 'mp3');
    const langs = String(language || cfg.transcribeLanguage || '').split(',').map((x) => x.trim()).filter(Boolean);
    const build = (minimal) => {
      const form = new FormData();
      form.append('file', new Blob([audio], { type: mimeType }), filename || `speech.${ext}`);
      form.append('model', model);
      if (minimal) return form; // only the required fields
      if (prompt && !/diarize/.test(model)) form.append('prompt', String(prompt).slice(0, 800));
      if (legacy) {
        if (langs[0]) form.append('language', langs[0]);
        form.append('response_format', 'json');
      } else {
        for (const l of langs) form.append('languages[]', l);
      }
      return form;
    };
    let text;
    try {
      text = await call('/audio/transcriptions', { method: 'POST', headers: headers(), body: build(false) });
    } catch (e) {
      // Never verified against the real API: if an optional field is rejected, transcribe without the
      // optional fields rather than failing every recording (slightly worse name spelling at worst).
      if (!isParamError(e)) throw e;
      console.warn(`[openai] transcription rejected an optional field (${String(e.body || '').slice(0, 200)}); retrying with only file + model.`);
      text = await call('/audio/transcriptions', { method: 'POST', headers: headers(), body: build(true) });
    }
    const json = JSON.parse(text);
    // Newer transcription models report tokens or seconds; otherwise estimate from the size (~32 kbit/s Opus, so MP3/WAV err high).
    const u = json.usage || {};
    report({ model, input: u.input_tokens, output: u.output_tokens, audioSeconds: u.type === 'duration' ? u.seconds : (u.input_tokens ? 0 : Math.round((audio.length || 0) / 4000)) });
    return json.text || '';
  }

  /** Chat completion that must return a JSON object. Returns the parsed object. */
  async function chatJSON({ system, user, model }) {
    const body = {
      model: model || cfg.chatModel,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      // OPENAI_SERVICE_TIER=fast: OpenAI's Fast mode (formerly "priority"), faster and steadier at peak
      // times, billed at a premium. Only for these interactive calls (router, compile, answers).
      ...(cfg.serviceTier ? { service_tier: cfg.serviceTier } : {}),
    };
    const send = (b) => call('/chat/completions', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(b),
    });
    let text;
    try {
      try {
        text = await send(body);
      } catch (e) {
        // A tier the model or account doesn't offer: the same call on the standard tier (never fail for it).
        if (!body.service_tier || !isParamError(e) || !/service_tier/i.test(String(e.body || ''))) throw e;
        console.warn(`[openai] ${body.model} rejected service_tier=${body.service_tier}; using the standard tier.`);
        delete body.service_tier;
        text = await send(body);
      }
    } catch (e) {
      // JSON mode not supported by the configured model: the prompts demand JSON anyway, and the parser
      // below extracts the object, so retry once without it.
      if (!isParamError(e) || !/response_format|json/i.test(String(e.body || ''))) throw e;
      console.warn(`[openai] ${body.model} rejected response_format=json_object; retrying without it.`);
      const { response_format: _drop, ...rest } = body;
      text = await send(rest);
    }
    const json = JSON.parse(text);
    // Fast-mode tokens cost more: logged under "<model> (fast)" so the spend estimate prices them apart.
    const fast = /^(fast|priority)$/i.test(String(json.service_tier || ''));
    addUsage(`${json.model || body.model}${fast ? ' (fast)' : ''}`, json.usage);
    const content = json.choices?.[0]?.message?.content || '';
    const parsed = extractJSONObject(content);
    if (parsed) return parsed;
    throw new OpenAIError('Model did not return valid JSON', 0, content);
  }

  /**
   * Text-to-speech for spoken replies. Returns an audio Buffer: MP3 from /audio/speech, or WAV (PCM16,
   * 24 kHz, mono) from the Realtime API. OpenAI shuts the /audio/speech models (gpt-4o-mini-tts, tts-1)
   * down on 2027-01-06 and names gpt-realtime-2.1-mini (Realtime API only, no /audio/speech) as the
   * replacement. So: OPENAI_TTS_MODEL decides; without it, gpt-4o-mini-tts until the shutdown date and the
   * Realtime model after it, and a "model not found" from /audio/speech falls back to Realtime once.
   */
  async function speak(text) {
    const input = speechText(text).slice(0, 4000);
    if (!input) throw Object.assign(new Error('Nothing to say'), { status: 400 });
    const now = typeof cfg.now === 'function' ? cfg.now() : Date.now();
    const model = cfg.ttsModel || (now >= TTS_SHUTDOWN ? REALTIME_TTS_MODEL : LEGACY_TTS_MODEL);
    report({ model, speechChars: input.length });
    if (isRealtimeModel(model)) return realtimeSpeak(input, model);
    try {
      return await call('/audio/speech', {
        method: 'POST',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, voice: cfg.ttsVoice || 'alloy', input, response_format: 'mp3' }),
      }, 0, true);
    } catch (e) {
      const gone = e.code === 'model_not_found' || e.upstreamStatus === 404 || (e.upstreamStatus === 400 && /deprecat|shut ?down|no longer/i.test(String(e.body || '')));
      if (cfg.ttsModel || !gone) throw e;
      console.warn(`[openai] ${model} is not available any more; speaking through ${REALTIME_TTS_MODEL} (Realtime API).`);
      return realtimeSpeak(input, REALTIME_TTS_MODEL);
    }
  }

  /**
   * Speak `input` through the Realtime API (WebSocket): ask for audio-only output with instructions to read
   * the text verbatim, collect the PCM16 deltas and wrap them in a WAV header. Handles both the GA event
   * names (response.output_audio.delta) and the older beta ones (response.audio.delta).
   * Docs: https://developers.openai.com/api/docs/guides/realtime
   */
  function realtimeSpeak(input, model) {
    const WS = opts.WebSocket || globalThis.WebSocket;
    const auth = headers();
    if (typeof WS !== 'function') return Promise.reject(new OpenAIError('Spoken replies need Node.js 22 or newer (built-in WebSocket) for the Realtime voice. The device voice still works (Settings → Voice).', 0));
    const url = `${cfg.baseUrl.replace(/^http/, 'ws')}/realtime?model=${encodeURIComponent(model)}`;
    const ms = cfg.realtimeTimeoutMs || 60000;
    // /audio/speech voices the Realtime API rejects (an error event would fail every spoken reply after the
    // automatic switch): speak with the default voice instead.
    const voice = REALTIME_VOICES.has(String(cfg.ttsVoice || '').toLowerCase()) ? String(cfg.ttsVoice).toLowerCase() : 'alloy';
    return new Promise((resolve, reject) => {
      const chunks = [];
      let done = false;
      let ws;
      let timer;
      const finish = (err, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(cap);
        try { ws && ws.close(); } catch { /* already closed */ }
        if (err) reject(err); else resolve(value);
      };
      // The deadline is for silence: a long reply streams audio for a while and must not be cut off while
      // it is still arriving. Every event from OpenAI restarts it; a hard cap still ends a runaway stream.
      const secs = Math.max(1, Math.round(ms / 1000));
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => finish(new OpenAIError(`OpenAI's voice didn't answer within ${secs} s.`, 504)), ms); };
      const cap = setTimeout(() => finish(new OpenAIError(`OpenAI's voice took longer than ${Math.round((ms * 10) / 1000)} s.`, 504)), ms * 10);
      arm();
      try {
        ws = new WS(url, { headers: auth });
      } catch (e) {
        return finish(new OpenAIError(`Could not open the OpenAI voice connection (${e.message}).`, 0));
      }
      const sendJSON = (o) => ws.send(JSON.stringify(o));
      ws.addEventListener('open', () => {
        sendJSON({
          type: 'session.update',
          session: {
            type: 'realtime',
            output_modalities: ['audio'],
            instructions: 'You are a text-to-speech voice. Read the user\'s text aloud exactly as written, word for word, in the language it is written in. Do not answer it, translate it, comment on it, or add anything.',
            audio: { output: { format: { type: 'audio/pcm', rate: 24000 }, voice } },
          },
        });
        sendJSON({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: input }] } });
        sendJSON({ type: 'response.create' });
      });
      ws.addEventListener('message', (ev) => {
        if (done) return;
        arm();
        let msg;
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
        if (msg.type === 'response.output_audio.delta' || msg.type === 'response.audio.delta') {
          if (msg.delta) chunks.push(Buffer.from(msg.delta, 'base64'));
        } else if (msg.type === 'error') {
          const err = msg.error || {};
          const status = err.code === 'model_not_found' ? 404 : /api key|unauthori[sz]ed|authenticat/i.test(err.message || '') ? 401 : 400;
          finish(Object.assign(new OpenAIError(friendly(status, err.code || err.type || '', err.message || 'Realtime error', '/realtime', model), status, JSON.stringify(msg)), { code: err.code || undefined }));
        } else if (msg.type === 'response.done') {
          const r = msg.response || {};
          if (r.status && r.status !== 'completed') {
            const why = r.status_details?.error?.message || r.status_details?.reason || r.status;
            if (!chunks.length) return finish(new OpenAIError(`OpenAI's voice stopped without audio (${why}).`, 502));
          }
          if (!chunks.length) return finish(new OpenAIError("OpenAI's voice returned no audio.", 502));
          finish(null, pcmToWav(Buffer.concat(chunks), 24000));
        }
      });
      ws.addEventListener('error', (ev) => finish(new OpenAIError(`Could not reach OpenAI's voice (${ev?.message || ev?.error?.message || 'connection error'}).`, 0)));
      ws.addEventListener('close', (ev) => finish(new OpenAIError(ev?.code === 1008 || ev?.code === 4001 ? 'OpenAI rejected the API key for the voice. Check OPENAI_API_KEY in .env.' : `OpenAI's voice connection closed early${ev?.reason ? ` (${ev.reason})` : ''}.`, ev?.code === 1008 || ev?.code === 4001 ? 401 : 0)));
    });
  }

  /**
   * Look something up on the web with OpenAI's built-in web_search tool (Responses API): OpenAI runs the
   * searches and returns a cited answer, so this app needs no search engine, scraper or agent of its own.
   * Returns { text, citations: [{url, title}], queries: [..] }. Cost: one search call (~$0.01) plus tokens.
   * Docs: https://developers.openai.com/api/docs/guides/tools-web-search
   */
  async function webSearch({ instructions, input, model, contextSize = 'medium', country } = {}) {
    const tool = { type: 'web_search', search_context_size: contextSize };
    if (country) tool.user_location = { type: 'approximate', country: String(country).slice(0, 2).toUpperCase() };
    const body = { model: model || cfg.searchModel || cfg.chatModel, tools: [tool], tool_choice: 'required', instructions, input, include: ['web_search_call.action.sources'] };
    const send = (b) => call('/responses', { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const cantSearch = (e) => e.upstreamStatus === 400 && /web_search|tool/i.test(String(e.body || '')) && /not supported|unsupported|does not support/i.test(String(e.body || ''));
    let raw;
    try {
      raw = await send(body);
    } catch (e) {
      // Optional extras rejected (tool_choice, include, user_location, context size): retry once with the
      // minimum. Only if even that is refused does the model really lack web search.
      if (!isParamError(e) && !cantSearch(e)) throw e;
      console.warn(`[openai] web search rejected an optional field (${String(e.body || '').slice(0, 200)}); retrying with the minimum.`);
      try {
        raw = await send({ model: body.model, tools: [{ type: 'web_search' }], instructions, input });
      } catch (e2) {
        if (cantSearch(e2)) e2.message = `The model "${body.model}" can't search the web. Set OPENAI_SEARCH_MODEL in .env to a model that supports OpenAI's web search tool (see README).`;
        throw e2;
      }
    }
    const parsed = JSON.parse(raw);
    addUsage(parsed.model || body.model, parsed.usage || {}, { searches: 1 });
    return parseResponsesOutput(parsed);
  }

  const usage = () => JSON.parse(JSON.stringify(usageByModel));
  return { transcribe, chatJSON, speak, webSearch, usage, configured: () => Boolean(cfg.apiKey) };
}

/**
 * The JSON object in a model answer: the whole answer, else a ```json fenced block, else the first
 * `{` … last `}` span that parses (prose before it may contain braces, e.g. "{AI: …}" markers).
 * Returns null if there is none.
 */
function extractJSONObject(content) {
  const tryParse = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
  const whole = tryParse(String(content).trim());
  if (whole) return whole;
  for (const m of String(content).matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const v = tryParse(m[1].trim());
    if (v) return v;
  }
  const end = content.lastIndexOf('}');
  for (let i = content.indexOf('{'); i !== -1 && i < end; i = content.indexOf('{', i + 1)) {
    const v = tryParse(content.slice(i, end + 1));
    if (v) return v;
  }
  return null;
}

/** Responses API output → plain text, de-duplicated URL citations, and the search queries that ran. */
function parseResponsesOutput(r) {
  const texts = [];
  const citations = [];
  const queries = [];
  const seen = new Set();
  const cite = (url, title) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    citations.push({ url: String(url), title: String(title || url).slice(0, 200) });
  };
  for (const item of Array.isArray(r.output) ? r.output : []) {
    if (item.type === 'web_search_call' && item.action) {
      if (item.action.query) queries.push(item.action.query);
      for (const q of item.action.queries || []) queries.push(q);
    }
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type !== 'output_text') continue;
      texts.push(c.text || '');
      for (const a of c.annotations || []) if (a.type === 'url_citation') cite(a.url, a.title);
    }
  }
  const text = texts.join('\n').trim() || String(r.output_text || '').trim();
  // Sources the model consulted but didn't cite inline (include: web_search_call.action.sources) come last.
  for (const item of Array.isArray(r.output) ? r.output : []) {
    if (item.type === 'web_search_call') for (const src of (item.action && item.action.sources) || []) cite(src.url, src.title);
  }
  return { text, citations: citations.slice(0, 12), queries: [...new Set(queries)].slice(0, 6) };
}

module.exports = { speechText, createOpenAI, OpenAIError, parseResponsesOutput, extractJSONObject, pcmToWav, REALTIME_TTS_MODEL };
