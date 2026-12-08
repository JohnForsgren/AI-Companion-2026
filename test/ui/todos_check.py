# Search tab → "Open to-dos": unticked checkboxes of this project, tap one → its document opens there.
import asyncio
from playwright.async_api import async_playwright
BASE = "http://127.0.0.1:8799"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(**p.devices["Pixel 5"])).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        api = page.request
        pr = await (await api.post(f"{BASE}/api/projects", data={"name": "Team"})).json()
        await api.post(f"{BASE}/api/projects/{pr['id']}/docs", data={"title": "Overview", "content": "# Overview\n\nJust text.\n"})
        d = await (await api.post(f"{BASE}/api/projects/{pr['id']}/docs", data={"title": "Meeting notes", "content": "# Meeting notes\n\n## Action items\n- [ ] Anna: send the <b>offer</b>\n- [x] Ben: done\n"})).json()
        await page.goto(BASE); await page.wait_for_timeout(600)
        await page.select_option("#projectSelect", pr["id"]); await page.wait_for_timeout(500)
        if await page.locator('[data-tab="search"]').is_hidden(): await page.click("#toggleScreen"); await page.wait_for_timeout(300)
        await page.click('[data-tab="search"]'); await page.click("#todosBtn"); await page.wait_for_timeout(700)
        txt = await page.inner_text("#searchResults"); print("list:", txt.replace("\n", " | "))
        ok = "1 open to-do" in txt and "Anna: send the <b>offer</b>" in txt and "Ben" not in txt
        await page.locator("#searchResults .hit").first.click(); await page.wait_for_timeout(800)
        sel = await page.input_value("#docSelect"); view = await page.inner_text("#docView")
        print("opened:", sel == d["id"], "| view has Anna:", "Anna" in view); ok &= sel == d["id"] and "Anna" in view
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
