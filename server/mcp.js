#!/usr/bin/env node
'use strict';
// MCP server ("plugin mode"): lets Claude Desktop / other MCP hosts use the AI Companion documents.
// Transport: stdio, newline-delimited JSON-RPC 2.0. Zero dependencies.
// The host's own model does the thinking; these tools read, search and write the same project documents
// the app uses (local or Google Drive, per .env). Only `compile_speech` calls OpenAI (the app's pipeline).

const readline = require('readline');
const { loadConfig } = require('./config');
const { applyEdit, parseDoc, normalizeHeading } = require('./markdown');
const { searchAll, openTodos } = require('./search');

const PROTOCOL_VERSION = '2025-06-18';

const TOOLS = [
  {
    name: 'list_projects',
    description: 'List the user\'s AI Companion projects with their documents and section headings. Call this first to find where things live.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_document',
    description: 'Read one project document (Markdown). Optionally only one section, to keep context small.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, docId: { type: 'string' }, section: { type: 'string', description: 'Optional "## " heading to return only that section' } }, required: ['projectId', 'docId'] },
  },
  {
    name: 'search_documents',
    description: 'Case-insensitive search across all documents (or one project). Returns matching lines with project, document and section.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, projectId: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'search_transcripts',
    description: 'Search the user\'s raw, verbatim spoken transcripts (never edited). Use to recover exactly what the user said.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, projectId: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
  },
  {
    name: 'list_open_todos',
    description: 'List every unticked checkbox ("- [ ] …": to-dos and meeting action items) in one project or all projects, with document and section.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } },
  },
  {
    name: 'write_to_document',
    description: 'Write content into a section of a project document. Rules: keep the user\'s own words and all details (compile, never summarize); wrap anything YOU add in {AI: ...}. op "append" adds to the section (created if missing); "replace" rewrites it (refused if it would drop most of the existing text, unless allowShrink); "insert_section" creates a new section. Creates the document if docId is omitted and newDocTitle is given. Previous versions are kept.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        docId: { type: 'string' },
        newDocTitle: { type: 'string' },
        op: { type: 'string', enum: ['append', 'replace', 'insert_section'] },
        heading: { type: 'string' },
        content: { type: 'string' },
        allowShrink: { type: 'boolean' },
      },
      required: ['projectId', 'heading', 'content'],
    },
  },
  {
    name: 'create_project',
    description: 'Create a new project.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'compile_speech',
    description: 'Send raw spoken/typed text through the AI Companion pipeline (routes it to the right project and document and compiles it). Needs the app\'s OpenAI key. Prefer write_to_document when you can place the content yourself.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, projectId: { type: 'string' } }, required: ['text'] },
  },
];

