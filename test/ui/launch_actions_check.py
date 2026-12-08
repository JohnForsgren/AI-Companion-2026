# Home-screen shortcuts and the Android share target (manifest): /?action=record starts recording,
# /?title=&text=&url= fills the message box (not sent), the URL is cleaned so a reload does nothing again.
import asyncio, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await b.new_context(**p.devices["Pixel 5"], permissions=["microphone"])
        page = await ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        ok = True
        man = await (await page.request.get("http://127.0.0.1:8799/manifest.webmanifest")).json()
        print("manifest shortcuts:", [s["url"] for s in man.get("shortcuts", [])], "| share_target:", man.get("share_target", {}).get("action"))
        ok &= any(s["url"] == "/?action=record" for s in man["shortcuts"]) and man["share_target"]["method"] == "GET"
        await page.goto("http://127.0.0.1:8799/?action=record"); await page.wait_for_timeout(1500)
        s = await page.inner_text("#recStatus"); bar = await page.locator("#recBar").is_visible()
        print("1 record shortcut:", s, "| bar:", bar, "| url:", page.url); ok &= s.startswith("Recording") and bar and page.url.endswith("/")
        await page.locator("#cancelRecBtn").click(); await page.wait_for_timeout(300)
        await page.goto("http://127.0.0.1:8799/?title=Tea%20shop%20idea&text=Read%20this%20later%20https%3A%2F%2Fexample.com%2Ftea&url=https%3A%2F%2Fexample.com%2Ftea"); await page.wait_for_timeout(1200)
        v = await page.input_value("#textInput"); msgs = await page.inner_text("#messages")
        print("2 share box:", json.dumps(v), "| url:", page.url)
        ok &= v == "Tea shop idea\nRead this later https://example.com/tea" and "Tea shop idea" not in msgs and page.url.endswith("/")
        await page.reload(); await page.wait_for_timeout(1000)
        s = await page.inner_text("#recStatus") if await page.locator("#recBar").is_visible() else "(no recording)"
        print("3 after reload:", s); ok &= s == "(no recording)"
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
