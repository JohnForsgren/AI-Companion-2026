# Web lookup: the reply shows clickable sources, the details + sources go to the Shown panel, and
# "Add to project as AI note" writes a Research document whose text is all inside {AI: …} markers.
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(**p.devices["Pixel 5"])).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        await page.fill("#textInput", "New project, my fantasy story. Jessica grew up in Great Britain")
        await page.click("#sendBtn"); await page.wait_for_timeout(1500)
        await page.fill("#textInput", "Look up what Leeds is like for Jessica's background")
        await page.click("#sendBtn"); await page.wait_for_timeout(1800)
        ok = True
        last = page.locator(".msg.assistant").last
        txt = await last.inner_text()
        if "Leeds is a city" not in txt: ok = False; print("FAIL reply:", txt)
        links = await last.locator(".sources a").evaluate_all("els => els.map(a => [a.textContent, a.href, a.target])")
        if not links or links[0][1] != "https://example.org/leeds" or links[0][2] != "_blank": ok = False; print("FAIL sources:", links)
        shown = await page.inner_html("#shownView")
        if 'href="https://example.org/leeds"' not in shown or "Fits Jessica" not in shown: ok = False; print("FAIL shown panel:", shown[:300])
        await page.screenshot(path="/tmp/claude-0/shots/lookup.png")
        await last.get_by_text("Add to project as AI note").click(); await page.wait_for_timeout(1200)
        if "Added to" not in await last.inner_text(): ok = False; print("FAIL add note")
        projects = await page.evaluate("fetch('/api/projects').then(r => r.json())")
        proj = [x for x in projects.get("projects", projects) if x["id"] == "fantasy-story"][0]
        rdoc = [d for d in proj["docs"] if d["title"] == "Research"]
        if not rdoc: ok = False; print("FAIL no Research doc", proj["docs"])
        else:
            md = (await page.evaluate(f"fetch('/api/projects/fantasy-story/docs/{rdoc[0]['id']}').then(r => r.json())"))["content"]
            body = [l for l in md.split("\n") if l.strip() and not l.startswith("#") and not l.startswith("Sources:") and not l[0].isdigit()]
            bad = [l for l in body if "{AI:" not in l]
            if bad: ok = False; print("FAIL text outside AI markers:", bad)
            if "[Leeds facts](https://example.org/leeds)" not in md: ok = False; print("FAIL sources in note:", md)
            print(md)
        if errs: ok = False; print("FAIL page errors", errs)
        print("lookup_check:", "OK" if ok else "FAIL")
        await b.close()
asyncio.run(main())
