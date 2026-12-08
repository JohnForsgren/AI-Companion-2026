# Inline Markdown: code spans are shown literally (no italics/markers inside them, e.g. "`*.md` and `*.js`"),
# and link addresses are never rewritten by later markers (a "*" or "[tentative]" in a URL keeps the link
# intact, no stray attributes). Long lines render quickly.
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await b.new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(500)
        r = await page.evaluate("""() => { const d = document.createElement('div'); const R = (s) => (d.innerHTML = renderMarkdown(s), d);
          const out = {};
          R('Rename `*.md` and `*.js` files'); out.codes = [...d.querySelectorAll('code')].map((c) => c.textContent); out.em = d.querySelectorAll('em').length;
          R('Use `{AI: x}` and `[tentative]` literally'); out.codeMarkers = d.querySelectorAll('code span').length; out.codeText = [...d.querySelectorAll('code')].map((c) => c.textContent);
          R('See [docs](https://ex.com/a*b*c) now'); out.href1 = d.querySelector('a')?.getAttribute('href'); out.em2 = d.querySelectorAll('em').length;
          R('See [idea](https://ex.com/[tentative]) now'); const a = d.querySelector('a'); out.href2 = a?.getAttribute('href'); out.attrs2 = a ? [...a.attributes].map((x) => x.name) : [];
          R('**bold [link](https://ex.com/x) here** and *it* {AI: note} [unsure: when?] [tentative] [prio:high]');
          out.mixed = { strong: d.querySelector('strong a')?.getAttribute('href'), em: d.querySelector('em')?.textContent, ai: !!d.querySelector('.ai'), unsure: !!d.querySelector('.unsure'), tent: !!d.querySelector('.tentative'), prio: d.querySelector('.prio-badge')?.textContent };
          R('a \\u0000 0\\u0001 b `c`'); out.nul = d.textContent;
          return out; }""")
        print(r)
        ok = (r["codes"] == ["*.md", "*.js"] and r["em"] == 0 and r["codeMarkers"] == 0 and r["codeText"] == ["{AI: x}", "[tentative]"]
              and r["href1"] == "https://ex.com/a*b*c" and r["em2"] == 0 and r["href2"] == "https://ex.com/[tentative]" and r["attrs2"] == ["href", "target", "rel"]
              and r["mixed"] == {"strong": "https://ex.com/x", "em": "it", "ai": True, "unsure": True, "tent": True, "prio": "high"}
              and "c" in r["nul"] and "0" in r["nul"])
        print("errors:", errs); ok &= not errs
        print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
