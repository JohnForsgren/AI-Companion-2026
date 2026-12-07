# Typed messages are never lost:
#  a) the server answers with an error (500): kept, offered again after a reload ("Send now"), manual;
#  b) the server can't be reached at all: queued and sent automatically after a reload / reconnect.
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        pending = lambda: page.evaluate("JSON.parse(localStorage.getItem('pendingTexts')||'[]').length")
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(500)

        # a) server error → manual
        await page.route("**/api/message", lambda r: r.fulfill(status=500, body='{"error":"boom"}', content_type="application/json"))
        await page.fill("#textInput", "an important idea during a server error"); await page.click("#sendBtn"); await page.wait_for_timeout(800)
        assert "Could not process" in await page.inner_text("#messages")
        await page.unroute("**/api/message")
        await page.reload(); await page.wait_for_timeout(1000)
        assert "Unsent message" in await page.inner_text("#messages"), "offered after reload"
        await page.click("text=Send now"); await page.wait_for_timeout(1500)
        assert "Added to" in await page.inner_text("#messages")
        assert await pending() == 0

        # b) unreachable → automatic
        await page.route("**/api/message", lambda r: r.abort())
        await page.fill("#textInput", "an important idea typed while offline"); await page.click("#sendBtn"); await page.wait_for_timeout(800)
        assert "will be sent automatically" in await page.inner_text("#messages")
        await page.unroute("**/api/message")
        await page.reload(); await page.wait_for_timeout(2000)
        m = await page.inner_text("#messages")
        assert "an important idea typed while offline" in m and "Added to" in m, m
        assert "Unsent message" not in m
        assert await pending() == 0
        assert not errs, errs
        print("unsent_text_check: OK")
        await b.close()

asyncio.run(main())
