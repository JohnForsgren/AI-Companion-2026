# Spoken replies: if OpenAI TTS fails, the reply is read with the device voice (speechSynthesis);
# with "This device's voice" selected, /api/speak is never called.
from playwright.sync_api import sync_playwright

FAKE_SYNTH = """
window.__spoken = [];
window.SpeechSynthesisUtterance = function (t) { this.text = t; this.lang = ''; };
Object.defineProperty(window, 'speechSynthesis', { value: { speak: (u) => window.__spoken.push({ text: u.text, lang: u.lang }), cancel: () => {}, getVoices: () => [] } });
"""

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844})
    ctx.add_init_script(FAKE_SYNTH)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    speak_calls = []
    page.route("**/api/speak", lambda r: (speak_calls.append(1), r.fulfill(status=402, body='{"error":"No credit left"}', content_type="application/json")))
    page.goto("http://127.0.0.1:8799/")
    page.evaluate("localStorage.setItem('speak','true'); localStorage.setItem('voiceSource','\"openai\"')")
    page.reload(); page.wait_for_timeout(500)

    page.fill("#textInput", "Jessica is brave"); page.click("#sendBtn")
    page.wait_for_function("window.__spoken.length === 1", timeout=10000)
    assert len(speak_calls) == 1
    assert "device's voice" in page.inner_text("#banner"), page.inner_text("#banner")
    assert page.evaluate("window.__spoken[0].lang") == "en-US"

    # Device voice selected in Settings → no API call at all.
    page.click("#openSettings"); page.select_option("#voiceSourceInput", "device"); page.click("#settings button[value=default], #settings button:has-text('Close'), #settings button:has-text('Save')")
    page.wait_for_timeout(300)
    assert page.evaluate("localStorage.getItem('voiceSource')") == '"device"'
    page.fill("#textInput", "show me Jessica"); page.click("#sendBtn")
    page.wait_for_function("window.__spoken.length === 2", timeout=10000)
    assert len(speak_calls) == 1, "no /api/speak call in device mode"
    assert not errs, errs
    print("voice_fallback_check: OK")
    b.close()
