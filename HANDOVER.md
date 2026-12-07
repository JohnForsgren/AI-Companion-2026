# HANDOVER: read this first (after AGENTS.md)

_Last updated: 2026-12-07 ~23:15 CET, end of Session 1 (interactive with the owner, then building)._

## Where things stand
- **M1 is done** (see docs/ROADMAP.md): push-to-talk PWA → OpenAI transcription → router → compile into Markdown project documents (scoped context, shrink guard) → short reply; "show me" → on-screen panel; raw transcripts kept verbatim; **version history with undoable restore**; **crash-safe recording** (chunks in IndexedDB, unsent recordings offered after a reload, retry on failure); **long recordings** in 10-min segments.
- **M2 (Google Drive) is built and tested against a simulated Drive.** `STORAGE=drive` + the owner's OAuth client (QUESTIONS Q3, not done yet) is all that's missing. Storage calls are async everywhere now.
- **Compile eval harness:** `scripts/eval-compile.js` + 5 speech fixtures. Live mode needs `OPENAI_API_KEY` and `ALLOW_AGENT_API_CALLS=true` in .env.
- Tests: `npm test` → 36/36. Browser checks: `test/ui/` (see its README; run them in the cloud workspace, which has Playwright).
- **Never run against the real OpenAI API yet.** Check whether `.env` now has a key (`grep -c OPENAI_API_KEY=sk .env`, never print the value). If it does and `ALLOW_AGENT_API_CALLS=true`, step 1 below gets much more valuable.

## Suggested next goals (guidance, not limits: the scope is the whole vision; see AGENTS.md "Scope")
1. **If a real key is available:** run `node scripts/eval-compile.js`, read the compiled docs critically, and tune `server/prompts.js` until all 5 fixtures pass. Also check that the device shell can reach api.openai.com. Record results in INSIGHTS. **If there's no key:** skip, but do a careful self-review of the prompts against VISION §2.3 with the mock, and add 3 more tricky fixtures (e.g. the user dictates a list then reorders it; a long monologue touching 3 documents; a correction of something said in an *earlier* message).
2. **M3: section index + voice navigation.** Give the router a compact index of `## ` headings per document (cheap, already parseable by `server/markdown.js`), so "Jessica's traits" finds the right doc/section in big projects without loading bodies. Handle "open the character sheet" / "switch to DesignJoy" as commands the UI follows (the response already carries projectId/focusDocId). Tests for both.
3. **M1.5 leftover:** clearer user-facing errors when the OpenAI key/quota fails (map 401/429/insufficient_quota to plain messages in `server/openai.js`; show them in the UI). Tests with the mocked fetch.
4. **M5 plugin (MCP server)**: expose list_projects / read_doc / compile_into_doc / search_transcripts over stdio using the same storage + agent, so Claude/ChatGPT desktop can use the documents. Owner's spec says "plugin rather than a standalone app".

## Known issues / caveats
- On a phone, the mic needs HTTPS (QUESTIONS Q2). PC/localhost works.
- `gpt-5-mini` is the default model name, unverified against the owner's key (Q4).
- The mock dev server (`scripts/dev-mock.js`) is for UI checks only; it doesn't exercise prompt quality.
- `docs/preflight-check.md` in the owner's folder is an untracked report from the 2026-12-07 preflight; leave it.

## How to verify UI changes
The device shell (owner's PC, Linux VM) has Node but no browser. For screenshots and browser checks: copy the project into the cloud workspace (`device_stage_files`, or tar it in the device shell and stage the tarball), run `node scripts/dev-mock.js 8799` there, and run `python3 test/ui/*.py` (Python Playwright + fake mic are available in the cloud workspace).
