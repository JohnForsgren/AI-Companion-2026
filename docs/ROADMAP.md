# Roadmap

Each milestone ends at a point where the owner can test the app. "Done" means tested, error cases handled and documented, not just scaffolded.

## M1: Voice → compiled documents (local storage) — v0.1 built 2026-12-07
- [x] Push-to-talk recording with pause/resume, discard and Done (no auto-send on silence)
- [x] OpenAI transcription (`gpt-4o-transcribe`), with project/doc names as a spelling hint
- [x] Raw transcripts saved verbatim and append-only, before any LLM call
- [x] Router: project (use/create), intent (capture/question/show/chat), target documents
- [x] Compile into Markdown sections, scoped to the target documents only; outline-only view for big docs
- [x] Guard: a "replace" that would drop more than 40% of a section is downgraded to an append
- [x] Version history before every document change
- [x] `{AI: …}` and `[unsure: …]` markers, rendered in colour
- [x] "Show me…" → on-screen display panel
- [x] Manual document editing; transcripts tab
- [x] Tests (18, mocked OpenAI) + mock dev server + headless UI check
- [ ] **Live test with the owner's real API key and real (Swedish + English) speech**, then tune the prompts on the results
- [x] Restore a previous version from the UI (History dropdown → preview → Restore; the restore itself is undoable)

## M1.5: Reliability (nothing is ever lost)
- [x] Every audio chunk is saved to IndexedDB while recording; unsent recordings are offered after a reload/crash; failed transcriptions are kept with Retry
- [x] Long recordings: a new segment every 10 min of recorded time, transcribed in order (texts cached per segment), joined
- [ ] Prompt eval script (`scripts/eval-compile.js`): sample rambling transcripts → compile → check that key facts survive (run with the real key only when allowed, see AGENTS.md)
- [ ] Clearer errors when the OpenAI quota or key fails

## M2: Google Drive storage (`drive.file` scope only)
- [ ] Storage adapter with the same interface as `storage/local.js`
- [ ] OAuth web flow (the owner creates the OAuth client: see QUESTIONS Q3)
- [ ] One Drive folder per project; documents as Google Docs or `.md` (decide: see INSIGHTS)
- [ ] Import an existing Drive file the user picks (Google Picker → `drive.file` access to that file only)
- [ ] Raw transcripts stay local too (cheap safety copy)

## M3: Big projects and smoother voice navigation
- [ ] Section index across all docs in a project, so the router can find "Jessica" without loading the manuscript
- [ ] "Open the character sheet" / "switch to DesignJoy" handled as commands, with the UI following
- [ ] Optional spoken replies (OpenAI TTS), toggle in settings
- [ ] Custom system prompt per project (e.g. "act as a story editor")

## M4: Reach it from the phone and other devices
- [ ] HTTPS access (see QUESTIONS Q2), PWA install on Android, APP_TOKEN required

## M5: "Plugin" mode
- [ ] MCP server exposing the same tools (list projects, read doc, compile text into doc, search transcripts), so ChatGPT/Claude can use the user's AI Companion documents

## Later / tentative (from VISION §3)
- Card-based view (AI Topic Explorer style) with priorities
- Multi-model routing (cheap compile, strong reasoning)
- Group/meeting capture
- Research agents (explicitly out of focus for now)
