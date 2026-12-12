"""Field by field comparison of two extracted records (PDF vs PDF, PDF vs spreadsheet)."""
import re

from .config import settings
from .normalize import parse_amount

COMPARED = ["invoice_number", "invoice_date", "supplier_name", "customer_name",
            "subtotal", "tax", "total", "currency"]


def normalise_name(value: str) -> str:
    words = re.sub(r"[^\w\s]", " ", value.lower()).split()
    return " ".join(w for w in words if w not in {"ltd", "limited", "inc", "llc", "plc", "co", "company", "corp", "corporation"})


def compare(a: dict, b: dict) -> dict:
    results = []
    for name in COMPARED:
        left, right = a.get(name), b.get(name)
        entry = {"field": name, "value_a": left, "value_b": right, "difference": None}
        if left in (None, "") or right in (None, ""):
            entry["result"] = "NOT_COMPARABLE"
        elif name in ("subtotal", "tax", "total"):
            x, y = parse_amount(left), parse_amount(right)
            if x is None or y is None:
                entry["result"] = "NOT_COMPARABLE"
            else:
                entry["result"] = "MATCH" if abs(x - y) <= settings.tolerance else "MISMATCH"
                entry["difference"] = None if entry["result"] == "MATCH" else format(y - x, "f")
        else:
            normal = normalise_name if name.endswith("_name") else lambda v: re.sub(r"\s+", "", str(v)).lower()
            entry["result"] = "MATCH" if normal(str(left)) == normal(str(right)) else "MISMATCH"
        results.append(entry)
    compared = [r for r in results if r["result"] != "NOT_COMPARABLE"]
    status = "NOT_COMPARABLE" if not compared else "MISMATCH" if any(r["result"] == "MISMATCH" for r in compared) else "MATCH"
    return {"status": status, "fields": results}
