# Roadmap

Each milestone ends at a point where the owner can test the app. "Done" means tested, error cases handled and documented, not just scaffolded.

## M1: Voice → compiled documents (local storage) — v0.1 built 2026-12-07
- [x] Push-to-talk recording with pause/resume, discard and Done (no auto-send on silence)
- [x] Real hold-to-talk: hold the mic button (or Space on a PC) while speaking, release to send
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
- [x] ↶ Undo on each reply that changed documents (restores the version saved before that message)

## M1.5: Reliability (nothing is ever lost)
- [x] Unsent typed (and transcribed) messages are kept in the browser until the server accepts them; offered again after a reload
- [x] Content that fits no project goes to an Inbox project (never only into the transcript)
- [x] Safety net: if the router mislabels real content as chat/question, the answer step flags it (`captureSuggested`) and it's compiled too
- [x] Every audio chunk is saved to IndexedDB while recording; unsent recordings are offered after a reload/crash; failed transcriptions are kept with Retry
- [x] Long recordings: a new segment every 10 min of recorded time, transcribed in order (texts cached per segment), joined
- [x] Long messages are compiled in ~900-word parts at sentence boundaries; each part sees the document updated by the previous one (no compression of long monologues)
- [x] Prompt eval script (`scripts/eval-compile.js` + `test/fixtures/speech.json`, 5 Swedish/English cases): checks facts survive, abandoned ideas are gone, no summarizing (word ratio). Live mode needs the key + `ALLOW_AGENT_API_CALLS=true`
- [x] Plain-language errors for wrong key / no credit / rate limit / unknown model / OpenAI outage; no retries on an empty account
- [x] Detail guard: numbers and names from each message must be in the documents after compile (code check → one targeted repair call → otherwise a visible notice with "add the original sentences"); also for meeting notes
- [x] Established vs tentative: undecided ideas get a `[tentative]` marker (VISION §2.3), shown as a dashed badge; eval fixture checks it
- [x] Windows: atomic document writes retry while antivirus/OneDrive briefly lock a file

## M2: Google Drive storage (`drive.file` scope only): built 2026-12-07, waiting for the owner's OAuth client (QUESTIONS Q3)
- [x] Async storage interface; `DriveStorage` with the same methods as `LocalStorage` (server/storage/drive.js)
- [x] OAuth web flow, drive.file only, single-use state, token refresh, revoked-access handling (server/google/auth.js)
- [x] One "AI Companion" folder → one folder per project; documents are `.md` files (readable in Drive, exact round-trip); history in a `history/` subfolder
- [x] Edits made directly in Drive are picked up (documents read fresh)
- [x] Raw transcripts and chat turns stay local (safety copy)
- [x] Settings: connect / disconnect / copy local projects to Drive
- [x] Tests against a simulated Drive (test/helpers/fake-google.js), including the full agent pipeline on Drive
- [ ] Live test with the owner's Google account (after Q3)
- [ ] Import an existing Drive file the user picks (Google Picker → per-file access)
- [x] Export as a Google Doc for nicer reading/sharing ("Google Doc" button, Drive mode only): Drive converts the Markdown; the same Doc is updated on re-export, recreated if deleted; one-way snapshot (tested against the fake Drive; the Markdown conversion itself is unverified until Q3)

## M2.5: Never lose what was said, bring existing work in (added 2026-12-08)
- [x] Completeness check: compares a project's raw transcripts with its documents and lists missing items (verbatim quote, target doc/section, compiled text) → Add / Skip / Add all (VISION: "checked against the original transcripts so no meaningful information is lost")
- [x] Import existing documents into a project: .md / .txt verbatim, .docx via a zero-dependency reader (headings, lists, bold)
- [x] Search tab: instant text search over documents and verbatim transcripts (this project or all); click a hit to open the section
- [x] Download a project as one Markdown file, optionally with all raw transcripts
- [x] Download a project as a Word file (.docx; zero-dependency writer; markers keep their colours; tables, lists, checkboxes); Word tables import as Markdown tables
- [ ] Import from Google Drive via the Picker (per-file access) once Drive is connected

