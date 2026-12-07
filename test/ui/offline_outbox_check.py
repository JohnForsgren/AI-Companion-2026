# Outbox: a typed message and a recording made while the server is unreachable are kept on the device
# and sent automatically (in order) when the connection returns; nothing needs a manual Retry.
import asyncio
from playwright.async_api import async_playwright

URL = "http://127.0.0.1:8799/"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await b.new_context(permissions=["microphone"], viewport={"width": 390, "height": 844})
        page = await ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto(URL)
        await page.wait_for_timeout(800)

        await ctx.set_offline(True)
        await page.fill("#textInput", "Offline idea: the salt market opens at dawn")
        await page.click("#sendBtn")
        await page.wait_for_selector("text=will be sent automatically", timeout=8000)
        assert "Offline:" in await page.inner_text("#banner"), await page.inner_text("#banner")
        queued = await page.evaluate("JSON.parse(localStorage.getItem('pendingTexts')||'[]').filter(x=>x.queued).length")
        assert queued == 1, queued

        await page.click("#micBtn"); await page.wait_for_timeout(2500); await page.click("#doneBtn")
        await page.wait_for_selector("text=will be transcribed and sent automatically", timeout=8000)
        await page.screenshot(path="/tmp/aic-offline.png")

        await ctx.set_offline(False)  # fires the 'online' event → outbox flush
        await page.wait_for_selector("text=Back online: sent 2 saved item(s).", timeout=15000)
        msgs = await page.inner_text("#messages")
        assert "Offline idea: the salt market opens at dawn" in msgs
        assert "Fake transcription part" in msgs, msgs[-400:]
        assert "will be sent automatically" not in msgs and "will be transcribed" not in msgs, "notices replaced by the sent messages"
        left = await page.evaluate("JSON.parse(localStorage.getItem('pendingTexts')||'[]').length")
        assert left == 0, left
        await page.screenshot(path="/tmp/aic-back-online.png")

        # Reload: nothing is offered again (everything was sent).
        await page.reload(); await page.wait_for_timeout(1200)
        m = await page.inner_text("#messages")
        assert "Unsent message" not in m and "unsent recording" not in m, m
        assert not errs, errs
        print("offline_outbox_check: OK")
        await b.close()

asyncio.run(main())
