# Real touch input on a phone-sized screen (Pixel 5 emulation, CDP touch events → pointer events with
# pointerType "touch"): hold-to-talk sends on release; a tap starts, a tap pauses; a cancelled touch
# (pointercancel: an incoming call, a system gesture) must not leave a "release to send" recording running.
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await b.new_context(**p.devices["Pixel 5"], permissions=["microphone"])
        page = await ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(700)
        cdp = await ctx.new_cdp_session(page)
        box = await page.locator("#micBtn").bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        async def touch(kind):
            pts = [] if kind in ("touchEnd", "touchCancel") else [{"x": x, "y": y}]
            await cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": pts})
        ok = True
        # 1) hold 2 s with a finger, lift → sent
        await touch("touchStart"); await page.wait_for_timeout(2000)
        s = await page.inner_text("#recStatus"); print("1 while holding:", s); ok &= "release to send" in s
        await touch("touchEnd"); await page.wait_for_timeout(2500)
        sent = "Fake transcription part 1" in await page.inner_text("#messages"); print("1 hold sent:", sent); ok &= sent
        # 2) quick tap starts, second tap pauses
        await touch("touchStart"); await page.wait_for_timeout(80); await touch("touchEnd"); await page.wait_for_timeout(1200)
        s = await page.inner_text("#recStatus"); print("2 after tap:", s); ok &= s.startswith("Recording")
        await touch("touchStart"); await page.wait_for_timeout(80); await touch("touchEnd"); await page.wait_for_timeout(300)
        s = await page.inner_text("#recStatus"); print("2 after second tap:", s); ok &= "Paused" in s
        await page.locator("#cancelRecBtn").click(); await page.wait_for_timeout(400)
        # 3) hold, then the touch is cancelled → recording kept but paused (nothing sent, nothing lost)
        n_before = (await page.inner_text("#messages")).count("Fake transcription")
        await touch("touchStart"); await page.wait_for_timeout(1500)
        await touch("touchCancel"); await page.wait_for_timeout(1500)
        s = await page.inner_text("#recStatus"); bar = await page.locator("#recBar").is_visible()
        n_after = (await page.inner_text("#messages")).count("Fake transcription")
        print("3 after cancel:", s, "| bar visible:", bar, "| sent:", n_after > n_before)
        ok &= "Paused" in s and bar and n_after == n_before
        await page.locator("#doneBtn").click(); await page.wait_for_timeout(2500)
        sent = (await page.inner_text("#messages")).count("Fake transcription") > n_before; print("3 Done after cancel sent:", sent); ok &= sent
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
