"""Processing service HTTP endpoints, including embeddings."""
from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)


def test_parse_extract_validate_roundtrip(invoice_pdf):
    parsed = client.post("/internal/parse", files={"file": ("a.pdf", invoice_pdf)}).json()
    records = client.post("/internal/extract", json=parsed).json()["records"]
    assert client.post("/internal/validate", json={"records": records}).json()["results"] == [[]]


def test_errors_are_structured():
    response = client.post("/internal/parse", files={"file": ("a.pdf", b"junk")})
    assert response.status_code == 422 and response.json()["code"] == "CORRUPTED_FILE"


def test_token_is_enforced(monkeypatch):
    monkeypatch.setattr(settings, "internal_token", "secret")
    assert client.post("/internal/embed", json={"texts": ["x"]}).status_code == 401
    ok = client.post("/internal/embed", json={"texts": ["x"]}, headers={"X-Internal-Token": "secret"})
    assert ok.status_code == 200


def test_embeddings_capture_meaning():
    texts = ["Programming and application development services", "Office chairs and desks"]
    vectors = client.post("/internal/embed", json={"texts": texts + ["software engineering work"]}).json()["vectors"]
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    assert len(vectors[0]) == 384
    assert dot(vectors[2], vectors[0]) > dot(vectors[2], vectors[1]) + 0.1
