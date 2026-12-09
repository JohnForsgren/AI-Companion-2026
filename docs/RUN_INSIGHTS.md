# Run insights: unattended AI Companion sessions

Source of truth for how the scheduled AI Companion runs behave (wake, sleep, usage limits, failures). Runs only have the AI Companion folder attached (since 2026-12-08), so they record run insights HERE, not in the ChatJoy repo. The ChatJoy file `tools/RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md` points to this file and holds the history up to 2026-12-08.

## How a run is set up (since 2026-12-08)
- Scheduled task "AI Companion: build session every 5h (AI Companion folder only)", computer + ONLY this folder attached.
- The PC is woken by pre-registered Claude Wake entries (Framegrid repo; registered 2026-12-07 for every run until 2026-12-10 23:31). Runs can't reach the wake list any more, so they don't mark entries `done`: each entry simply expires after its keep-awake (2 h), and the forced-sleep tasks (scripts/windows/sleep-schedule.ps1) still apply.
- Why: the ChatJoy folder contains AWS credentials, the Framegrid deploy key and personal files; unattended runs must not be able to read them.

## How to tell whether a run worked
- Commits on `main` in the run's time window (`git log --since ... --until ...`).
- A run blocked by the usage limit leaves no trace (it never makes a tool call). The scheduler still reports it as "succeeded" (= started).

## History (copied from CLAUDE-CONTINUATION.md, 2026-12-08)
- Project: `C:\Users\john_\Documents\_PROGRAMMING\AI Companion Plugin [2026 App]` (GitHub `JohnForsgren/AI-Companion-2026`). Runs are **fresh scheduled sessions** (scheduled task with the computer + folders attached, permission mode "auto"), every ~5 h until 2026-12-10 23:00, each with a pre-added Claude Wake entry (`--keep 120`, so the PC sleeps about 2 h after the session starts).
- 2026-12-07: a fresh scheduled session after a timer wake works (see results). Short tests: `--lead 2`, fire ~8 min ahead, owner sleeps the PC 3-4 min after the entry is added.

### Results log
| Date | Test | Result |
|---|---|---|
| 2026-12-07 22:27 | Fresh scheduled session (scheduled task, computer + 2 folders attached, permission mode auto) after a timer wake, AI Companion | **PASS.** PC put to sleep ~22:22; timer wake 22:24:33 (locked, `--lead 2`); session at 22:27:49 reached the device, wrote to the AI Companion folder, ran `claude-wake.sh done`. Caveat: the attached folders were NOT mounted at first ("No folders are connected to this device for the current session"); one `device_request_folder_access` for them was granted immediately without the owner. Run prompts must do that first. |
| 2026-12-08 00:12 | Extra one-off AI Companion run (scheduled task) | **Worked ~50 min, then stopped by the usage limit** (~01:00). 20+ finished, tested commits pushed. Wake infrastructure fine: worker held the PC awake 00:07–02:20 (`releaseReason=expired`, because the cut-off session never ran `done`). |
| 2026-12-08 02:31 | Regular 5-hourly run | **No work.** The scheduled task fired, Claude Wake woke the PC (worker 02:26, keep-awake to 07:01), but the session never reached the device (no device-shell home created, no commits). Cause: the usage limit was still used up by the 00:12 extra run. Not a wake/RPA/auto-renew bug. |
| 2026-12-08 07:31 | Regular run | **Working** (reached the device 07:35, first commit pushed by 07:40). |

### Insights (2026-12-08)
- **Usage, not wall time, limits a run.** An Opus build session uses a whole usage window's budget in roughly an hour of continuous work. Runs spaced 5 h apart each get a fresh budget, but **an extra run between two scheduled runs takes the budget of the next one**: that's what blocked the 02:31 run. Don't add extra runs inside the 5-hourly grid, or accept that the following run will be empty.
- A run that is blocked by the usage limit leaves **no trace on the laptop**: the agent never makes a tool call, so it can't log anything. The evidence is indirect: (1) Claude Wake log shows `worker start` but the entry is never marked `done` (`releaseReason=expired`); (2) no new commits in the run's time window; (3) no new `/sessions/rcw-<session id>` folder in the device shell. The scheduler's `last_run.status = SUCCEEDED` only means the session was started, not that it did any work. The session itself (in the Claude app's session list) shows the limit message.
- Idea (not built): have `schedule-status.py` mark each past run as worked / empty by checking for commits in its window, so this shows up on the schedule page without anyone digging.
- **Security note:** the AI Companion runs have the whole `ChatJoy_Image_Generator` folder attached only so they can run `claude-wake.sh done`. That folder also contains `.git/claude/aws/credentials`, the Framegrid deploy key, release archives and personal files, all readable by those unattended sessions (they never read them; only prompt rules stop it). Safer: drop that folder from the AI Companion task (the wake entry then simply expires after `--keep`), or move the wake list to a small folder of its own. Needs the owner (attached folders can only be changed when the task is created).


## Results log (continue here)
| Date | Run | Result |
|---|---|---|
| 2026-12-08 07:52 | Task switch | Old task (2 folders) turned off by the owner; new task "AI Companion: build session every 5h (AI Companion folder only)" takes over from 12:31. The 07:31 run (old task) finishes normally. |
| 2026-12-08 07:31 | Regular run (old 2-folder task) | **Worked 07:32–~08:45.** The agent first stopped at ~08:15 (~38% context) believing it was done; the owner restarted it ("use the whole window"), it then continued to the forced sleep. ~30 commits (phone layout, server + client review fixes, PWA icons), 135/135 tests, 14/14 browser checks. Folders not mounted at start again; one device_request_folder_access granted immediately. |
| 2026-12-08 12:31 | First run of the new 1-folder task | **Worked 12:31–~13:30+.** Folder not mounted at start again; one device_request_folder_access granted immediately. Cloned fresh into ~/work/ai-companion. 11+ pushed commits (6 subagent reviews, ~35 fixes, batch completeness check, queue chip, phone panel, schedule page without Claude Wake data). The ChatJoy folder was never requested. Kept working until close to the forced sleep (14:01). |
| 2026-12-08 17:31 | Regular run (1-folder task) | **Worked 17:31–~19:00.** Folder not mounted at start again; one device_request_folder_access granted immediately. Existing clone pulled. ~17 pushed commits (Realtime TTS migration, Word export, richer doc view + tick, PWA shortcuts/share target, 4 subagent reviews with 17 fixes). 221/221 tests. ChatJoy folder never requested. |
| 2026-12-08 22:31 | Regular run (1-folder task), first with the real OpenAI key | **Worked 22:31–~23:45.** Folder not mounted at start; one device_request_folder_access granted immediately. Fresh clone. ~16 pushed commits: real-key verification (all models OK), evals live (compile 13/13, router 22/22, answers 8/8), e2e voice script, 3 real bugs found by live runs and fixed, ~30 % faster replies, progress line, spend estimate in Settings. **OpenAI spend ≈ $0.6** (estimate from token counts). |

| 2026-12-09 07:31 | Regular run | **No work.** The laptop had restarted (owner: probably hardware) and couldn't be reached; the scheduler suspended the task (`device_absent`). |
| 2026-12-09 17:31 | Regular run | **Never fired** (task still suspended). |
| 2026-12-09 19:39 | Scheduled run (fired when the task was re-enabled) | **Worked 19:39–20:33** in parallel with the 19:22 session (session eval, meeting/Inbox routing, voice undo, two-project messages, split by voice, reviews). |
| 2026-12-09 22:31 | Last scheduled run | **Cancelled by the owner** (20:40): the 19:22 session used the remaining credits before the 22:00 reset and did the final regression + handover. Task turned off. |
| 2026-12-09 19:22 | Owner-started chat session | **Worked ~19:22–20:30.** Folder granted immediately. Speculative compile, meeting continuation, partial move, Fast-tier option, correction-aware detail check; 3 untested flows live-tested. ~20 commits (incl. 20:10–21:00 after the owner said to use the window until 22:00). **OpenAI ≈ $0.7.** The scheduled task was re-enabled ~19:38 and ran in parallel (one merge conflict, resolved). |
| 2026-12-09 19:39 | Scheduled run (fired at re-enable, ran in parallel with the 19:22 owner session) | **Worked 19:39–~21:00.** Folder granted immediately. ~20 pushed commits: session eval (+ `--voice`), 4 multi-turn bugs found live and fixed, undo by voice, split a document by voice, 2 subagent reviews (5 fixes). Coexisted with the other session via small commits + pull --rebase (one half-finished rebase because git had no identity). **OpenAI spend ≈ $0.95.** |
### Insights (2026-12-08 12:31 run)
- The 1-folder task works: the deploy key in the AI Companion folder is enough for git; nothing from the ChatJoy folder is needed. `schedule-status.py` now builds the page from the scheduled task's grid (31 2,7,12,17,22 Berlin) and checks commits in each run's window, so worked/empty runs show up on SCHEDULE.html without the Claude Wake data.
- Heavy subagent use (6 parallel-ish reviews) fits comfortably in one run window; the forced sleep at +90 min, not usage, ended this run.

### Insights (2026-12-08 17:31 run)
- A unified diff in `agent-transfer.tmp` + a small `~/ship.sh` in the device shell (patch → npm test → commit → pull --rebase → push → rsync) made each round trip from the cloud copy one tool call; keeping a `base` copy in the cloud and diffing against it after each ship avoids re-sending earlier changes.
- Background reviewer subagents working in their own copy (`cp -r aic revN`) while the main thread builds the next feature kept both busy; merge = copy the changed files listed in the report (only when the main copy hasn't touched them meanwhile).

### Insights (2026-12-08 22:31 run)
- With a real key, live evals found real bugs mocks never could (near-miss doc ids, symbols read aloud, unsure vs tentative). A whole eval round costs cents; TTS-generated audio is the slow part.
- Background jobs in device_bash die when the call returns; run long jobs in the foreground in <180 s chunks (parallel `& … wait`).

### Insights (2026-12-09)
- A missed run after a PC restart leaves the task **suspended (`device_absent`)**, not just skipped: later runs don't fire until it's turned back on. Turning it back on fires a run right away, which can overlap with a session that's already working: two agents, one repo. `git pull --rebase` before every commit kept that safe (one conflict, resolved).
- OpenAI latency varies ~2× between nights for the same calls; compare timings only within one run (alternate A/B).


## 2026-12-09 23:05 (owner-present then away, home desktop)
- New-project latency measured live: router 3–6 s + compile 3–9 s in sequence (each terra call ~3–4 s tonight even for small outputs), so overlapping calls is the lever, not prompt size. Blank-document speculation: 9.3 s → 5.5 s back to back.
- Spend ≈ $0.2 (measurements ~$0.03, 9 live sessions ~$0.16).
