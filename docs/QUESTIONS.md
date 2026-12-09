# Questions for the owner

John: answer inline under "Answer:" whenever you have a minute. Agents check this file every session and never block on it.

## Q1: OpenAI API key (needed to try the app for real)
Put your key in a file named `.env` in the project folder (copy `.env.example`), line `OPENAI_API_KEY=sk-...`. Agents never read or print it.
After adding the key you can run `node scripts/check-openai.js` once in the project folder: it checks the chat and speech models with your key (costs a fraction of a cent; `node scripts/check-openai.js --all` also checks spoken replies and web lookups, about 1 cent).
Also: may unattended agent sessions make a **small number of real OpenAI calls** (well under $1 per session) to test the compile prompts on sample speech? If yes, add `ALLOW_AGENT_API_CALLS=true` to `.env`.
Answer:

## Q2: Phone access (prepared; your part is about 10 minutes, whenever you like)
Recommended: **Tailscale Serve**, which is free, private to your own devices and works away from home. Full steps are in **docs/PHONE.md**: install Tailscale on the PC and the phone, run one command (`tailscale serve --bg 8787`), and open the printed https address on the phone. The PC must be on for this. Always-on would need cloud hosting (tell us if you want that instead).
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

## Q4: Models (updated 2026-12-07)
`gpt-5-mini` shuts down on 2026-12-11, so the app now defaults to **gpt-6.1-terra** (chat/compile) and **gpt-transcribe** (speech), OpenAI's recommended replacements. Nothing to do unless your key can't use them; then the app shows which `.env` setting to change.
Answer:

## Q5: Opening existing Google Docs in the app (only matters once Drive is connected, Q3)
The app can only see files it created (`drive.file`). To bring in an existing Google Doc, Google's "Picker" lets you choose individual files, and the app gets access to exactly those. It needs one more value from the same Google Cloud project: an **API key** (APIs & Services → Credentials → Create credentials → API key, restricted to the "Google Picker API", which you'd enable in the Library). Until then you can download the doc as .docx/.md and use **Import** in the app, which already works.
Do you want the Picker? (yes/no; if yes, add `GOOGLE_API_KEY=` to `.env` when you do Q3)
Answer:

## Q6: Web lookups during the conversation (built 2026-12-08, per your request)
Say "look up…", "search online…" or "kolla upp…" and the agent answers with clickable sources (OpenAI's built-in web search, same API key, about $0.01 per lookup plus tokens). Nothing goes into your documents unless you press "Add to project as AI note". It is **on by default**; switch it off per device in Settings ("Allow web lookups"), or for everything with `WEB_SEARCH=off` in `.env`. Optional: `WEB_SEARCH_COUNTRY=SE` for local results.
Anything to change (off by default, ask before each lookup, other provider)?
Answer:

## Q7: Light model (gpt-6-luna) or the current one (gpt-6.1-terra)? (measured 2026-12-08, owner undecided)
Same tests: luna routes and answers as well as terra (22/22, 8/8), is faster (~4–5 s vs ~7 s per message) and ~10× cheaper, but compiles slightly less faithfully (11/13 vs 13/13: kept a corrected number, dropped one remark). Chat tokens cost roughly $0.1–0.3 per hour of talking on terra; transcription is ~$0.36/hour either way. Details: docs/INSIGHTS.md "Light model vs default".
Options: (a) keep terra everywhere, (b) luna for routing only (`OPENAI_ROUTER_MODEL=gpt-6-luna`), (c) luna everywhere. Until you answer, the app stays on terra and agents use luna for routine test rounds.
Answer:

## Q8: OpenAI Fast mode for quicker replies? (measured 2026-12-09)
`OPENAI_SERVICE_TIER=fast` in .env makes the router/compile/answer calls use OpenAI's Fast mode (formerly "priority processing"). On a busy evening: router ~4.5 s instead of ~7.8 s, compile ~5.2 s instead of ~7.1 s. Those tokens are billed at a premium (OpenAI doesn't list one multiplier; the spend estimate in Settings assumes 2×). With terra that is roughly $0.2–0.6 per hour of talking instead of $0.1–0.3. Transcription isn't affected.
Options: (a) leave it off (default), (b) turn it on, (c) turn it on together with Q7 (b): luna for routing.
Answer: (owner, 2026-12-09 20:10) Not important; leave Fast mode off. Don't spend more effort on it.
