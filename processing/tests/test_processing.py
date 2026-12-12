"""Document processing and OCR."""
import pytest

from app import pipeline
from app.errors import ProcessingError
from app.ocr import repair_numbers
from app.segmentation import segment
from eval.generate import image_bytes, pdf_invoice, render


def text_of(parsed):
    return "\n".join(p["text"] for p in parsed["pages"])


def test_digital_pdf_uses_text_layer(invoice, invoice_pdf):
    parsed = pipeline.parse("a.pdf", invoice_pdf)
    assert parsed["pages"][0]["method"] == "PDF_TEXT"
    assert parsed["pages"][0]["ocr_confidence"] is None
    assert invoice["invoice_number"] in text_of(parsed)


def test_scanned_pdf_uses_ocr(invoice, invoice_pdf):
    parsed = pipeline.parse("a.pdf", image_bytes(render(invoice_pdf, 200), "pdf"))
    assert parsed["pages"][0]["method"] == "OCR"
    assert parsed["pages"][0]["ocr_confidence"] > 70
    assert invoice["invoice_number"] in text_of(parsed)


@pytest.mark.parametrize("kind", ["jpg", "png", "tiff"])
def test_image_formats(kind, invoice, invoice_pdf):
    parsed = pipeline.parse(f"a.{kind}", image_bytes(render(invoice_pdf, 200), kind))
    assert invoice["invoice_number"] in text_of(parsed)


@pytest.mark.parametrize("angle", [90, 180, 270])
def test_rotated_scan_is_turned_upright(angle, invoice, invoice_pdf):
    image = render(invoice_pdf, 200)[0].rotate(angle, expand=True)
    assert invoice["invoice_number"] in text_of(pipeline.parse("a.png", image_bytes([image], "png")))


def test_multi_page_pdf_keeps_page_numbers(invoice):
    parsed = pipeline.parse("a.pdf", pdf_invoice(invoice, 0, per_page=1))
    assert [p["page_number"] for p in parsed["pages"]] == [1, 2, 3]
    records = pipeline.extract(parsed)
    assert len(records) == 1 and len(records[0]["data"]["line_items"]) == 3


def test_segmentation_splits_on_new_invoice_number():
    pages = [{"text": "Invoice No: A-1"}, {"text": "continued"}, {"text": "Invoice No: B-2"}]
    assert [len(group) for group in segment(pages)] == [2, 1]


@pytest.mark.parametrize("name,data,code", [
    ("a.pdf", b"%PDF-1.7 broken", "CORRUPTED_FILE"), ("a.png", b"\x89PNG\r\n\x1a\nbad", "CORRUPTED_FILE"),
    ("a.xlsx", b"PK\x03\x04bad", "CORRUPTED_FILE"), ("a.xls", b"nope", "CORRUPTED_FILE"),
    ("a.pdf", b"", "EMPTY_FILE"), ("a.exe", b"MZ", "UNSUPPORTED_FORMAT"), ("a.jpg", b"%PDF-1.4", "CORRUPTED_FILE"),
])
def test_bad_files_fail_cleanly(name, data, code):
    with pytest.raises(ProcessingError) as error:
        pipeline.parse(name, data)
    assert error.value.code == code and not error.value.transient


def test_blank_image_reports_no_text():
    from PIL import Image
    with pytest.raises(ProcessingError) as error:
        pipeline.parse("a.png", image_bytes([Image.new("L", (800, 800), 255)], "png"))
    assert error.value.code == "NO_TEXT_FOUND"


@pytest.mark.parametrize("raw,fixed", [
    ("Total   2.400 00", "Total   2,400.00"), ("Sub Total   57 500 00", "Sub Total   57,500.00"),
    ("12.000.00", "12,000.00"), ("Road 5, Dhaka 1212", "Road 5, Dhaka 1212"),
])
def test_ocr_number_repair(raw, fixed):
    assert repair_numbers(raw) == fixed
