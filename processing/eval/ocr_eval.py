"""Character and word error rate of OCR, using the digital text layer of each invoice as ground truth.

    python -m eval.ocr_eval
"""
import json
import random
import time
from pathlib import Path

from app.ocr import ocr_image
from app.parsers import parse_pdf
from eval.generate import degrade, make_invoice, pdf_invoice, render


def distance(a, b) -> int:
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        previous, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            previous, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, previous + (x != y))
    return row[-1]


def main() -> None:
    results = {}
    for level in ("clean", "scan", "poor"):
        rng = random.Random(99)
        errors = chars = word_errors = words = 0
        started = time.perf_counter()
        for i in range(10):
            pdf = pdf_invoice(make_invoice(rng, f"OCR-{i}"), i % 3)
            truth = " ".join(parse_pdf(pdf)[0]["text"].split())
            text = " ".join(ocr_image(degrade(render(pdf, 200)[0], rng, level))[0].split())
            errors += distance(truth, text)
            chars += len(truth)
            word_errors += distance(truth.split(), text.split())
            words += len(truth.split())
        results[level] = {"pages": 10, "character_error_rate_percent": round(100 * errors / chars, 2),
                          "word_error_rate_percent": round(100 * word_errors / words, 2),
                          "seconds_per_page": round((time.perf_counter() - started) / 10, 2)}
        print(level, results[level])
    (Path(__file__).parent / "results_ocr.json").write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
