# Session log (append-only, newest at the bottom)

## 2026-12-07 21:30 → ~02:15 CET: Session 1 (with owner, then building until the first scheduled run)
- Read the owner's 3 Drive spec docs; wrote docs/VISION.md (condensed, with owner decisions).
- Owner decisions: PWA, OpenAI for STT + LLM, Drive `drive.file` for storage (local store first), fresh session every 5 h, GitHub repo JohnForsgren/AI-Companion-2026 with a deploy key in `.git/claude/`.
- Built M1 v0.1: zero-dependency Node server + PWA; push-to-talk with pause; transcription; router/compile/answer pipeline; section-level edits with shrink guard; history; transcripts; display panel.
- Tests: 18/18 pass (`npm test`). Headless browser check against `scripts/dev-mock.js`: no console errors, and the record → pause → resume → done → compile → show flow works. Fixed a `[hidden]` CSS bug and mobile record-bar overflow.
- Not yet tested with a real OpenAI key (owner must add `.env`).
- 22:00–22:45: autonomy. Found that the RPA is Codex-only; reused the tested Claude Wake tool from Framegrid instead (my own sleep script removed). Live test of a fresh scheduled session after a timer wake: PASS. Recurring 5-hourly scheduled task + 15 Claude Wake entries set up until 2026-12-10 23:00. Pointer doc written in the RPA folder (CLAUDE-CONTINUATION.md); Framegrid weekly plan marked lower priority than AI Companion.
- 22:45–23:15: building (after the preflight passed: a fresh scheduled session can do everything the runs need). Added version restore (API + UI), crash-safe recording (IndexedDB) + long-recording segments, the compile eval harness (5 fixtures), async storage and Google Drive storage (drive.file OAuth, Markdown files, history, local transcripts, import of local projects) with a simulated-Drive test suite. 36/36 tests; browser checks pass (test/ui).
- (cont.) plain-language OpenAI errors (no retry on insufficient_quota), section index in doc metadata → router, `navigate` intent + UI. 44/44 tests.
- (cont.) M5 plugin: MCP server over stdio (7 tools, in-order processing, compile guard on writes), README setup for Claude Desktop. 49/49 tests.
- (cont.) self-review fixes: per-document locks so concurrent messages can't overwrite each other (negative control verified), locked project/doc creation (no duplicates), Drive writes serialized per project, and the server refuses HOST≠localhost without APP_TOKEN. 52/52 tests.
- (cont.) capture safety net (answer step flags misrouted content → compiled too), per-project standing instructions (storage, prompts, ✎ dialog). Mobile browser check OK. 55/55 tests.
- (cont.) spoken replies (TTS endpoint + setting; stops when recording starts). README usage notes. 56/56 tests.
- (cont.) completeness check (AUDIT prompt, /audit + /edit endpoints, UI with Add/Skip/Add all), file import (.md/.txt/.docx zero-dep reader, /import endpoint, UI). 62/62 tests; browser checks OK.
- (cont.) Search tab + /api/search (docs + transcripts), project export (.md, optional transcripts), shared server/search.js (MCP reuses it). 64/64 tests.
- (cont.) Phone access prepared (researched Tailscale Serve docs): docs/PHONE.md, Windows start script, QUESTIONS Q2 updated.
- (cont.) Card view: list items as cards with High/Medium/Low priority stored as `[prio: …]` in the Markdown; priority endpoint (locked, history kept); compile prompt keeps/sets markers. 67/67 tests; browser check OK.
- (cont.) Researched OpenAI deprecations: gpt-5-mini shuts down 2026-12-11 → default chat model gpt-6.1-terra; transcription → gpt-transcribe (model-aware fields); diarization/TTS deprecations documented. 68/68 tests.
- (cont.) Meeting mode: MEETING prompt → dated section in "Meeting notes" (discussion, decisions, action items, open questions), toggle in the UI. 70/70 tests; browser check OK.
- (cont.) Drive robustness: recreate docs deleted in Drive (cache → newest version → clear 410), strictly increasing version stamps. 73/73 tests.
- (cont.) Long monologues compiled in ~900-word parts at sentence boundaries, sequentially (each sees the updated doc); raw transcript stays whole. 75/75 tests.
- (cont.) Undo per message: saveDoc returns savedVersion (local + Drive); agent returns result.undo {docId: version}; ↶ Undo chip in the UI. 76/76 tests; browser check OK.
- (cont.) Hold-to-talk (pointer + Space bar, tap flow unchanged); answer context includes recent verbatim project transcripts. 77/77 tests; all 3 browser checks pass.
- (cont.) Inbox project for content with no project; unsent typed/transcribed messages persisted in localStorage and re-offered after reload. 78/78 tests; browser check OK.
- (cont.) Tidy up / reorganize: REORGANIZE prompt, coverage check (old body words vs whole new doc), API + voice intent + button, undoable. 81/81 tests; browser check OK.
- (cont.) Voice "move" intent: verbatim section move between docs (moveSections), destination written first, both undoable; README usage list updated. 84/84 tests.
- (cont.) Drive: 30 s TTL cache for the project listing (the router lists projects on every message); unknown ids force a real reload. 85/85 tests.
- (cont.) Fixed a tap/hold race in hold-to-talk (a quick tap during a slow first microphone start could turn into a "hold" and auto-send later), found by the full browser regression run. Forced-sleep script added (scripts/windows/sleep-schedule.ps1). All browser checks pass. End of session 1 (~23:50); the next run is 02:31.

