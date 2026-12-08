# HANDOVER: read this first (after AGENTS.md)

_Last updated: 2026-12-08 ~13:05, during the 12:31 run (PC sleeps ~14:01)._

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
- **Card view** with priorities (`[prio: …]` markers in the Markdown).
- Models updated for OpenAI deprecations (see Known issues).
- **Meeting mode** (toggle next to the mic).
- Drive: documents deleted in Drive are recreated (last content / newest version).
- Long monologues are compiled part by part (~900 words each).
- ↶ Undo per message (saveDoc now returns `savedVersion`, the pre-save history entry).
- Hold-to-talk (mic button or Space); answers see recent verbatim transcripts ("where were we?").
- Inbox project for project-less content; unsent typed messages survive reloads.
- **Tidy up** (reorganize a doc under a code-enforced "nothing lost" check; button or voice).
- **Move sections between documents** by voice (verbatim, undoable).
- Drive project listing cached 30 s.
- **Detail guard** (2026-12-08): after each compile, code checks that the message's numbers and names (`server/details.js`) are in the target docs; missing ones get ONE `REPAIR` call (may leave out corrected/abandoned details), the rest are shown under the reply with "Add the original sentences" (verbatim, under "Unsorted (verbatim)"). Browser check: `test/ui/missing_details_check.py`.
- Eval: 8 fixtures (new: reordered list with `mustOrder`, 3-doc Swedish monologue, correction of an older message). COMPILE rule 4 now replaces old values already in the doc.
- Router project list bounded: 25 most recent projects in full, older by id+name.
- Meetings compiled in ~1200-word parts; detail guard on the new meeting section.
- `[tentative]` marker for undecided ideas (VISION §2.3: established vs tentative), dashed badge in the UI.
- **Offline outbox** (PWA): text/recordings that never reached the server are sent automatically when it's reachable again. Browser check: `test/ui/offline_outbox_check.py`.
- **Editor safety:** manual saves/restores go through the agent's per-doc locks; PUT sends `baseRev` (content hash from GET) and gets 409 if the doc changed since the editor opened; a reply arriving while editing no longer closes the editor; the editor is bound to the doc it was opened on.
- Settings → Voice: OpenAI or device voice; automatic device-voice fallback when TTS fails.
- Windows: atomic writes retry EPERM/EBUSY (antivirus/OneDrive locks).
- Drive 403s: rate limits retried; quota/permission/sign-in errors in plain language (shown next to the reply).
- Also (2026-12-08 night, late): cross-project voice move (Inbox → project, undo covers both), keyword "second look" for answers (`relatedSections`), each compile call knows the other target docs, idempotent `/api/message` (clientMsgId; resends after a lost response aren't compiled twice), queued messages keep their context (meeting mode/project), purpose templates for project instructions (router sees instructions), `OPENAI_ROUTER_MODEL`, Google Doc export (Drive mode), compile/tidy keep changes made elsewhere, detail guard ignores project/doc names. Open small item: PWA PNG icons (192/512 + apple-touch-icon) for reliable phone install.
- Tests: `npm test` → 175/175. Browser checks (test/ui, 21 scripts incl. 5 `review_*_check.py` from 2026-12-08 12:31 run; all pass ~13:00 incl. `unsure_check.py`; incl. `phone_layout_check.py`, `concurrent_send_check.py`, `lookup_check.py`) all pass as of 2026-12-08 ~08:15 (cloud workspace, Playwright; fresh `dev-mock.js` per script, see test/ui/README.md).
- **Web lookups (new 2026-12-08, owner request):** "look up… / search online / kolla upp…" → router intent `lookup` → OpenAI built-in web search (Responses API `web_search` tool) → short spoken answer, details + sources in the Shown panel, clickable sources, "Add to project as AI note" (Research doc, all `{AI: …}`). Settings → "Allow web lookups" per device; `WEB_SEARCH=off`, `OPENAI_SEARCH_MODEL` (default gpt-6.2-astra), `WEB_SEARCH_COUNTRY`. Unverified against the real API (no key). QUESTIONS Q6.
- Later review fixes (same run): meeting merge kept the first deadline only; MCP answered notifications; newline in headings injected sections; Google token file shared with the MCP process could be wiped by a stale refresh (now re-read on change, atomic, single-flight refresh).
- **2026-12-08 07:31 run:** phone layout fixed (the page grew with the conversation so the mic scrolled away; now mic at the bottom, panels scroll inside, doc toolbar one swipeable row); strict review fixes: code fences can't hide headings any more (a replace could wipe sections), stale `replace` after an outside change becomes an append, a failed detail check no longer aborts a long message, Drive listing/write race that dropped docs from project.json, Drive orphan-doc healing, oversized requests get a real 413 (the outbox no longer sees them as 'offline'), .docx zip-bomb/truncation guard, PWA PNG icons + apple-touch-icon. **Client review fixes:** a message made while another is processing (e.g. a voice note recorded while a reply loads) now waits its turn instead of being silently dropped; a double mic press can't start two recorders; queued recordings that get a server error can be discarded.
- **Never run against the real OpenAI API yet.** Check whether `.env` now has a key (`grep -c OPENAI_API_KEY=sk .env`, never print the value). If it does and `ALLOW_AGENT_API_CALLS=true`, step 1 below gets much more valuable: start with `node scripts/check-openai.js` (models, JSON mode, transcription fields), then the eval.

- **2026-12-08 12:31 run (strict reviews, 4 fresh subagents, every finding proven by a failing test first):** server: non-object JSON / bad URL escapes → 400. Eval scorer: word-start fact matching ("Ben" ≠ "benefits", "a|b" alternatives), ratio ignores links/markers/separators, AI note must carry its own source, `minRatio: 0` honoured. Agent: unknown router project → Inbox/Meetings (was transcript-only), tidy-up guard counts non-generic heading words (names) and all numbers, cross-project move by docId, accept-unsure keeps `$1` and nested brackets, completeness check skips one huge transcript instead of all (`skippedLong`), object-shaped meeting items. OpenAI: per-request timeout (`OPENAI_TIMEOUT_SECONDS`, 180/300 s), web search retries the minimum body before saying "model can't search", model errors name the right .env setting, robust JSON extraction. `.env` inline comments. Search: snippet around the match, NFC-insensitive. Client: double Done sent a recording twice; a new message overtook messages waiting in the outbox; a failed refresh replaced a processed reply with Retry; Add all + Add added twice; late doc responses overwrote the selected doc.
- Transfer note: this run worked in a cloud copy and moved commits to the device as patches via `agent-transfer.tmp` in the owner's folder (gitignored *.tmp; can't be deleted unattended; harmless).

