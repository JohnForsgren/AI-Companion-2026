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

## Autonomy / restart setup
- The owner's RPA tool (`ChatJoy_Image_Generator/tools/RPA-Desktop-Resumer`) is Windows PowerShell + a desktop-app bridge that resumes a chat in the Claude desktop app. It can't be driven from the Linux device shell. The owner can arm it himself; see its `AGENTS.md`.
- Chosen instead: a **scheduled task that starts a fresh session every 5 h** until 2026-12-10 23:00 CET. Each run reads AGENTS.md → HANDOVER.md. Runs need the **owner's laptop awake with the Claude desktop app open**: the deploy key and the device shell (the only place with ssh to GitHub) live there. The cloud workspace has no ssh client, and GitHub isn't linked to the Claude account. If a run finds the device unreachable, it should write what it would have done into its final message and stop.
- If GitHub gets linked to Claude later (claude.ai → Settings → Connectors → GitHub), scheduled runs could clone and push from the cloud without the laptop.
