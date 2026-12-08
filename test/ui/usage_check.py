# Settings shows this month's estimated OpenAI spend from /api/usage (hidden when there's no estimate).
# Run against `node scripts/dev-mock.js 8799`.
import asyncio, sys, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); page = await b.new_page(**p.devices["Pixel 5"])
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        await page.click("#openSettings"); await page.wait_for_timeout(500)
        if (await page.inner_text("#usageInfo")).strip():
            print("usage_check: FAIL text shown without an estimate"); sys.exit(1)
        await page.keyboard.press("Escape"); await page.wait_for_timeout(300)
        await page.route("**/api/usage", lambda r: asyncio.ensure_future(r.fulfill(status=200, content_type="application/json", body=json.dumps({"month": "2026-12", "estimateUsd": 0.4213, "byModel": {"gpt-6.1-terra": {"calls": 40}, "gpt-transcribe": {"calls": 3}}, "estimated": True}))))
        await page.click("#openSettings"); await page.wait_for_timeout(500)
        txt = await page.inner_text("#usageInfo")
        await page.screenshot(path="/tmp/claude-0/usage.png")
        if "about $0.42 · 43 calls" not in txt:
            print("usage_check: FAIL", repr(txt)); sys.exit(1)
        await b.close()
    if errs: print("page errors:", errs); sys.exit(1)
    print("usage_check: OK")

asyncio.run(main())
