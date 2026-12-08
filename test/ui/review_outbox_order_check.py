# Review finding: a message queued in the outbox is overtaken by a later message.
# sendMessage() promises "messages are sent one at a time, in the order they were made", but when
# message A fails with "no connection" it goes to the outbox, and message B typed a moment later (the
# connection is back) is sent straight away: deliverMessage() never checks for queued items. The
# outbox sends A only later (15 s timer / 'online' / "Try now"), so the server compiles B before A.
# With a correction ("no wait, scrap the twin sister") the correction is applied before the statement
# it corrects, and A then re-adds what the user had dropped.
# Run against `node scripts/dev-mock.js 8799`.
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1280, "height": 800})
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(600)
    st = {"n": 0}
    processed = []
    def flaky(route):
        st["n"] += 1
        if st["n"] == 1:
            return route.abort()          # connection drop: never reached the server
        processed.append((route.request.post_data_json or {}).get("text", ""))
        route.continue_()
    page.route("**/api/message", flaky)
    page.fill("#textInput", "A: Jessica might have a twin sister.")
    page.click("#sendBtn")
    page.wait_for_selector("text=will be sent automatically", timeout=10000)
    page.wait_for_timeout(500)
    page.fill("#textInput", "B: No wait, scrap the twin sister idea.")
    page.click("#sendBtn")
    page.wait_for_timeout(2500)
    try:
        page.click("text=Try now", timeout=3000)
    except Exception:
        pass
    page.wait_for_timeout(4000)
    b.close()
print("order the server processed:", processed)
if len(processed) == 2 and processed[0].startswith("B") and processed[1].startswith("A"):
    print("review_outbox_order_check: FAIL the later message B was processed before the earlier queued message A")
    sys.exit(1)
if [x[:1] for x in processed] != ["A", "B"]:
    print("review_outbox_order_check: FAIL unexpected processing order/count")
    sys.exit(1)
if errs: print("page errors:", errs); sys.exit(1)
print("review_outbox_order_check: OK")
