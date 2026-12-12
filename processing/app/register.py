"""Spreadsheets that list many invoices (registers/ledgers) are parsed directly, without a model."""
import re
from decimal import Decimal

from .extraction.common import empty_invoice, field
from .normalize import detect_currency, money, parse_amount, parse_date

ALIASES = {
    "invoice_number": ["invoice number", "invoice no", "invoice #", "invoice id", "invoice", "inv no", "bill no", "voucher no"],
    "invoice_date": ["invoice date", "date", "bill date", "issue date"],
    "supplier_name": ["supplier name", "supplier", "vendor name", "vendor", "seller"],
    "customer_name": ["customer name", "customer", "client name", "client", "buyer", "bill to"],
    "subtotal": ["subtotal", "sub total", "amount before tax", "net amount", "taxable amount"],
    "tax": ["tax", "vat", "tax amount", "vat amount", "gst"],
    "total": ["total", "grand total", "total amount", "invoice total", "amount due", "net payable", "gross amount"],
    "currency": ["currency", "curr"],
    "discount": ["discount"],
    "shipping": ["shipping", "freight", "delivery charge"],
    "description": ["description", "item", "product", "particulars", "item description"],
    "quantity": ["quantity", "qty"],
    "unit_price": ["unit price", "rate", "price"],
    "line_total": ["line total", "item total", "line amount"],
}


def _key(header: str) -> str:
    header = re.sub(r"\(.*?\)|[._:]", " ", header.lower())
    return re.sub(r"\s+", " ", header).strip()


def find_header(rows) -> tuple[int, dict[str, int]] | None:
    for index, (_, row) in enumerate(rows[:15]):
        columns: dict[str, int] = {}
        for position, cell in enumerate(row):
            for name, aliases in ALIASES.items():
                if _key(cell) in aliases and name not in columns:
                    columns[name] = position
                    break
        if "invoice_number" in columns and ({"total", "subtotal", "line_total"} & columns.keys()):
            return index, columns
    return None


def extract_register(sheets) -> tuple[list[dict], set[str]]:
    """Return (records, names of the sheets that were registers)."""
    records, used = [], set()
    for page, (sheet, rows) in enumerate(sheets, start=1):
        found = find_header(rows)
        if not found:
            continue
        used.add(sheet)
        start, columns = found
        header = rows[start][1]
        groups: dict[tuple, list] = {}
        for number, row in rows[start + 1:]:
            get = lambda name: row[columns[name]] if name in columns and columns[name] < len(row) else ""
            if not get("invoice_number"):
                continue
            groups.setdefault((get("invoice_number"), get("supplier_name")), []).append((number, row, get))
        for members in groups.values():
            number, row, get = members[0]
            data, fields = empty_invoice(), {}
            evidence = f"{sheet}!row {number}: " + " | ".join(row)

            def put(name, value, status="EXTRACTED", note=None):
                data[name] = value
                fields[name] = field(status, evidence, page, 1.0 if status == "EXTRACTED" else 0.6, note)

            for name in ("invoice_number", "supplier_name", "customer_name"):
                if get(name):
                    put(name, get(name))
            if get("invoice_date"):
                iso, ambiguous = parse_date(get("invoice_date"))
                put("invoice_date", iso, "UNCERTAIN" if ambiguous or not iso else "EXTRACTED",
                    "Ambiguous or unreadable date" if ambiguous or not iso else None)
            for name in ("subtotal", "tax", "total", "discount", "shipping"):
                if get(name):
                    value = money(get(name))
                    put(name, value if value is not None else get(name))
            money_headers = " ".join(header[columns[n]] for n in ("total", "subtotal", "unit_price") if n in columns)
            code = get("currency").upper() or detect_currency(money_headers + " " + " ".join(row))[0]
            if code:
                put("currency", code)
            if {"description", "quantity"} & columns.keys():
                for _, item_row, item in members:
                    total = item("line_total") or (item("total") if "subtotal" in columns else "")
                    data["line_items"].append({
                        "description": item("description") or None,
                        "quantity": str(parse_amount(item("quantity"))) if parse_amount(item("quantity")) is not None else None,
                        "unit_price": money(item("unit_price")), "total": money(total), "page": page})
            records.append({"record_type": "SPREADSHEET_ROW", "document_type": "INVOICE", "page_numbers": [page],
                            "source": {"sheet": sheet, "rows": [m[0] for m in members]},
                            "data": data, "fields": fields,
                            "extraction": {"provider": "spreadsheet", "model": "column-mapping-v1", "prompt_version": None}})
    return records, used
