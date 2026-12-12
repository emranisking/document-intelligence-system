import random

import pytest

from eval.generate import make_invoice, pdf_invoice


@pytest.fixture
def invoice():
    return make_invoice(random.Random(7), "INV-TEST-001", items=3)


@pytest.fixture
def invoice_pdf(invoice):
    return pdf_invoice(invoice, 0)


def record(**overrides) -> dict:
    data = {"invoice_number": "INV-1", "invoice_date": "2026-12-10", "supplier_name": "ABC Ltd",
            "customer_name": "XYZ Corp", "subtotal": "1000.00", "tax": "150.00", "total": "1150.00", "currency": "BDT",
            "discount": None, "shipping": None, "tax_rate": None,
            "line_items": [{"description": "Dev", "quantity": "2", "unit_price": "500.00", "total": "1000.00"}]}
    data.update(overrides)
    return {"record_type": "DOCUMENT", "document_type": "INVOICE", "data": data, "fields": {}}
