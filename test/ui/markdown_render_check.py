# The document view renders what compiled documents contain: nested lists, meeting checkboxes, tables,
# quotes, code blocks, rules, h4; markers keep their colours; nothing is injected as HTML.
import asyncio
from playwright.async_api import async_playwright

MD = """# Meeting notes
## 2026-12-08 · Team
### Action items
- [ ] Anna: send the offer (due Friday)
- [x] Ben: book the room
- Topics
  - nested one {AI: added}
    wrapped continuation $& text
1. First
2. Second
#### Small heading
| Item | Owner | Note |
|---|:---:|---|
| Offer | Anna | needs [unsure: price?] |
| Room \\| hall | Ben | | spare |
> A quote with **bold**
```
<script>alert(1)</script> x < y
```
---
<img src=x onerror=alert(1)> [tentative]
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await (await b.new_context(**p.devices["Pixel 5"])).new_page()
        errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
        await page.goto("http://127.0.0.1:8799/"); await page.wait_for_timeout(500)
        r = await page.evaluate("""(md) => { const d = document.createElement('div'); d.className = 'md'; d.innerHTML = renderMarkdown(md); document.body.appendChild(d);
          return { tasks: d.querySelectorAll('li.task').length, done: d.querySelectorAll('li.task.done').length, nested: d.querySelectorAll('li.lvl-1').length,
            cont: d.querySelector('li.lvl-1')?.textContent || '', ol: d.querySelectorAll('ol li').length, h4: d.querySelectorAll('h4').length,
            th: [...d.querySelectorAll('th')].map((x) => x.textContent), rows: d.querySelectorAll('tbody tr').length, cell: d.querySelectorAll('tbody tr')[1]?.children[0].textContent, spare: d.querySelectorAll('tbody tr')[1]?.children[3]?.textContent,
            unsureInTable: !!d.querySelector('td .unsure'), quote: d.querySelector('blockquote strong')?.textContent, pre: d.querySelector('pre code')?.textContent,
            hr: d.querySelectorAll('hr').length, imgs: d.querySelectorAll('img, script').length, ai: !!d.querySelector('.ai'), tentative: !!d.querySelector('.tentative'),
            h2: d.querySelector('h2')?.dataset.heading }; }""", MD)
        print(r)
        ok = (r["tasks"] == 2 and r["done"] == 1 and r["nested"] == 1 and "wrapped continuation $& text" in r["cont"] and r["ol"] == 2 and r["h4"] == 1
              and r["th"] == ["Item", "Owner", "Note", ""] and r["rows"] == 2 and r["cell"] == "Room | hall" and r["spare"] == "spare" and r["unsureInTable"] and r["quote"] == "bold"
              and r["pre"] == "<script>alert(1)</script> x < y" and r["hr"] == 1 and r["imgs"] == 0 and r["ai"] and r["tentative"] and r["h2"] == "2026-12-08 · team" and not errs)
        await page.set_viewport_size({"width": 393, "height": 851})
        print("errors:", errs); print("RESULT:", "PASS" if ok else "FAIL")
        await b.close()
asyncio.run(main())
