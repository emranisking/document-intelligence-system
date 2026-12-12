# REST API

Base `http://localhost:3001/api` (or `http://localhost:3000/api` through the web app).
Authenticate with `POST /auth/login`, then send `Authorization: Bearer <token>`.

| Method | Path | Purpose | Role |
|---|---|---|---|
| POST | `/auth/login` `{email,password}` | Sign in | public |
| POST | `/auth/logout` · GET `/auth/me` | Session | |
| POST | `/users` `{email,password,role}` | Create a user | admin |
| POST | `/documents/upload` multipart `files[]` | Upload; 202 with a result per file | admin, reviewer |
| GET | `/documents?status=&page=&pageSize=` | List | any |
| GET | `/documents/stats` | Counts for the dashboard | any |
| GET | `/documents/:id` | Metadata | any |
| GET | `/documents/:id/status` | Processing status and history | any |
| GET | `/documents/:id/results?page=&pageSize=` | Invoices, evidence, errors, corrections, comparisons | any |
| GET | `/documents/:id/pages` · `/documents/:id/file` | Extracted text · original | any |
| GET | `/documents/search` | `q`, `mode=keyword\|semantic\|hybrid`, `invoiceNumber`, `supplier`, `customer`, `dateFrom`, `dateTo`, `currency`, `minTotal`, `maxTotal`, `status`, `fileType` | any |
| PATCH | `/documents/:id/corrections` `{invoiceId?,revision?,changes}` | Correct values and re-validate | admin, reviewer |
| POST | `/invoices/:id/approve` | Accept an invoice as it is | admin, reviewer |
| POST | `/documents/:id/reprocess` | Retry a failed job | admin, reviewer |
| GET | `/comparisons` · POST `/comparisons` `{documentA,documentB}` | Cross-document verification | any |
| GET | `/health` | Database, Redis, processing | public |
| GET | `/metrics` | Prometheus text | admin |

Upload limits: 50 MB per file, 20 files per request (the web app sends one file per request).

## Example

```bash
TOKEN=$(curl -s localhost:3001/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"ChangeMe123!"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
curl -s localhost:3001/api/documents/upload -H "Authorization: Bearer $TOKEN" \
  -F files=@samples/01-software-invoice.pdf -F files=@samples/06-finance-ledger.xlsx
```
