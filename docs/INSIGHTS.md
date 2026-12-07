# Insights & decisions

Durable learnings that are not needed every session. Add new entries at the top with a date.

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
- The owner's RPA tool (`ChatJoy_Image_Generator/tools/RPA-Desktop-Resumer`) drives **Codex** desktop chats (it reads `~/.codex/sessions` and sends to Codex thread IDs). It **cannot resume a Claude session**. Its power logic (wake task, keep-awake, sleep cutoff) is the model for ours.
- Claude scheduled tasks start fresh sessions, but they can't wake a sleeping PC, and the device shell is a Linux VM that can't sleep or wake Windows.
- Solution: `tools/sleep-wake/AICompanion-SleepWake.ps1`, run by the owner once on Windows. It registers Windows tasks that wake the PC a few minutes before each Claude session time, keep it awake for 2 h, then sleep it (skipped if the PC was used in the last 10 min). `-Test` performs a real sleep→wake check; `-Status` shows tasks, log and Windows power events.
- Session times must match between the Claude scheduled task and the script (`-Times`). Default: 04:47, 09:47, 14:47, 19:47, 23:47 Europe/Berlin, until 2026-12-10 23:00.
- Runs need the laptop awake with the Claude desktop app open and signed in (the device bridge goes through it). The deploy key and the device shell (the only place with ssh to GitHub) live there. The cloud workspace has no ssh client, and GitHub isn't linked to the Claude account.
- The script could not be syntax-checked with PowerShell in the sandbox (download blocked). It was hand-reviewed, so the owner's `-Test` run is its first real check.
