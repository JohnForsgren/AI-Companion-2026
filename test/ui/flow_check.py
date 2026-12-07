import asyncio, sys
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        ctx = await b.new_context(viewport={"width":1280,"height":800}, permissions=["microphone"])
        page = await ctx.new_page()
        errs=[]
        page.on("console", lambda m: errs.append(m.text) if m.type=="error" else None)
        page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/")
        await page.wait_for_timeout(800)
        await page.screenshot(path="/tmp/1-empty.png")
        await page.fill("#textInput", "New project, my fantasy story. Jessica grew up in Great Britain, she is brave")
        await page.click("#sendBtn")
        await page.wait_for_timeout(1500)
        await page.screenshot(path="/tmp/2-capture.png")
        # voice path
        await page.click("#micBtn"); await page.wait_for_timeout(1500)
        await page.click("#pauseBtn"); await page.wait_for_timeout(300)
        await page.screenshot(path="/tmp/3-paused.png")
        await page.click("#pauseBtn"); await page.wait_for_timeout(1000)
        await page.click("#doneBtn"); await page.wait_for_timeout(2000)
        await page.fill("#textInput", "show me Jessica's traits")
        await page.click("#sendBtn"); await page.wait_for_timeout(1500)
        await page.screenshot(path="/tmp/4-show.png")
        await page.set_viewport_size({"width":390,"height":844})
        await page.wait_for_timeout(300)
        await page.screenshot(path="/tmp/5-mobile.png")
        print("errors:", errs)
        print(await page.inner_text("#messages"))
        await b.close()
asyncio.run(main())
