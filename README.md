# AI Companion

Talk about your projects. The agent compiles what you say into structured documents in your own words, keeps every word you said as a raw transcript, and answers questions about your projects on screen.

Status (2026-12-09): Milestone 1 done and tested with your real OpenAI key (speech in English and Swedish, compile/router/answer/session evals). Documents are stored locally; Google Drive is built but waits for your Google sign-in setup (docs/QUESTIONS.md Q3). See `docs/ROADMAP.md`.

## Start here (John): the first 10 minutes
1. Double-click `scripts\windows\Start AI Companion.cmd` (or run `npm start`). It opens http://localhost:8787. Your key is already in `.env`.
2. Tap the mic and talk; tap **Done** when you're finished (pausing is fine, nothing is sent until Done). Or **hold** the mic (or the Space bar) and let go to send.
   The green bar next to the timer shows your microphone level. If it stays empty while you talk, open ⚙ Settings → **Microphone**, pick the right input and press **Test microphone**. A near-silent recording is not sent (no cost); you get *Transcribe anyway* / *Discard* instead.
3. Things to try, in your own words, English or Swedish:
   - "For the DesignJoy app, marketing: we should try TikTok, around 400 euros a month." → finds or creates the project and document, writes it in your words.
   - "Actually make that 500, not 400." → corrects the earlier value instead of adding a second one.
   - "Show me the main features as a list." / "What's the pricing again?" → answer on screen, from your documents.
   - "Move the loyalty card idea to the café plan." → moves just that idea, word for word.
   - "Undo that." / "Ångra det." → takes back the last message's changes.
   - "For DesignJoy, exports in story size; and for the novel, Tom is nineteen." → one message, written into both projects.
   - "The story doc is too long, split it into characters, world and chapters." → sections move word for word into separate documents.
   - "Look up what Canva charges per month." → web answer with sources; nothing is written unless you press **Add to project as AI note**.
   - "What's still open?" → every unticked to-do and action item.
   - Turn on **Meeting mode** and record a discussion, even as several recordings: it becomes one dated meeting section with decisions and action items.
4. A reply takes about 4–6 s with a document open, ~10 s for a message that starts a new project. Settings ⚙ shows this month's estimated OpenAI spend.

**On another computer:** (the path in the plugin config below is the home desktop's; use your clone's path) install Node.js 18+ and Git, `git clone git@github.com:JohnForsgren/AI-Companion-2026.git` (or the https URL), copy your `.env` into the folder (by USB stick or password manager, not email), then double-click `scripts\windows\Start AI Companion.cmd`. There is no `npm install` step (no dependencies). Documents live in each computer's own `data` folder, so projects made on one laptop are not on the other (Google Drive mode, Q3, would share them). Later updates: `git pull`.

**Not yet tried with you:** the phone (needs HTTPS, docs/PHONE.md, about 10 minutes once), Google Drive (Q3), the Claude Desktop plugin (below). Open questions for you are in `docs/QUESTIONS.md` (answer inline; agents read them).

### Settings in `.env` you might touch
| Key | Default | What it does |
|---|---|---|
| `OPENAI_API_KEY` | – | Your key (never committed). |
| `OPENAI_CHAT_MODEL` | gpt-6.1-terra | The model for routing, compiling and answers. `OPENAI_ROUTER_MODEL` can set a cheaper one for routing only (Q7). |
| `OPENAI_TRANSCRIBE_LANGUAGE` | (auto) | e.g. `sv,en` if transcription guesses the language wrong. |
| `WEB_SEARCH` | on | `off` disables web lookups for everything. |
| `MEETING_CONTINUE_MINUTES` | 30 | A meeting recording this soon after the previous one continues the same meeting. `0` = every recording is its own meeting. |
| `SPECULATIVE_COMPILE` | on | Starts writing into the open document while the app decides where a message belongs (~2.5 s faster, a few % more tokens). `off` to disable. |
| `STORAGE` | local | `drive` after the Google setup (Q3). |
| `APP_TOKEN` | – | Only if you open the app on your Wi-Fi (`HOST=0.0.0.0`). |
All keys are documented in `.env.example`.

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
- By voice: "open the character sheet", "switch to DesignJoy", "tidy up the character sheet", "move the marketing part to its own document" (or just one idea from it), "split the overview into separate documents", "undo that", "what's still open?", "where were we?".
- ↶ under a reply undoes that message; every document keeps its earlier versions (the versions list in the Document tab → "Restore this version").
- **Import** (.md, .txt, .docx) and **Word** export are in the Document tab; the whole project downloads from the project dialog (✎ → .md or Word).
- **Look things up**: say "look up…", "search online…" or "kolla upp…". The answer comes with clickable sources (details in the Shown panel); nothing is written into your documents unless you press **Add to project as AI note** (saved in a "Research" document, marked as AI content). Uses OpenAI's built-in web search, about $0.01 per lookup; switch it off per device in ⚙ Settings ("Allow web lookups") or for everything with `WEB_SEARCH=off` in `.env`; `OPENAI_SEARCH_MODEL` picks the model.
- **Check unsure facts** (Document tab, shown when a document has `[unsure: …]` markers): looks them up on the web and suggests corrections with a source; **Add as AI note** puts `{AI: checked: …}` next to the marker. Nothing changes without your click.
- **Meeting mode** (switch next to the mic): a recorded discussion becomes dated meeting notes with decisions and action items. Several recordings within 30 minutes stay one meeting; a changed decision replaces the earlier one.
- **Check completeness** compares everything you said with the documents and offers to add what's missing. **Cards** shows list items as cards you can prioritise. **Search** finds anything in documents and in your own words.

## Plugin mode: use your documents from Claude Desktop (MCP)
`server/mcp.js` is an MCP server. With it, Claude Desktop (or another MCP app) can list, read, search and write your AI Companion projects, using the same documents as the app (local or Google Drive, per `.env`). Claude does the thinking; no OpenAI key is needed, except for the optional `compile_speech` tool.

To connect it, add this to Claude Desktop's config (Settings → Developer → Edit config), then restart Claude Desktop:
```json
{
  "mcpServers": {
    "ai-companion": {
      "command": "node",
      "args": ["C:\\_PROGRAMMING\\AI-Companion-2026\\server\\mcp.js"]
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
