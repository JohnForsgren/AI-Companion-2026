# Review finding: deliverMessage() wraps BOTH the /api/message call and the follow-up UI refresh
# (loadProjects, showDoc, ...) in one try/catch. If the refresh fails after the server already accepted
# and compiled the message (here: GET /api/projects returns 500 once; offline gives the same), the reply
# bubble is overwritten with "Could not process that: ..." plus a Retry button. The user loses the reply
# (and its Undo chip) and is told the message failed although it was processed; when the refresh failed
# because the connection dropped, the bubble even claims "Your message is kept on this device and will be
# sent automatically" although nothing is queued.
# Run against `node scripts/dev-mock.js 8799`.
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1280, "height": 800})
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(600)
    st = {"armed": False, "failed": 0}
    def on_message(route):
        resp = route.fetch()
        st["armed"] = True          # the server processed the message; the next projects refresh fails
        route.fulfill(response=resp)
    def on_projects(route):
        if st["armed"] and not st["failed"]:
            st["failed"] += 1
            return route.fulfill(status=500, content_type="application/json", body='{"error":"temporary glitch"}')
        route.continue_()
    page.route("**/api/message", on_message)
    page.route("**/api/projects", on_projects)
    page.fill("#textInput", "Jessica keeps a compass from her grandfather.")
    page.click("#sendBtn")
    page.wait_for_timeout(3000)
    bubbles = page.eval_on_selector_all("#messages .msg.assistant", "els => els.map(e => e.innerText)")
    b.close()
last = bubbles[-1] if bubbles else ""
print("assistant bubble:", repr(last))
if "Could not process that" in last or "Added to Characters" not in last:
    print("review_reply_overwritten_check: FAIL the server processed the message, but the reply was replaced by an error + Retry")
    sys.exit(1)
if errs: print("page errors:", errs); sys.exit(1)
print("review_reply_overwritten_check: OK")
