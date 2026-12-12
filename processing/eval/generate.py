"""Generate the labelled evaluation datasets (synthetic, deterministic).

    python -m eval.generate dev       # layouts used while building the rule extractor
    python -m eval.generate holdout   # different layouts and wording, see eval/holdout.py
"""
import csv
import io
import json
import random
import sys
from decimal import Decimal
from pathlib import Path

import numpy as np
import openpyxl
import pymupdf
import xlwt
from PIL import Image, ImageDraw, ImageFilter
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

ROOT = Path(__file__).parent / "datasets"
SUPPLIERS = ["ABC Technologies Ltd.", "Meghna Traders", "Padma Software Solutions Limited", "Delta Office Supplies Inc.",
             "Jamuna Industries Ltd.", "Sonali Logistics Services", "Green Delta Enterprise", "Karnaphuli Systems LLC"]
CUSTOMERS = ["XYZ Corporation", "Northwind Trading Company", "Shapla Retail Ltd.", "Orion Health Group",
             "Bengal Foods Limited", "Skyline Constructions Inc."]
PRODUCTS = [("Software Development", 500), ("Laptop Computer", 52000), ("Wireless Mouse", 500), ("Mechanical Keyboard", 1000),
            ("Cloud Hosting Subscription", 2400), ("Office Chair", 6500), ("Network Cable Installation", 150),
            ("Annual Support Contract", 12000), ("A4 Paper Ream", 420), ("Security Audit Service", 18500)]


def fmt(value) -> str:
    return f"{Decimal(value):,.2f}"


def make_invoice(rng: random.Random, number: str, items: int | None = None) -> dict:
    lines = []
    for name, price in rng.sample(PRODUCTS, items or rng.randint(1, 4)):
        quantity = rng.randint(1, 6)
        lines.append({"description": name, "quantity": str(quantity), "unit_price": f"{price:.2f}", "total": f"{price * quantity:.2f}"})
    subtotal = sum(Decimal(l["total"]) for l in lines)
    rate = rng.choice([5, 10, 15])
    tax = (subtotal * rate / 100).quantize(Decimal("0.01"))
    return {"invoice_number": number, "invoice_date": f"2026-{rng.randint(1, 12):02d}-{rng.randint(13, 28):02d}",
            "supplier_name": rng.choice(SUPPLIERS), "customer_name": rng.choice(CUSTOMERS), "subtotal": f"{subtotal:.2f}",
            "tax": f"{tax:.2f}", "total": f"{subtotal + tax:.2f}", "currency": "BDT", "rate": rate, "line_items": lines}


def _date(iso: str, style: int) -> str:
    y, m, d = iso.split("-")
    month = "January February March April May June July August September October November December".split()[int(m) - 1]
    return [f"{d}/{m}/{y}", f"{int(d)} {month} {y}", iso, f"{month[:3]} {int(d)}, {y}"][style]


