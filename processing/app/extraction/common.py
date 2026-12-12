FIELDS = ["invoice_number", "invoice_date", "supplier_name", "customer_name",
          "subtotal", "tax", "total", "currency"]
MONEY_FIELDS = ["subtotal", "tax", "total", "discount", "shipping"]


def field(status="MISSING", evidence=None, page=None, confidence=None, note=None) -> dict:
    return {"status": status, "evidence": evidence, "page": page, "confidence": confidence, "note": note}


def empty_invoice() -> dict:
    data = {name: None for name in FIELDS + ["discount", "shipping", "tax_rate"]}
    data["line_items"] = []
    return data


def classify(text: str) -> str:
    head = text[:1500].lower()
    if "credit note" in head:
        return "CREDIT_NOTE"
    if "purchase order" in head and "invoice" not in head:
        return "PURCHASE_ORDER"
    if "invoice" in head or "চালান" in head:
        return "INVOICE"
    if "receipt" in head or "cash memo" in head:
        return "RECEIPT"
    return "UNKNOWN"
