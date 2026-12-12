"""Deterministic normalisation of dates, money and currency."""
import re
from datetime import date
from decimal import Decimal, InvalidOperation

from .config import settings

MONTHS = {m: i for i, m in enumerate(
    "jan feb mar apr may jun jul aug sep oct nov dec".split(), start=1)}
BENGALI_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")


def parse_amount(value) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, Decimal)):
        number = Decimal(str(value))
        return number if number.is_finite() else None
    text = str(value).translate(BENGALI_DIGITS).strip()
    negative = bool(re.match(r"^\(.*\)$", text)) or text.startswith("-") or bool(re.search(r"-\s*[\d]", text[:6]))
    text = re.sub(r"(?i)\b(bdt|usd|eur|gbp|inr|tk|taka)\b\.?|[৳$€£₹\s()+-]|/=|/-", "", text)
    if not text:
        return None
    if re.fullmatch(r"\d{1,3}(\.\d{3})+,\d{1,2}|\d+,\d{1,2}", text):  # European decimals
        text = text.replace(".", "").replace(",", ".")
    else:
        text = text.replace(",", "")
    if not re.fullmatch(r"\d+(\.\d+)?", text):
        return None
    try:
        number = Decimal(text)
    except InvalidOperation:
        return None
    return -number if negative else number


def money(value) -> str | None:
    number = parse_amount(value)
    return None if number is None else format(number.quantize(Decimal("0.01")), "f")


def parse_date(raw) -> tuple[str | None, bool]:
    """Return (ISO date, ambiguous)."""
    if not raw:
        return None, False
    text = str(raw).translate(BENGALI_DIGITS).strip().rstrip(".")

    def build(y, m, d):
        try:
            return date(int(y) + (2000 if int(y) < 100 else 0), int(m), int(d)).isoformat()
        except ValueError:
            return None

    if m := re.search(r"\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b", text):
        return build(m[1], m[2], m[3]), False
    if m := re.search(r"\b(\d{1,2})(?:st|nd|rd|th)?[\s\-./,]*([A-Za-z]{3,9})[\s\-./,']*(\d{4}|\d{2})\b", text):
        month = MONTHS.get(m[2][:3].lower())
        return (build(m[3], month, m[1]), False) if month else (None, False)
    if m := re.search(r"\b([A-Za-z]{3,9})\.?\s*(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})\b", text):
        month = MONTHS.get(m[1][:3].lower())
        return (build(m[3], month, m[2]), False) if month else (None, False)
    if m := re.search(r"\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b", text):
        a, b = int(m[1]), int(m[2])
        if a > 12:
            return build(m[3], b, a), False
        if b > 12:
            return build(m[3], a, b), False
        day, month = (a, b) if settings.date_order == "DMY" else (b, a)
        return build(m[3], month, day), a != b
    return None, False


def detect_currency(text: str) -> tuple[str | None, str | None, bool]:
    """Return (ISO code, evidence, ambiguous)."""
    patterns = [("BDT", r"\bBDT\b|৳|\bTk\b\.?|\bTaka\b"), ("USD", r"\bUSD\b|US\$"), ("EUR", r"\bEUR\b|€"),
                ("GBP", r"\bGBP\b|£"), ("INR", r"\bINR\b|₹")]
    found = [(code, m[0]) for code, p in patterns if (m := re.search(p, text, re.I))]
    if len(found) == 1:
        return found[0][0], found[0][1], False
    if found:
        return found[0][0], found[0][1], True
    if "$" in text:
        return "USD", "$", True  # several countries use "$"
    return None, None, False
