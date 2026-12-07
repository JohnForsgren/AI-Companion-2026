# Insights & decisions

Durable learnings that are not needed every session. Add new entries at the top with a date.

## 2026-12-07: Concurrency
- Compile is read → LLM (seconds) → write. Two messages for the same doc would silently lose one edit. `server/lock.js` (keyed in-process mutex) serializes per `project/doc`; project/doc *creation* is serialized under `__structure__`; DriveStorage serializes writes per project (`project.json` is read-modify-write). The test `concurrent messages ... never lose` fails without the lock (verified).
- Single server process assumed. If we ever run several instances against one Drive, this needs Drive-side revision checks (ETags) instead.

## 2026-12-07: Drive storage design
- **Markdown files, not Google Docs.** Exact round-trip of our section format, readable in Drive, no conversion loss. A Google Doc export can come later.
- Drive objects are found by `appProperties` (aicRoot / aicKind=project / aicDoc / aicHist), never by name, so renames in Drive don't break anything. drive.file only sees app-created files, which is exactly what we query.
- `project.json` per project folder holds metadata + docId→fileId. Documents are always read fresh (the user may edit the .md in Drive).
- Transcripts and conversations stay in LocalStorage even in Drive mode (safety copy, works when Drive is down).
- The OAuth callback is the only non-API route; it's protected by a single-use `state` (10 min), not the app token (it's a top-level navigation from Google). Errors redirect back to `/?drive_error=…`.
- Google "Testing" apps may force reconnection about weekly; publishing a drive.file-only app shouldn't need verification (told the owner to double-check).
- Gotcha: closures in a `while ((m = re.exec()))` loop capture the shared `m`. Copy it per iteration (bit the fake Drive's query parser).

## 2026-12-07: Recording
- Each 1 s MediaRecorder chunk is written to IndexedDB immediately (`ai-companion-audio` DB). A recording is deleted only after its text has reached the server (which logs it before any LLM call).
- Segments: a new MediaRecorder on the same stream every 10 min of *recorded* time (pauses don't count); start the new recorder before stopping the old one, so there's no gap. Per-segment texts are cached, so a retry only re-transcribes failed parts. `localStorage.segmentMs` overrides the length (tests only).


## 2026-12-07: Initial architecture decisions
- **Zero dependencies.** Node's built-in `http`, `fetch`, `FormData` and `Blob` (Node ≥18) cover everything. No `npm install` on the owner's Windows PC, and nothing breaks in network-restricted agent sandboxes.
- **Pipeline = router → compile (per target doc) → short ack**, or router → answer. The router only sees project/doc titles and one-line summaries, never document bodies, which keeps the context per request small. Compile sees only its target document (or an outline plus the hinted sections when the document exceeds `MAX_DOC_CHARS_IN_CONTEXT`, default 40k chars).
- **Edits are section-level ops** (`append` / `replace` / `insert_section` on `## ` headings) rather than "rewrite the whole document". The LLM can't accidentally delete the rest of the document, and big documents don't need to be re-sent.
- **The shrink guard** (`markdown.js applyEdit`): a `replace` whose new body is under 60% of a section longer than 200 chars becomes an `append`, unless `allowShrink` is set (only when the user explicitly asked to delete). This enforces "compile, never summarize" in code, not just in the prompt.
- **History before every save** (`history/<docId>/<timestamp>.md`). Cheap and gives undo.
- **Raw transcripts are written twice:** first to the global log (`data/transcripts/`) before any LLM call, then to the project's log after routing. Audio transcribed but never sent is also logged (`voice-raw`).
- **Unknown docIds from the router are ignored**, not turned into new documents (a bug found by a test on 2026-12-07). Only `newDocTitle` creates documents. If capture ends up with no target, content goes to a "Notes" doc, so it is never dropped.
- **Transcription prompt**: project names and document titles are passed as the `prompt` parameter so character and project names are spelled correctly.
- **Chat Completions API** with `response_format: json_object`. No `temperature` is sent (GPT-5-family models reject non-default temperature).
- **Mic on phones requires HTTPS.** On the PC, localhost works.
- CSS gotcha: `[hidden]` gets overridden by `display:flex` on the same element. There is a global `[hidden]{display:none!important}` in styles.css.

## Autonomy / restart setup (2026-12-07)
- The owner's RPA tool (`ChatJoy_Image_Generator/tools/RPA-Desktop-Resumer`) drives **Codex** chats only. For Claude, the tested solution is **Claude Wake** (Framegrid repo `tools/Claude-Wake`, `scripts/claude-wake.sh`). Source of truth for restart/wake knowledge: `RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md`. Put new insights there, not here.
- Setup used for this project: a recurring **scheduled task** (fresh session each run, the computer + AI Companion folder + Framegrid repo attached, permission mode auto) every 5 h until 2026-12-10 23:00, plus one pre-added Claude Wake entry per run (`--keep 120`).
- 2026-12-07 22:27 live test PASS: timer wake from sleep (locked, no login) → fresh session reached the device. Caveat: folders had to be requested once inside the session (granted immediately).
- The laptop must be plugged in (wake timers are off on battery). The Claude desktop app must stay running and signed in.
- A Windows sleep script written earlier the same evening (`tools/sleep-wake`) was removed: Claude Wake already does this and is tested.
