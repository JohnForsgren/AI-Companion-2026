# AI Companion: Vision & Requirements

Condensed from the owner's three Drive docs (see AGENTS.md for their IDs). This keeps the owner's requirements and only removes repetition. If it disagrees with the Drive docs, they win.

## 1. Core vision
- An AI agent you talk to **by voice, from anywhere** (e.g. while cooking), to develop ideas and keep working on existing projects.
- Two interaction modes at once:
  1. **Passive capture.** The agent gradually turns what the user says into structured project documents.
  2. **Active discussion.** The user can ask the agent questions about the project and discuss ideas with it.
- End result: a set of structured documents describing the topic (business idea, story, software app, a relationship discussion, anything), **written in the user's own language**.
- Default system prompt: develop or continue an existing idea seamlessly and **never lose relevant context**. Custom prompts per purpose must also be possible.
- Positioning: a **niche project workbench**, not a competitor to ChatGPT/Gemini for general use. People come here when they have a specific project to discuss, structure and manage.
- Owner's note: it should work as a kind of **plugin alongside existing services** rather than a full ChatGPT replacement. The document-compiling part is the core. Rich graphical views may need a full app.

## 2. Established requirements
### 2.1 Voice UX
- **Push-to-talk / explicit "done talking".** Existing voice chats start answering the moment you pause, so you can't stop to think. The user must be able to pause and resume without the message being sent, then signal explicitly that they are done.
- Start and stop recording without starting a new chat.
- **High-quality transcription**, at least as good as ChatGPT's (OpenAI's speech-to-text). Phone built-in dictation (Samsung A54) is not good enough. Use an external API.
- Text input should also be available.

### 2.2 Full verbatim preservation
- **Everything the user says is saved in full** as raw transcripts, separate from the compiled documents. If a compile step loses something, the user can always go back to the exact transcript. Raw text takes very little space.

### 2.3 Compile (*sammanställa*), not summarize: the heart of the product
- Summaries cut about 90% and keep 10%. That ruins real-world content such as meetings. The compile step must:
  - keep the full meaning, details, nuances, examples and intentions;
  - remove rambling, filler and repetition;
  - drop content the user explicitly corrected or abandoned (e.g. a direction discussed and later rejected);
  - make light sentence-structure fixes (e.g. break up run-on sentences);
  - organise ideas into concrete sections over a longer session;
  - **never invent ideas** the user didn't have, and never hallucinate;
  - keep the user's own wording and voice, so the text "feels like my own".
- Facts the user was unsure about can be corrected (e.g. "a festival in Paris, 2023 or 2024?" → the correct name, city and year), but uncertain or changed facts must be **marked** (brackets or a comment).
- **AI-authored content must be visibly separated** from the user's content, e.g. wrapped in `{…}` and ideally shown in a different colour.
- Distinguish established requirements from tentative ideas when compiling spec-like material.

### 2.4 Projects with multiple documents, and scoped context
- A project has several documents (e.g. a 300-page story: manuscript, character sheet, …).
- When the user talks about one aspect (e.g. characters), the agent loads **only that document's context**, while still being able to reach the others. Benefits: no huge context per request (cost), no accidental edits to unrelated docs, better answers.
- Example: "And now on the character definition sheet, add that Jessica is from Great Britain…" → the agent finds the right document and section and inserts it there.
- Agents may need to cooperate to locate the right context when a project is too big to load whole.

### 2.5 Zero-friction project switching
- No admin work, no hunting through settings. The user opens the app hours later and just talks:
  - "Jessica in this story I'm working on, I realise she needs these traits…"
  - "I had an additional idea for the DesignJoy app, regarding the marketing…" → loads project `DesignJoy`, context `Marketing`.

### 2.6 On-screen visual assistance
- Talking to an empty screen makes it hard to track what's been established. On request ("show me the four main features as a short list", "what were Jessica's main traits?"), the answer appears **on screen**.
- Longer term: card-based presentation (from the owner's AI Topic Explorer app): scroll through brief visual cards, categorise and prioritise them (e.g. Miniatur Wunderland = high, Oktoberfest = low). Lower priority for now.

### 2.7 Document storage and security
- Blanket Google Drive access for a third-party app is a security red flag and a legal liability.
- **Chosen direction:** Google Drive with **file-level permission (`drive.file` scope)**, so the app can only see files it created or the user explicitly picked. This addresses both user trust and developer liability.
- The owner also left an internal/local document store open as an option. Minimal configuration for the user, so one default solution.
- Import/export with Drive must not expose the user's broader Google data.

### 2.8 Platforms
- Mobile-first (pick up the phone whenever an idea strikes), and **reachable from several devices**. Decision on 2026-12-07: **web app / PWA** first.

## 3. Tentative ideas (not core yet)
- Multi-model routing: a cheap model for restructuring and compiling, a heavier model for research and analysis.
- Deep research / web access from a full spec (agent swarm). **Explicitly out of focus for now.**
- Real-time translation on vacation (separate scope).
- Group or meeting capture in a room (owner endorsed this as a user story).
- Phone call recording (cf. HeyPocket).
- AI-suggested, *not* adopted: version control, auto-summaries, a devil's-advocate agent, hyperlink tagging, email shortcuts, ambient catch-up briefings.

## 4. Use cases
1. Writing a long story (characters doc, manuscript, querying traits).
2. Specifying a software app (features, use cases, marketing, e.g. DesignJoy).
3. Business project ideas.
4. Work and general planning/management.
5. Personal or relationship reflection.
6. Group brainstorming or meetings in a room.
7. (Separate) vacation translation.

## 5. Competitors noted
- HeyPocket (heypocket.com): a hardware device on the phone; records calls. A strong but not perfect match.
- Mentioned by AI only: Plaud Note, Limitless/Rewind, Rabbit R1.

## 6. Decisions log (owner answers, 2026-12-07)
- Platform: web app / PWA.
- AI provider: OpenAI for both transcription and chat/compile (the owner has an API account; key goes in `.env`).
- Storage v1: Google Drive with app-files-only permission (`drive.file`). Implementation order: local store first behind a storage interface, then a Drive adapter (Milestone 2, as in the owner's own milestone plan).
- Autonomy: a fresh agent session every ~5 h (usage window) until the reset credit expires (2026-12-10 23:00 CET), continuing from these handover docs.
- Code: GitHub `JohnForsgren/AI-Companion-2026` (private), deploy key.

## 7. Decisions log (owner, 2026-12-08)
- **Looking things up during the conversation is in scope**: "it is relevant that the AI agent can look up things during the conversation", using finished solutions rather than writing our own research agent. Dedicated agent swarms / deep research from a full spec stay out of focus (§3). Built as OpenAI's built-in web search (Responses API `web_search` tool): router intent `lookup`, cited answer, never compiled into the user's documents; optional "add as AI note" with `{AI: …}` markers and sources.
- Agents must not stop a session early: usage isn't visible to them, so they work until cut off (AGENTS.md).
