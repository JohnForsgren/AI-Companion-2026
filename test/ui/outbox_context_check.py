# A message queued offline is resent as it was said: in meeting mode, even if meeting mode was turned
# off before the connection came back.
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 390, "height": 844}); page = ctx.new_page()
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(600)
    page.check("#meetingToggle")
    ctx.set_offline(True)
    page.fill("#textInput", "Anna said the vendor is late, Ben wants a spike."); page.click("#sendBtn")
    page.wait_for_selector("text=will be sent automatically", timeout=8000)
    page.uncheck("#meetingToggle")
    ctx.set_offline(False)
    page.wait_for_selector("text=Meeting notes saved", timeout=15000)
    assert not errs, errs
    print("outbox_context_check: OK")
    b.close()
