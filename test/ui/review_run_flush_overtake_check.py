# Review finding: a message typed WHILE the outbox is being flushed overtakes the outbox items that
# have not been sent yet. deliverMessage() only queues a new message behind the outbox when
# `!outbox.flushing`; during a flush it is sent directly. flushOutbox() sends its items one by one with
# `await sendMessage(...)`, so the new message (C) is chained into sendChain before the next outbox
# item (B) and the server processes A, C, B. With C = "no wait, scrap that" the correction is applied
# before the statement it corrects.
# Run against `node scripts/dev-mock.js 8799`.
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1280, "height": 800})
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(600)
    st = {"offline": True, "hold": False, "held": []}
    processed = []
    def handler(route):
        if st["offline"]:
            return route.abort()           # connection drop: never reached the server
        text = (route.request.post_data_json or {}).get("text", "")
        if st["hold"] and text.startswith("A"):
            st["held"].append((route, text)); return   # A is slow at the server
        processed.append(text)
        route.continue_()
    page.route("**/api/message", handler)
    page.fill("#textInput", "A: Jessica might have a twin sister.")
    page.click("#sendBtn")
    page.wait_for_selector("text=will be sent automatically", timeout=10000)
    page.wait_for_timeout(800)
    page.fill("#textInput", "B: She is called Anna.")
    page.click("#sendBtn")
    page.wait_for_timeout(1500)
    st["offline"] = False; st["hold"] = True
    page.locator("text=Try now").first.click()
    page.wait_for_timeout(1000)            # the flush is now sending A (held at the "server")
    page.fill("#textInput", "C: No wait, scrap the twin sister idea.")
    page.click("#sendBtn")
    page.wait_for_timeout(1000)
    for r, t in st["held"]:
        processed.append(t); r.continue_()
    st["hold"] = False
    page.wait_for_timeout(5000)
    b.close()
order = [x[:1] for x in processed]
print("order the server processed:", order)
if order == ["A", "C", "B"]:
    print("review_run_flush_overtake_check: FAIL message C (typed during the flush) was processed before outbox item B")
    sys.exit(1)
if order != ["A", "B", "C"]:
    print("review_run_flush_overtake_check: FAIL unexpected processing order/count"); sys.exit(1)
if errs: print("page errors:", errs); sys.exit(1)
print("review_run_flush_overtake_check: OK")
