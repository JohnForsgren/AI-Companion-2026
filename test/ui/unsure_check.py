# Check unsure facts: the button appears for a document with [unsure: …], suggestions show in the Shown
# panel with their source, and "Add as AI note" puts {AI: checked: …} next to the marker (marker kept).
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(viewport={"width": 1280, "height": 800})).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        await page.fill("#textInput", "New project, my fantasy story. Jessica grew up in Great Britain")
        await page.click("#sendBtn"); await page.wait_for_timeout(1500)
        ok = True
        if not await page.locator("#unsureBtn").is_visible(): ok = False; print("FAIL button not shown")
        await page.click("#unsureBtn"); await page.wait_for_timeout(1500)
        shown = await page.inner_text("#shownView")
        if "Leeds, West Yorkshire (mock)" not in shown or "Leeds facts" not in shown: ok = False; print("FAIL suggestions:", shown)
        await page.get_by_role("button", name="Add as AI note").first.click(); await page.wait_for_timeout(1200)
        doc = await page.evaluate("fetch('/api/projects/fantasy-story/docs/characters').then(r => r.json()).then(d => d.content)")
        if "[unsure: London or Leeds?] {AI: checked: Leeds, West Yorkshire (mock)} [source](https://example.org/leeds)" not in doc: ok = False; print("FAIL doc:", doc)
        await page.click("[data-tab=doc]"); await page.wait_for_timeout(500)
        html = await page.inner_html("#docView")
        if 'class="ai"' not in html or 'href="https://example.org/leeds"' not in html: ok = False; print("FAIL rendering:", html[:400])
        if await page.locator("#unsureBtn").is_visible(): ok = False; print("FAIL button still shown after every marker was checked")
        # voice/text command: a new unsure marker, then "check the unsure facts"
        await page.fill("#textInput", "Jessica grew up in Great Britain"); await page.click("#sendBtn"); await page.wait_for_timeout(1500)
        await page.fill("#textInput", "check the unsure facts on the character sheet"); await page.click("#sendBtn"); await page.wait_for_timeout(1800)
        if "found 1 suggestion" not in await page.locator(".msg.assistant").last.inner_text(): ok = False; print("FAIL voice reply")
        if await page.get_by_role("button", name="Add as AI note").count() < 1: ok = False; print("FAIL voice: no Add button in the Shown panel")
        if errs: ok = False; print("FAIL page errors", errs)
        print("unsure_check:", "OK" if ok else "FAIL")
        await b.close()
asyncio.run(main())
