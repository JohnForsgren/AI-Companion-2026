# AI Companion

Talk about your projects. The agent compiles what you say into structured documents in your own words, keeps every word you said as a raw transcript, and answers questions about your projects on screen.

Status: **v0.1, Milestone 1** (voice → transcript → compiled documents, stored locally). See `docs/ROADMAP.md`.

## Run it on your PC (Windows)
1. Install Node.js 18+ (you have it if `node -v` works in a terminal).
2. In this folder, copy `.env.example` to `.env` and set `OPENAI_API_KEY=sk-...`.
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
- Settings ⚙ → "review transcript before sending" lets you fix a transcript before it is compiled.

## Using it from your phone
Browsers only allow the microphone on `https://` pages (or localhost). The options for reaching your PC from the phone are listed in `docs/QUESTIONS.md` (Q2). Until that is set up, use it on the PC.

If you set `HOST=0.0.0.0` to reach it on your Wi-Fi, **also set `APP_TOKEN`** and enter the same token in the app's settings.

## Development
- `npm test` runs all tests (OpenAI is mocked; no key or network needed).
- `node scripts/dev-mock.js` runs the app against a fake OpenAI on http://127.0.0.1:8799, for UI work.
- Agents: start with `AGENTS.md`.

## Where things are
- `server/`: Node HTTP server, agent pipeline (`agent.js`), prompts (`prompts.js`), storage (`storage/local.js`)
- `public/`: the PWA (no build step)
- `data/`: your projects, documents, history and transcripts (not committed to git)
- `docs/`: vision, roadmap, insights, questions, session log
