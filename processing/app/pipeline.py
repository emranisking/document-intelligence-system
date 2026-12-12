"""The three processing stages the orchestrator calls: parse, extract, validate."""
from concurrent.futures import ThreadPoolExecutor

from .config import settings
from .detect import detect_type
from .errors import ProcessingError
from .extraction import llm, rules
from .parsers import parse_image, parse_pdf, read_sheets, sheets_to_pages
from .register import extract_register
from .segmentation import segment


def parse(filename: str, data: bytes) -> dict:
    if len(data) > settings.max_file_bytes:
        raise ProcessingError("FILE_TOO_LARGE", "File exceeds the size limit", status=413)
    file_type = detect_type(filename, data)
    records: list[dict] = []
    register_pages: list[int] = []
    if file_type == "pdf":
        pages = parse_pdf(data)
    elif file_type in ("jpg", "png", "tiff"):
        pages = parse_image(data)
    else:
        sheets = read_sheets(file_type, data)
        pages = sheets_to_pages(sheets)
        records, used = extract_register(sheets)
        register_pages = [p["page_number"] for p in pages if p["sheet"] in used]
    if not any(p["text"].strip() for p in pages):
        raise ProcessingError("NO_TEXT_FOUND", "No readable text was found in the document")
    return {"file_type": file_type, "pages": pages, "register_records": records, "register_pages": register_pages}


def extract(parsed: dict) -> list[dict]:
    records = list(parsed.get("register_records") or [])
    skip = set(parsed.get("register_pages") or [])
    pages = [p for p in parsed["pages"] if p["page_number"] not in skip and p["text"].strip()]
    if not pages:
        return records
    # every sheet of a workbook is its own candidate; other files are split by invoice number
    groups = [[p] for p in pages] if pages[0].get("sheet") else segment(pages)
    use_llm = settings.llm_provider != "rules"
    if use_llm:  # calls are network bound: run a bounded number side by side, keeping page order
        with ThreadPoolExecutor(max_workers=settings.llm_concurrency) as pool:
            results = list(pool.map(llm.extract, groups))
    else:
        results = [rules.extract(group) for group in groups]
    for group, result in zip(groups, results):
        data = result["data"]
        if records and data["invoice_number"] is None and data["total"] is None:
            continue  # a notes or summary sheet next to a register
        records.append({
            "record_type": "DOCUMENT", "document_type": result["document_type"],
            "page_numbers": [p["page_number"] for p in group], "source": None,
            "data": data, "fields": result["fields"],
            "extraction": {"provider": settings.llm_provider,
                           "model": llm.default_model() if use_llm else rules.MODEL,
                           "prompt_version": llm.PROMPT_VERSION if use_llm else None,
                           "usage": result.get("usage")}})
    return records
