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

## Q3: Google Drive for the app (only when you want it; about 10 minutes)
The app's Drive storage is **built and tested** (against a simulated Drive). It only needs a Google "OAuth client" that belongs to you. The app gets the `drive.file` permission only, so it can see **only files it created itself**, never the rest of your Drive.

1. Open https://console.cloud.google.com, signed in with the Google account that should own the documents. Top bar → project picker → **New project**, name it "AI Companion" → Create, then select it.
2. Menu → **APIs & Services → Library** → search "Google Drive API" → **Enable**.
3. Menu → **Google Auth Platform** (older UI: "OAuth consent screen") → **Get started**: app name "AI Companion", your email as support and contact email, Audience **External** → Create.
4. **Audience → Test users → Add users**: add your own Gmail address.
5. **Data access → Add or remove scopes**: tick `.../auth/drive.file` ("See, edit, create and delete only the specific Google Drive files you use with this app") → Update → Save.
6. **Clients → Create client** → type **Web application** → under "Authorized redirect URIs" add exactly `http://localhost:8787/auth/google/callback` → Create. Copy the **Client ID** and **Client secret**.
7. In the project's `.env`, add:
   ```
   STORAGE=drive
   GOOGLE_CLIENT_ID=<client id>
   GOOGLE_CLIENT_SECRET=<client secret>
   ```
   Restart the app (`npm start`), open it → ⚙ Settings → **Connect Google Drive** → sign in → allow. Optional: **Copy local projects to Drive**.

Note: while the Google app is in "Testing" status, Google may ask you to reconnect about once a week. Pressing **Publish app** on the Audience page avoids that; `drive.file` doesn't need Google's verification review, but double-check what the page says before publishing.
Answer:

## Q4: Models
Defaults: `gpt-5-mini` for routing/compiling/answers and `gpt-4o-transcribe` for speech. Your notes mention GPT-5.4 mini / GPT-5.6. If your key has newer models, set `OPENAI_CHAT_MODEL` in `.env`, or tell us which one to use.
Answer:
