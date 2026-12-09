# AI Companion — agent entry point

Read this file first in every session. It says what to read, how to work and how to hand over.

## Read order (every session)
1. `HANDOVER.md`: current state, what the last session did, and **the goals for the next 1–3 sessions**. This is the most important file.
2. `docs/VISION.md`: long-term product vision and requirements. Re-read "Established requirements" before changing product behaviour.
3. `docs/ROADMAP.md`: milestones and acceptance criteria.
4. `docs/QUESTIONS.md`: open questions for the owner. He answers inline, so check for new answers.

Read only when relevant:
- `docs/INSIGHTS.md`: technical learnings, gotchas, API details, decisions and their reasons.
- `docs/SESSION_LOG.md`: append-only history of sessions.

## Source of truth for the product
The owner's original specs are in Google Drive, in the folder "2026 idea: AI Companion [Build up a project by just talking to an Agent]":
- "AI Companion [Build up a project by just talking to an Agent]" (Google Doc, id `10-VBPBjhqe_rMeTtidKR7sb8eyVQdfSjcmjrB1JmzbY`)
- "Product Requirements & Vision Specification.md" (id `1RbHy-GIbrbqTyCYp8gLfwUALGLBIZuMr`)
- "Comprehensive Application Requirements & Concept Compilation.md" (id `1X9wKLD5pYc6ON6JtI5wugurpicW4TVI_`)

`docs/VISION.md` condenses these faithfully. If they disagree, the Drive docs win. Never edit the Drive docs.

## Owner's working style (important)
- The owner (John) has very little time. He wants the agent to **drive the project itself** and ask only a few high-value questions. Put questions in `docs/QUESTIONS.md` and keep working on something else; never block a whole session on a question.
- **Do not rush.** He explicitly dislikes agents that "finish" big projects with half-done features. Finish one feature properly (tested, handles errors, documented) rather than scaffolding five.
- Focus: **voice-to-text + agentic discussion + compiling speech into structured documents**. **Owner update 2026-12-08:** the earlier exclusions (web search, UI presentation) are lifted. Anything is in scope if it is *meaningful work towards the owner's original specification* (the Drive docs listed below, condensed in docs/VISION.md). Don't narrow yourself to a small area and then fill the run with symbolic refactoring or cosmetic polish: if you run out of obvious tasks, re-read the original spec and find the next real gap.
- "Compile" (Swedish *sammanställa*) is not "summarize". The compile step must never cut content, invent ideas or reword away the user's voice. See VISION.md §3.

## Tech
- Zero-dependency Node.js (>=18) server in `server/`, vanilla-JS PWA in `public/`. Add npm dependencies only when they clearly pay off: the code runs on Windows and in sandboxes with restricted networks.
- Tests: `npm test` (`node --test`). OpenAI is always mocked in tests. Run tests before every handover.
- Secrets live in `.env` (gitignored; never print or commit it). `.env.example` documents the keys.
- Data lives in `data/` (gitignored). Raw transcripts are always kept (append-only JSONL), separate from the compiled documents.
- **Owner feedback sessions → git (owner request 2026-12-09):** the owner talks to the app ABOUT the app in the project "AI companion"; that is both a real-use test and his product spec. **At the start of every session:** `REPO="$(ls -d "$HOME"/mnt/AI*Companion* | head -1)"; node scripts/export-feedback.js --data "$REPO/data"` (in your clone), read what's new in `docs/owner-feedback/`, commit the export, and add a short review to `docs/owner-feedback/README.md` (what he asked for, what the app got wrong, what goes into the next goals). This one project is the exception to "never commit the owner's transcripts"; never export or commit any other project. Weigh by emphasis (README "How to weigh it"): he warned against spending hours on a remark he considers tiny.

