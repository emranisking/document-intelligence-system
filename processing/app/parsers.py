"""Turn any supported file into pages of text, plus register rows for spreadsheets."""
import csv
import io
import re
from datetime import date, datetime

import openpyxl
import pymupdf
import xlrd
from PIL import Image, ImageSequence

from .config import settings
from .errors import ProcessingError
from .layout import words_to_text
from .ocr import ocr_image


def _page(number: int, text: str, method: str, confidence=None, sheet=None) -> dict:
    return {"page_number": number, "text": text, "method": method,
            "ocr_confidence": None if confidence is None else round(confidence, 1), "sheet": sheet}


def parse_pdf(data: bytes) -> list[dict]:
    try:
        document = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise ProcessingError("CORRUPTED_FILE", "The PDF cannot be opened") from exc
    with document:
        if document.needs_pass:
            raise ProcessingError("ENCRYPTED_FILE", "The PDF is password protected")
        if document.page_count == 0:
            raise ProcessingError("CORRUPTED_FILE", "The PDF has no readable pages")
        if document.page_count > settings.max_pdf_pages:
            raise ProcessingError("FILE_TOO_LARGE", f"PDF has more than {settings.max_pdf_pages} pages", status=413)
        pages = []
        for index in range(document.page_count):  # one page at a time keeps memory flat
            page = document.load_page(index)
            words = [(w[0], w[1], w[2], w[3], w[4]) for w in page.get_text("words")]
            characters = sum(len(w[4]) for w in words)
            covered = max((abs(pymupdf.Rect(i["bbox"]).get_area()) for i in page.get_image_info()), default=0)
            scanned = characters < 25 or (characters < 100 and covered > 0.7 * page.rect.get_area())
            if scanned:
                # cap the rendered size so an oversized page cannot exhaust memory
                longest = max(page.rect.width, page.rect.height) or 1
                dpi = min(settings.ocr_dpi, int(4000 / longest * 72))
                pixmap = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY)
                image = Image.frombytes("L", (pixmap.width, pixmap.height), pixmap.samples)
                text, confidence = ocr_image(image)
                pages.append(_page(index + 1, text, "OCR", confidence))
            else:
                pages.append(_page(index + 1, words_to_text(words), "PDF_TEXT"))
        return pages


def parse_image(data: bytes) -> list[dict]:
    try:
        with Image.open(io.BytesIO(data)) as probe:
            probe.verify()
        pages = []
        with Image.open(io.BytesIO(data)) as image:
            for number, frame in enumerate(ImageSequence.Iterator(image), start=1):  # multi-page TIFF
                if number > settings.max_pdf_pages:
                    raise ProcessingError("FILE_TOO_LARGE", "Too many image frames", status=413)
                text, confidence = ocr_image(frame.copy())
                pages.append(_page(number, text, "OCR", confidence))
        return pages
    except ProcessingError:
        raise
    except Exception as exc:
        raise ProcessingError("CORRUPTED_FILE", "The image is damaged or unreadable") from exc


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m-%d")
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else repr(round(value, 6))
    return re.sub(r"\s+", " ", str(value)).strip()


def _xlsx_sheets(data: bytes):
    book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        for sheet in book.worksheets:
            yield sheet.title, ([_cell(v) for v in row] for row in sheet.iter_rows(values_only=True))
    finally:
        book.close()


def _xls_sheets(data: bytes):
    book = xlrd.open_workbook(file_contents=data)
    for sheet in book.sheets():
        def rows(sheet=sheet):
            for r in range(sheet.nrows):
                values = []
                for cell in sheet.row(r):
                    if cell.ctype == xlrd.XL_CELL_DATE:
                        values.append(_cell(xlrd.xldate_as_datetime(cell.value, book.datemode)))
                    else:
                        values.append(_cell(cell.value))
                yield values
        yield sheet.name, rows()


def _csv_sheets(data: bytes):
    for encoding in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    yield "CSV", ([_cell(v) for v in row] for row in csv.reader(io.StringIO(text), dialect))


def read_sheets(file_type: str, data: bytes) -> list[tuple[str, list[tuple[int, list[str]]]]]:
    reader = {"xlsx": _xlsx_sheets, "xls": _xls_sheets, "csv": _csv_sheets}[file_type]
    try:
        sheets, total = [], 0
        for name, rows in reader(data):
            kept = []
            for number, row in enumerate(rows, start=1):
                if any(row):
                    kept.append((number, row))
                    total += 1
                    if total > settings.max_sheet_rows:
                        raise ProcessingError("FILE_TOO_LARGE", "Spreadsheet has too many rows", status=413)
            sheets.append((name, kept))
    except ProcessingError:
        raise
    except Exception as exc:
        raise ProcessingError("CORRUPTED_FILE", "The spreadsheet cannot be read") from exc
    if not any(rows for _, rows in sheets):
        raise ProcessingError("EMPTY_FILE", "The spreadsheet has no data")
    return sheets


def sheets_to_pages(sheets) -> list[dict]:
    return [_page(i, "\n".join("   ".join(c for c in row if c) for _, row in rows), "SPREADSHEET", sheet=name)
            for i, (name, rows) in enumerate(sheets, start=1)]
