"""Microphone level, silence detection and Settings → Test microphone.

    node scripts/dev-mock.js 8799 &
    python3 test/ui/mic_level_check.py

Uses two fake microphones: a 300 Hz tone (/tmp/tone.wav) and digital silence (/tmp/silent.wav);
both are written by this script. Silence must NOT be sent for transcription automatically.
"""
import asyncio, math, struct, wave
from playwright.async_api import async_playwright

URL = "http://127.0.0.1:8799/"


def write_wavs():
    for name, amp in (("/tmp/silent.wav", 0), ("/tmp/tone.wav", 8000)):
        w = wave.open(name, "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(48000)
        w.writeframes(b"".join(struct.pack("<h", int(amp * math.sin(2 * math.pi * 300 * i / 48000))) for i in range(48000 * 20)))
        w.close()


async def run(p, wav):
    b = await p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                                      f"--use-file-for-fake-audio-capture={wav}", "--autoplay-policy=no-user-gesture-required"])
    page = await (await b.new_context(viewport={"width": 1280, "height": 800}, permissions=["microphone"])).new_page()
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    transcribes = []
    page.on("request", lambda r: transcribes.append(r.url) if "/api/transcribe" in r.url else None)
    await page.goto(URL); await page.wait_for_timeout(600)
    res = {}
    # Record ~2.5 s, read the level bar mid-recording, press Done.
    await page.click("#micBtn"); await page.wait_for_timeout(2500)
    res["level_mid"] = await page.evaluate("parseFloat(document.getElementById('recLevel').style.width)||0")
    await page.click("#doneBtn"); await page.wait_for_timeout(2500)
    res["transcribe_calls"] = len(transcribes)
    res["quiet_bubble"] = await page.locator(".quiet-rec").count()
    if res["quiet_bubble"]:
        await page.click(".quiet-rec >> text=Transcribe anyway"); await page.wait_for_timeout(2000)
        res["after_anyway_calls"] = len(transcribes)
        res["after_anyway_banner"] = await page.inner_text("#banner") if await page.locator("#banner").is_visible() else ""
    # Settings → Test microphone (6 s test)
    await page.click("#openSettings"); await page.wait_for_timeout(300)
    res["mic_options"] = await page.locator("#micInput option").count()
    await page.click("#micTestBtn"); await page.wait_for_timeout(1500)
    res["test_level"] = await page.evaluate("parseFloat(document.getElementById('micTestLevel').style.width)||0")
    await page.wait_for_timeout(5200)
    res["test_note"] = await page.inner_text("#micTestNote")
    res["mic_options_after"] = await page.locator("#micInput option").count()
    # Choose a device, close, reopen: the choice is kept.
    opts = await page.locator("#micInput option").evaluate_all("os => os.map(o => o.value)")
    if len(opts) > 1:
        await page.select_option("#micInput", opts[1])
        await page.click("#settings >> text=Close"); await page.wait_for_timeout(500)
        await page.click("#openSettings"); await page.wait_for_timeout(400)
        res["kept_choice"] = (await page.input_value("#micInput")) == opts[1]
        await page.click("#settings >> text=Close"); await page.wait_for_timeout(500)
        # Recording with the chosen device still works.
        await page.click("#micBtn"); await page.wait_for_timeout(1500); await page.click("#doneBtn"); await page.wait_for_timeout(2000)
        res["banner_after_choice"] = await page.inner_text("#banner") if await page.locator("#banner").is_visible() else ""
    if wav.endswith("tone.wav"):
        await page.screenshot(path="/tmp/mic_settings.png")
    res["errors"] = errs
    await b.close()
    return res


async def main():
    write_wavs()
    ok = True
    async with async_playwright() as p:
        tone = await run(p, "/tmp/tone.wav")
        print("tone:", tone)
        ok &= tone["level_mid"] > 30 and tone["transcribe_calls"] == 1 and tone["quiet_bubble"] == 0
        ok &= tone["test_level"] > 30 and "sounds good" in tone["test_note"] and not tone["errors"]
        silent = await run(p, "/tmp/silent.wav")
        print("silent:", silent)
        ok &= silent["level_mid"] == 0 and silent["transcribe_calls"] == 0 and silent["quiet_bubble"] == 1
        # "Transcribe anyway" goes through the normal path: sent, or (digital silence encodes to < 1 KB) "empty".
        ok &= (silent.get("after_anyway_calls") == 1 or "empty" in silent.get("after_anyway_banner", "")) and "Almost nothing" in silent["test_note"] and not silent["errors"]
    print("PASS" if ok else "FAIL")


asyncio.run(main())
