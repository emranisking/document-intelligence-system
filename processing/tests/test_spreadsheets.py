import random

import pytest

from app import pipeline
from eval.generate import make_invoice, register_file


def invoices(n=4):
    rng = random.Random(3)
    return [make_invoice(rng, f"S-{i}") for i in range(n)]


@pytest.mark.parametrize("kind", ["csv", "xlsx", "xls"])
def test_register_rows_become_records(kind):
    source = invoices()
    parsed = pipeline.parse(f"r.{kind}", register_file(source, kind))
    records = pipeline.extract(parsed)
    assert [r["data"]["invoice_number"] for r in records] == [i["invoice_number"] for i in source]
    assert records[0]["data"]["total"] == source[0]["total"]
    assert records[0]["record_type"] == "SPREADSHEET_ROW"


def test_every_sheet_is_read():
    parsed = pipeline.parse("r.xlsx", register_file(invoices(), "xlsx"))
    assert [p["sheet"] for p in parsed["pages"]] == ["January", "February"]
    assert {r["source"]["sheet"] for r in pipeline.extract(parsed)} == {"January", "February"}


def test_line_item_rows_are_grouped_and_gaps_stay_empty():
    csv = ("Invoice No,Supplier,Description,Qty,Unit Price,Line Total,Total\n"
           "A-1,ABC Ltd,Desk,1,100,100,300\nA-1,ABC Ltd,Chair,2,100,200,300\n,,,,,,\n").encode()
    [record] = pipeline.extract(pipeline.parse("r.csv", csv))
    assert len(record["data"]["line_items"]) == 2
    assert record["data"]["customer_name"] is None and record["data"]["tax"] is None
