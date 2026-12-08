# Review finding: a double click on "Done" runs finishRecording() twice for the same recording.
# finishRecording() checks `rec.mr` and then awaits stopRecorder(); rec.mr is only cleared after that
# await, so the second click passes the same check and processRecording() runs twice. With a
# transcription that takes a moment (any real one), both runs transcribe the audio and both send it:
# the same speech is compiled into the documents twice. (With an instant transcription the second run
# instead shows a false "That recording was empty. Try again.")
# Run against `node scripts/dev-mock.js 8799`.
import asyncio, sys
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await b.new_context(viewport={"width": 1280, "height": 800}, permissions=["microphone"])
        page = await ctx.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        transcribes = []; messages = []
        async def slow_transcribe(route):
            transcribes.append(1)
            await asyncio.sleep(0.8)   # a real transcription takes seconds
            await route.continue_()
        async def count_message(route):
            messages.append((route.request.post_data_json or {}).get("text", ""))
            await route.continue_()
        await page.route("**/api/transcribe*", slow_transcribe)
        await page.route("**/api/message", count_message)
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(600)
        await page.click("#micBtn"); await page.wait_for_timeout(2500)
        await page.dblclick("#doneBtn")
        await page.wait_for_timeout(7000)
        bn = await page.inner_text("#banner")
        await b.close()
    print("transcribe requests:", len(transcribes), "| messages sent:", messages, "| banner:", repr(bn))
    if len(transcribes) != 1 or len(messages) != 1:
        print("review_double_done_check: FAIL one recording was transcribed/sent more than once (double click on Done)")
        sys.exit(1)
    if "empty" in bn:
        print("review_double_done_check: FAIL second Done click reported the recording as empty")
        sys.exit(1)
    if errs: print("page errors:", errs); sys.exit(1)
    print("review_double_done_check: OK")

asyncio.run(main())