## Suggested next goals (guidance, not limits: the scope is the whole vision; see AGENTS.md "Scope")
1. **If a real key is available** (`grep -c '^OPENAI_API_KEY=sk' .env`, `ALLOW_AGENT_API_CALLS=true`): `node scripts/check-openai.js`, then `node scripts/eval-compile.js`; read the compiled docs critically and tune `server/prompts.js`. This is still the single most valuable step and has never been possible (no key as of 2026-12-08 08:00).
2. **Keep the strict reviews going** (they found real bugs every time on 2026-12-08). Reviewed now: agent/server/storage/markdown, client app.js, mcp.js, google/auth.js, meeting merge, lookup. Also reviewed + fixed: details.js (names inside longer words, decimals/abbreviations, adjacent numbers), importers.js (breaks, hyphens, numbered lists, bad char refs). sw.js fixed (no caching of the sign-in callback/error pages). Done 2026-12-08 12:31: eval scoring, server.js routes, agent.js newer functions, openai.js/search.js/config.js, client app.js (second pass). Not yet: `server/storage/drive.js` since the last fixes, `server/mcp.js` second pass, `server/markdown.js` moveSections. New eval fixture `lookup-then-add-en` (mustHaveAINote) waits for a real key.
2b. Done 2026-12-08: **Check unsure facts** (Document tab button → web lookup of `[unsure: …]` lines → accept per item as `{AI: checked: …} [source]`). Voice command too (router intent `check_unsure`: "check the unsure facts in …"). Use a subagent that gets the code, not your conclusions, and verify each finding with a failing test first.
3. **Phone UX polish** (Q2 not done yet, so only headless): long-press/hold on a real touch device, the doc panel collapsed by default on very small screens, a visible "queued: N" indicator when messages wait their turn. Screenshot with `p.devices["Pixel 5"]` in the cloud workspace.
4. Drive Picker import only after the owner answers Q5.

## Owner-present task (do NOT do unattended)
**Session-relative forced sleep (owner request 2026-12-07):** today `scripts/windows/sleep-schedule.ps1` sleeps the PC at fixed times (90 min after each scheduled run). The owner wants it tied to each session like the RPA ("sleep 2 h after a session starts"). Proper fix: in the Framegrid repo's Claude Wake (`tools/Claude-Wake/ClaudeWake.ps1`, wake worker), when `keepAwakeUntil` passes (or the entry is `done`), **suspend the PC** if it was idle ≥ 5 min, then remove the fixed-time tasks (`sleep-schedule.ps1 -Uninstall`). It changes the tool the wake-ups depend on and can't be tested from the Linux device shell, so do it only in a session with the owner present: offline tests (`ClaudeWake.tests.ps1`) plus one short live sleep/wake test as on 2026-11-20. Record the result in `RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md`.

## Known issues / caveats
- On a phone, the mic needs HTTPS (QUESTIONS Q2). PC/localhost works.
- Default models changed on 2026-12-07 (gpt-5-mini shuts down 2026-12-11): chat **gpt-6.1-terra**, speech **gpt-transcribe**. Unverified against the owner's key; on the first real-key run, verify transcription fields (`languages[]`) and JSON mode (see INSIGHTS). TTS (gpt-4o-mini-tts) shuts down 2027-01-06; the replacement is the Realtime API (different interface, not built). Since 2026-12-08 the app falls back to the device voice automatically, so spoken replies keep working either way.
- The mock dev server (`scripts/dev-mock.js`) is for UI checks only; it doesn't exercise prompt quality.
- `docs/preflight-check.md` in the owner's folder is an untracked report from the 2026-12-07 preflight; leave it.

## How to verify UI changes
The device shell (owner's PC, Linux VM) has Node but no browser. For screenshots and browser checks: copy the project into the cloud workspace (`device_stage_files`, or tar it in the device shell and stage the tarball), run `node scripts/dev-mock.js 8799` there, and run `python3 test/ui/*.py` (Python Playwright + fake mic are available in the cloud workspace).
