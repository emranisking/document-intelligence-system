"""Create a small set of demo documents in ./samples (run from the repository root)."""
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "processing"))

from eval.generate import degrade, image_bytes, make_invoice, pdf_invoice, register_file, render  # noqa: E402

out = Path(__file__).resolve().parents[1] / "samples"
out.mkdir(exist_ok=True)
rng = random.Random(5)


def invoice(number, supplier, customer, lines, rate=15, **extra):
    items = [{"description": d, "quantity": str(q), "unit_price": f"{p:.2f}", "total": f"{q * p:.2f}"} for d, q, p in lines]
    subtotal = sum(q * p for _, q, p in lines)
    tax = round(subtotal * rate / 100, 2)
    return make_invoice(rng, number) | {"supplier_name": supplier, "customer_name": customer, "line_items": items, "rate": rate,
                                        "subtotal": f"{subtotal:.2f}", "tax": f"{tax:.2f}", "total": f"{subtotal + tax:.2f}"} | extra


software = invoice("INV-2026-001", "ABC Technologies Ltd.", "XYZ Corporation", [("Software Development", 2, 500)])
chairs = invoice("INV-2026-002", "Delta Office Supplies Inc.", "Orion Health Group", [("Office Chair", 4, 6500), ("A4 Paper Ream", 10, 420)], 10)
cloud = invoice("INV-2026-003", "Padma Software Solutions Limited", "Bengal Foods Limited", [("Cloud Hosting Subscription", 6, 2400)])
wrong = invoice("INV-2026-004", "Meghna Traders", "Shapla Retail Ltd.", [("Wireless Mouse", 5, 500), ("Mechanical Keyboard", 2, 1000)],
                total="5999.00")
partial = invoice("INV-2026-005", "Jamuna Industries Ltd.", "-", [("Network Cable Installation", 40, 150)], omit=["customer_name"])

files = {
    "01-software-invoice.pdf": pdf_invoice(software, 0),
    "02-scanned-office-supplies.pdf": image_bytes([degrade(render(pdf_invoice(chairs, 1), 200)[0], rng, "scan")], "pdf"),
    "03-photo-cloud-hosting.jpg": image_bytes([degrade(render(pdf_invoice(cloud, 2), 200)[0], rng, "scan")], "jpg"),
    "04-wrong-total.pdf": pdf_invoice(wrong, 0),
    "05-missing-customer.pdf": pdf_invoice(partial, 0),
    "06-finance-ledger.xlsx": register_file([software | {"total": "1200.00"}, chairs, cloud], "xlsx"),
    "07-corrupted.pdf": b"%PDF-1.7\nthis file is damaged",
    "08-duplicate-of-software.pdf": pdf_invoice(software, 0),
}
for name, data in files.items():
    (out / name).write_bytes(data)
print(f"{len(files)} sample documents in {out}")
