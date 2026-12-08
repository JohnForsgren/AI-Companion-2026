# Ticking checkboxes in edge cases: Windows line endings (CRLF, kept as they are), a lone CR (old Mac files)
# must not tick the item below, numbered checkboxes ("1. [ ] …"), two quick taps on different items both
# count (no false "changed meanwhile"), a double tap on one item ticks it once, and text typed into the
# editor while a tick is still saving is not thrown away.
import asyncio
from playwright.async_api import async_playwright
BASE = "http://127.0.0.1:8799"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(**p.devices["Pixel 5"])).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        api = page.request
        pr = await (await api.post(f"{BASE}/api/projects", data={"name": "Tick edges"})).json()
        async def mk(title, md):
            return (await (await api.post(f"{BASE}/api/projects/{pr['id']}/docs", data={"title": title, "content": md})).json())["id"]
        async def content(did):
            return (await (await api.get(f"{BASE}/api/projects/{pr['id']}/docs/{did}")).json())["content"]
        docs = {
            "crlf": await mk("crlf", "# T\r\n\r\n- [ ] Anna\r\n- [ ] Ben\r\n"),
            "cr": await mk("cr", "# T\r- [ ] Anna\n- [ ] Ben\n"),
            "ol": await mk("ol", "# T\n\n1. [ ] Anna\n2. [ ] Ben\n"),
            "fast": await mk("fast", "# T\n\n- [ ] Anna\n- [ ] Ben\n- [ ] Cleo\n"),
            "edit": await mk("edit", "# T\n\n- [ ] Anna\n"),
        }
        await page.goto(BASE); await page.wait_for_timeout(600)
        await page.select_option("#projectSelect", pr["id"]); await page.wait_for_timeout(500)
        if await page.locator("#docSelect").is_hidden(): await page.click("#toggleScreen"); await page.wait_for_timeout(300)
        async def open_doc(k):
            await page.select_option("#docSelect", docs[k]); await page.wait_for_timeout(600)
        task = lambda name: page.locator("#docView li.task", has_text=name)
        ok = True
        await open_doc("crlf"); await task("Anna").click(); await page.wait_for_timeout(700)
        c = await content(docs["crlf"]); r = c == "# T\r\n\r\n- [x] Anna\r\n- [ ] Ben\r\n"; print("1 CRLF ticked, endings kept:", r, repr(c)); ok &= r
        await open_doc("cr"); await task("Anna").click(); await page.wait_for_timeout(700)
        c = await content(docs["cr"]); r = c == "# T\r- [x] Anna\n- [ ] Ben\n"; print("2 lone CR ticks the tapped item:", r, repr(c)); ok &= r
        await open_doc("ol"); await task("Ben").click(); await page.wait_for_timeout(700)
        c = await content(docs["ol"]); r = c == "# T\n\n1. [ ] Anna\n2. [x] Ben\n"; print("3 numbered checkbox ticked:", r, repr(c)); ok &= r
        # 4) slow network: two taps on different items while the first save is still on its way
        async def slow_put(route):
            if route.request.method == "PUT": await asyncio.sleep(0.8)
            await route.continue_()
        await page.route("**/api/projects/*/docs/*", slow_put)
        await page.evaluate("() => { const b = document.getElementById('banner'); b.hidden = true; b.textContent = ''; }")
        await open_doc("fast"); await task("Anna").click(); await page.wait_for_timeout(100); await task("Ben").click()
        await page.wait_for_timeout(3000)
        c = await content(docs["fast"]); bn = (await page.inner_text("#banner")) if await page.locator("#banner").is_visible() else ""
        r = "- [x] Anna" in c and "- [x] Ben" in c and "- [ ] Cleo" in c and "changed" not in bn
        print("4 two quick taps both saved, no false conflict:", r, repr(c), "| banner:", bn[:70]); ok &= r
        # 5) double tap on one item = one tick
        await task("Cleo").dblclick(); await page.wait_for_timeout(3000)
        c = await content(docs["fast"]); r = "- [x] Cleo" in c; print("5 double tap ticks once:", r); ok &= r
        # 6) open the editor and type while the tick is still saving → the typed text stays
        await open_doc("edit"); await task("Anna").click(); await page.wait_for_timeout(100)
        await page.click("#editDocBtn"); await page.fill("#docEditText", "# T\n\n- [ ] Anna\n- [ ] typed by me\n")
        await page.wait_for_timeout(2000)
        open_ = await page.locator("#docEditor").is_visible(); val = await page.input_value("#docEditText")
        r = open_ and "typed by me" in val; print("6 typed text survives the tick save:", r, "| editor open:", open_); ok &= r
        await page.unroute("**/api/projects/*/docs/*", slow_put)
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
