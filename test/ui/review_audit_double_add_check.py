# Review finding: Completeness check, "Add all" + a single "Add" pressed meanwhile adds the same item
# twice. doAdd() only skips items whose element already has class "done", which is set AFTER the edit
# request returns. While "Add all" waits for item 1, the user presses "Add" on item 2 (request in flight);
# "Add all" then reaches item 2, sees it not done yet and posts it again: the fact is appended to the
# document twice. (The disabled button does not help: "Add all" calls doAdd directly.)
# Run against `node scripts/dev-mock.js 8799`.
import asyncio, sys
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page(viewport={"width": 1280, "height": 800})
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        # A project with a transcript, so the completeness check has something to compare.
        await page.fill("#textInput", "Jessica is left-handed and her mentor is Margaret Hale.")
        await page.click("#sendBtn")
        await page.wait_for_selector("text=Undo", timeout=15000)
        await page.wait_for_timeout(500)
        edits = []
        async def slow_edit(route):
            edits.append((route.request.post_data_json or {}).get("heading"))
            await asyncio.sleep(1.5)
            await route.continue_()
        await page.route("**/api/projects/*/edit", slow_edit)
        await page.click("#auditBtn")
        await page.wait_for_selector("#shownView .audit-item", timeout=15000)
        await page.click("#shownView button:has-text('Add all')")
        await page.wait_for_timeout(200)
        await page.locator("#shownView .audit-item").nth(1).locator("button:has-text('Add')").click()
        await page.wait_for_timeout(6000)
        await b.close()
    print("edit requests by heading:", edits)
    dups = [h for h in set(edits) if edits.count(h) > 1]
    if dups:
        print(f"review_audit_double_add_check: FAIL item(s) {dups} were added to the document twice")
        sys.exit(1)
    if errs: print("page errors:", errs); sys.exit(1)
    print("review_audit_double_add_check: OK")

asyncio.run(main())
