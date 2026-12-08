# Project dialog (✎) → "Word (.docx)" downloads one Word file of the project (phone screen).
import asyncio, zipfile, io
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(**p.devices["Pixel 5"], accept_downloads=True)
        page = await ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(700)
        await page.fill("#textInput", "New project: my fantasy story. Jessica grew up in Great Britain."); await page.click("#sendBtn"); await page.wait_for_timeout(2500)
        await page.click("#projectSettingsBtn"); await page.wait_for_timeout(300)
        async with page.expect_download() as dl:
            await page.click("#exportDocxBtn")
        d = await dl.value
        path = await d.path(); data = open(path, "rb").read()
        names = zipfile.ZipFile(io.BytesIO(data)).namelist()
        doc = zipfile.ZipFile(io.BytesIO(data)).read("word/document.xml").decode()
        ok = d.suggested_filename.endswith(".docx") and "word/document.xml" in names and "Jessica" in doc and not errs
        print("file:", d.suggested_filename, "| parts:", len(names), "| has Jessica:", "Jessica" in doc, "| errors:", errs)
        # The doc toolbar's "Word" button downloads just the open document.
        await page.keyboard.press("Escape"); await page.wait_for_timeout(300)
        if await page.locator("#wordBtn").is_hidden(): await page.click("#toggleScreen"); await page.wait_for_timeout(300)
        async with page.expect_download() as dl2:
            await page.click("#wordBtn")
        d2 = await dl2.value
        print("single doc file:", d2.suggested_filename); ok &= d2.suggested_filename.endswith(".docx") and not d2.suggested_filename.startswith("Fantasy Story")
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
