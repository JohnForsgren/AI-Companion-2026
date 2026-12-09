'use strict';
// Runs the real server with a FAKE OpenAI, for UI work and screenshots without an API key or network.
// Usage: node scripts/dev-mock.js [port]   (data goes to a temp folder, never to data/)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { loadConfig } = require('../server/config');
const { LocalStorage } = require('../server/storage/local');
const { createOpenAI } = require('../server/openai');
const { createAgent } = require('../server/agent');
const { createApp } = require('../server/server');

let transcribeCalls = 0;
const fake = async (url, init) => {
  const ok = (obj) => new Response(JSON.stringify(obj), { status: 200 });
  if (url.endsWith('/audio/transcriptions')) {
    // Touch /tmp/aic-fail-transcribe to simulate an outage (tests the retry path).
    if (fs.existsSync(path.join(os.tmpdir(), 'aic-fail-transcribe'))) return new Response(JSON.stringify({ error: { message: 'simulated outage' } }), { status: 500 });
    transcribeCalls += 1;
    return ok({ text: `Fake transcription part ${transcribeCalls}.` });
  }
  if (url.endsWith('/audio/speech')) {
    // A tiny silent MP3 frame (MPEG-1 Layer III, 32 kbps, 44.1 kHz), so the OpenAI-voice path is exercised.
    // Touch $TMP/aic-fail-tts to simulate the TTS model being gone (device-voice fallback).
    if (fs.existsSync(path.join(os.tmpdir(), 'aic-fail-tts'))) return new Response(JSON.stringify({ error: { message: 'The model `gpt-4o-mini-tts` does not exist', code: 'model_not_found' } }), { status: 404 });
    const frame = Buffer.alloc(104);
    frame.set([0xff, 0xfb, 0x10, 0xc4]);
    return new Response(Buffer.concat(Array(20).fill(frame)), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  }
  if (url.endsWith('/responses')) {
    if (String(JSON.parse(init.body).instructions || '').includes('You check facts')) {
      return ok({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '1. Leeds, West Yorkshire (mock) | https://example.org/leeds', annotations: [{ type: 'url_citation', start_index: 0, end_index: 5, url: 'https://example.org/leeds', title: 'Leeds facts' }] }] }] });
    }
    // Web lookup (OpenAI web_search tool), shape as in the OpenAI guide.
    return ok({ output: [
      { type: 'web_search_call', status: 'completed', action: { type: 'search', query: 'mock lookup', sources: [{ type: 'url', url: 'https://example.org/background' }] } },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Leeds is a city in West Yorkshire with about 800,000 people (mock).\n---\n- Fits Jessica\'s working-class background\n- About 2 hours from London by train', annotations: [{ type: 'url_citation', start_index: 0, end_index: 10, url: 'https://example.org/leeds', title: 'Leeds facts' }] }] },
    ] });
  }
  const body = JSON.parse(init.body);
  const sys = body.messages[0].content;
  const userMsg = body.messages[1].content.split('NEW MESSAGE').pop().split('USER (').pop();
  const wantsShow = /show|visa|list/i.test(userMsg);
  let content;
  if (sys.includes('You reorganize ONE project document')) {
    const doc = body.messages[1].content.split('-----\n')[1].split('\n-----')[0];
    return ok({ choices: [{ message: { content: JSON.stringify({ markdown: doc.replace(/^## (.*)$/m, '## $1 (tidied)'), changes: 'Renamed the first section (mock).' }) } }] });
  }
  if (sys.includes('recorded group discussion')) {
    return ok({ choices: [{ message: { content: JSON.stringify({ title: 'Weekly sync', discussion: 'Anna: the backend migration is two weeks late because the vendor changed pricing. Ben thinks the managed service is still cheaper.', decisions: ['One-week spike on self-hosted Postgres'], actionItems: [{ what: 'Run the spike', who: 'Anna', due: 'Friday' }], openQuestions: ['Offsite in April?'] }) } }] });
  }
  if (sys.includes('COMPLETENESS CHECK')) {
    const docId = (/docId=([a-z0-9-]+)/.exec(body.messages[1].content) || [])[1] || null;
    content = { missing: [
      { fact: 'Jessica is left-handed', quote: 'and she is left-handed by the way', docId, heading: 'Jessica', content: '- Left-handed (comes back in chapter three)' },
      { fact: 'Mentor Margaret Hale', quote: 'her mentor is Margaret Hale, a former sea captain', docId: null, newDocTitle: 'Supporting cast', heading: 'Margaret Hale', content: '- Former sea captain, seventy, very dry humour' },
    ] };
    return ok({ choices: [{ message: { content: JSON.stringify(content) } }] });
  }
  if (sys.includes('DETAIL CHECK')) {
    // Mock: the repair step adds nothing, so the UI shows the "maybe not in the documents" notice.
    return ok({ choices: [{ message: { content: JSON.stringify({ edits: [], leftOut: [] }) } }] });
  }
  if (sys.includes('routing step')) {
    content = /two projects|två projekt/i.test(userMsg) ? { project: { action: 'use', id: 'fantasy-story' }, intent: 'capture', targets: [{ docId: 'characters' }], alsoProjects: [{ project: { action: 'create', name: 'Podcast' }, targets: [{ newDocTitle: 'Episodes' }] }] } : /still open|kvar att göra/i.test(userMsg) ? { project: { action: 'use', id: 'fantasy-story' }, intent: 'todos', targets: [] } : /unsure facts|osäkra/i.test(userMsg) ? { project: { action: 'use', id: 'fantasy-story' }, intent: 'check_unsure', targets: [{ docId: 'characters' }] } : /look up|search online|kolla upp/i.test(userMsg) ? { project: { action: 'use', id: 'fantasy-story' }, intent: 'lookup', targets: [] } : wantsShow
      ? { project: { action: 'use', id: 'fantasy-story' }, intent: 'show', targets: [{ docId: 'characters' }] }
      : { project: { action: 'create', name: 'Fantasy Story', description: 'Mock project' }, intent: 'capture', targets: [{ newDocTitle: 'Characters' }] };
  } else if (sys.includes('COMPILE step')) {
    content = { edits: [{ op: 'append', heading: 'Jessica', content: '- Grew up in Great Britain [unsure: London or Leeds?]\n- Brave, a bit reckless {AI: consider giving her a fear to balance this}\n- Might have a twin sister [tentative] [prio: low]' }], docSummary: 'Main characters', notes: '' };
  } else if (sys.includes('thoughtful discussion partner')) {
    content = { reply: 'Here are Jessica\'s traits.', display: { title: 'Jessica', markdown: '- Grew up in Great Britain\n- Brave, a bit reckless' } };
  } else {
    content = { reply: 'Added to Characters › Jessica. Where in Britain did she grow up?' };
  }
  return ok({ choices: [{ message: { content: JSON.stringify(content) } }] });
};

const config = loadConfig({ OPENAI_API_KEY: 'sk-mock', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mock-')), APP_TOKEN: '', OPENAI_TTS_MODEL: 'gpt-4o-mini-tts' }); // the mock fakes /audio/speech (fetch), not the Realtime WebSocket
const storage = new LocalStorage(config.dataDir);
const llm = createOpenAI(config.openai, fake);
const port = Number(process.argv[2] || 8799);
http.createServer(createApp({ config, storage, llm, agent: createAgent({ storage, llm, config }) })).listen(port, '127.0.0.1', () => console.log(`mock server on http://127.0.0.1:${port} (data: ${config.dataDir})`));
