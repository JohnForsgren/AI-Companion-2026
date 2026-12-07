# Questions for the owner

John: answer inline under "Answer:" whenever you have a minute. Agents check this file every session and never block on it.

## Q1: OpenAI API key (needed to try the app for real)
Put your key in a file named `.env` in the project folder (copy `.env.example`), line `OPENAI_API_KEY=sk-...`. Agents never read or print it.
Also: may unattended agent sessions make a **small number of real OpenAI calls** (well under $1 per session) to test the compile prompts on sample speech? If yes, add `ALLOW_AGENT_API_CALLS=true` to `.env`.
Answer:

## Q2: How should your phone reach the app?
Phones only allow the microphone on HTTPS. Options, all free:
- **(a) Tailscale** (recommended): install on PC and phone, run `tailscale serve 8787`, and you get a private HTTPS address only your devices can open. Works away from home too, and the PC must be on.
- **(b) Cloudflare Tunnel**: a public HTTPS URL to your PC (protected by APP_TOKEN). The PC must be on.
- **(c) Host it in the cloud** (e.g. Render/Fly free tier): always on, but the documents then live on that server (or in Drive after M2).
Answer:

## Q3: Google Drive (Milestone 2)
For Drive, you need to create a free "OAuth client" in Google Cloud Console (about 5 minutes; an agent will write exact click-by-click steps in INSIGHTS.md when M2 starts). Which Google account should own the documents: your personal one or the mordaut account?
Answer:

## Q4: Models
Defaults: `gpt-5-mini` for routing/compiling/answers and `gpt-4o-transcribe` for speech. Your notes mention GPT-5.4 mini / GPT-5.6. If your key has newer models, set `OPENAI_CHAT_MODEL` in `.env`, or tell us which one to use.
Answer:
