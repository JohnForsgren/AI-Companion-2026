# Review finding: showDoc() has no guard against out-of-order responses. On a slow connection, switching
# document A -> B quickly (or a reply's showDoc() still loading while the user picks another document)
# lets A's late response overwrite B's: the selector says B, the view shows A, and view.dataset.raw/rev
# hold A's text. "Edit" then opens A's text bound to document B (Save is refused with 409 only because
# the revs differ), and Cards priority clicks send A's items to document B.
# Run against `node scripts/dev-mock.js 8799`.
import asyncio, sys
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page(viewport={"width": 1280, "height": 800})
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        await page.fill("#textInput", "Jessica grew up in Britain.")
        await page.click("#sendBtn")
        await page.wait_for_selector("text=Undo", timeout=15000)
        pid = await page.evaluate("state.projectId")
        await page.evaluate("""(pid) => fetch(`/api/projects/${pid}/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ newDocTitle: 'Plot notes', op: 'append', heading: 'Act one', content: '- The storm hits the harbour' }) })""", pid)
        await page.evaluate("loadProjects()"); await page.wait_for_timeout(500)
        docs = await page.evaluate("state.projects.find(p => p.id === state.projectId).docs.map(d => d.id)")
        chars = [d for d in docs if "plot" not in d][0]; plot = [d for d in docs if "plot" in d][0]
        await page.select_option("#docSelect", plot); await page.wait_for_timeout(800)
        async def slow(route):
            await asyncio.sleep(1.5)
            await route.continue_()
        await page.route(f"**/api/projects/{pid}/docs/{chars}", slow)
        await page.select_option("#docSelect", chars)   # slow response
        await page.wait_for_timeout(200)
        await page.select_option("#docSelect", plot)    # user changes their mind: fast response
        await page.wait_for_timeout(3000)
        selected = await page.eval_on_selector("#docSelect", "s => s.value")
        shown = await page.inner_text("#docView")
        await b.close()
    print("selected:", selected, "| view shows:", repr(shown[:80]))
    if selected == plot and "storm" not in shown:
        print("review_stale_doc_check: FAIL the document selector says 'Plot notes' but the view shows the other document (late response)")
        sys.exit(1)
    if errs: print("page errors:", errs); sys.exit(1)
    print("review_stale_doc_check: OK")

asyncio.run(main())
