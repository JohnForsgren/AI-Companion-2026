# Detail guard UI: a message whose names/numbers the (mock) compile drops shows a notice;
# "Add the original sentences" appends them verbatim to the document.
import re
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8799/"
TEXT = "Jessica grew up in Great Britain. Her mentor Margaret Hale is 70 years old."

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_page(viewport={"width": 390, "height": 844})
    page.goto(URL)
    page.fill("#textInput", TEXT)
    page.click("#sendBtn")
    notice = page.locator(".missing-notice").first
    notice.wait_for(timeout=10000)
    t = notice.inner_text()
    assert "Margaret" in t and "Hale" in t and "70" in t, t
    assert "Jessica" not in t and "Britain" not in t, t  # those made it into the doc
    page.screenshot(path="/tmp/aic-missing-notice.png")
    notice.locator("button").click()
    page.wait_for_selector("text=Added under", timeout=10000)
    page.locator("[data-tab=doc], #tabDoc, button:has-text('Document')").first.click()
    page.wait_for_function("document.body.innerText.includes('Unsorted (verbatim)')", timeout=10000)
    body = page.inner_text("body")
    assert "Her mentor Margaret Hale is 70 years old." in body, body[-800:]
    page.screenshot(path="/tmp/aic-missing-added.png")
    print("missing_details_check: OK")
    b.close()