## 2026-12-08 00:12–~01:00 extra night run (scheduled, unattended), cut off by the usage limit
- Built and committed (all tested, pushed, synced): detail guard (numbers/names must reach the docs; one repair call; "add the original sentences"), 4 harder eval fixtures (+ mustOrder, [tentative] scoring), `[tentative]` marker for undecided ideas, meetings compiled in parts, bounded router project list, plain-language Drive 403s, Windows rename retry, offline outbox + idempotent messages (clientMsgId) + queued context, device-voice TTS fallback, editor conflict protection (rev/409), orphan-doc healing, compile/tidy keep external changes, transcription hint from section headings, OpenAI optional-field fallback + scripts/check-openai.js, Google Doc export (Drive), purpose templates, OPENAI_ROUTER_MODEL, cross-project move (Inbox → project), keyword "second look" for answers, multi-doc compile hint, phone layout fixes, tests clean their temp dirs.
- Tests: npm test 123/123; browser checks (test/ui, 12 scripts) all pass.
- Not done (cut off): PWA PNG icons (192/512/apple-touch; rendered but not committed), final handover, `claude-wake.sh done` (entry expired on its own at 02:20), schedule-status refresh.
- The 02:31 run never reached the laptop (no device session, no commits): the usage limit was still exhausted. See ChatJoy_Image_Generator/tools/RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md (results log, 2026-12-08).


## 2026-12-08 07:31–~08:15 scheduled run (unattended)
- Phone layout: the page grew with the conversation (flex min-height), so the mic and project picker scrolled away; now panels scroll inside, mic at the bottom, doc toolbar one swipeable row, newest reply kept in view. New browser check `phone_layout_check.py`.
- Server strict review (subagent, each finding reproduced with a failing test first): code fences hid headings (a later replace could wipe sections); stale `replace` after an outside change → append; a failed detail check aborted long messages; Drive listing/write race dropped docs from project.json; Drive orphan healing; oversized body → real 413; .docx zip bomb / truncated zip → 400.
- Client strict review: sends are now queued in order (a voice note recorded while a reply loaded was silently lost); exclusive recorder start (double press left the mic on); queued recordings with a server error can be discarded; review mode no longer overwrites typed text. New browser check `concurrent_send_check.py`.
- PWA PNG icons (192/512/maskable) + apple-touch-icon.
- Tests: npm test 135/135; all 14 browser checks pass.
- Another session (the owner's, apparently) pushed docs/RUN_INSIGHTS.md + AGENTS.md changes during this run; rebased cleanly.
- Stray file left in the owner's folder (couldn't delete): `test/pwa-test.snippet.js` (a test snippet already merged into test/server.test.js); safe to delete.
- (cont., after the owner asked to keep going at ~08:10) AGENTS.md: never stop early, what to do when blocked. **Web lookups** via OpenAI's built-in web search (router intent `lookup`, sources, Shown panel, "Add to project as AI note"); COMPILE rule: looked-up content the user asks to add is `{AI: …}`. Review of mcp/auth/meeting/lookup → fixed meeting deadlines, MCP notifications, one-line headings, Google token sharing between processes. 141/141 tests; 15 browser checks pass.
- (cont.) Check unsure facts (button + voice `check_unsure`), detail guard fixes (word-boundary names, decimals/abbreviations, adjacent numbers), .docx fixes (breaks, hyphens, numbered lists, bad char refs), Google token sharing, meeting deadlines, MCP notifications, one-line headings, two flaky tests made deterministic. End ~08:45 (forced sleep 09:01): npm test 147/147; browser checks pass (16 scripts).
- (cont.) Settings switch "Allow web lookups" (per device, travels with queued messages); voice `check_unsure`; .docx text boxes and numbered lists; service worker no longer caches the sign-in callback or error pages; ANSWER prompt offers a lookup instead of guessing outside facts; eval fixture lookup-then-add. Final: npm test 150/150, browser checks pass (16 scripts). Stopped ~08:45 only because the PC force-sleeps at 09:01.

