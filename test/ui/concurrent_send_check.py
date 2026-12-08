# Messages made while another is still being processed wait their turn (none is dropped), and a second
# mic press while the microphone is still starting doesn't start a second recorder (mic left on).
# Regressions found by the 2026-12-08 client review: a voice note recorded while a reply was loading
# was transcribed, its audio deleted, and then silently dropped.
import asyncio
from playwright.async_api import async_playwright

INIT = """
window.__gum = 0; window.__tracks = [];
const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia = async (c) => { window.__gum++; await new Promise(r => setTimeout(r, 700)); const s = await orig(c); window.__tracks.push(...s.getTracks()); return s; };
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await b.new_context(viewport={"width": 1280, "height": 800}, permissions=["microphone"])
        await ctx.add_init_script(INIT)
        page = await ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        sent = []
        async def slow(route):
            body = route.request.post_data_json or {}
            sent.append(body.get("text", ""))
            await asyncio.sleep(3)
            await route.continue_()
        await page.route("**/api/message", slow)
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        ok = True
        # 1) typed message in flight, then a voice note, then another typed message
        await page.fill("#textInput", "First typed note about Jessica")
        await page.click("#sendBtn"); await page.wait_for_timeout(300)
        await page.click("#micBtn"); await page.wait_for_timeout(1800)
        await page.click("#doneBtn"); await page.wait_for_timeout(1500)
        await page.fill("#textInput", "Second typed note about Tom")
        await page.click("#sendBtn")
        await page.wait_for_timeout(11000)
        texts = [t for t in sent]
        order_ok = len(texts) == 3 and texts[0].startswith("First") and "Fake transcription" in texts[1] and texts[2].startswith("Second")
        if not order_ok: ok = False; print("FAIL order/count of sent messages:", texts)
        pend = await page.evaluate("JSON.parse(localStorage.getItem('aic.pendingTexts') || localStorage.getItem('pendingTexts') || '[]')")
        if pend: ok = False; print("FAIL pendingTexts not cleared:", pend)
        msgs = await page.inner_text("#messages")
        if "Waiting for the previous message" in msgs or "Thinking…" in msgs: ok = False; print("FAIL a message is still waiting")
        # 2) double press while the mic is starting (700 ms) -> one recorder, mic released after Done
        box = await page.locator("#micBtn").bounding_box()
        for _ in range(2):
            await page.mouse.click(box["x"] + 20, box["y"] + 20); await page.wait_for_timeout(150)
        await page.wait_for_timeout(1800)
        await page.click("#doneBtn"); await page.wait_for_timeout(5000)
        gum = await page.evaluate("window.__gum")
        live = await page.evaluate("window.__tracks.filter(t => t.readyState === 'live').length")
        if live: ok = False; print("FAIL microphone tracks still live after Done:", live, "getUserMedia calls:", gum)
        if errs: ok = False; print("FAIL page errors:", errs)
        print("concurrent_send_check:", "OK" if ok else "FAIL")
        await b.close()
asyncio.run(main())