def pdf_invoice(invoice: dict, layout: int, per_page: int = 20) -> bytes:
    """Draw one invoice. Items are split over pages when there are more than per_page."""
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer, pagesize=A4, invariant=True)
    width, height = A4
    items = invoice["line_items"]
    chunks = [items[i:i + per_page] for i in range(0, len(items), per_page)] or [[]]
    hide = invoice.get("omit", [])
    for page, chunk in enumerate(chunks):
        y = height - 60

        def row(*cells, size=11, bold=False, gap=18):
            nonlocal y
            c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
            for x, text in cells:
                c.drawString(x, y, str(text))
            y -= gap

        if layout == 0:
            row((50, invoice["supplier_name"]), size=18, bold=True, gap=26)
            row((50, "INVOICE"), size=14, bold=True, gap=24)
            row((50, f"Invoice No: {invoice['invoice_number']}"))
            row((50, f"Invoice Date: {_date(invoice['invoice_date'], 0)}"), gap=28)
            if page == 0 and "customer_name" not in hide:
                row((50, "Bill To:"), bold=True)
                row((50, invoice["customer_name"]), gap=30)
            header, labels = ["Description", "Qty", "Unit Price", "Amount"], ["Subtotal:", f"VAT ({invoice['rate']}%):", "Grand Total:"]
        elif layout == 1:
            row((50, invoice["supplier_name"]), (400, "TAX INVOICE"), size=15, bold=True, gap=30)
            row((50, "Customer: " + invoice["customer_name"]), (360, f"Invoice #: {invoice['invoice_number']}"))
            row((360, f"Date: {_date(invoice['invoice_date'], 1)}"), gap=30)
            header, labels = ["Item", "Quantity", "Rate", "Total"], ["Sub Total", "Tax Amount", "Total Amount Due"]
        else:
            row((50, f"Vendor: {invoice['supplier_name']}"), bold=True)
            row((50, f"Client: {invoice['customer_name']}"), gap=26)
            row((50, "Invoice"), size=16, bold=True, gap=22)
            row((50, f"Invoice Number: {invoice['invoice_number']}"))
            row((50, f"Date of Issue: {_date(invoice['invoice_date'], 3)}"), gap=28)
            header, labels = ["Particulars", "Qty", "Price", "Amount"], ["Amount Before Tax", "VAT", "Net Payable"]
        columns = [50, 300, 370, 470]
        row(*zip(columns, header), bold=True)
        for item in chunk:
            row(*zip(columns, [item["description"], item["quantity"], fmt(item["unit_price"]), fmt(item["total"])]))
        if page == len(chunks) - 1:
            y -= 14
            for label, key in zip(labels, ["subtotal", "tax", "total"]):
                if key not in hide:
                    row((320, label), (470, f"{fmt(invoice[key])}"), bold=key == "total")
            row((50, "All amounts are in BDT."), size=9)
        c.drawString(width - 110, 30, f"Page {page + 1} of {len(chunks)}")
        c.showPage()
    c.save()
    return buffer.getvalue()


def render(pdf: bytes, dpi: int) -> list[Image.Image]:
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        out = []
        for page in doc:
            pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY)
            out.append(Image.frombytes("L", (pix.width, pix.height), pix.samples))
        return out


def degrade(image: Image.Image, rng: random.Random, level: str) -> Image.Image:
    """clean: none; scan: slight tilt and noise; poor: tilt, blur, noise, low contrast, shadow."""
    if level == "clean":
        return image
    angle, sigma = (rng.uniform(-1.5, 1.5), 6) if level == "scan" else (rng.uniform(-4, 4), 14)
    image = image.rotate(angle, resample=Image.BICUBIC, expand=True, fillcolor=255)
    if level == "poor":
        image = image.resize((int(image.width * 0.7), int(image.height * 0.7))).filter(ImageFilter.GaussianBlur(0.8))
    pixels = np.array(image).astype(float)
    if level == "poor":
        pixels = pixels * 0.6 + 60
        pixels *= np.linspace(0.75, 1.05, pixels.shape[1])[None, :]
    pixels += np.random.default_rng(rng.randint(0, 10**6)).normal(0, sigma, pixels.shape)
    return Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8))


def image_bytes(images: list[Image.Image], kind: str) -> bytes:
    buffer = io.BytesIO()
    if kind == "pdf":
        images[0].save(buffer, "PDF", save_all=True, append_images=images[1:], resolution=200)
    elif kind == "tiff":
        images[0].save(buffer, "TIFF", save_all=True, append_images=images[1:], compression="tiff_deflate")
    elif kind == "jpg":
        images[0].save(buffer, "JPEG", quality=70)
    else:
        images[0].save(buffer, "PNG")
    return buffer.getvalue()


REGISTER_HEADERS = ["Invoice No", "Date", "Supplier", "Customer", "Subtotal", "VAT", "Total", "Currency"]
REGISTER_KEYS = ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"]