function createMcpHandler({ storage, agent }) {
  const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });

  async function callTool(name, args = {}) {
    switch (name) {
      case 'list_projects': {
        const ps = await storage.listProjects();
        return text(ps.map((p) => ({ projectId: p.id, name: p.name, description: p.description, documents: p.docs.map((d) => ({ docId: d.id, title: d.title, summary: d.summary, sections: d.sections || [] })) })));
      }
      case 'read_document': {
        const { content } = await storage.getDoc(args.projectId, args.docId);
        if (!args.section) return text(content);
        // Same matching as write_to_document (trimmed, case/whitespace-insensitive).
        const want = normalizeHeading(String(args.section).replace(/^#+\s*/, ''));
        const s = parseDoc(content).sections.find((x) => normalizeHeading(x.heading) === want);
        return s ? text(`## ${s.heading}\n\n${s.body}`) : text(`No section "${args.section}". Sections: ${parseDoc(content).sections.map((x) => x.heading).join(', ')}`);
      }
      case 'search_documents': {
        const hits = (await searchAll(storage, args.query, { projectId: args.projectId, includeTranscripts: false, limit: 50 })).map(({ kind, project, ...h }) => h);
        return text(hits.length ? hits : `No matches for "${args.query}".`);
      }
      case 'list_open_todos': {
        const items = (await openTodos(storage, { projectId: args.projectId })).map(({ projectId, docId, project, document, section, text: t }) => ({ project, projectId, document, docId, section, todo: t }));
        return text(items.length ? items : 'No open to-dos (unticked checkboxes).');
      }
      case 'search_transcripts': {
        const q = String(args.query || '').toLowerCase();
        const entries = await storage.listTranscripts(args.projectId || null, 2000);
        const hits = entries.filter((e) => String(e.text).toLowerCase().includes(q)).slice(0, Math.min(Number(args.limit) || 20, 100));
        return text(hits.length ? hits.map((e) => ({ ts: e.ts, source: e.source, text: e.text })) : `No transcripts contain "${args.query}".`);
      }
      case 'write_to_document': {
        // Required by the input schema: a missing content would turn "replace" into a silent wipe.
        if (typeof args.content !== 'string' || !args.content.trim()) throw new Error('"content" is required: the text to add or the new section text.');
        if (typeof args.heading !== 'string' || !args.heading.trim()) throw new Error('"heading" is required: the section to write into.');
        if (args.op && !['append', 'replace', 'insert_section'].includes(args.op)) throw new Error('"op" must be append, replace or insert_section.');
        let docId = args.docId;
        if (!docId) {
          if (!args.newDocTitle) throw new Error('Give docId, or newDocTitle to create a document.');
          docId = (await storage.createDoc(args.projectId, { title: args.newDocTitle })).id;
        }
        const { content } = await storage.getDoc(args.projectId, docId);
        const r = applyEdit(content, { op: args.op || 'append', heading: args.heading, content: args.content, allowShrink: Boolean(args.allowShrink) });
        await storage.saveDoc(args.projectId, docId, r.markdown);
        return text({ ok: true, docId, applied: r.applied, note: r.applied.downgraded ? 'Your replace would have dropped most of the section, so it was appended instead. Use allowShrink only if the user explicitly asked to delete text.' : undefined });
      }
      case 'create_project':
        return text(await storage.createProject({ name: args.name, description: args.description || '' }));
      case 'compile_speech': {
        const r = await agent.handleMessage({ text: args.text, projectId: args.projectId, sessionId: 's-mcp', source: 'mcp' });
        return text({ reply: r.reply, project: r.projectName, edits: r.edits, display: r.display, errors: r.errors, possiblyMissing: r.possiblyMissing || [] });
      }
      default:
        throw Object.assign(new Error(`Unknown tool: ${name}`), { rpc: -32602 });
    }
  }

  /** Handle one JSON-RPC message. Returns the response object, or null for notifications. */
  return async function handle(msg) {
    const isRequest = msg && msg.id !== undefined && msg.id !== null;
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
    // JSON-RPC: a notification (no id) never gets a response. A tools/call sent as a notification
    // still runs (its side effect may be intended), but nothing is written back to the host.
    if (!isRequest) {
      if (msg && msg.method === 'tools/call' && msg.params) await callTool(msg.params.name, msg.params.arguments || {}).catch(() => {});
      return null;
    }
    try {
      switch (msg.method) {
        case 'initialize':
          return reply({ protocolVersion: (msg.params && msg.params.protocolVersion) || PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'ai-companion', version: '0.2.0' }, instructions: 'AI Companion: the user\'s voice-built project documents. Use list_projects first. When writing, compile (keep the user\'s words and every detail), never summarize; mark your own additions with {AI: ...}.' });
        case 'ping':
          return reply({});
        case 'tools/list':
          return reply({ tools: TOOLS });
        case 'tools/call':
          try {
            return reply(await callTool(msg.params.name, msg.params.arguments || {}));
          } catch (e) {
            if (e.rpc) return fail(e.rpc, e.message);
            return reply({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
          }
        default:
          if (!isRequest) return null; // notifications (e.g. notifications/initialized)
          return fail(-32601, `Method not found: ${msg.method}`);
      }
    } catch (e) {
      return isRequest ? fail(-32603, e.message) : null;
    }
  };
}

function main() {
  const config = loadConfig();
  const { LocalStorage } = require('./storage/local');
  const { DriveStorage } = require('./storage/drive');
  const { createGoogleAuth } = require('./google/auth');
  const { createOpenAI } = require('./openai');
  const { createAgent } = require('./agent');
  const path = require('path');
  const local = new LocalStorage(config.dataDir);
  const google = createGoogleAuth({ ...config.google, tokenFile: path.join(config.dataDir, 'google-tokens.json') });
  const storage = config.storage === 'drive' ? new DriveStorage({ auth: google, local }) : local;
  const llm = createOpenAI(config.openai);
  const handle = createMcpHandler({ storage, agent: createAgent({ storage, llm, config }) });
  // stdout is the protocol channel: all logging goes to stderr.
  // Messages are processed strictly in order (a slow tool call can't be overtaken by a later reply).
  const rl = readline.createInterface({ input: process.stdin });
  let queue = Promise.resolve();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    queue = queue.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
        return;
      }
      const res = await handle(msg);
      if (res) process.stdout.write(JSON.stringify(res) + '\n');
    });
  });
  process.stderr.write(`ai-companion MCP server ready (storage: ${config.storage}, data: ${config.dataDir})\n`);
}

if (require.main === module) main();

module.exports = { createMcpHandler, TOOLS };
