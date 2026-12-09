# Browser check: "undo that" typed/spoken takes back the last message (doc panel refreshes), and a message
# for two projects shows a chip for the other project ("Podcast › Episodes › …"). Run against a fresh
# `node scripts/dev-mock.js 8799`.
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(viewport={"width": 1280, "height": 800})).new_page()
        errs = []
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/")
        await page.wait_for_timeout(800)

        async def send(text, wait=2000):
            await page.fill("#textInput", text)
            await page.click("#sendBtn")
            await page.wait_for_timeout(wait)

        await send("New project, my fantasy story. Jessica grew up in Great Britain")
        await send("Jessica is also brave")
        doc_before = await page.inner_text("#docView")
        assert doc_before.count("Grew up in Great Britain") == 2, doc_before
        await send("Undo that.")
        msgs = await page.inner_text("#messages")
        assert "Undone: Characters is back" in msgs, msgs
        doc_after = await page.inner_text("#docView")
        assert doc_after.count("Grew up in Great Britain") == 1, doc_after
        undo_chips = await page.locator(".msg .chip").all_inner_texts()
        assert undo_chips.count("Undone ✓") == 1 and undo_chips.count("↶ Undo") == 1, undo_chips  # the undone message's button is marked
        await page.screenshot(path="/tmp/voice-undo.png")

        await send("Two projects: Jessica again, and the podcast gets an episode about her")
        chips = await page.locator(".msg .chip").all_inner_texts()
        assert any(c.startswith("Podcast › Episodes") for c in chips), chips
        assert any(c.startswith("Characters › Jessica") for c in chips), chips
        await page.screenshot(path="/tmp/two-projects.png")
        assert not errs, errs
        print("voice_undo_check OK")
        await b.close()

asyncio.run(main())
