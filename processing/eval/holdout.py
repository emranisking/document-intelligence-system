"""Held-out set: wording and layouts the rule extractor was NOT tuned against.

Written after the extractor was finished. Its score is reported as first measured."""
import io
import random
from pathlib import Path

from reportlab.lib.pagesizes import A4, letter
from reportlab.pdfgen import canvas

from eval.generate import degrade, fmt, image_bytes, make_invoice, register_file, render


def _draw(rows, size=letter) -> bytes:
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=size, invariant=True)
    y = size[1] - 70
    for cells in rows:
        for x, text in cells:
            c.setFont("Times-Roman", 11)
            c.drawString(x, y, str(text))
        y -= 20
    c.save()
    return buffer.getvalue()


def statement_style(inv) -> bytes:
    y, m, d = inv["invoice_date"].split("-")
    month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()[int(m) - 1]
    rows = [[(60, "INVOICE"), (380, inv["supplier_name"])], [(380, "House 12, Road 5, Dhaka")],
            [(60, "Ref No."), (160, inv["invoice_number"])], [(60, "Issued"), (160, f"{d}-{month}-{y}")],
            [(60, "Sold To"), (160, inv["customer_name"])], [],
            [(60, "Qty"), (110, "Description"), (360, "Unit Cost"), (460, "Line Total")]]
    rows += [[(60, i["quantity"]), (110, i["description"]), (360, fmt(i["unit_price"])), (460, fmt(i["total"]))] for i in inv["line_items"]]
    rows += [[], [(300, "Amount (excl. VAT)"), (460, "Tk " + fmt(inv["subtotal"]))],
             [(300, f"VAT @ {inv['rate']}%"), (460, "Tk " + fmt(inv["tax"]))],
             [(300, "Balance Due"), (460, "Tk " + fmt(inv["total"]))]]
    return _draw(rows)


def letter_style(inv) -> bytes:
    rows = [[(60, inv["supplier_name"])], [(60, "Commercial Invoice")], [],
            [(60, "Bill Number: " + inv["invoice_number"]), (360, "Dated: " + inv["invoice_date"].replace("-", "."))],
            [(60, "M/S " + inv["customer_name"])], [],
            [(60, "SL"), (90, "Details of Goods"), (320, "Quantity"), (400, "Rate"), (480, "Taka")]]
    rows += [[(60, n), (90, i["description"]), (320, i["quantity"] + " pcs"), (400, fmt(i["unit_price"])), (480, fmt(i["total"]))]
             for n, i in enumerate(inv["line_items"], 1)]
    rows += [[(350, "Total Taka"), (480, fmt(inv["subtotal"]))], [(350, "Add: VAT"), (480, fmt(inv["tax"]))],
             [(350, "Grand Total Taka"), (480, fmt(inv["total"]))]]
    return _draw(rows, A4)


def build(out: Path) -> list[dict]:
    rng = random.Random(777)
    cases = []

    def add(name, data, invoices, category):
        (out / name).write_bytes(data)
        cases.append({"file": name, "category": category, "expected": invoices})

    for i in range(12):
        inv = make_invoice(rng, f"HX{4400 + i}/26")
        pdf = (statement_style if i % 2 else letter_style)(inv)
        if i < 6:
            add(f"layout_{i + 1:02d}.pdf", pdf, [inv], "unseen_digital")
        else:
            kind = ["jpg", "png", "tiff", "pdf", "jpg", "png"][i - 6]
            page = degrade(render(pdf, 200)[0], rng, "poor" if i >= 10 else "scan")
            add(f"layout_{i + 1:02d}.{kind}", image_bytes([page], kind), [inv], "unseen_poor" if i >= 10 else "unseen_scan")
    group = [make_invoice(rng, f"HX{4500 + i}/26") for i in range(5)]
    add("ledger.csv", register_file(group, "csv", ["Bill No", "Bill Date", "Vendor", "Client", "Net Amount", "VAT Amount", "Gross Amount", "Curr"]),
        [g | {"line_items": []} for g in group], "unseen_spreadsheet")
    return cases
