"""Run a labelled dataset through the real pipeline and report measured metrics.

    python -m eval.evaluate dev holdout          # uses LLM_PROVIDER (default: rules)
"""
import json
import platform
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from app import pipeline, validation
from app.comparison import normalise_name
from app.config import settings
from app.errors import ProcessingError
from app.normalize import parse_amount

HERE = Path(__file__).parent
FIELDS = ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"]


def same(field: str, expected, actual) -> bool:
    if expected is None or actual is None:
        return expected is actual
    if field in ("subtotal", "tax", "total", "quantity", "unit_price"):
        return parse_amount(expected) == parse_amount(actual)
    if field.endswith("_name"):
        return normalise_name(expected) == normalise_name(actual)
    return str(expected).strip().lower() == str(actual).strip().lower()


def evaluate(name: str) -> dict:
    folder = HERE / "datasets" / name
    cases = json.loads((folder / "labels.json").read_text())
    fields = {f: [0, 0] for f in FIELDS}
    categories: dict[str, dict] = {}
    items = [0, 0]
    exact = [0, 0]
    invented = [0, 0]  # values produced for fields the document does not contain
    results, errors = [], []
    for case in cases:
        started = time.perf_counter()
        try:
            parsed = pipeline.parse(case["file"], (folder / case["file"]).read_bytes())
            records, failure = pipeline.extract(parsed), None
            checks = [validation.validate(r) for r in records]
        except ProcessingError as exc:
            records, checks, failure = [], [], exc.code
        seconds = time.perf_counter() - started
        corrupted = case["category"] == "corrupted"
        results.append({"file": case["file"], "category": case["category"], "seconds": round(seconds, 3),
                        "status": "FAILED" if failure else "NEEDS_REVIEW" if any(checks) else "COMPLETED",
                        "error": failure})
        if corrupted:
            continue
        bucket = categories.setdefault(case["category"], {"correct": 0, "total": 0})
        by_number = {(r["data"]["invoice_number"] or "").upper(): r["data"] for r in records}
        for position, expected in enumerate(case["expected"]):
            actual = by_number.get(expected["invoice_number"].upper()) or \
                (records[position]["data"] if position < len(records) else {})
            all_ok = True
            for f in FIELDS:
                ok = same(f, expected[f], actual.get(f))
                fields[f][0] += ok
                fields[f][1] += 1
                bucket["correct"] += ok
                bucket["total"] += 1
                all_ok &= ok
                if expected[f] is None:
                    invented[0] += actual.get(f) is not None
                    invented[1] += 1
                if not ok:
                    errors.append({"file": case["file"], "field": f, "expected": expected[f], "actual": actual.get(f)})
            got = actual.get("line_items") or []
            for index, line in enumerate(expected["line_items"]):
                ok = index < len(got) and all(same(k, line[k], got[index].get(k)) for k in line)
                items[0] += ok
                items[1] += 1
                all_ok &= ok
            all_ok &= len(got) == len(expected["line_items"])
            exact[0] += all_ok
            exact[1] += 1

    eligible = [r for r in results if r["category"] != "corrupted"]
    times = sorted(r["seconds"] for r in eligible)
    percent = lambda pair: round(100 * pair[0] / pair[1], 2) if pair[1] else None
    succeeded = sum(r["status"] != "FAILED" for r in eligible)
    return {
        "dataset": name, "files": len(cases), "eligible_files": len(eligible), "invoices": exact[1],
        "field_accuracy_percent": percent([sum(v[0] for v in fields.values()), sum(v[1] for v in fields.values())]),
        "per_field_percent": {f: percent(v) for f, v in fields.items()},
        "line_item_accuracy_percent": percent(items),
        "invoice_exact_match_percent": percent(exact),
        "invented_values": {"count": invented[0], "of_absent_fields": invented[1]},
        "accuracy_by_category_percent": {k: percent([v["correct"], v["total"]]) for k, v in categories.items()},
        "document_success_rate_percent": percent([succeeded, len(eligible)]),
        "failure_rate_percent": percent([len(eligible) - succeeded, len(eligible)]),
        "needs_review_files": sum(r["status"] == "NEEDS_REVIEW" for r in eligible),
        "corrupted_files_rejected": [sum(r["status"] == "FAILED" for r in results if r["category"] == "corrupted"),
                                     sum(r["category"] == "corrupted" for r in results)],
        "processing_seconds": {"total": round(sum(times), 2), "mean": round(statistics.mean(times), 3),
                               "median": round(statistics.median(times), 3),
                               "p95": times[min(len(times) - 1, int(0.95 * len(times)))], "max": times[-1]},
        "files_detail": results, "field_errors": errors,
    }


def main() -> None:
    names = sys.argv[1:] or ["dev", "holdout"]
    report = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
              "provider": settings.llm_provider, "python": platform.python_version(), "machine": platform.platform(),
              "datasets": [evaluate(n) for n in names]}
    out = HERE / f"results_{settings.llm_provider}.json"
    out.write_text(json.dumps(report, indent=1))
    for d in report["datasets"]:
        print(json.dumps({k: v for k, v in d.items() if k not in ("files_detail", "field_errors")}, indent=1))
        for e in d["field_errors"][:30]:
            print("  ", e)
    print("Saved", out)


if __name__ == "__main__":
    main()
