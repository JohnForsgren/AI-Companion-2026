# HANDOVER: read this first (after AGENTS.md)

_Last updated: 2026-12-07 ~23:00 CET, end of Session 1._

## Where things stand
- **M1 v0.1 works** (see docs/ROADMAP.md): push-to-talk PWA → OpenAI transcription → router → compile into Markdown project documents (scoped context, shrink guard, history) → short reply; "show me" → on-screen panel; raw transcripts kept verbatim.
- `npm test`: 18/18 pass. UI checked headless against `scripts/dev-mock.js`.
- **Never run against the real OpenAI API yet.** The owner must create `.env` (docs/QUESTIONS.md Q1). Until he does, all work is verified with mocks only. Say so honestly in handovers.
- Storage is local (`data/`). Google Drive is M2.

## Next session goals (in order)
1. **Finish M1 properly**
   - Restore a previous document version: API `POST /api/projects/:pid/docs/:docId/restore {version}` (save the current version to history first) + a small "History" dropdown in the Document tab. Add tests.
   - Unsent recordings survive a reload: store the audio Blob in IndexedDB when Done is pressed, delete it after a successful transcription, and offer "You have 1 unsent recording → Transcribe / Discard" on load.
   - Long recordings: rotate the MediaRecorder every ~10 min while recording (each segment is a valid file), transcribe the segments in order and join the text. Keep the pause behaviour. The server already rejects >25 MB with a clear error.
2. **Compile-quality eval harness** (`scripts/eval-compile.js` + `test/fixtures/speech/*.txt`): 4–6 realistic rambling transcripts (Swedish and English, with self-corrections, abandoned ideas and multi-topic content). Deterministic checks with the mock (edits apply cleanly) + an optional live mode (only if `ALLOW_AGENT_API_CALLS=true` in .env) that prints compiled docs and checks key facts survive. Tune `server/prompts.js` based on live results when allowed.
3. **M2 start: Google Drive adapter** behind the storage interface, fully unit-tested with a mocked Drive API (no real OAuth until the owner answers Q3). Write the owner's click-by-click OAuth client setup steps into docs/INSIGHTS.md.

If those are done: M3 section index, then the M5 MCP "plugin" server.

## Known issues / caveats
- On a phone, the mic needs HTTPS (QUESTIONS Q2). PC/localhost works.
- `gpt-5-mini` is the default model name. Unverified against the owner's key (Q4).
- The mock dev server is for UI checks only; it doesn't exercise prompt quality.

## How to verify UI changes
The device shell (owner's PC, Linux VM) has Node but probably no browser. To screenshot: stage the project files into the cloud workspace with `device_stage_files`, run `node scripts/dev-mock.js 8799` there, and drive it with Python Playwright (available in the cloud workspace; Chromium flags `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream` give a fake mic).
