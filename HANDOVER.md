# HANDOVER: read this first (after AGENTS.md)

_Last updated: 2026-12-07 evening, session 1 (interactive, then building)._

## Where things stand
- **M1 is done** (see docs/ROADMAP.md): push-to-talk PWA → OpenAI transcription → router → compile into Markdown project documents (scoped context, shrink guard) → short reply; "show me" → on-screen panel; raw transcripts kept verbatim; **version history with undoable restore**; **crash-safe recording** (chunks in IndexedDB, unsent recordings offered after a reload, retry on failure); **long recordings** in 10-min segments.
- **M2 (Google Drive) is built and tested against a simulated Drive.** `STORAGE=drive` + the owner's OAuth client (QUESTIONS Q3, not done yet) is all that's missing. Storage calls are async everywhere now.
- **Compile eval harness:** `scripts/eval-compile.js` + 5 speech fixtures. Live mode needs `OPENAI_API_KEY` and `ALLOW_AGENT_API_CALLS=true` in .env.
- Also done: plain-language OpenAI errors; section index for the router; voice navigation (`navigate` intent).
- **M5 plugin built:** `server/mcp.js` (MCP over stdio); README has the Claude Desktop config. Not yet tried in the owner's Claude Desktop.
- Self-review fixes: concurrency locks, refuse network binding without APP_TOKEN.
- Also: capture safety net for misrouted content; standing instructions per project (UI ✎).
- Also: spoken replies (Settings → read replies aloud).
- Also: **completeness check** (transcripts vs documents → missing items with one-click add) and **import** of .md/.txt/.docx files.
- Also: **Search** tab (documents + transcripts, no AI call) and **project download** (.md, optionally with transcripts). Search logic shared with the MCP plugin (`server/search.js`).
- Phone access prepared: docs/PHONE.md (Tailscale Serve) + `scripts/windows/Start AI Companion.cmd`.
- Tests: `npm test` → 64/64. Browser checks: `test/ui/` (see its README; run them in the cloud workspace, which has Playwright).
- **Never run against the real OpenAI API yet.** Check whether `.env` now has a key (`grep -c OPENAI_API_KEY=sk .env`, never print the value). If it does and `ALLOW_AGENT_API_CALLS=true`, step 1 below gets much more valuable.

## Suggested next goals (guidance, not limits: the scope is the whole vision; see AGENTS.md "Scope")
1. **If a real key is available:** run `node scripts/eval-compile.js`, read the compiled docs critically, and tune `server/prompts.js` until all 5 fixtures pass. Also check that the device shell can reach api.openai.com. Record results in INSIGHTS. **If there's no key:** skip, but do a careful self-review of the prompts against VISION §2.3 with the mock, and add 3 more tricky fixtures (e.g. the user dictates a list then reorders it; a long monologue touching 3 documents; a correction of something said in an *earlier* message).
2. **Continue the strict self-review** (started: concurrency and network-exposure fixed). Still to look at: Drive edge cases (a doc deleted in Drive, quota errors), UI on a phone-sized screen, very long conversations (context size), router mistakes (e.g. capture wrongly classified as chat: should the agent then still keep the content?).
3. **Card view (an "established requirement" in the owner's Compilation doc, §3):** show a document's items (e.g. list items under a section) as scrollable cards with a priority toggle (High / Medium / Low), like the owner's AI Topic Explorer (e.g. vacation ideas: Miniatur Wunderland = high, Oktoberfest = low). Store priority in the Markdown itself (e.g. a `[prio: high]` marker) so it survives export, Drive and the compile rules. Keep the UI simple; the owner said fancy UI isn't the focus.
4. **Meeting / group mode** (owner-endorsed use case): capture a room discussion, ideally with speaker labels if OpenAI's transcription offers diarization (research the current API first; do not guess model names), then compile into meeting notes plus decisions/action items without summarizing away content.
5. **Drive Picker import** (open an existing Google Doc/Drive file by explicit per-file permission) and an optional "export as Google Doc".

## Known issues / caveats
- On a phone, the mic needs HTTPS (QUESTIONS Q2). PC/localhost works.
- `gpt-5-mini` is the default model name, unverified against the owner's key (Q4).
- The mock dev server (`scripts/dev-mock.js`) is for UI checks only; it doesn't exercise prompt quality.
- `docs/preflight-check.md` in the owner's folder is an untracked report from the 2026-12-07 preflight; leave it.

## How to verify UI changes
The device shell (owner's PC, Linux VM) has Node but no browser. For screenshots and browser checks: copy the project into the cloud workspace (`device_stage_files`, or tar it in the device shell and stage the tarball), run `node scripts/dev-mock.js 8799` there, and run `python3 test/ui/*.py` (Python Playwright + fake mic are available in the cloud workspace).
