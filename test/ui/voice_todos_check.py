# "What's still open?" → the open to-dos appear in the Shown panel; tapping one opens its document.
import asyncio
from playwright.async_api import async_playwright
BASE = "http://127.0.0.1:8799"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(**p.devices["Pixel 5"])).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        api = page.request
        await page.goto(BASE); await page.wait_for_timeout(600)
        await page.fill("#textInput", "New project: my fantasy story. Jessica grew up in Great Britain."); await page.click("#sendBtn"); await page.wait_for_timeout(2500)
        pr = await (await api.get(f"{BASE}/api/projects/fantasy-story")).json()
        d = await (await api.post(f"{BASE}/api/projects/{pr['id']}/docs", data={"title": "Plan", "content": "# Plan\n\n## Next\n- [ ] Write chapter one\n- [x] Pick a title\n- [ ] Map of the salt road\n"})).json()
        await page.fill("#textInput", "what's still open?"); await page.click("#sendBtn"); await page.wait_for_timeout(2500)
        shown = await page.inner_text("#shownView"); print("shown:", shown.replace("\n", " | "))
        ok = "Write chapter one" in shown and "Map of the salt road" in shown and "Pick a title" not in shown
        await page.locator("#shownView li.task", has_text="Map of the salt road").click(); await page.wait_for_timeout(900)
        sel = await page.input_value("#docSelect"); print("opened doc:", sel == d["id"]); ok &= sel == d["id"]
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
