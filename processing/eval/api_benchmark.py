"""Send the labelled datasets through the running system and measure job times and outcomes.

    python -m eval.api_benchmark          (API on :3001; use an empty database)
"""
import json
import os
import statistics
import time
from datetime import datetime
from pathlib import Path

import httpx

HERE = Path(__file__).parent


def main() -> None:
    client = httpx.Client(base_url=os.getenv("API_URL", "http://localhost:3001/api"), timeout=120, trust_env=False)
    client.post("/auth/login", json={"email": os.getenv("ADMIN_EMAIL", "admin@example.com"),
                                     "password": os.getenv("ADMIN_PASSWORD", "ChangeMe123!")}).raise_for_status()
    files = []
    for name in ("dev", "holdout"):
        folder = HERE / "datasets" / name
        files += [(folder / c["file"], c["category"]) for c in json.loads((folder / "labels.json").read_text())]
    started, ids, upload_ms = time.time(), {}, []
    for path, category in files:
        before = time.perf_counter()
        response = client.post("/documents/upload", files={"files": (path.name, path.read_bytes())})
        upload_ms.append((time.perf_counter() - before) * 1000)
        ids[response.json()["documents"][0]["id"]] = category
    states, pending = {}, set(ids)
    while pending:
        for document in list(pending):
            state = client.get(f"/documents/{document}/status").json()
            if state["status"] in ("COMPLETED", "NEEDS_REVIEW", "FAILED"):
                states[document] = state
                pending.discard(document)
        time.sleep(0.3)
    elapsed = time.time() - started
    seconds = []
    for document, state in states.items():
        times = [datetime.fromisoformat(h["created_at"].replace("Z", "+00:00")) for h in state["history"]
                 if h["stage"] in ("upload", "validation", "extraction", "ai")]
        seconds.append((max(times) - min(times)).total_seconds())
    seconds.sort()
    eligible = [s for d, s in states.items() if ids[d] != "corrupted"]
    result = {
        "files": len(files), "eligible_files": len(eligible),
        "completed": sum(s["status"] == "COMPLETED" for s in eligible),
        "needs_review": sum(s["status"] == "NEEDS_REVIEW" for s in eligible),
        "failed": sum(s["status"] == "FAILED" for s in eligible),
        "corrupted_rejected_as_failed": sum(s["status"] == "FAILED" for d, s in states.items() if ids[d] == "corrupted"),
        "batch_wall_clock_seconds": round(elapsed, 1),
        "documents_per_minute": round(60 * len(files) / elapsed, 1),
        "upload_request_ms": {"median": round(statistics.median(upload_ms), 1), "max": round(max(upload_ms), 1)},
        "upload_to_result_seconds": {"mean": round(statistics.mean(seconds), 2), "median": round(statistics.median(seconds), 2),
                                     "p95": round(seconds[int(0.95 * (len(seconds) - 1))], 2), "max": round(seconds[-1], 2)},
    }
    result["success_rate_percent"] = round(100 * (result["completed"] + result["needs_review"]) / len(eligible), 2)
    result["failure_rate_percent"] = round(100 * result["failed"] / len(eligible), 2)
    (HERE / "results_api.json").write_text(json.dumps(result, indent=1))
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
