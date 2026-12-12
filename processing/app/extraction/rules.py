"""Offline extractor: label and layout heuristics. No network, no model, never guesses.

It is the default when no LLM key is configured, so the whole pipeline runs anywhere."""
import re

from ..normalize import detect_currency, money, parse_amount, parse_date
from .common import classify, empty_invoice, field

PROVIDER = "rules"
MODEL = "rules-v1"

NUMBER_LABEL = re.compile(
    r"(?i)\b(?:invoice|inv|bill|receipt|memo|credit note)\s*(?:no\b|number\b|num\b|id\b|ref(?:erence)?\b|#)"
    r"\.?\s*[:#\-]*\s*([A-Z0-9][A-Z0-9\-/_.]{1,30})")
NUMBER_FALLBACK = re.compile(r"(?i)\binvoice\s*[:#]\s*([A-Z0-9][A-Z0-9\-/_.]{2,30})")
DATE_LABEL = re.compile(r"(?i)\b(?:invoice date|date of issue|issue date|issued on|bill date|receipt date|dated|date)\b\s*[:\-]?")
SUPPLIER_LABEL = re.compile(r"(?i)^(?:supplier|vendor|seller|from|sold by|issued by)\b(?:\s*name)?\s*[:\-]?\s*(.*)$")
CUSTOMER_LABEL = re.compile(
    r"(?i)\b(?:bill(?:ed)?\s*to|invoice to|sold to|customer(?:\s*name)?|client(?:\s*name)?|buyer)\b\s*[:\-]?\s*")
COMPANY_HINT = re.compile(r"(?i)\b(ltd|limited|inc|llc|plc|corp|corporation|company|co\.|technologies|traders|enterprise|"
                          r"enterprises|solutions|services|store|mart|group|industries|international)\b")
AMOUNT = r"\(?-?\s*(?:BDT|USD|EUR|GBP|INR|Tk\.?|৳|\$|€|£|₹)?\s*-?\d[\d,]*(?:\.\d+)?\)?(?:\s*(?:BDT|USD|EUR|GBP|INR|Tk\.?|/=|/-))?"
AMOUNT_AT_END = re.compile(rf"(?i)({AMOUNT})\s*$")

LABELS = {
    "subtotal": r"sub\s*-?\s*total|amount before (?:tax|vat)|total before (?:tax|vat)|net amount|taxable (?:amount|value)",
    "tax": r"(?:total\s+)?(?:vat|tax|gst|sales tax)(?!\s*(?:reg|no\b|id\b|invoice|in\b))",
    "discount": r"discount",
    "shipping": r"shipping|delivery (?:charge|fee)|freight|carriage",
}
TOTAL_LABELS = [r"grand\s*total", r"total\s*(?:amount\s*)?(?:due|payable)", r"(?:net|amount)\s*(?:payable|due)",
                r"invoice total", r"total amount", r"(?<!sub)(?<!sub )(?<!sub-)\btotal\b(?!\s*(?:before|vat|tax|qty|quantity|items?\b|discount))"]


def _segments(line: str) -> list[str]:
    return [s.strip() for s in re.split(r"\s{3,}|\t|\|", line) if s.strip()]


