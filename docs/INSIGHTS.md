# Insights & decisions

Durable learnings that are not needed every session. Add new entries at the top with a date.

## 2026-12-08: Detail guard (server/details.js)
- Deterministic check after every compile part: numbers with ≥ 2 digits and runs of capitalised words that are NOT the first word of a sentence ("Margaret Hale", "Great Britain", "MVP") must appear in the target docs. Names match by stem (Swedish genitive "Jessicas" / English "Jessica's" → "jessica"), multi-word names when every word is present; numbers match after stripping separators ("10 000" = "10,000"; "2,5" = "2.5") or when the digits stand alone anywhere ("10:30" vs "10.30").
- Missing → ONE `REPAIR` call (append-only, may answer `leftOut` for corrected/abandoned details such as "Leeds, no, York") → still missing → `result.possiblyMissing` → UI notice with "Add the original sentences" (verbatim, under "Unsorted (verbatim)"). Single digits are ignored on purpose (compile writes "three").
- Risk to verify with the real key: the repair step re-adding abandoned content. The eval's `mustNotContain` (e.g. Leeds, nine euros) catches this.
- Meetings: guard checks only the NEW meeting section, so names from older meetings can't mask a dropped one.

## 2026-12-08: Robustness learnings
- Windows `fs.renameSync` over a file held by antivirus/OneDrive/an editor fails with EPERM/EBUSY → writeFileAtomic retries ~2 s (Atomics.wait as a sync sleep).
- project.json lost updates (crash between doc write and meta write; MCP process + web server are separate processes, in-process locks don't cover that) → LocalStorage re-attaches orphan `docs/*.md` on read.
- Manual edits: GET doc returns `rev` (sha1 prefix of the content); PUT with `baseRev` → 409 if changed. Timestamps were not enough (two saves in the same millisecond in tests).
- The client's `api()` marks "fetch threw" (server unreachable) as `offline`; only those items go to the outbox and are retried automatically. HTTP errors keep manual Retry, so an empty OpenAI account can't cause a retry loop.
- OpenAI request shapes are unverified: a 400 naming a parameter triggers one retry without optional fields (transcription: only file + model; chat: without response_format). `node scripts/check-openai.js` verifies the setup with a 1 s WAV tone.
- The device shell's /sessions disk is shared and nearly full: tests must delete their temp dirs (test/helpers/tmp-cleanup.js). On "No space left on device", `rm -rf $HOME/tmp/aic*`.
- Google Doc export: upload Markdown with file mimeType `application/vnd.google-apps.document` (Drive converts); re-export = media PATCH on the same file id. Conversion of Markdown is per Drive docs (2024+), unverified here until the owner's OAuth client exists.

## 2026-12-07: Reorganize safety check
- `coverage(before, after)` in agent.js compares the distinct content words (≥3 letters) of the OLD body (headings excluded, since they're structure) against ALL words of the NEW version (headings included, since content may move into "## Jessica"). Save only if distinct ≥ 0.97 and the word ratio is ≥ 0.7 (merging true duplicates legitimately shortens). Tests show a faithful regroup passes and a summary fails. Tune thresholds with real-key results if needed.

## 2026-12-07: OpenAI model deprecations (checked on developers.openai.com/api/docs/deprecations)
- **gpt-5-mini shuts down 2026-12-11** → default chat model is now **gpt-6.1-terra** (OpenAI's recommended replacement; Chat Completions + structured output supported, tool calling only via the Responses API, which we don't need; $1 / $5 per 1M input/output tokens as of Nov 2026). OpenAI also has a cheaper "GPT-6 Luna" (~1/10 of Terra), a candidate for the router step once real-key evals exist. Don't switch without an eval.
- **Transcription:** gpt-4o-transcribe / mini / whisper-1 / gpt-4o-transcribe-diarize shut down **2027-02-26** → default is now **gpt-transcribe** (`/v1/audio/transcriptions`; fields `prompt` (free-text context), `keywords` (literal terms), `languages` (replaces `language`); default JSON `{text, languages}`). `server/openai.js` picks the fields by model generation. We send `languages[]` as a repeated form field: the docs don't show the multipart array syntax, so **verify on the first real-key run**. The `keywords` field isn't used yet; it could carry project/character names (better than prompt).
- **gpt-transcribe does NOT do speaker diarization.** Only the deprecated gpt-4o-transcribe-diarize does (`response_format=diarized_json`, `chunking_strategy=auto` for >30 s, `known_speaker_names[]`/`known_speaker_references[]`), until 2027-02-26. So meeting mode with speaker labels would have a short life; build meeting mode without diarization first.
- **TTS:** gpt-4o-mini-tts / tts-1 shut down **2027-01-06**; the recommended replacement is gpt-realtime-2.1-mini (Realtime API, a different interface). **Migrated 2026-12-08 evening:** `speak()` picks the model automatically (gpt-4o-mini-tts until 2027-01-06, then gpt-realtime-2.1-mini; a model_not_found/404 from /audio/speech also falls back once) unless `OPENAI_TTS_MODEL` is set. Realtime path: Node's built-in WebSocket (`new WebSocket(url, { headers: { Authorization } })` works in Node 22 / undici — verified by `test/realtime_tts.test.js` against a tiny RFC 6455 server in `test/helpers/fake-ws-server.js`), `session.update` with `output_modalities:['audio']`, `audio.output.format {type:'audio/pcm', rate:24000}`, instructions to read verbatim, then `conversation.item.create` (input_text) + `response.create`; PCM16 deltas from `response.output_audio.delta` (GA) or `response.audio.delta` (beta) are wrapped in a WAV header; `/api/speak` sends `audio/wav`. The gpt-realtime-2.1-mini model card lists /v1/audio/speech as NOT supported (only /v1/realtime). Unverified against the real API: `node scripts/check-openai.js --tts` now tries the Realtime voice too. Risk: a voice model may paraphrase instead of reading verbatim; the device voice remains the fallback.

## 2026-12-07: Concurrency
- Compile is read → LLM (seconds) → write. Two messages for the same doc would silently lose one edit. `server/lock.js` (keyed in-process mutex) serializes per `project/doc`; project/doc *creation* is serialized under `__structure__`; DriveStorage serializes writes per project (`project.json` is read-modify-write). The test `concurrent messages ... never lose` fails without the lock (verified).
- Single server process assumed. If we ever run several instances against one Drive, this needs Drive-side revision checks (ETags) instead.

## 2026-12-07: Drive storage design
- **Markdown files, not Google Docs.** Exact round-trip of our section format, readable in Drive, no conversion loss. A Google Doc export can come later.
- Drive objects are found by `appProperties` (aicRoot / aicKind=project / aicDoc / aicHist), never by name, so renames in Drive don't break anything. drive.file only sees app-created files, which is exactly what we query.
- `project.json` per project folder holds metadata + docId→fileId. The project listing is cached for 30 s (`DriveStorage.LIST_TTL_MS`); unknown project ids force a real reload (another device may have created it). Documents are always read fresh (the user may edit the .md in Drive).
- Transcripts and conversations stay in LocalStorage even in Drive mode (safety copy, works when Drive is down).
- The OAuth callback is the only non-API route; it's protected by a single-use `state` (10 min), not the app token (it's a top-level navigation from Google). Errors redirect back to `/?drive_error=…`.
- Google "Testing" apps may force reconnection about weekly; publishing a drive.file-only app shouldn't need verification (told the owner to double-check).
- A doc deleted/trashed in Drive is recreated from the last content seen in this process, else from the newest history version; with no copy anywhere → 410 with a clear message. Drive version names are strictly increasing (same-ms saves made 'newest version' ambiguous; found by a test).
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

## 2026-12-08 (07:31 run): review and tooling learnings
- **Flex `min-height: auto` trap:** a column flex item containing a scroll container still grows with that container's content unless the item itself has `min-height: 0`. On phones this made the whole page grow and scroll. `phone_layout_check.py` guards it.
- **One send at a time, never drop:** client code paths that discard their own copy (audio after transcription, pendingTexts in the outbox) must hand the text to something durable *before* any early return. `sendMessage` now persists first and chains sends.
- **Fenced code in Markdown:** toggle-on-any-``` parsing is dangerous for section edits. Use CommonMark rules (same char, closing run ≥ opening, no backtick in a backtick info string) and ignore unclosed fences; `fenceMask` in server/markdown.js (mirrored in app.js).
- **Drive metadata cache:** any full reload that replaces an in-memory map can resurrect stale state for entries written during the reload. Keep entries written during the load and re-install the entry after each metadata write.
- **Destroying a request socket at a size limit** looks like "offline" to the client; drain and answer 413 instead.
- **Moving files cloud → laptop:** `device_commit_files` right after writing to /mnt/user-data/outputs can deliver a *previous* version of the file (storage lag). Always compare md5 on the device before committing; this run committed an intermediate app.js once and had to fix it up.
- Browser checks that count the mock's fake transcription parts need a fresh `dev-mock.js` each; otherwise they report false failures.
- **OpenAI web search (2026-12):** Responses API `POST /v1/responses` with `tools: [{type: "web_search"}]` (not `web_search_preview`), `include: ["web_search_call.action.sources"]` for the full source list; text in `output[].type=="message"` → `content[].type=="output_text"`, citations as `annotations[].type=="url_citation"` (url, title). Recommended model gpt-6.2-astra; search context capped at 128k; ~$10 per 1k calls + search tokens at model rates. Guide: developers.openai.com/api/docs/guides/tools-web-search. The UI must show citations as clickable links (OpenAI's requirement).
- **Negative controls on the device:** back up each changed file to its own path before restoring HEAD (`~/nc/<name>.new.js`), never loop-overwrite into one temp file (the auto-mode check blocked such a command for good reason).

## 2026-12-08 (12:31 run): learnings
- **Cloud ↔ laptop workflow that works:** stage a tarball of the device clone into the cloud (write it into the owner's folder as `agent-transfer.tmp`, gitignored), work + test + Playwright in the cloud, then `git format-patch synced` → tar → `device_commit_files` → `git am` on the device. Use a **new staged file name for every transfer** (`/mnt/user-data/outputs/x<timestamp>.tmp`): re-using one name delivered the previous tarball once (storage lag/caching). `git am` on the device needs `git config user.name/email` in the clone (abort fails without it).
- **Review pattern that paid off:** one fresh subagent per module group, told to prove every finding with a failing test and not to fix; then copy the tests and fix. ~35 real bugs in one hour. A final review of the run's own diff still found 3.
- **Playwright sync API + route handlers:** `time.sleep` in a sync route handler blocks the whole client (later clicks wait), so "slow server" checks must use the async API with `asyncio.sleep`.
- **Tidy-up guard:** heading words are content (names); only a small list of generic structure words may be renamed. Numbers of any length count.
- **dotenv:** strip ` # comment` after unquoted values and after a closing quote; `#` without a space before it stays (URLs).
- **Eval scoring:** substring matching gives false passes for short facts ("Ben" in "benefits", "14" in a timestamp); match at word start, short words exactly, and allow "a|b" alternatives for inflected forms.

## 2026-12-08 evening (17:31 run)
- **Node's built-in WebSocket accepts headers** (`new WebSocket(url, { headers: { Authorization } })`, undici, Node 22) — proven by a test against a 60-line RFC 6455 server (`test/helpers/fake-ws-server.js`), so the Realtime API needs no npm package.
- **Web Share Target (GET)** replaces the action URL's query, so recognise a share by its own params (title/text/url), not by a marker param. Handle launch params once per page load and also when the server is offline (init's offline branch), or a "Record" shortcut fires later by itself. Cache navigations under the path without the query (shared text would sit in Cache Storage).
- **pointercancel** (incoming call, system gesture) is followed by pointerleave; handle cancel first and clear `holding`, or the leave handler sends a half-finished recording.
- **OOXML gotchas:** run properties must follow schema order (rFonts before b/i/color) or Word may refuse the file; Word needs a paragraph after a table; a numbered list needs its own `w:num` (with startOverride) to restart; "loose" Markdown lists (blank lines between items) must not end the list. `zlib.crc32` exists from Node 20.15/22.2 (fallback table for 18).
- **Client Markdown:** finish code spans and links before marker regexes (park them behind placeholders), or a marker inside a URL breaks out of `href`. Use the same line split (`\r\n|\r|\n`) in renderer and in anything that maps `data-line` back to the source.