## M3: Big projects and smoother voice navigation
- [x] Move sections between documents by voice ("move the marketing part to its own doc"): verbatim cut/paste, destination written first (worst case duplicated, never lost), both docs undoable
- [x] Move into another project by voice ("move the tea idea from the inbox to DesignJoy"): the router sees the Inbox's sections; destination doc by title (created if missing); undo covers both projects
- [x] Tidy up / reorganize a document (button or voice: "clean up the character sheet"): saved only if ≥97% of the old body's distinct content words survive (old headings may be renamed; content may move into headings); undoable
- [x] Answers see the user's recent verbatim words in the project ("where were we?", "what did I say last time about…")
- [x] Section index: every doc's `## ` headings are kept in its metadata and shown to the router, so "Jessica" is found without loading the manuscript
- [x] "Open the character sheet" / "switch to DesignJoy": `navigate` intent (no extra LLM call); the UI opens the doc and scrolls to the section
- [x] Optional spoken replies (OpenAI TTS, `/api/speak`), toggle in settings; playback stops when recording starts
- [x] Spoken replies after the gpt-4o-mini-tts shutdown (2027-01-06): automatic switch to gpt-realtime-2.1-mini via the Realtime API (WebSocket, WAV); unverified against the real API
- [x] Device voice (browser speechSynthesis, free/offline) as a setting and as automatic fallback when OpenAI TTS fails (covers the gpt-4o-mini-tts shutdown on 2027-01-06)
- [x] Standing instructions per project (✎ next to the project picker), passed to compile and answer prompts within the hard compile rules
- [x] Purpose templates for the standing instructions (story, software spec, business idea, personal reflection, work planning); the router sees the instructions too, so they shape which documents get created

## Card view (an established requirement in the owner's Compilation doc §3), added 2026-12-07
- [x] Cards toggle in the Document tab: list items per section as cards, High / Medium / Low priority, filter + high-first sort
- [x] Priority stored in the Markdown (`[prio: high]`), shown as a badge in the normal view; compile keeps markers and sets them when the user states a priority
- [ ] Images on cards (Topic Explorer style) when a card refers to a place or thing (needs an image source decision)

## Meeting mode (owner-endorsed use case), added 2026-12-07
- [x] Action items as checkboxes: tap to tick in the document view, "X is done" ticks by voice (compile rule), "what's still open?" (intent `todos`) and Search → Open to-dos list every unticked item
- [x] "Meeting mode" toggle: a recorded group discussion becomes a dated section in "Meeting notes": the full discussion compiled (not summarized), decisions, action items (who/what/due as checkboxes), open questions. No router call when a project is chosen; otherwise a "Meetings" project
- [x] Long meetings compiled in ~1200-word parts and merged (decisions/action items de-duplicated), same-minute meetings kept apart
- [ ] Speaker labels: only the deprecated gpt-4o-transcribe-diarize offers them (until 2027-02-26); revisit if a newer model adds diarization

## Look things up during the conversation (owner request 2026-12-08)
- [x] "Look up… / search online / kolla upp…" → router intent `lookup` → OpenAI built-in web search (Responses API), short spoken answer + details and numbered sources in the Shown panel, clickable sources under the reply
- [x] Never compiled into the user's documents; "Add to project as AI note" → "Research" document, every line in `{AI: …}`, with question, date and sources
- [x] Settings: `WEB_SEARCH=off`, `OPENAI_SEARCH_MODEL` (default gpt-6.2-astra), `WEB_SEARCH_COUNTRY`
- [x] "Check unsure facts" (VISION §2.3): looks up the document's `[unsure: …]` markers, suggests corrections with sources; accepted ones are added as `{AI: checked: …}` next to the marker
- [ ] Live check with the owner's key (model access, citation quality, cost per lookup)
- [ ] Optional: the MCP plugin gets a `look_up` tool too (Claude Desktop already has its own web search, so low priority)

## M4: Reach it from the phone and other devices
- [x] Offline outbox: recordings and typed messages that never reached the server are queued on the device and sent automatically (in order) when it is reachable again (reconnect, every 15 s, or next app start); server errors keep the manual Retry
- [x] PWA shortcuts (Record / Type a note) and Android share target (shared text lands in the message box)
- [x] Prepared: Tailscale Serve guide (docs/PHONE.md) + Windows start script; the app stays on 127.0.0.1
- [ ] Owner sets it up (Q2) → live test on the phone (mic, PWA install, offline recording)
- [ ] Optional: always-on cloud hosting (needs a decision on where documents live)

## M5: "Plugin" mode
- [x] MCP server (`server/mcp.js`, stdio, zero deps): list/read/search documents, search verbatim transcripts, write with the compile guard, create projects, optional `compile_speech`. Setup in README
- [ ] Live check in the owner's Claude Desktop (needs the config snippet from the README)

## Later / tentative (from VISION §3)
- Multi-model routing (cheap compile, strong reasoning)
- Group/meeting capture
- Research agents (explicitly out of focus for now)
