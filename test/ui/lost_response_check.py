# The server processed a message but the response never reached the phone (connection dropped).
# The outbox resends it with the same id; the server recognises it, so the content is compiled ONCE.
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 390, "height": 844})
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(500)
    state = {"dropped": False}
    def drop_once(route):
        if state["dropped"]:
            return route.continue_()
        state["dropped"] = True
        route.fetch()          # the server really processes it...
        route.abort()          # ...but the phone never gets the answer
    page.route("**/api/message", drop_once)
    page.fill("#textInput", "Jessica keeps a compass from her grandfather."); page.click("#sendBtn")
    page.wait_for_selector("text=will be sent automatically", timeout=10000)
    page.click("text=Try now")
    page.wait_for_selector("text=Back online: sent 1 saved item(s).", timeout=15000)
    page.wait_for_timeout(500)
    sent = page.evaluate("""async () => {
      const ps = await (await fetch('/api/projects')).json();
      const p = ps.projects[0]; const d = p.docs[0];
      return (await (await fetch(`/api/projects/${p.id}/docs/${d.id}`)).json()).content;
    }""")
    assert sent.count("Grew up in Great Britain") == 1, sent   # the mock compile appends this once per real run
    tx = page.evaluate("async () => (await (await fetch('/api/transcripts')).json()).entries.filter(e => e.text.includes('compass')).length")
    assert tx == 1, f"raw transcript logged {tx} times"
    assert not errs, errs
    print("lost_response_check: OK")
    b.close()
