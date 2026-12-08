# AI Companion

Talk about your projects. The agent compiles what you say into structured documents in your own words, keeps every word you said as a raw transcript, and answers questions about your projects on screen.

Status: **v0.1, Milestone 1** (voice → transcript → compiled documents, stored locally). See `docs/ROADMAP.md`.

## Run it on your PC (Windows)
1. Install Node.js 18+ (you have it if `node -v` works in a terminal).
2. In this folder, copy `.env.example` to `.env` and set `OPENAI_API_KEY=sk-...`.
   Optional check (a fraction of a cent): `node scripts/check-openai.js` tells you whether the chat and speech models work with your key, and which `.env` setting to change if not (`--all` also checks spoken replies and web lookups, about 1 cent).
3. Run `npm start` (or `node server/server.js`).
4. Open http://localhost:8787 in Chrome or Edge and allow the microphone.

No `npm install` is needed: there are no dependencies.

## Using it
- **Mic button** starts recording. Tap it again (or **Pause**) to pause, so you can think without anything being sent. **Done** sends the recording; **Discard** throws it away.
- Just talk. The agent works out the project ("for the DesignJoy app, marketing…") and the document, creating them when needed.
- "Show me …" / "what did I say about …" puts the answer in the **Shown** tab.
- In documents, `{AI: …}` (purple) is text the AI added, and `[unsure: …]` (yellow) is something to check. Everything else is your own words.
- **Transcripts** tab: everything you said, word for word, never edited.
- Each document keeps its previous versions in `data/projects/<project>/history/`.
- Settings ⚙ → "review transcript before sending" lets you fix a transcript before it is compiled; "read replies aloud" makes it hands-free.
- ✎ next to the project name: standing instructions for that project (e.g. "act as a strict story editor").
- By voice: "open the character sheet", "switch to DesignJoy", "tidy up the character sheet", "move the marketing part to its own document", "where were we?".
- **Look things up**: say "look up…", "search online…" or "kolla upp…". The answer comes with clickable sources (details in the Shown panel); nothing is written into your documents unless you press **Add to project as AI note** (saved in a "Research" document, marked as AI content). Uses OpenAI's built-in web search, about $0.01 per lookup; switch it off per device in ⚙ Settings ("Allow web lookups") or for everything with `WEB_SEARCH=off` in `.env`; `OPENAI_SEARCH_MODEL` picks the model.
- **Check unsure facts** (Document tab, shown when a document has `[unsure: …]` markers): looks them up on the web and suggests corrections with a source; **Add as AI note** puts `{AI: checked: …}` next to the marker. Nothing changes without your click.
- **Meeting mode** (switch next to the mic): a recorded discussion becomes dated meeting notes with decisions and action items.
- **Check completeness** compares everything you said with the documents and offers to add what's missing. **Cards** shows list items as cards you can prioritise. **Search** finds anything in documents and in your own words.

## Plugin mode: use your documents from Claude Desktop (MCP)
`server/mcp.js` is an MCP server. With it, Claude Desktop (or another MCP app) can list, read, search and write your AI Companion projects, using the same documents as the app (local or Google Drive, per `.env`). Claude does the thinking; no OpenAI key is needed, except for the optional `compile_speech` tool.

To connect it, add this to Claude Desktop's config (Settings → Developer → Edit config), then restart Claude Desktop:
```json
{
  "mcpServers": {
    "ai-companion": {
      "command": "node",
      "args": ["C:\\Users\\john_\\Documents\\_PROGRAMMING\\AI Companion Plugin [2026 App]\\server\\mcp.js"]
    }
  }
}
```
Tools: `list_projects`, `read_document` (whole or one section), `search_documents`, `search_transcripts` (your exact words), `list_open_todos` (unticked checkboxes, e.g. meeting action items), `write_to_document` (keeps your words, marks AI additions `{AI: …}`, refuses destructive rewrites, keeps history), `create_project`, `compile_speech`.

## Using it from your phone
See **docs/PHONE.md** (Tailscale Serve: a private https address for your own devices; about 10 minutes, once). Windows: `scripts\windows\Start AI Companion.cmd` starts the server and opens the app.

If you instead set `HOST=0.0.0.0` to reach it on your Wi-Fi, you must also set `APP_TOKEN` (the server refuses otherwise) and enter the same token in the app's settings. Note that phones still need HTTPS for the microphone.

## Development
- `npm test` runs all tests (OpenAI is mocked; no key or network needed).
- `node scripts/dev-mock.js` runs the app against a fake OpenAI on http://127.0.0.1:8799, for UI work.
- Agents: start with `AGENTS.md`.

## Where things are
- `server/`: Node HTTP server, agent pipeline (`agent.js`), prompts (`prompts.js`), storage (`storage/local.js`)
- `public/`: the PWA (no build step)
- `data/`: your projects, documents, history and transcripts (not committed to git)
- `docs/`: vision, roadmap, insights, questions, session log
