# The queue chip above the input: "N waiting" while messages wait their turn, "N kept offline" while
# the outbox holds messages, hidden when everything is sent. Run against `node scripts/dev-mock.js 8799`.
import asyncio, sys
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page(**p.devices["Pixel 5"])
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        assert await page.is_hidden("#queueStatus"), "chip hidden at start"
        async def slow(route):
            await asyncio.sleep(1.2); await route.continue_()
        await page.route("**/api/message", slow)
        for t in ["Jessica is brave.", "Tom is shy.", "Maud keeps the lighthouse."]:
            await page.fill("#textInput", t); await page.click("#sendBtn"); await page.wait_for_timeout(100)
        await page.wait_for_timeout(200)
        txt = await page.inner_text("#queueStatus")
        await page.screenshot(path="/tmp/claude-0/queue_status.png")
        if "2 waiting" not in txt:
            print("queue_status_check: FAIL expected '2 waiting', got", repr(txt)); sys.exit(1)
        await page.wait_for_timeout(6000)
        if not await page.is_hidden("#queueStatus"):
            print("queue_status_check: FAIL chip still visible after all sent:", await page.inner_text("#queueStatus")); sys.exit(1)
        await page.unroute("**/api/message")
        await page.route("**/api/message", lambda r: asyncio.ensure_future(r.abort()))
        await page.fill("#textInput", "Offline note."); await page.click("#sendBtn")
        await page.wait_for_selector("text=kept on this device", timeout=10000); await page.wait_for_timeout(300)
        txt = await page.inner_text("#queueStatus")
        if "1 kept offline" not in txt:
            print("queue_status_check: FAIL expected '1 kept offline', got", repr(txt)); sys.exit(1)
        await page.unroute("**/api/message")
        await page.click("#queueStatus"); await page.wait_for_timeout(3000)
        if not await page.is_hidden("#queueStatus"):
            print("queue_status_check: FAIL chip visible after the outbox was sent:", await page.inner_text("#queueStatus")); sys.exit(1)
        await b.close()
    if errs: print("page errors:", errs); sys.exit(1)
    print("queue_status_check: OK")

asyncio.run(main())
