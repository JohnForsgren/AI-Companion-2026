# The editor never loses text: a reply arriving while editing keeps the editor open, and saving after the
# document changed is refused (409) with the user's text still in the editor.
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 390, "height": 844})
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.goto("http://127.0.0.1:8799/")
    page.fill("#textInput", "New project: fantasy story. Jessica grew up in Great Britain."); page.click("#sendBtn")
    page.wait_for_selector("text=Where in Britain", timeout=10000)
    page.click("#editDocBtn")
    page.fill("#docEditText", page.input_value("#docEditText") + "\nMY UNSAVED EDIT\n")

    page.fill("#textInput", "Jessica also has a twin."); page.click("#sendBtn")
    page.wait_for_function("document.querySelectorAll('.msg.assistant:not(.pending)').length >= 2", timeout=10000)
    page.wait_for_timeout(500)
    assert page.is_visible("#docEditor"), "editor stays open"
    assert "MY UNSAVED EDIT" in page.input_value("#docEditText")
    assert "while you are editing" in page.inner_text("#banner"), page.inner_text("#banner")

    page.click("#saveEditBtn"); page.wait_for_timeout(600)
    assert "changed while you were editing" in page.inner_text("#banner"), page.inner_text("#banner")
    assert page.is_visible("#docEditor") and "MY UNSAVED EDIT" in page.input_value("#docEditText"), "text kept after 409"

    # Cancel (confirm) → reopen → save works.
    page.click("#cancelEditBtn"); page.wait_for_timeout(300)
    page.click("#editDocBtn"); page.fill("#docEditText", page.input_value("#docEditText") + "\nSECOND TRY\n")
    page.click("#saveEditBtn"); page.wait_for_timeout(600)
    assert page.is_visible("#docView") and "SECOND TRY" in page.inner_text("#docView")
    assert not errs, errs
    print("editor_conflict_check: OK")
    b.close()
