# Tapping a checkbox (meeting action item) in the document view ticks it in the Markdown and saves it
# (version history entry); untick works too; a doc changed meanwhile is not overwritten (409 → reload).
import asyncio, json
from playwright.async_api import async_playwright
BASE = "http://127.0.0.1:8799"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(**p.devices["Pixel 5"])).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        api = page.request
        pr = await (await api.post(f"{BASE}/api/projects", data={"name": "Team"})).json()
        md = "# Meeting notes\n\n## Action items\n- [ ] Anna: send the offer\n- [ ] Ben: book the room\n\n```\n- [ ] not a task (code)\n```\n"
        d = await (await api.post(f"{BASE}/api/projects/{pr['id']}/docs", data={"title": "Meeting notes", "content": md})).json()
        await page.goto(BASE); await page.wait_for_timeout(600)
        await page.select_option("#projectSelect", pr["id"]); await page.wait_for_timeout(500)
        if await page.locator("#docSelect").is_hidden(): await page.click("#toggleScreen"); await page.wait_for_timeout(300)
        await page.select_option("#docSelect", d["id"]); await page.wait_for_timeout(500)
        doc = lambda: api.get(f"{BASE}/api/projects/{pr['id']}/docs/{d['id']}")
        ok = True
        await page.locator("#docView li.task", has_text="Ben").click(); await page.wait_for_timeout(700)
        c = (await (await doc()).json())["content"]
        print("1 ticked:", "- [x] Ben: book the room" in c, "| Anna untouched:", "- [ ] Anna" in c, "| code untouched:", "- [ ] not a task" in c)
        ok &= "- [x] Ben: book the room" in c and "- [ ] Anna" in c and "- [ ] not a task" in c
        done = await page.locator("#docView li.task.done").count(); print("1 shown done:", done); ok &= done == 1
        await page.locator("#docView li.task", has_text="Ben").click(); await page.wait_for_timeout(700)
        c = (await (await doc()).json())["content"]; print("2 unticked:", "- [ ] Ben" in c); ok &= "- [ ] Ben" in c
        hist = await (await api.get(f"{BASE}/api/projects/{pr['id']}/docs/{d['id']}/history")).json(); print("2 versions:", len(hist["versions"])); ok &= len(hist["versions"]) >= 2
        # 3) changed elsewhere after the view loaded → not overwritten
        cur = (await (await doc()).json())
        await api.put(f"{BASE}/api/projects/{pr['id']}/docs/{d['id']}", data={"content": cur["content"] + "- [ ] Cleo: new item\n", "baseRev": cur["rev"]})
        await page.locator("#docView li.task", has_text="Anna").click(); await page.wait_for_timeout(800)
        c = (await (await doc()).json())["content"]; bn = await page.inner_text("#banner")
        print("3 kept outside change:", "Cleo" in c, "| Anna not ticked blindly:", "- [ ] Anna" in c, "| banner:", bn[:60])
        ok &= "Cleo" in c and "- [ ] Anna" in c and "changed" in bn
        cleo = await page.locator("#docView li.task", has_text="Cleo").count(); print("3 reloaded view shows Cleo:", cleo == 1); ok &= cleo == 1
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
