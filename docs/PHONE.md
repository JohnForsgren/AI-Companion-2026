# Using AI Companion from your phone

Phones only allow the microphone on **HTTPS** pages. The least-effort free option is **Tailscale Serve**: it gives the app a private `https://…ts.net` address that **only your own devices** can open. The app itself keeps listening on `127.0.0.1` only (not on your Wi-Fi), so no `APP_TOKEN` or port forwarding is needed, and it works away from home too.

## One-time setup (about 10 minutes)
1. **PC:** install Tailscale from https://tailscale.com/download/windows and sign in (free personal plan; Google sign-in works).
2. **Phone:** install the Tailscale app (Play Store / App Store) and sign in with the **same account**.
3. **PC:** start the app (double-click `scripts\windows\Start AI Companion.cmd`, or `npm start`).
4. **PC:** open **Terminal (Admin)** (Windows+X → Terminal (Admin)) and run:
   ```
   tailscale serve --bg 8787
   ```
   The first time, Tailscale may show a link asking to enable HTTPS certificates for your tailnet: open it and click enable, then run the command again. It prints your address, like `https://laptop-4ruo2jas.your-tailnet.ts.net`.
5. **Phone:** open that address in Chrome → allow the microphone → menu ⋮ → **Add to Home screen**. It now opens like an app.

`--bg` keeps it running across reboots. To stop sharing: `tailscale serve --https=443 off`. Status: `tailscale serve status`.

## Good to know
- **Shortcuts (Android, after "Install app" / "Add to Home screen"):** long-press the app icon → **Record** starts recording at once (tap the mic to pause, Done to send), **Type a note** opens the message box.
- **Share into the app:** in any app (browser, notes, mail) choose Share → **Companion**: the shared title, text and link land in the message box, not sent yet, so you can pick the project or add a sentence first.
- The **PC must be on and the app running** for the phone to reach it. If the laptop sleeps, the phone gets "can't connect". (Always-on means cloud hosting; ROADMAP M4.)
- To start the app automatically at login: Windows+R → `shell:startup` → put a shortcut to `scripts\windows\Start AI Companion.cmd` in that folder.
- **Google Drive:** connect Drive once **from the PC** (the sign-in redirect goes to `localhost`). After that, the phone uses the same connection.
- Recordings made on the phone are saved on the phone until they've been transcribed, so a dropped connection doesn't lose them. Press "Transcribe and send" when you're back online.
