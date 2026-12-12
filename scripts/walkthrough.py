"""Drive the running application in a browser and record the walkthrough video.

    python scripts/walkthrough.py OUTPUT_DIR      (app on :3000, sample files from make_samples.py)
"""
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "http://localhost:3000"
OUT = Path(sys.argv[1])
SAMPLES = sorted((Path(__file__).resolve().parents[1] / "samples").iterdir())

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    context = browser.new_context(viewport={"width": 1280, "height": 800}, record_video_dir=str(OUT),
                                  record_video_size={"width": 1280, "height": 800})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def say(text: str, seconds: float = 3.5) -> None:
        page.evaluate("""t => { let b = document.getElementById('caption'); if (!b) { b = document.createElement('div');
          b.id = 'caption'; b.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:99;'
          + 'background:rgba(16,16,34,.94);color:#fff;border-left:6px solid #f26b21;border-radius:10px;padding:12px 20px;'
          + 'font:600 17px system-ui;max-width:1000px;width:max-content;pointer-events:none'; document.body.appendChild(b); }
          b.textContent = t; }""", text)
        page.wait_for_timeout(seconds * 1000)

    def shot(name: str) -> None:
        page.evaluate("document.getElementById('caption')?.remove()")
        page.screenshot(path=str(OUT / f"{name}.png"))

    def show(locator) -> None:
        locator.first.evaluate("e => e.scrollIntoView({behavior: 'smooth', block: 'center'})")
        page.wait_for_timeout(900)

    def open_document(name: str) -> None:
        page.goto(f"{BASE}/documents")
        page.get_by_role("link", name=name).click()
        page.get_by_role("heading", name=name).wait_for()
        page.wait_for_timeout(1200)

    page.goto(f"{BASE}/login")
    page.wait_for_load_state("networkidle")
    say("DocIntel: AI-powered document intelligence. Sign in with a role-based account.")
    shot("01-login")
    page.fill("#email", "admin@example.com")
    page.fill("#password", "ChangeMe123!")
    page.get_by_role("button", name="Sign in").click()
    page.get_by_text("Drop documents here").wait_for()
    say("The dashboard. We upload 8 files together: digital and scanned PDFs, a JPG, an Excel ledger, a damaged file and a duplicate.")
    page.set_input_files("input[type=file]", [str(f) for f in SAMPLES])
    say("Each file is checked and queued on its own.", 2.5)
    page.get_by_role("button", name="Upload 8").click()
    show(page.get_by_role("heading", name="Recent documents"))
    say("OCR and extraction run in background queues. Progress updates live.", 4)
    deadline = time.time() + 180
    while page.locator(".steps i.now").count() and time.time() < deadline:
        page.wait_for_timeout(500)
    page.wait_for_timeout(1500)
    page.evaluate("window.scrollTo({top: 0, behavior: 'smooth'})")
    say("Finished. Clean invoices complete; anything doubtful goes to Needs review; the damaged file fails alone.", 4.5)
    shot("02-dashboard")
    show(page.get_by_role("heading", name="Recent documents"))
    shot("03-document-list")

    open_document("02-scanned-office-supplies.pdf")
    say("A scanned PDF. Next to the original: every extracted field, its source line and OCR confidence.", 4.5)
    shot("04-scanned-invoice")
    page.get_by_role("button", name="Extracted text").click()
    say("The OCR text is stored per page.", 3)
    page.get_by_role("button", name="History").click()
    say("Every processing stage is recorded with its duration.", 3.5)

    open_document("04-wrong-total.pdf")
    say("Arithmetic is re-checked in code with decimal precision. This printed total does not add up.", 4.5)
    shot("05-validation-error")
    total = page.get_by_label("Total", exact=False).and_(page.locator("input[id$='-total']:not([id$='-subtotal'])"))
    show(page.locator("input[id$='-total']"))
    target = page.locator("input[id$='-total']").first
    expected = "5175.00"
    target.fill(expected)
    say(f"A reviewer corrects the total to {expected}.", 3)
    save = page.get_by_role("button", name="Save corrections")
    show(save)
    save.click()
    page.get_by_text("Correction history").wait_for()
    show(page.get_by_text("Correction history"))
    say("Checks run again, and the old value, new value, user and time are kept.", 4.5)
    shot("06-correction")

    open_document("05-missing-customer.pdf")
    say("No customer on this invoice. The field stays empty: values are never invented.", 4.5)
    shot("07-missing-field")

    open_document("08-duplicate-of-software.pdf")
    say("A repeated invoice is flagged as a duplicate, both by content and by supplier + invoice number.", 4.5)
    shot("08-duplicate")

    page.goto(f"{BASE}/compare")
    page.get_by_role("heading", name="Found automatically").wait_for()
    show(page.get_by_role("heading", name="Found automatically"))
    page.locator("details").filter(has_text="MISMATCH").or_(page.locator("details").filter(has_text="Mismatch")).first.locator("summary").click(position={"x": 8, "y": 8})
    page.wait_for_timeout(600)
    say("PDF to Excel cross-check: the ledger records 1,200.00 but the invoice says 1,150.00.", 5)
    shot("09-cross-check")

    page.goto(f"{BASE}/search")
    page.get_by_label("Search", exact=True).fill("INV-2026-002")
    page.get_by_role("button", name="Keyword").click()
    page.get_by_role("button", name="Search", exact=True).click()
    page.locator("tbody tr").first.wait_for()
    say("Keyword search by invoice number, with filters for supplier, customer, date, currency and amount.", 4)
    page.get_by_label("Search", exact=True).fill("furniture for employees to sit on")
    page.get_by_role("button", name="Semantic").click()
    page.get_by_role("button", name="Search", exact=True).click()
    page.wait_for_timeout(1500)
    show(page.locator("table"))
    say("Semantic search finds the office chair invoice although none of those words appear in it.", 5)
    shot("10-semantic-search")

    page.goto(f"{BASE}/documents")
    page.get_by_role("button", name="Failed").click()
    page.get_by_role("button", name="Retry").first.wait_for()
    say("Failed jobs keep their reason and can be reprocessed with one click.", 3)
    page.get_by_role("button", name="Retry").first.click()
    say("The queue runs it again...", 2.5)
    page.get_by_role("button", name="Retry").first.wait_for()
    say("...and a damaged file fails again, safely, without affecting anything else.", 4)
    shot("11-failed")

    page.set_viewport_size({"width": 390, "height": 800})
    page.goto(f"{BASE}/")
    page.get_by_text("Drop documents here").wait_for()
    page.wait_for_timeout(1500)
    shot("12-mobile")
    print("horizontal overflow:", page.evaluate("document.documentElement.scrollWidth - window.innerWidth"))
    context.close()
    browser.close()
    print("page errors:", errors)
