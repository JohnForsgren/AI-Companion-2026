# While a message is processed, the pending bubble shows the server's progress line (GET /api/progress/:id)
# instead of a bare "Thinking…", and the final reply replaces it. Run against `node scripts/dev-mock.js 8799`.
import asyncio, sys, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page(**p.devices["Pixel 5"])
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        polled = []
        async def slow(route):
            await asyncio.sleep(3.0); await route.continue_()
        async def prog(route):
            polled.append(route.request.url)
            await route.fulfill(status=200, content_type="application/json", body=json.dumps({"text": "Writing part 1 of 2 into Bakery Plan…"}))
        await page.route("**/api/message", slow)
        await page.route("**/api/progress/*", prog)
        await page.fill("#textInput", "Flour & Fika, the café plan."); await page.click("#sendBtn")
        await page.wait_for_timeout(1800)
        pending = page.locator(".pending").last
        txt = await pending.inner_text() if await pending.count() else ""
        await page.screenshot(path="/tmp/claude-0/progress.png")
        if "Writing part 1 of 2 into Bakery Plan" not in txt:
            print("progress_check: FAIL pending bubble shows", repr(txt), "polls:", len(polled)); sys.exit(1)
        await page.wait_for_timeout(3500)
        body = await page.inner_text("#messages") if await page.locator("#messages").count() else await page.inner_text("body")
        if "Writing part 1 of 2" in body:
            print("progress_check: FAIL progress line still shown after the reply"); sys.exit(1)
        n = len(polled); await page.wait_for_timeout(2500)
        if len(polled) != n:
            print("progress_check: FAIL still polling after the reply"); sys.exit(1)
        await b.close()
    if errs: print("page errors:", errs); sys.exit(1)
    print("progress_check: OK")

asyncio.run(main())
