# Review check: hold-to-talk when the microphone takes longer than 350 ms to start.
# The hold timer (app.js wire(): press) is started before getUserMedia and only sets `holding` if
# rec.mr already exists when it fires. If the mic needs > 350 ms (Bluetooth headset, slow phone,
# first use), the hold is never recognised: releasing does nothing and the recording keeps running.
# Expected: holding the mic 2.5 s and releasing sends the recording, as with a fast mic.
import asyncio, sys
from playwright.async_api import async_playwright
SLOW_MIC = """(() => {
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (c) => new Promise((r) => setTimeout(r, 600)).then(() => orig(c));
})();"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        ctx = await b.new_context(viewport={"width":1280,"height":800}, permissions=["microphone"])
        await ctx.add_init_script(SLOW_MIC)
        page = await ctx.new_page()
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        before = await page.inner_text("#messages")
        box = await page.locator("#micBtn").bounding_box()
        await page.mouse.move(box["x"]+20, box["y"]+20); await page.mouse.down(); await page.wait_for_timeout(2500)
        status = await page.inner_text("#recStatus")
        await page.mouse.up(); await page.wait_for_timeout(3000)
        bar_hidden = await page.locator("#recBar").is_hidden()
        sent = "Fake transcription part" in (await page.inner_text("#messages")).replace(before, "")
        print("status while holding:", repr(status), "| rec bar hidden after release:", bar_hidden, "| sent:", sent)
        await b.close()
        ok = bar_hidden and sent and "release to send" in status
        print("PASS" if ok else "FAIL: hold-to-talk with a slow mic does not send on release; the recording keeps running")
        sys.exit(0 if ok else 1)
asyncio.run(main())
