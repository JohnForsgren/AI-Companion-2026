# Review finding: a home-screen shortcut or a share opened while the server can't be reached (PC asleep,
# tunnel down). Recording and typing work offline (outbox), so "Record" must start recording NOW and a
# share must land in the message box NOW, not hours later when the server is back (a recording that starts
# by itself in the user's pocket), and nothing may run twice.
import asyncio, json
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:8799"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await b.new_context(**p.devices["Pixel 5"], permissions=["microphone"], service_workers="block")
        page = await ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        ok = True
        async def down(route): await route.abort()
        # 1) Record shortcut while the server is unreachable → recording starts right away
        await page.route("**/api/**", down)
        await page.goto(f"{BASE}/?action=record"); await page.wait_for_timeout(1500)
        bar = await page.locator("#recBar").is_visible()
        s = await page.inner_text("#recStatus") if bar else "(no recording)"
        print("1 offline record shortcut:", s, "| url:", page.url); ok &= bar and s.startswith("Recording")
        if bar:
            await page.locator("#cancelRecBtn").click(); await page.wait_for_timeout(300)
        # server comes back: no recording may start by itself
        await page.unroute("**/api/**", down)
        await page.evaluate("flushOutbox()"); await page.wait_for_timeout(1500)
        bar = await page.locator("#recBar").is_visible()
        print("1 after server is back, recording started by itself:", bar); ok &= not bar
        # 2) Share while offline → text box filled right away; once back online, not pasted twice
        await page.route("**/api/**", down)
        await page.goto(f"{BASE}/?title=Tea%20shop%20idea&text=Remember%20the%20oolong"); await page.wait_for_timeout(1200)
        v = await page.input_value("#textInput"); print("2 offline share box:", json.dumps(v)); ok &= v == "Tea shop idea\nRemember the oolong"
        await page.unroute("**/api/**", down)
        await page.evaluate("flushOutbox()"); await page.wait_for_timeout(1500)
        v = await page.input_value("#textInput"); print("2 after back online:", json.dumps(v), "| url:", page.url)
        ok &= v == "Tea shop idea\nRemember the oolong" and page.url.rstrip("/") == BASE
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