## Git (deploy key, same pattern as the owner's Framegrid repo)
- Remote: `git@github.com:JohnForsgren/AI-Companion-2026.git`, branch `main`. This is a solo project, so committing to `main` is fine. Never force-push.
- The deploy key (write access) is in the owner's folder at `.git/claude/deploy_key`, with `.git/claude/known_hosts`. Never print it or copy it into the repo.
- **The owner's folder** (mounted in the device shell as `$HOME/mnt/<folder name>`): since 2026-12-09 the owner works on his home desktop, folder `C:\_PROGRAMMING\AI-Companion-2026` → `$HOME/mnt/AI-Companion-2026`. (The old laptop used `C:\Users\john_\Documents\_PROGRAMMING\AI Companion Plugin [2026 App]`.) Set `REPO` once per call to whichever is mounted: `REPO="$(ls -d "$HOME"/mnt/AI*Companion* | head -1)"`. Each computer has its own deploy key in its own `.git/claude/` (home desktop key on GitHub: "Claude – Desktop Home").
- Device shell setup:
  `REPO="$(ls -d "$HOME"/mnt/AI*Companion* | head -1)"; mkdir -p ~/.ssh && cp "$REPO/.git/claude/deploy_key" ~/.ssh/claude_deploy && chmod 600 ~/.ssh/claude_deploy && cp "$REPO/.git/claude/known_hosts" ~/.ssh/known_hosts && git config --global --add safe.directory '*'`
  Then: `export GIT_SSH_COMMAND="ssh -i ~/.ssh/claude_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=$HOME/.ssh/known_hosts"`
- **Unattended sessions:** deleting files in the owner's folder requires a per-session approval that nobody is there to give, and git needs deletes for its lock files. So clone into the device shell's own home (`git clone git@github.com:JohnForsgren/AI-Companion-2026.git ~/work/ai-companion`; if the clone already exists, `git pull`), work and commit there, push, and then copy changed files into the owner's folder with `rsync -a --inplace --exclude .git --exclude node_modules --exclude data --exclude .env ~/work/ai-companion/ "$REPO/"`. (`--inplace` matters: renaming over existing files counts as a delete there.) Do not run git commands inside the owner's folder unless deletion was approved in that session. Files deleted in the repo stay in the owner's folder; list them in the handover.
- **Folders not mounted?** A fresh scheduled session may start with "No folders are connected". Call `device_request_folder_access` once for exactly the folders the run needs (it was granted immediately on 2026-12-07).

## Wake/sleep (Claude Wake)
**Since 2026-12-08 the scheduled runs have ONLY this folder attached** (security: the ChatJoy folder holds credentials). Then: don't request the ChatJoy folder, skip `claude-wake.sh done` (the entry expires by itself), and record run insights (worked / failed / why) in `docs/RUN_INSIGHTS.md`. The text below applies only when the ChatJoy folder is attached.
The owner's laptop sleeps between runs. Each run has a pre-registered Claude Wake entry (Framegrid repo `scripts/claude-wake.sh`; see `ChatJoy_Image_Generator/tools/RPA-Desktop-Resumer/CLAUDE-CONTINUATION.md`). It wakes the PC 5 min before the run. **The PC is force-slept 90 min after the run's start time** (scripts/windows/sleep-schedule.ps1), so commit and push after every finished piece and keep HANDOVER.md current; the session can be cut off then. **When you finish, run `bash scripts/claude-wake.sh done <id>`** in `$HOME/mnt/ChatJoy_Image_Generator` for today's entry (the one whose fire time matches this run; `bash scripts/claude-wake.sh list`), so the PC can sleep. Never add, cancel or change other entries.
- Commit identity: `git -c user.name=Claude -c user.email=noreply@anthropic.com commit ...`

