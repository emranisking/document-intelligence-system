"""Deterministic checks. All arithmetic uses Decimal; no model is involved."""
from decimal import Decimal

from .config import settings
from .extraction.common import FIELDS
from .normalize import parse_amount, parse_date

REGISTER_REQUIRED = ["invoice_number", "supplier_name", "total"]


def _issue(field, code, message, severity="ERROR", expected=None, actual=None) -> dict:
    text = lambda v: None if v is None else format(v, "f") if isinstance(v, Decimal) else str(v)
    return {"field": field, "code": code, "severity": severity, "message": message,
            "expected": text(expected), "actual": text(actual)}


def _close(a: Decimal, b: Decimal) -> bool:
    return abs(a - b) <= settings.tolerance


def validate(record: dict) -> list[dict]:
    data, fields = record["data"], record.get("fields", {})
    register = record.get("record_type") == "SPREADSHEET_ROW"
    credit = record.get("document_type") == "CREDIT_NOTE"
    issues = []

    if record.get("document_type") in ("UNKNOWN", "PURCHASE_ORDER"):
        issues.append(_issue(None, "UNSUPPORTED_DOCUMENT", "This does not look like an invoice or receipt"))

    for name in REGISTER_REQUIRED if register else FIELDS:
        if data.get(name) in (None, ""):
            issues.append(_issue(name, "MISSING_FIELD", f"{name.replace('_', ' ').capitalize()} is missing"))
    for name, meta in fields.items():
        if meta.get("status") == "UNCERTAIN":
            issues.append(_issue(name, "UNCERTAIN_FIELD", meta.get("note") or "Value is uncertain", "WARNING"))
    if data.get("invoice_date") and parse_date(data["invoice_date"])[0] is None:
        issues.append(_issue("invoice_date", "INVALID_DATE", "Date is not valid", actual=data["invoice_date"]))

    amounts = {}
    for name in ("subtotal", "tax", "total", "discount", "shipping"):
        raw = data.get(name)
        if raw in (None, ""):
            continue
        value = parse_amount(raw)
        if value is None:
            issues.append(_issue(name, "INVALID_NUMBER", "Value is not a number", actual=raw))
            continue
        if value < 0 and not credit and name != "discount":
            issues.append(_issue(name, "NEGATIVE_AMOUNT", "Negative amount on a non credit note", actual=value))
        amounts[name] = value

    line_totals = []
    for index, item in enumerate(data.get("line_items") or []):
        quantity, price, total = (parse_amount(item.get(k)) for k in ("quantity", "unit_price", "total"))
        where = f"line_items[{index}]"
        if quantity is not None and quantity <= 0 and not credit:
            issues.append(_issue(where, "INVALID_QUANTITY", "Quantity must be positive", actual=quantity))
        if total is None:
            issues.append(_issue(where, "LINE_INCOMPLETE", "Line total is missing or unreadable", "WARNING"))
        else:
            line_totals.append(total)
        if None not in (quantity, price, total):
            expected = (quantity * price).quantize(Decimal("0.01"))
            if not _close(expected, total):
                issues.append(_issue(where, "LINE_TOTAL_MISMATCH", "Quantity x unit price differs from the line total",
                                     expected=expected, actual=total))

    items = data.get("line_items") or []
    subtotal, tax, total = (amounts.get(k) for k in ("subtotal", "tax", "total"))
    discount = abs(amounts.get("discount", Decimal(0)))
    shipping = amounts.get("shipping", Decimal(0))
    if subtotal is not None and items and len(line_totals) == len(items):
        computed = sum(line_totals, Decimal(0))
        if not _close(computed, subtotal):
            issues.append(_issue("subtotal", "SUBTOTAL_MISMATCH", "Line items do not add up to the subtotal",
                                 expected=computed, actual=subtotal))
    rate = parse_amount(data.get("tax_rate"))
    if None not in (rate, tax, subtotal):
        # a rate printed on the document may apply before or after the discount
        options = [(base * rate / 100).quantize(Decimal("0.01")) for base in (subtotal, subtotal - discount)]
        if not any(abs(option - tax) <= max(settings.tolerance, Decimal("0.5")) for option in options):
            issues.append(_issue("tax", "TAX_MISMATCH", f"Tax does not equal the stated {rate}% of the subtotal",
                                 expected=options[0], actual=tax))
    elif None not in (tax, subtotal) and abs(tax) > abs(subtotal):
        issues.append(_issue("tax", "TAX_MISMATCH", "Tax is larger than the subtotal", actual=tax))
    if None not in (subtotal, total):
        expected = subtotal + (tax or 0) - discount + shipping
        if not _close(expected, total):
            issues.append(_issue("total", "TOTAL_MISMATCH", "Total differs from subtotal + tax - discount + shipping",
                                 expected=expected, actual=total))

    for name, meta in fields.items():
        if meta.get("confidence") is not None and meta["confidence"] < settings.ocr_min_confidence / 100 \
                and meta.get("status") == "EXTRACTED":
            issues.append(_issue(name, "LOW_CONFIDENCE", "Read from a low quality scan, please check", "WARNING"))
    return issues
