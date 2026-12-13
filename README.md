# DocIntel: AI-Powered Document Intelligence System

Reads invoices and receipts from PDF, scanned PDF, JPG, PNG, TIFF, XLSX, XLS and CSV files; extracts the financial fields;
checks the arithmetic, duplicates and cross-document consistency; and makes everything searchable by keyword and by meaning.

![Dashboard](deliverables/screenshots/02-dashboard.png)

**Stack:** Next.js · NestJS · BullMQ/Redis · Python (FastAPI, PyMuPDF, OpenCV, Tesseract) · PostgreSQL + pgvector · MinIO or local disk.

| Folder | Contents |
|---|---|
| `backend/` | NestJS REST API and queue workers, SQL migrations, end-to-end tests |
| `processing/` | Python parsing, OCR, extraction, validation, embeddings; tests; labelled datasets and evaluation |
| `frontend/` | Next.js web app |
| `docs/` | Architecture, database schema, API, evaluation report, test results, AI disclosure, requirement checklist |
| `deliverables/` | Recorded walkthrough (`walkthrough.mp4`) and screenshots |
| `samples/` | Eight documents to try |

## Run with Docker

```bash
free model visit https://openrouter.ai/ -> collect your api key. Put api key in to the env
or you can use chatgpt or claude api key
cp .env.example .env      # change every secret
docker compose up --build
```
Open http://localhost:3000 and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`, then upload the files in `samples/`.
The first build downloads a 23 MB embedding model from the npm registry (checksum verified).

> The Compose file and Dockerfiles pass `docker compose config` but have **not been built or run**: the machine used for
> development had no Docker daemon. Everything else in this README was run with the local setup below.

## Run locally

Needs: PostgreSQL 16 with [pgvector](https://github.com/pgvector/pgvector), Redis 7, Tesseract 5 (`eng`, `osd`; `ben` for Bangla),
Python 3.12+ (3.13 used), Node 22.

```bash
# Ubuntu: sudo apt install postgresql-16-pgvector redis-server tesseract-ocr tesseract-ocr-ben
sudo -u postgres psql -c "CREATE ROLE docintel LOGIN PASSWORD 'docintel'"
sudo -u postgres createdb -O docintel docintel
sudo -u postgres psql -d docintel -c "CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;"

scripts/dev.sh            # installs, builds and starts all services
```
Web app http://localhost:3000, API http://localhost:3001/api. Development login: `admin@example.com` / `ChangeMe123!`.

## Turn on LLM extraction

The default `LLM_PROVIDER=rules` works offline, but only understands common invoice wording: it scored
99.7% on layouts it was built with and **67.7% on unfamiliar ones** ([evaluation](docs/EVALUATION.md)).
For real supplier invoices, configure a model (in `.env`, or `.env.local` for `scripts/dev.sh`):

```bash
LLM_PROVIDER=openai        # or anthropic
LLM_API_KEY=sk-...
LLM_MODEL=                 # default: gpt-4o-mini / claude-haiku-5-5
LLM_BASE_URL=              # for OpenAI compatible servers such as Ollama or vLLM
```
The provider integrations are tested against stubbed responses only; they have not been run against a live model.
Invoice text is sent to the provider you choose, so check its data handling terms first.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL`, `REDIS_URL`, `PROCESSING_URL` | localhost | Connections |
| `JWT_SECRET`, `ADMIN_PASSWORD`, `INTERNAL_TOKEN` | dev values | Required when `NODE_ENV=production` (the first two) |
| `APP_ROLE` | `all` | `api`, `worker` or `all` |
| `STORAGE_DRIVER` | `local` | `s3` for MinIO (`S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`) |
| `EXTRACTION_CONCURRENCY`, `AI_CONCURRENCY` … | 2, 4 | Workers per queue |
| `OCR_LANG`, `DATE_ORDER`, `AMOUNT_TOLERANCE` | `eng`, `DMY`, `0.05` | Processing rules |
| `MAX_FILE_MB`, `MAX_PDF_PAGES`, `MAX_SHEET_ROWS` | 50, 1500, 50000 | Limits |

## Tests and evaluation

Run from the repository root after `scripts/dev.sh` has created `.venv`.

```bash
. .venv/bin/activate
pip install -r processing/requirements-dev.txt
(cd processing && python -m pytest)                      # 66 tests: parsing, OCR, spreadsheets, extraction, validation

sudo -u postgres createdb -O docintel docintel_test      # the end-to-end tests WIPE this database
sudo -u postgres psql -d docintel_test -c "CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;"
(cd backend && PYTHON=$(which python) npm test)          # 17 tests: API, queues, failures, search, S3 storage

(cd processing && python -m eval.generate dev && python -m eval.generate holdout)   # rebuild the labelled documents first
(cd processing && python -m eval.evaluate dev holdout)   # accuracy and timing
(cd processing && python -m eval.ocr_eval)               # OCR error rates
(cd processing && python -m eval.api_benchmark)          # through the running system
```
Saved results: [`docs/test-results/`](docs/test-results) and `processing/eval/results_*.json`.

## Documentation

[Architecture](docs/ARCHITECTURE.md) · [Database](docs/DATABASE.md) · [API](docs/API.md) · [Evaluation](docs/EVALUATION.md) ·
[AI prompts and disclosure](docs/AI_DISCLOSURE.md) · [Requirement checklist](docs/REQUIREMENTS_CHECKLIST.md)

## Known limitations

- Offline extraction is weak on unfamiliar layouts; use an LLM provider.
- One PDF is split into invoices only where the invoice number changes.
- Handwriting is not supported. Very poor scans lose some characters and are sent to review.
- No antivirus scan, TLS termination or token revocation (see [security notes](docs/ARCHITECTURE.md#security)).
