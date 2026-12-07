import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        page = await (await b.new_context(viewport={"width":1280,"height":800}, permissions=["microphone"])).new_page()
        errs=[]; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        # 1) hold the mic button 2 s, release -> sends
        box = await page.locator("#micBtn").bounding_box()
        await page.mouse.move(box["x"]+20, box["y"]+20); await page.mouse.down(); await page.wait_for_timeout(2000)
        print("while holding:", await page.inner_text("#recStatus"))
        await page.mouse.up(); await page.wait_for_timeout(2500)
        m = await page.inner_text("#messages"); print("1 hold sent:", "Fake transcription part 1" in m, "| rec bar hidden:", await page.locator("#recBar").is_hidden())
        # 2) tap = start, tap = pause, Done = send
        await page.click("#micBtn"); await page.wait_for_timeout(1500); await page.click("#micBtn"); await page.wait_for_timeout(300)
        print("2 after second tap:", await page.inner_text("#recStatus"))
        await page.click("#doneBtn"); await page.wait_for_timeout(2500)
        print("2 tap flow sent:", "Fake transcription part 2" in await page.inner_text("#messages"))
        # 3) space bar hold
        await page.click("body", position={"x":300,"y":300}); await page.keyboard.down("Space"); await page.wait_for_timeout(1800); await page.keyboard.up("Space"); await page.wait_for_timeout(2500)
        print("3 space sent:", "Fake transcription part 3" in await page.inner_text("#messages"))
        print("errors:", errs); await b.close()
asyncio.run(main())
