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

function createOpenAI(cfg, fetchImpl = globalThis.fetch) {
  const headers = () => {
    if (!cfg.apiKey) throw Object.assign(new Error('OPENAI_API_KEY is not set. Add it to .env and restart the server.'), { status: 503 });
    return { Authorization: `Bearer ${cfg.apiKey}` };
  };

  /** Turn an OpenAI error into a message the owner can act on. */
  function friendly(status, code, msg, pathname) {
    const model = pathname.includes('audio') ? cfg.transcribeModel : cfg.chatModel;
    if (status === 401) return 'OpenAI rejected the API key. Check OPENAI_API_KEY in .env and restart the server.';
    if (code === 'insufficient_quota') return 'Your OpenAI account has no credit left. Add credit at platform.openai.com → Billing; your words are saved in Transcripts.';
    if (status === 429) return 'OpenAI is rate-limiting right now. Wait a minute and press Retry; your words are saved in Transcripts.';
    if (code === 'model_not_found' || (status === 404 && /model/i.test(msg))) return `The model "${model}" isn't available for this API key. Set another one in .env (OPENAI_CHAT_MODEL / OPENAI_TRANSCRIBE_MODEL).`;
    if (status === 413 || /too large|maximum.*size/i.test(msg)) return 'That recording is too large for transcription. Shorter recordings, or segments, work.';
    if (status >= 500) return 'OpenAI is having problems right now. Press Retry in a moment; your words are saved in Transcripts.';
    return `OpenAI ${status}: ${String(msg).slice(0, 300)}`;
  }

  async function call(pathname, init, attempt = 0, binary = false) {
    let res;
    try {
      res = await fetchImpl(`${cfg.baseUrl}${pathname}`, init);
    } catch (e) {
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
      const e = new OpenAIError(friendly(res.status, code, msg, pathname), res.status, text);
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
    return JSON.parse(text).text || '';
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
    };
    const send = (b) => call('/chat/completions', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(b),
    });
    let text;
    try {
      text = await send(body);
    } catch (e) {
      // JSON mode not supported by the configured model: the prompts demand JSON anyway, and the parser
      // below extracts the object, so retry once without it.
      if (!isParamError(e) || !/response_format|json/i.test(String(e.body || ''))) throw e;
      console.warn(`[openai] ${body.model} rejected response_format=json_object; retrying without it.`);
      const { response_format: _drop, ...rest } = body;
      text = await send(rest);
    }
    const content = JSON.parse(text).choices?.[0]?.message?.content || '';
    try {
      return JSON.parse(content);
    } catch {
      // Some models wrap JSON in prose or code fences; take the outermost object.
      const m = content.match(/\{[\s\S]*\}/);
      if (m) return JSON.parse(m[0]);
      throw new OpenAIError('Model did not return valid JSON', 0, content);
    }
  }

  /** Text-to-speech for spoken replies. Returns an MP3 Buffer. */
  async function speak(text) {
    const input = String(text || '').trim().slice(0, 4000);
    if (!input) throw Object.assign(new Error('Nothing to say'), { status: 400 });
    return call('/audio/speech', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.ttsModel || 'gpt-4o-mini-tts', voice: cfg.ttsVoice || 'alloy', input, response_format: 'mp3' }),
    }, 0, true);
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
    let raw;
    try {
      raw = await send(body);
    } catch (e) {
      if (e.upstreamStatus === 400 && /web_search|tool/i.test(String(e.body || '')) && /not supported|unsupported|does not support/i.test(String(e.body || ''))) {
        e.message = `The model "${body.model}" can't search the web. Set OPENAI_SEARCH_MODEL in .env to a model that supports OpenAI's web search tool (see README).`;
        throw e;
      }
      // Optional extras rejected (e.g. include/user_location): retry once with the minimum.
      if (!isParamError(e)) throw e;
      console.warn(`[openai] web search rejected an optional field (${String(e.body || '').slice(0, 200)}); retrying with the minimum.`);
      raw = await send({ model: body.model, tools: [{ type: 'web_search' }], instructions, input });
    }
    return parseResponsesOutput(JSON.parse(raw));
  }

  return { transcribe, chatJSON, speak, webSearch, configured: () => Boolean(cfg.apiKey) };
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

module.exports = { createOpenAI, OpenAIError, parseResponsesOutput };
