import pytest

from app.comparison import compare
from app.validation import validate
from tests.conftest import record


def codes(r):
    return {i["code"] for i in validate(r)}


def test_consistent_invoice_has_no_issues():
    assert validate(record()) == []


@pytest.mark.parametrize("overrides,code", [
    ({"supplier_name": None}, "MISSING_FIELD"),
    ({"total": "abc"}, "INVALID_NUMBER"),
    ({"subtotal": "-1000.00"}, "NEGATIVE_AMOUNT"),
    ({"invoice_date": "2026-13-40"}, "INVALID_DATE"),
    ({"subtotal": "1500.00"}, "SUBTOTAL_MISMATCH"),
    ({"total": "1200.00"}, "TOTAL_MISMATCH"),
    ({"tax_rate": "10"}, "TAX_MISMATCH"),
    ({"tax": "5000.00"}, "TAX_MISMATCH"),
    ({"line_items": [{"quantity": "2", "unit_price": "400.00", "total": "1000.00"}]}, "LINE_TOTAL_MISMATCH"),
    ({"line_items": [{"quantity": "0", "unit_price": "400.00", "total": "1000.00"}]}, "INVALID_QUANTITY"),
])
def test_each_rule(overrides, code):
    assert code in codes(record(**overrides))


def test_discount_and_shipping_are_part_of_the_total():
    assert codes(record(discount="100.00", shipping="50.00", total="1100.00")) == set()


def test_credit_note_allows_negative_amounts():
    r = record(subtotal="-10.00", tax="-1.50", total="-11.50", line_items=[])
    r["document_type"] = "CREDIT_NOTE"
    assert codes(r) == set()


def test_decimal_arithmetic_has_no_float_error():
    items = [{"quantity": "1", "unit_price": "0.10", "total": "0.10"}] * 3
    assert codes(record(subtotal="0.30", tax="0.00", total="0.30", line_items=items)) == set()


def test_comparison_reports_differences_and_ignores_company_suffix():
    a, b = record()["data"], record(total="1200.00", supplier_name="ABC Limited", customer_name=None)["data"]
    result = compare(a, b)
    by_field = {f["field"]: f for f in result["fields"]}
    assert result["status"] == "MISMATCH" and by_field["total"]["difference"] == "50.00"
    assert by_field["supplier_name"]["result"] == "MATCH"
    assert by_field["customer_name"]["result"] == "NOT_COMPARABLE"
