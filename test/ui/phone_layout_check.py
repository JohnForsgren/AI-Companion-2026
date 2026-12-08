# Phone layout: the page never grows past the screen; the mic, the project picker and the newest
# reply stay visible however many messages there are (regression: before 2026-12-08 the whole page
# grew with the conversation and the mic scrolled out of view). Also checks the desktop layout.
import asyncio
from playwright.async_api import async_playwright

BOXES = """()=>{const q=s=>{const r=document.querySelector(s).getBoundingClientRect(); return {top:r.top,bottom:r.bottom}};
  const m=document.querySelector('#messages'); const last=m.lastElementChild.getBoundingClientRect(); const mb=m.getBoundingClientRect();
  return {vh: innerHeight, page: document.documentElement.scrollHeight, top: q('.topbar'), mic: q('#micBtn'), lastBottom: last.bottom, msgBottom: mb.bottom}}"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ok = True
        for name, opts in [("phone", p.devices["Pixel 5"]), ("desktop", {"viewport": {"width": 1280, "height": 800}})]:
            page = await (await b.new_context(**opts)).new_page()
            errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
            await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
            for i in range(6):
                await page.fill("#textInput", f"Fantasy story note {i}: Jessica likes tea")
                await page.click("#sendBtn"); await page.wait_for_timeout(900)
            await page.wait_for_timeout(600)
            r = await page.evaluate(BOXES)
            checks = {
                "page fits the screen": r["page"] <= r["vh"] + 1,
                "topbar visible": r["top"]["top"] >= 0,
                "mic visible": 0 <= r["mic"]["top"] and r["mic"]["bottom"] <= r["vh"] + 1,
                "newest reply visible": r["lastBottom"] <= r["msgBottom"] + 2,
                "no page errors": not errs,
            }
            if name == "phone":
                checks["mic below the document panel (thumb reach)"] = r["mic"]["top"] > r["vh"] * 0.75
            for k, v in checks.items():
                if not v: ok = False; print(f"{name}: FAIL {k}", r, errs)
        print("phone_layout_check:", "OK" if ok else "FAIL")
        await b.close()
asyncio.run(main())
