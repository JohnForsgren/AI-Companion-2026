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

function createOpenAI(cfg, fetchImpl = globalThis.fetch) {
  const headers = () => {
    if (!cfg.apiKey) throw Object.assign(new Error('OPENAI_API_KEY is not set. Add it to .env and restart the server.'), { status: 503 });
    return { Authorization: `Bearer ${cfg.apiKey}` };
  };

  async function call(pathname, init, attempt = 0) {
    let res;
    try {
      res = await fetchImpl(`${cfg.baseUrl}${pathname}`, init);
    } catch (e) {
      if (attempt < 2) return call(pathname, init, attempt + 1);
      throw new OpenAIError(`Could not reach OpenAI: ${e.message}`, 0);
    }
    const text = await res.text();
    if (!res.ok) {
      // Retry rate limits and transient server errors with backoff.
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        return call(pathname, init, attempt + 1);
      }
      let msg = text;
      try {
        msg = JSON.parse(text).error.message;
      } catch {
        /* keep raw */
      }
      throw new OpenAIError(`OpenAI ${res.status}: ${String(msg).slice(0, 300)}`, res.status, text);
    }
    return text;
  }

  /** Transcribe an audio Buffer. `prompt` helps with spelling of names/terms. */
  async function transcribe(audio, { mimeType = 'audio/webm', filename, prompt, language } = {}) {
    const ext = (mimeType.split('/')[1] || 'webm').split(';')[0].replace('x-', '').replace('mpeg', 'mp3');
    const form = new FormData();
    form.append('file', new Blob([audio], { type: mimeType }), filename || `speech.${ext}`);
    form.append('model', cfg.transcribeModel);
    if (prompt) form.append('prompt', String(prompt).slice(0, 800));
    if (language || cfg.transcribeLanguage) form.append('language', language || cfg.transcribeLanguage);
    form.append('response_format', 'json');
    const text = await call('/audio/transcriptions', { method: 'POST', headers: headers(), body: form });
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
    const text = await call('/chat/completions', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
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

  return { transcribe, chatJSON, configured: () => Boolean(cfg.apiKey) };
}

module.exports = { createOpenAI, OpenAIError };