## 2026-12-08 12:31–~13:30 scheduled run (unattended, AI Companion folder only)
- Worked in a cloud copy (staged as a tarball), sent each commit to the laptop as `git format-patch` → `agent-transfer.tmp` → `git am` in ~/work/ai-companion → `npm test` → push → rsync. 11 pushed commits.
- Six strict reviews by fresh subagents (server.js + eval scoring; agent.js newer functions; openai/search/config; client app.js; drive/mcp/markdown; this run's own diff). ~35 findings, each proven by a failing test or Playwright check first, all fixed (see HANDOVER "2026-12-08 12:31 run").
- Features: completeness check in batches (long recordings checked, not skipped); queue chip; phone doc panel default; per-request OpenAI timeouts; schedule page works without Claude Wake data and shows Worked/No work per run.
- Late: slow-mic hold-to-talk, detail guard (times, quotes, apostrophes), .docx (bold spacing, nested lists, footnotes), card duplicates, dev mock TTS.
- Tests: npm test 195/195; 26 browser checks pass. No OpenAI key yet (QUESTIONS Q1 unanswered).

## 2026-12-08 17:31–~19:00 scheduled run (unattended, AI Companion folder only)
- Workflow: cloud copy (git archive → `agent-transfer.tmp` → staged), changes sent back as a unified diff in `agent-transfer.tmp`, applied in ~/work/ai-companion by `~/ship.sh` (patch → npm test → commit → pull --rebase → push → rsync). ~17 pushed commits.
- Prompt review vs VISION §2.3 (no-op compile no longer rewords the summary; unsure facts kept + marked; allowShrink for abandoned content; language kept in audit/tidy; final meeting decisions only).
- Spoken replies after the gpt-4o-mini-tts shutdown: Realtime API voice (gpt-realtime-2.1-mini, WebSocket, WAV), automatic switch on 2027-01-06 or on model_not_found. Unverified against OpenAI.
- Phone: cancelled touch pauses instead of sending; PWA shortcuts + Android share target; Space-bar hint hidden on touch screens.
- Word export (.docx) of a project, zero dependencies; Word tables import as Markdown tables.
- Document view: nested lists, checkboxes (tap to tick, saved safely), tables, quotes, code, rules. Compile ticks a to-do when the user says it's done.
- Eval: `mustBeUnsure` + `unsure-facts-sv`; `check-openai.js --search/--all`.
- Four fresh-subagent reviews (prompts, this run's TTS/launch code, docx writer, renderer + tick): 17 real findings, each proven by a failing test or browser check, all fixed.
- Late: Open to-dos (Search tab, `/api/todos`, MCP `list_open_todos`, voice intent `todos`), per-document Word button; a 5th review (to-dos) fixed 2 bugs.
- Tests: npm test 232/232 (a 6th review fixed the `todos` intent: no-project case, one-line keys, >200 items, replace rule); all browser checks pass; new browser checks (touch_hold, launch_actions, review_launch_offline, docx_export, markdown_render, markdown_inline, task_tick, task_tick_edge) pass, older render/recording checks re-run and pass. Still no OpenAI key (Q1).

## 2026-12-08 22:31– scheduled run (unattended; first run with the real OpenAI key)
- check-openai --all: all OK. Compile eval live 9/12 → 13/13 (fixture numerals, tentative on own line, unsure ≠ tentative, new 2300-word long-monologue fixture, ratio 0.84).
- New real-key tools: `scripts/e2e-voice.js` (TTS → transcribe → message → speak through the HTTP server), `scripts/eval-router.js` (22 routing cases, 22/22 after the findRef fix), `scripts/eval-answers.js` (8 answer cases, 8/8). Token usage tracking (`llm.usage()`).
- Faster replies: parallel compile across docs + reply written during the compile (10.4 s → ~7 s). Live progress line in the pending bubble (`/api/progress/:id`).
- Spoken replies: "›" no longer read as "greater than".
- Later: answers read small projects whole; spend estimate in Settings (server/usage.js). Tests: npm test 259/259; browser checks progress, usage, flow, queue_status, lost_response, concurrent_send, phone_layout pass. OpenAI spend ≈ $0.6.

## 2026-12-09 19:22–20:30 (owner-started chat session)
Diagnosed the missed 07:31/17:31 runs (laptop restart → task suspended as device_absent). Built: speculative compile (~2.5 s faster with a doc open), meeting continuation across recordings, partial-section move, opt-in Fast tier, correction-aware detail check, per-step timings, measure-latency script. Live-tested check_unsure, cross-project move, meeting merge. Tests 283/283; compile eval 13/13 (after 2 fixture fixes), router 22/22. OpenAI ≈ $0.35. A scheduled run worked in parallel from 19:39.

## 2026-12-09 19:39–~21:00 scheduled run (unattended; in parallel with an owner-started session)
- New `scripts/eval-session.js` (multi-turn session eval, optional `--voice`), 9 sessions in `test/fixtures/sessions.json`.
- Fixed from live sessions: errands → Inbox; meetings routed; two-project messages (`alsoProjects`); scrapped ideas removed from other sections (empty replace + allowShrink).
- New: undo by voice (intent `undo`), browser check voice_undo_check.py.
- Fresh-subagent review: 2 undo bugs fixed (test/review_run3.test.js).
- Later: split a document by voice (intent `split`, verbatim section moves) + split tip; undo marks the undone message; second review (3 fixes, test/review_run4.test.js).
- Tests: npm test 311/311; live compile 13/13, router 31/31, sessions 10/10. OpenAI ≈ $0.95.
Continued 20:10–21:00 (owner: use the window until the 22:00 reset): embedded questions answered (alsoAsks), meeting continuation keeps repaired details, doc guess for speculation, duplication fix for multi-document compiles, README start guide, goals for the 22:31 run. Tests 310+; compile 13/13; sessions 7/7. OpenAI ≈ $0.7 for the whole session.
