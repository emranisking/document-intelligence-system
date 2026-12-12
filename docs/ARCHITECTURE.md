# Architecture

![Architecture](diagrams/architecture.png)

```mermaid
flowchart TB
  U([Employee browser]) -->|HTTPS| FE[Next.js frontend<br/>proxies /api]
  FE --> API[NestJS API<br/>auth, upload, results, search, corrections]
  API --> PG[(PostgreSQL + pgvector<br/>records, audit, outbox, vectors)]
  API --> OBJ[(Original files<br/>MinIO / local disk)]
  PG -->|outbox publisher| R[(Redis / BullMQ)]
  subgraph W[NestJS workers, scalable separately]
    Q1[extraction] --> Q2[ai] --> Q3[validation] --> Q4[indexing]
  end
  R --> W
  W --> PG
  W --> OBJ
  W -->|internal HTTP + token| PY
  API -->|embed search query| PY
  subgraph PY[Python processing service, stateless]
    P1[parsers<br/>PyMuPDF, openpyxl, xlrd, csv]
    P2[OCR<br/>OpenCV + Tesseract]
    P3[extractor<br/>rules or LLM + grounding check]
    P4[validation and comparison<br/>Decimal arithmetic]
    P5[embeddings<br/>MiniLM, local]
  end
  P3 -.->|optional| LLM{{LLM API}}
```

## Document lifecycle

```
QUEUED → EXTRACTING_TEXT → EXTRACTING_DATA → VALIDATING_DATA → COMPLETED | NEEDS_REVIEW
                     any stage → FAILED → (reprocess) → QUEUED
```
Semantic indexing runs afterwards with its own `index_status`, so a search problem never hides an extracted invoice.

## Reliability

| Risk | Handling |
|---|---|
| Crash between database write and queue publish | Transactional outbox: the event is committed with the state change and marked published only after Redis accepts it |
| Job delivered twice | Job id `document_stage_vN`; each stage runs only for the current version and expected status, and commits under a row lock |
| Temporary failure (service down, timeout, 429, 5xx) | BullMQ retries with exponential backoff (3 attempts) |
| Permanent failure (corrupted, encrypted, unsupported) | No retry; reason stored and shown; manual reprocess |
| Two copies of an invoice processed at once | Per-tenant advisory lock during validation |
| Two reviewers editing | `revision` check returns HTTP 409 |

## Scaling

OCR, model calls, validation and indexing have separate queues with their own concurrency (`*_CONCURRENCY`).
API and workers are the same image with `APP_ROLE=api|worker`; workers and the Python service are stateless and can be replicated.
PDF pages are processed one at a time, and only pages without a text layer are OCRed.

## Extraction design

1. Parsers and OCR produce page text that keeps the visual layout.
2. Spreadsheet registers (a header row with invoice number and amounts) are mapped by column, with no model.
3. Multi-invoice files are split where the invoice number changes.
4. The extractor is pluggable: `rules` (offline) or an LLM with a strict JSON schema.
5. LLM output is **grounded**: a value not found in the document text is discarded and the field marked uncertain.
6. Arithmetic, required fields, duplicates and cross-checks are deterministic code. No model decides whether figures add up.

## Security

Authentication (httpOnly SameSite=Strict cookie or Bearer), roles admin/reviewer/viewer, tenant scoping on every query,
bcrypt passwords, login and API rate limits, extension + file signature checks, size/page/row/pixel limits, zip-bomb check,
parameterized SQL, internal service token, secrets required from the environment in production, no document contents in logs,
document text delimited and declared untrusted in the LLM prompt, and the model is given no tools that act.

**Not done:** antivirus scanning, TLS termination (put a reverse proxy in front and set `SECURE_COOKIES=true`),
encryption at rest (use encrypted volumes), PostgreSQL row level security, token revocation.
Behind the Next.js proxy the rate limit is shared by all users of that proxy.

## Where this differs from the proposed architecture, and why

| Proposed | Built | Reason |
|---|---|---|
| Presigned direct-to-storage upload | Upload through the API, streamed to disk | One upload API to secure and validate; storage can stay private |
| Python queue workers | BullMQ workers in NestJS calling Python over HTTP | One owner for state and retries; Python stays stateless |
| Eight queues | Four | Comparison belongs to validation; retries are a BullMQ feature, not a queue |
| Prisma / TypeORM | SQL migrations with `pg` | pgvector, full-text and locking are clearer in SQL |
| PaddleOCR | Tesseract with OpenCV clean-up | Small, offline, includes Bangla; measured results are in EVALUATION.md |
| Hosted embedding model | Local all-MiniLM-L6-v2 | Semantic search works without an API key and no text leaves the server |
| OpenTelemetry, Prometheus, Grafana | Structured request logs, `/api/metrics`, processing history | Enough to diagnose at this size |