## 2026-12-08 night (22:31 run): first real-key measurements
- **All models answer with the owner's key** (`check-openai.js --all`): gpt-6.1-terra (JSON mode), gpt-transcribe, gpt-4o-mini-tts, gpt-realtime-2.1-mini (Realtime WebSocket), gpt-6.2-astra (web_search). `/v1/models` also lists gpt-6-luna/sol, gpt-6.2-sol, gpt-5.x.
- **Latency per voice message (before this run's changes):** router ~2.5 s + compile ~3 s per doc (sequential) + ACK ~2 s ≈ 10–13 s. Now compiles run in parallel and the reply (ACK_EARLY) is written during the compile: ~7 s. gpt-6-luna was not faster than terra for the router; `reasoning_effort` doesn't matter (terra uses 0 reasoning tokens; `minimal` is rejected, only none/low/medium/high/xhigh).
- **Transcription:** gpt-transcribe on TTS audio: WER 0–5 % (EN/SV); a 7-minute MP3 (5.7 MB, 1100 words) transcribed in 10.7 s at 2 % WER, nothing cut off. `languages[]` and `prompt` fields accepted.
- **Realtime voice reads verbatim** (it did not answer a question contained in the text), ~1.6–3.8 s per reply vs ~1.5 s for gpt-4o-mini-tts. Symbols are read literally: "›" became "greater than" → `speechText()` cleans text before speaking.
- **Tokens are cheap here:** a 2-message compile fixture ≈ 6–7k input / ~1k output tokens. Pricing page (unconfirmed extraction): terra ≈ $0.50 / $2.50 per M tokens; the whole eval suite costs a few cents. TTS is the slowest part of e2e tests (30 s for 7 min of audio).
- **Router failure seen live:** near-miss ids ("reseanteckningar" for "resanteckningar"); `findRef` repairs ids by normalised id/title and ≤2 typos (unique match only).
- **Model confusions seen live and fixed in the prompt:** "maybe thirty" (an unsure fact) marked [tentative]; a tentative clause sharing a line with a decision, so the badge looked like it applied to the decision.
- **Eval scorers must accept numerals:** the model writes "14 March", "€12", "30 minutes" for spoken "fourteenth of March", "twelve euros" — fixtures list alternatives (`a|b`).
- Background processes started with `&` in device_bash die when the call returns (even with nohup/setsid); run long jobs in the foreground in chunks < 180 s (several fixtures in parallel with `& … wait`).

## Light model vs default (owner idea 2026-12-08: "capture needs little intelligence, try light models")
Same evals, `OPENAI_CHAT_MODEL=gpt-6-luna` (≈ $0.05/$0.25 per M tokens, ~10× cheaper than gpt-6.1-terra; there is no "gpt-6-mini" on the key, luna is the light gpt-6 model):
- Router 22/22 (one earlier run named the existing "Marketing" doc as newDocTitle; harmless, resolveTargets reuses docs by title). Answers 8/8.
- Compile 11/13 after a scorer fix ("bad Wi-Fi"). Real misses: kept the corrected "40 seats" next to the correction in the 2300-word monologue; dropped "this is the real selling point" (ratio 0.39). Section headings were lazier ("Marketing › Marketing"). Terra: 13/13.
- Latency: ~4–5 s per message vs ~7 s with terra (router ~2–2.7 s either way; luna compile ~2 s).
- **Cost perspective:** with terra a whole hour of talking costs roughly $0.1–0.3 in chat tokens; transcription alone is ~$0.36/hour (gpt-transcribe ≈ $0.006/min). So the chat model is not the main cost; luna would save cents per hour at some loss of compile fidelity.
- Suggested split (not applied, owner to decide): `OPENAI_ROUTER_MODEL=gpt-6-luna` (fast, 22/22) and keep compile on terra. **For agent testing**, routine eval rounds can run on luna (`OPENAI_CHAT_MODEL=gpt-6-luna node scripts/eval-compile.js`) and only the final check on the default model.

## Latency work (2026-12-09)
- **Speculative compile** is safe because the speculative result is used only when the compile prompt would have been identical: same project, same single target, single-part message, doc ≤ MAX_DOC_CHARS_IN_CONTEXT (so section hints don't matter), and the doc content unchanged at apply time. Everything else = discarded + normal path. Questions (text ends with "?") and meetings don't speculate.
- **Corrections were slow** because the detail guard saw the old number ("500") missing and made a REPAIR call. Now skipped when the value was in the doc before this compile AND the sentence has a correction cue. JS `\b` doesn't treat å/ä/ö as letters: use `(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])` with the `u` flag.
- **Fast tier:** `service_tier: "fast"` (or "priority") is accepted by gpt-6.1-terra on chat completions; the response reports `service_tier: "fast"`. ~30–40 % lower latency on a busy evening.
- terra used a few reasoning tokens tonight (20–40) where it used 0 on 12-08; `reasoning_effort: none` wasn't faster.

### Session eval (2026-12-09 19:39 run)
- Single-message evals all passed while multi-turn use still had 4 real bugs (errand → own project, meeting into the wrong open project, second project of a message lost, scrapped idea left in another section). Multi-turn state (current project, conversation, earlier sections) is where the bugs are; `scripts/eval-session.js` is the cheapest way to find them (~3 ¢ per session).
- When a fix seems to need a prompt change, first look at the model's raw JSON (a 20-line script calling `llm.chatJSON` with the same prompt): for "scrap the betrayal" the model was right (empty replace + allowShrink) and the code dropped the edit.
- The router reliably fills `alsoProjects` only when a message really has content for two projects (no spurious ones in 29 cases); the eval now checks that on every case.
- Two agents in one repo: commit small, `git pull --rebase` before each push; set `git config --global user.name/email` in the device shell, or a rebase stops half-way ("unable to auto-detect email").
- **Multi-document compiles duplicate** when each per-doc call is told to keep shared points in both: the calls run in parallel and can't see each other's output, so each takes the whole passage. Watch the eval ratio (>1.0 = duplication), not just PASS: the café fixture passed at 1.78.
- **Blank-document speculation (2026-12-09):** with nothing open, the compile into a blank doc runs alongside the router; used only for a brand-new one-doc project. New-project messages ~9.3 s → ~5.5 s. Every terra call costs ~3–4 s of fixed latency on busy evenings, so fewer sequential calls beat smaller prompts.
