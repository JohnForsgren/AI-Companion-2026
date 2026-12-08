# Card view: two items with the same text in one section (nested lists repeat, e.g. "Budget" under two
# parents). Setting a priority on the second card must mark the second item, not the first.
# Run against `node scripts/dev-mock.js 8799`.
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1280, "height": 800})
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto("http://127.0.0.1:8799/"); page.wait_for_timeout(600)
    pid = page.evaluate("""async () => { const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'House' }) }); return (await r.json()).id; }""")
    page.evaluate("""(pid) => fetch(`/api/projects/${pid}/edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newDocTitle: 'Plan', op: 'append', heading: 'Tasks', content: '- Kitchen\\n  - Budget\\n- Garden\\n  - Budget' }) })""", pid)
    page.evaluate("(pid) => { state.projectId = pid; store.set('projectId', pid); }", pid)
    page.evaluate("loadProjects()"); page.wait_for_timeout(600)
    page.evaluate("(async () => { await loadDocs(); })()"); page.wait_for_timeout(600)
    page.click("#cardsBtn"); page.wait_for_timeout(400)
    page.locator("#cardsView .card").nth(3).locator("button:has-text('high')").click()
    page.wait_for_timeout(1000)
    doc_id = page.evaluate("state.docId")
    md = page.evaluate("(a) => fetch(`/api/projects/${a[0]}/docs/${a[1]}`).then(r => r.json()).then(j => j.content)", [pid, doc_id])
    b.close()
lines = [l for l in md.split("\n") if "Budget" in l]
print("Budget lines:", lines)
if len(lines) != 2 or "[prio: high]" in lines[0] or "[prio: high]" not in lines[1]:
    print("cards_duplicate_check: FAIL the priority landed on the wrong 'Budget' item"); sys.exit(1)
if errs: print("page errors:", errs); sys.exit(1)
print("cards_duplicate_check: OK")