## Scope and use of the session (owner's explicit requirements)
- **The scope is the whole product vision** (docs/VISION.md), not a task list. Each session should, by its own judgement, gradually build the app into the best possible version of "talk for hours, get clean, structured documents in my own words, with a discussion partner that keeps track of the project". HANDOVER.md goals and ROADMAP are the previous session's best guess at priorities: use them as guidance, deviate when you see something more valuable, and say why in the handover. The only limits are the hard limits below and what your permissions and API access allow.
- **Use the whole session.** The owner's usage windows are lost if unused. A common failure: an agent does ~10% of the possible work, writes a handover and stops. Don't. Keep building, testing and improving until usage or context actually runs low.
  - **You cannot see your own credit/usage consumption, so never stop because you *feel* you've done enough.** On 2026-12-08 a run stopped at ~38% of its context with plenty of usage left; the owner had to restart it. Rule: keep working until you are actually cut off (usage limit, forced sleep) or your context is above ~85%. Commit + push after every finished piece, so being cut off costs nothing. Write the handover *as you go*, not as a reason to stop.
  - **Never guess the clock.** On 2026-12-08 22:31 a run wrapped up at what it believed was ~23:40 (near the forced sleep) when it was really 23:16, using 22 % of the 5-hour allowance. Before any wrap-up, run `TZ=Europe/Berlin date` in the device shell; wrap up only within ~10 min of the forced sleep (run start + 90 min).
  - Do the end-of-run steps (`claude-wake.sh done`, `schedule-status.py`) only when you genuinely stop; `done` lets the laptop sleep and ends the device session.
  - **When blocked** (no API key, owner decisions pending), there is still work: (a) go through VISION.md, ROADMAP.md, HANDOVER.md and QUESTIONS.md and check each item against the actual code, then build or fix what's missing; (b) strict reviews of not-yet-reviewed modules with a fresh subagent, each finding proven by a failing test first; (c) research ready-made solutions online (e.g. web search for the discussion agent, MCP servers, OpenAI built-in tools) instead of hand-writing them, and integrate them behind tests; (d) more realistic eval fixtures; (e) phone UX checks with headless screenshots.
- **Quality, not scaffolding.** Finish what you start: tested, error cases handled, documented, committed. Think like the product owner and a strict reviewer at the same time.
- Keep HANDOVER.md current as you go (compact), so being cut off by the usage limit loses nothing.

### Ideas when you're unsure what's most valuable
1. Re-check each established requirement in VISION §2 against the actual app, and fix gaps.
2. Harden compile quality: more realistic fixtures (rambling, Swedish, corrections, abandoned ideas, multi-topic), then prompt and pipeline improvements.
3. Improve the voice UX, especially on a phone-sized screen (headless screenshots against `scripts/dev-mock.js`).
4. Review earlier sessions' code as a strict reviewer: bugs, error handling, data-loss risks.
5. Pull later milestones forward (ROADMAP M3–M5) or add features the vision implies that nobody listed yet.

## Session protocol
1. Read as above. Run `git log --oneline -10`.
2. Start from HANDOVER.md "Next session goals" (guidance, not limits), then keep going as described above.
3. Hand over **well before** context or usage runs out:
   - Update `HANDOVER.md` (state, what you did, next 1–3 session goals, known problems).
   - Append a short entry to `docs/SESSION_LOG.md` (date/time, what changed, test status).
   - Add durable learnings to `docs/INSIGHTS.md`.
   - Commit, push, then sync to the owner's folder.

## Hard limits for unattended sessions
- Don't spend money, buy credits, create paid cloud resources or change billing.
- **Exception: OpenAI API calls** through the owner's key in `.env` are allowed when `ALLOW_AGENT_API_CALLS=true` (owner, 2026-12-08). The key has a hard $10 monthly limit set by the owner. Keep each run under about **$1** of OpenAI usage: estimate before running anything big (full evals, long audio), log the run's approximate spend in docs/RUN_INSIGHTS.md, and prefer the cheapest call that answers the question. Never print or commit the key.
- Don't send messages or emails on the owner's behalf, and don't publish anything publicly.
- Don't enter or ask for passwords. The owner puts the OpenAI key in `.env` himself.
- Don't change the owner's other projects (e.g. ChatJoy/Framegrid, the RPA tool), and never open credential files you come across (e.g. `.git/claude/aws`, deploy keys of other repos).
