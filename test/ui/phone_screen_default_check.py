# Phone: with no project yet the document panel starts closed (conversation + mic get the room); the
# first message that changes a document opens it; the user's own ▤ choice is remembered after a reload.
# Run against `node scripts/dev-mock.js 8799`.
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(**p.devices["Pixel 5"]); page = ctx.new_page()
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(800)
    if page.is_visible("#screen"):
        print("phone_screen_default_check: FAIL panel open on a phone with no project"); sys.exit(1)
    page.screenshot(path="/tmp/claude-0/phone_start.png")
    page.fill("#textInput", "Jessica grew up in Britain."); page.click("#sendBtn")
    page.wait_for_selector("text=Undo", timeout=15000); page.wait_for_timeout(500)
    if not page.is_visible("#screen"):
        print("phone_screen_default_check: FAIL panel stayed closed after the first document change"); sys.exit(1)
    page.click("#toggleScreen"); page.wait_for_timeout(200)
    page.reload(); page.wait_for_timeout(1000)
    if page.is_visible("#screen"):
        print("phone_screen_default_check: FAIL the user's 'closed' choice was not remembered"); sys.exit(1)
    page.click("#toggleScreen"); page.wait_for_timeout(200)
    page.reload(); page.wait_for_timeout(1000)
    if not page.is_visible("#screen"):
        print("phone_screen_default_check: FAIL the user's 'open' choice was not remembered"); sys.exit(1)
    b.close()
if errs: print("page errors:", errs); sys.exit(1)
print("phone_screen_default_check: OK")