def register_file(invoices: list[dict], kind: str, headers=REGISTER_HEADERS) -> bytes:
    rows = [[inv[k] if k not in ("subtotal", "tax", "total") else float(inv[k]) for k in REGISTER_KEYS] for inv in invoices]
    if kind == "csv":
        buffer = io.StringIO()
        csv.writer(buffer).writerows([headers, *rows])
        return buffer.getvalue().encode("utf-8")
    out = io.BytesIO()
    if kind == "xlsx":
        book = openpyxl.Workbook()
        half = (len(rows) + 1) // 2
        for index, (title, part) in enumerate((("January", rows[:half]), ("February", rows[half:]))):
            sheet = book.active if index == 0 else book.create_sheet()
            sheet.title = title
            for r in [headers, *part]:
                sheet.append(r)
        book.save(out)
    else:
        book = xlwt.Workbook()
        sheet = book.add_sheet("Ledger")
        for r, values in enumerate([headers, *rows]):
            for c, value in enumerate(values):
                sheet.write(r, c, value)
        book.save(out)
    return out.getvalue()


def build_dev(out: Path) -> list[dict]:
    rng = random.Random(2026)
    cases, counter = [], 1000

    def add(name, data, invoices, category):
        (out / name).write_bytes(data)
        cases.append({"file": name, "category": category, "expected": invoices})

    def new(items=None):
        nonlocal counter
        counter += 1
        return make_invoice(rng, f"INV-2026-{counter}", items)

    for i in range(9):
        inv = new()
        add(f"digital_{i + 1:02d}.pdf", pdf_invoice(inv, i % 3), [inv], "digital_pdf")
    for i in range(5):
        inv = new()
        add(f"scanned_{i + 1:02d}.pdf", image_bytes([degrade(p, rng, "scan") for p in render(pdf_invoice(inv, i % 3), 200)], "pdf"), [inv], "scanned_pdf")
    for i, kind in enumerate(["jpg", "jpg", "jpg", "png", "png", "png", "tiff", "tiff"]):
        inv = new()
        level = "poor" if i in (1, 4) else "scan"
        add(f"image_{i + 1:02d}.{kind}", image_bytes([degrade(render(pdf_invoice(inv, i % 3), 200)[0], rng, level)], kind), [inv],
            "poor_image" if level == "poor" else "image")
    inv = new(items=10)
    add("multipage_01.pdf", pdf_invoice(inv, 0, per_page=4), [inv], "multipage_pdf")
    pair = [new(), new()]
    merged = pymupdf.open()
    for n, inv in enumerate(pair):
        merged.insert_pdf(pymupdf.open(stream=pdf_invoice(inv, n), filetype="pdf"))
    add("two_invoices_01.pdf", merged.tobytes(), pair, "multi_invoice_pdf")
    inv = new() | {"omit": ["customer_name"]}
    add("missing_customer_01.pdf", pdf_invoice(inv, 0), [inv | {"customer_name": None}], "missing_field")
    for kind in ("csv", "xlsx", "xls"):
        group = [new() for _ in range(4)]
        add(f"register_01.{kind}", register_file(group, kind), [g | {"line_items": []} for g in group], "spreadsheet")
    add("corrupted_01.pdf", b"%PDF-1.7\nthis is not really a pdf", [], "corrupted")
    add("corrupted_02.xlsx", b"PK\x03\x04garbage", [], "corrupted")
    return cases


def main() -> None:
    name = sys.argv[1] if len(sys.argv) > 1 else "dev"
    out = ROOT / name
    out.mkdir(parents=True, exist_ok=True)
    if name == "holdout":
        from eval.holdout import build
        cases = build(out)
    else:
        cases = build_dev(out)
    for case in cases:
        for invoice in case["expected"]:
            invoice.pop("rate", None), invoice.pop("omit", None)
    (out / "labels.json").write_text(json.dumps(cases, indent=1))
    print(f"{len(cases)} files written to {out}")


if __name__ == "__main__":
    main()
