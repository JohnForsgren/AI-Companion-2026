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
  const body = JSON.parse(init.body);
  const sys = body.messages[0].content;
  const userMsg = body.messages[1].content.split('NEW MESSAGE').pop().split('USER (').pop();
  const wantsShow = /show|visa|list/i.test(userMsg);
  let content;
  if (sys.includes('routing step')) {
    content = wantsShow
      ? { project: { action: 'use', id: 'fantasy-story' }, intent: 'show', targets: [{ docId: 'characters' }] }
      : { project: { action: 'create', name: 'Fantasy Story', description: 'Mock project' }, intent: 'capture', targets: [{ newDocTitle: 'Characters' }] };
  } else if (sys.includes('COMPILE step')) {
    content = { edits: [{ op: 'append', heading: 'Jessica', content: '- Grew up in Great Britain [unsure: London or Leeds?]\n- Brave, a bit reckless {AI: consider giving her a fear to balance this}' }], docSummary: 'Main characters', notes: '' };
  } else if (sys.includes('thoughtful discussion partner')) {
    content = { reply: 'Here are Jessica\'s traits.', display: { title: 'Jessica', markdown: '- Grew up in Great Britain\n- Brave, a bit reckless' } };
  } else {
    content = { reply: 'Added to Characters › Jessica. Where in Britain did she grow up?' };
  }
  return ok({ choices: [{ message: { content: JSON.stringify(content) } }] });
};

const config = loadConfig({ OPENAI_API_KEY: 'sk-mock', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'aic-mock-')), APP_TOKEN: '' });
const storage = new LocalStorage(config.dataDir);
const llm = createOpenAI(config.openai, fake);
const port = Number(process.argv[2] || 8799);
http.createServer(createApp({ config, storage, llm, agent: createAgent({ storage, llm, config }) })).listen(port, '127.0.0.1', () => console.log(`mock server on http://127.0.0.1:${port} (data: ${config.dataDir})`));
