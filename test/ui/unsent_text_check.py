import asyncio, subprocess, time
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page()
        errs=[]; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(500)
        # make /api/message fail like an offline server
        await page.route("**/api/message", lambda r: r.abort())
        await page.fill("#textInput","an important idea typed while offline"); await page.click("#sendBtn"); await page.wait_for_timeout(800)
        print("failed shown:", "Could not process" in await page.inner_text("#messages"))
        await page.unroute("**/api/message")
        await page.reload(); await page.wait_for_timeout(1000)
        m = await page.inner_text("#messages"); print("offered after reload:", "Unsent message" in m)
        await page.click("text=Send now"); await page.wait_for_timeout(1500)
        print("sent:", "Added to" in await page.inner_text("#messages"), "| pending left:", await page.evaluate("JSON.parse(localStorage.getItem('pendingTexts')||'[]').length"))
        print("errors:", errs); await b.close()
asyncio.run(main())
