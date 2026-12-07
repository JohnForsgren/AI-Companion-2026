import asyncio, os, pathlib
from playwright.async_api import async_playwright
FAIL = pathlib.Path('/tmp/aic-fail-transcribe')
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"])
        ctx = await b.new_context(permissions=["microphone"])
        page = await ctx.new_page()
        errs=[]; page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        async def msgs(): return await page.inner_text("#messages")
        async def idb_count():
            return await page.evaluate("""() => new Promise(r => { const q = indexedDB.open('ai-companion-audio',1); q.onsuccess=()=>{ const t=q.result.transaction('chunks'); const c=t.objectStore('chunks').count(); c.onsuccess=()=>r(c.result); }; })""")
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(500)
        # 1 normal
        await page.click("#micBtn"); await page.wait_for_timeout(2500); await page.click("#doneBtn"); await page.wait_for_timeout(2500)
        print("1 normal:", "Fake transcription part 1" in await msgs(), "idb chunks after:", await idb_count())
        # 2 reload mid-recording
        await page.click("#micBtn"); await page.wait_for_timeout(2500)
        print("2 chunks while recording:", await idb_count())
        page.remove_listener("dialog", None) if False else None
        await page.evaluate("window.onbeforeunload=null"); 
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(1500)
        m = await msgs(); print("2 offered after reload:", "unsent recording" in m)
        await page.click("text=Transcribe and send"); await page.wait_for_timeout(2500)
        print("2 sent:", "Fake transcription part 2" in await msgs(), "idb after:", await idb_count())
        # 3 failure + retry
        FAIL.touch()
        await page.click("#micBtn"); await page.wait_for_timeout(2000); await page.click("#doneBtn"); await page.wait_for_timeout(2500)
        print("3 failed shown:", "Transcription failed" in await msgs(), "idb kept:", await idb_count() > 0)
        FAIL.unlink()
        await page.click("text=Retry transcription"); await page.wait_for_timeout(2500)
        print("3 retry ok:", "Fake transcription part 3" in await msgs(), "idb after:", await idb_count())
        # 4 segments (3 s segments)
        await page.evaluate("localStorage.setItem('segmentMs','3000')"); await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(800)
        await page.click("#micBtn"); await page.wait_for_timeout(7500); await page.click("#doneBtn"); await page.wait_for_timeout(4000)
        m = await msgs(); print("4 segments joined:", "Fake transcription part 4. Fake transcription part 5." in m, "| tail:", m[-200:].replace("\n"," / "))
        await page.screenshot(path="/tmp/rec.png")
        print("errors:", errs)
        await b.close()
asyncio.run(main())
