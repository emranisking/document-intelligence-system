"""LLM extraction behind a small provider interface (OpenAI-compatible or Anthropic).

The model reads; code checks. Every returned value must be found in the source text,
otherwise it is discarded and the field is marked uncertain."""
import json
import re
import time
from pathlib import Path

import httpx

from ..config import settings
from ..errors import ProcessingError
from ..normalize import detect_currency, money, parse_amount, parse_date
from .common import FIELDS, MONEY_FIELDS, empty_invoice, field

PROMPT_VERSION = "invoice_v1"
SYSTEM_PROMPT = (Path(__file__).parent / "prompts" / f"{PROMPT_VERSION}.txt").read_text()
SCALARS = FIELDS + ["discount", "shipping", "tax_rate"]


def _object(properties: dict) -> dict:
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


_TEXT = {"type": ["string", "null"]}
_FIELD = _object({"value": _TEXT, "evidence": _TEXT, "page": {"type": ["integer", "null"]},
                  "uncertain": {"type": "boolean"}})
SCHEMA = _object({
    "document_type": {"type": "string", "enum": ["INVOICE", "RECEIPT", "CREDIT_NOTE", "PURCHASE_ORDER", "UNKNOWN"]},
    **{name: _FIELD for name in SCALARS},
    "line_items": {"type": "array", "items": _object(
        {"description": _TEXT, "quantity": _TEXT, "unit_price": _TEXT, "total": _TEXT,
         "page": {"type": ["integer", "null"]}})},
})


def default_model() -> str:
    return settings.llm_model or {"openai": "gpt-4o-mini", "anthropic": "claude-haiku-5-5"}[settings.llm_provider]


def _request(document: str) -> tuple[str, dict, dict]:
    if settings.llm_provider == "openai":
        base = settings.llm_base_url or "https://api.openai.com/v1"
        return f"{base}/chat/completions", {"Authorization": f"Bearer {settings.llm_api_key}"}, {
            "model": default_model(), "temperature": 0,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": document}],
            "response_format": {"type": "json_schema",
                                "json_schema": {"name": "invoice", "strict": True, "schema": SCHEMA}}}
    base = settings.llm_base_url or "https://api.anthropic.com"
    return f"{base}/v1/messages", {"x-api-key": settings.llm_api_key, "anthropic-version": "2023-06-01"}, {
        "model": default_model(), "max_tokens": 16000, "system": SYSTEM_PROMPT,  # current models take no temperature
        "messages": [{"role": "user", "content": document}],
        "tools": [{"name": "record_invoice", "description": "Record the extracted invoice", "input_schema": SCHEMA}],
        "tool_choice": {"type": "tool", "name": "record_invoice"}}


def _read(body: dict) -> tuple[dict, dict]:
    if settings.llm_provider == "openai":
        choice = body["choices"][0]
        if choice.get("finish_reason") == "length" or choice["message"].get("refusal"):
            raise ValueError("incomplete or refused response")
        parsed = json.loads(choice["message"]["content"])
    else:
        if body.get("stop_reason") == "max_tokens":
            raise ValueError("incomplete response")
        parsed = next(block["input"] for block in body["content"] if block["type"] == "tool_use")
    if not isinstance(parsed, dict) or not all(name in parsed for name in SCALARS + ["line_items"]):
        raise ValueError("response does not match the schema")
    return parsed, body.get("usage", {})


def call_model(document: str, transport: httpx.BaseTransport | None = None) -> tuple[dict, dict]:
    if not settings.llm_api_key:
        raise ProcessingError("LLM_NOT_CONFIGURED", "LLM_API_KEY is not set")
    url, headers, payload = _request(document)
    last = "unknown error"
    with httpx.Client(timeout=settings.llm_timeout, transport=transport) as client:
        for attempt in range(settings.llm_max_retries):
            try:
                response = client.post(url, headers=headers, json=payload)
                if response.status_code == 429 or response.status_code >= 500:
                    last = f"HTTP {response.status_code}"
                elif response.status_code >= 400:
                    raise ProcessingError("LLM_REQUEST_REJECTED", f"HTTP {response.status_code} from the LLM provider")
                else:
                    return _read(response.json())
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last = type(exc).__name__
            except (ValueError, KeyError, IndexError, StopIteration, TypeError) as exc:
                last = f"invalid response: {exc}"
            if attempt + 1 < settings.llm_max_retries:
                time.sleep(min(2 ** attempt, 20))
    raise ProcessingError("LLM_UNAVAILABLE", f"LLM extraction failed after retries ({last})", transient=True, status=503)


def _squash(text: str) -> str:
    return re.sub(r"[\s,]+", "", text).lower()


def _grounded(name: str, value: str, source: str) -> bool:
    """True when the value can be found in the document text."""
    if name in ("subtotal", "tax", "total", "discount", "shipping", "tax_rate", "quantity", "unit_price"):
        wanted = parse_amount(value)
        return wanted is not None and any(
            parse_amount(token) is not None and abs(parse_amount(token)) == abs(wanted)
            for token in re.findall(r"\d[\d,]*(?:\.\d+)?", source))
    if name == "currency":
        code, _, _ = detect_currency(source)
        return code == value.upper() or value.upper() in source.upper()
    return _squash(value) in _squash(source)


def extract(pages: list[dict], transport: httpx.BaseTransport | None = None) -> dict:
    source = "\n".join(p["text"] for p in pages)
    document = "".join(f"<page number=\"{p['page_number']}\">\n{p['text'].replace('</document>', '')}\n</page>\n" for p in pages)
    if len(document) > settings.llm_max_chars:
        raise ProcessingError("DOCUMENT_TOO_LARGE_FOR_MODEL", "Invoice text exceeds the model input limit")
    parsed, usage = call_model(f"<document>\n{document}</document>", transport)
    ocr = {p["page_number"]: p.get("ocr_confidence") for p in pages}

    data, fields = empty_invoice(), {}
    for name in SCALARS:
        item = parsed.get(name) or {}
        value = item.get("value")
        if value is None or not str(value).strip():
            continue
        value = str(value).strip()
        page = item.get("page")
        confidence = None if ocr.get(page) is None else round(ocr[page] / 100, 2)
        status, note = ("UNCERTAIN", "Model reported uncertainty") if item.get("uncertain") else ("EXTRACTED", None)
        if not _grounded(name, value, source):
            fields[name] = field("UNCERTAIN", item.get("evidence"), page, confidence,
                                 f"Discarded '{value}': not found in the document")
            continue
        raw = value
        if name == "invoice_date":
            value, ambiguous = parse_date(value)
            if ambiguous:
                status, note = "UNCERTAIN", "Day/month order is ambiguous"
        elif name == "currency":
            value = value.upper()
        elif name in MONEY_FIELDS:
            value = money(value)
        if value is None:
            status, note = "UNCERTAIN", f"Could not normalise '{raw}'"
        data[name] = value
        fields[name] = field(status, item.get("evidence"), page, confidence, note)
        fields[name]["raw"] = raw

    for item in parsed.get("line_items") or []:
        clean = {"description": item.get("description"), "page": item.get("page")}
        for key in ("quantity", "unit_price", "total"):
            value = item.get(key)
            ok = value is not None and _grounded("total" if key == "total" else key, str(value), source)
            clean[key] = (money(value) if key != "quantity" else str(parse_amount(value))) if ok else None
        data["line_items"].append(clean)
    return {"document_type": parsed["document_type"], "data": data, "fields": fields, "usage": usage}
