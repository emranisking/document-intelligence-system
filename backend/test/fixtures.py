"""Writes the documents the end-to-end tests upload."""
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "processing"))

from eval.generate import image_bytes, make_invoice, pdf_invoice, register_file, render  # noqa: E402

out = Path(sys.argv[1])
rng = random.Random(11)
software = make_invoice(rng, "E2E-100", items=1)
software.update(supplier_name="ABC Technologies Ltd.", customer_name="XYZ Corporation",
                line_items=[{"description": "Software Development", "quantity": "2", "unit_price": "500.00", "total": "1000.00"}],
                subtotal="1000.00", tax="150.00", total="1150.00", rate=15)
chairs = make_invoice(rng, "E2E-200", items=1)
chairs.update(supplier_name="Delta Office Supplies Inc.", customer_name="Orion Health Group",
              line_items=[{"description": "Office Chair", "quantity": "4", "unit_price": "6500.00", "total": "26000.00"}],
              subtotal="26000.00", tax="2600.00", total="28600.00", rate=10)
wrong = make_invoice(rng, "E2E-300", items=2) | {"total": "999999.00"}

(out / "software.pdf").write_bytes(pdf_invoice(software, 0))
(out / "software-copy.pdf").write_bytes(pdf_invoice(software, 0))
(out / "software-ledger.csv").write_bytes(register_file([software | {"total": "1200.00"}], "csv"))
(out / "chairs.png").write_bytes(image_bytes(render(pdf_invoice(chairs, 1), 200), "png"))
(out / "wrong-total.pdf").write_bytes(pdf_invoice(wrong, 2))
(out / "corrupted.pdf").write_bytes(b"%PDF-1.7\nbroken")
(out / "virus.exe").write_bytes(b"MZ\x90\x00")
(out / "late.pdf").write_bytes(pdf_invoice(make_invoice(rng, "E2E-400"), 0))