def extract(pages: list[dict]) -> dict:
    lines = [(p["page_number"], line.strip(), p.get("ocr_confidence"))
             for p in pages for line in p["text"].splitlines() if line.strip()]
    text = "\n".join(line for _, line, _ in lines)
    data, fields = empty_invoice(), {}

    def put(name, value, line_index, status="EXTRACTED", confidence=0.9, note=None, raw=None):
        page, evidence, ocr_confidence = lines[line_index]
        if ocr_confidence is not None:
            confidence = round(confidence * ocr_confidence / 100, 2)
        data[name] = value
        fields[name] = field(status, evidence, page, confidence, note)
        if raw and raw != value:
            fields[name]["raw"] = raw

    # invoice number
    for pattern, confidence in ((NUMBER_LABEL, 0.95), (NUMBER_FALLBACK, 0.75)):
        for i, (_, line, _) in enumerate(lines):
            m = pattern.search(line)
            if m and re.search(r"\d", m[1]):
                put("invoice_number", m[1].rstrip(".-/"), i, confidence=confidence)
                break
        if data["invoice_number"]:
            break

    # date
    for i, (_, line, _) in enumerate(lines):
        if re.search(r"(?i)\b(due|delivery|order|expiry|ship(?:ping)?)\s*date", line) and not re.search(r"(?i)invoice date", line):
            line = re.split(r"(?i)\b(?:due|delivery|order|expiry|ship(?:ping)?)\s*date", line)[0]
        m = DATE_LABEL.search(line)
        if not m:
            continue
        rest = line[m.end():] or (lines[i + 1][1] if i + 1 < len(lines) else "")
        iso, ambiguous = parse_date(rest)
        if iso:
            raw = (_segments(rest) or [rest])[0]
            put("invoice_date", iso, i, "UNCERTAIN" if ambiguous else "EXTRACTED", 0.6 if ambiguous else 0.95,
                "Day/month order is ambiguous" if ambiguous else None, raw)
            break

    # customer
    for i, (_, line, _) in enumerate(lines):
        m = CUSTOMER_LABEL.search(line)
        if not m or re.match(r"(?i)\s*(id|no\b|number|code|signature|copy|care|service)", line[m.end():]):
            continue
        rest = _segments(line[m.end():])
        if rest:
            put("customer_name", rest[0], i)
        elif i + 1 < len(lines):
            column = 0 if m.start() < 5 else -1
            following = _segments(lines[i + 1][1])
            if following and ":" not in following[column]:
                put("customer_name", following[column], i + 1, confidence=0.8)
        if data["customer_name"]:
            break

    # supplier: explicit label, otherwise the letterhead
    for i, (_, line, _) in enumerate(lines):
        m = SUPPLIER_LABEL.match(line)
        if m:
            rest = _segments(m[1]) or (_segments(lines[i + 1][1]) if i + 1 < len(lines) and line.rstrip().endswith(":") else [])
            if rest:
                put("supplier_name", rest[0], i if _segments(m[1]) else i + 1)
                break
    if not data["supplier_name"]:
        for i, (_, line, _) in enumerate(lines[:4]):
            candidate = re.sub(r"(?i)\b(tax\s+)?(invoice|receipt|credit note|cash memo)\b.*$", "", (_segments(line) or [""])[0]).strip(" -|:")
            if len(candidate) < 3 or re.search(r"(?i)\b(no|date|to|page)\b\s*[:.#]|^\d", candidate) or candidate == data["customer_name"]:
                continue
            if COMPANY_HINT.search(candidate):
                put("supplier_name", candidate, i, confidence=0.85)
            else:
                put("supplier_name", candidate, i, "UNCERTAIN", 0.5, "Taken from the letterhead without a label")
            break

    # amounts: later matches win, so the summary block beats table headers
    for i, (_, line, _) in enumerate(lines):
        end = AMOUNT_AT_END.search(line)
        if not end or parse_amount(end[1]) is None:
            continue
        head = line[: end.start()].lower()
        for name, pattern in LABELS.items():
            if re.match(rf"^\W*(?:add\s*:?\s*|less\s*:?\s*)?(?:{pattern})\b", head) or \
                    any(re.match(rf"^(?:{pattern})\b", s) for s in _segments(head)):
                value = money(end[1])
                if name == "discount":
                    value = value.lstrip("-")
                put(name, value, i, raw=end[1].strip())
                if name == "tax" and (rate := re.search(r"(\d+(?:\.\d+)?)\s*%", head)):
                    data["tax_rate"] = rate[1]
                break
    for rank, pattern in enumerate(TOTAL_LABELS):
        for i, (_, line, _) in reversed(list(enumerate(lines))):
            end = AMOUNT_AT_END.search(line)
            if end and parse_amount(end[1]) is not None and re.search(pattern, line[: end.start()], re.I) \
                    and not re.search(LABELS["subtotal"], line[: end.start()], re.I):
                put("total", money(end[1]), i, confidence=0.95 if rank < 5 else 0.85, raw=end[1].strip())
                break
        if data["total"] is not None:
            break

    code, evidence, ambiguous = detect_currency(text)
    if code:
        index = next((i for i, (_, l, _) in enumerate(lines) if evidence.lower() in l.lower()), 0)
        put("currency", code, index, "UNCERTAIN" if ambiguous else "EXTRACTED", 0.6 if ambiguous else 0.95,
            "Currency symbol is shared or several currencies appear" if ambiguous else None)

    data["line_items"] = _line_items(lines)
    return {"document_type": classify(text), "data": data, "fields": fields}


def _line_items(lines) -> list[dict]:
    items, inside = [], False
    number = r"[^\sA-Za-z0-9\-(]?\(?-?\d[\d,]*(?:\.\d+)?\)?"
    row = re.compile(rf"^(?:\d{{1,3}}[.)]?\s+)?(?P<d>.*?[A-Za-zঀ-৿].*?)[\s|]+(?P<q>\d+(?:\.\d+)?)\s*(?:pcs|nos|units?|hrs?|x|@)?"
                     rf"[\s|]+(?:(?:BDT|USD|Tk\.?)\s*)?(?P<p>{number})[\s|]+(?:(?:BDT|USD|Tk\.?)\s*)?(?P<t>{number})\s*(?:BDT|USD|Tk\.?)?\s*\|?$")
    for page, line, _ in lines:
        lower = line.lower()
        if re.search(r"\b(qty|quantity|qnty|hours)\b", lower) and re.search(r"description|item|particular|product|service|details", lower):
            inside = True
            continue
        if not inside:
            continue
        if re.match(r"^\W*(sub\s*-?total|total|grand total|net amount|amount before|vat|tax)\b", lower):
            inside = False
            continue
        m = row.match(line)
        if m:
            items.append({"description": m["d"].strip(" |.-"), "quantity": m["q"], "unit_price": money(m["p"]),
                          "total": money(m["t"]), "page": page, "evidence": line})
    return items
