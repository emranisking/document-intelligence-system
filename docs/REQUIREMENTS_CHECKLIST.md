# Requirement checklist

✅ implemented and verified · ⚠️ implemented with a stated gap

| Requirement | Status | Where / how verified |
|---|---|---|
| PDF, JPG, PNG, TIFF, XLSX, XLS, CSV | ✅ | `app/parsers.py`; pytest per format |
| Digital text extraction and OCR for scans and images | ✅ | per page detection; `test_processing.py` |
| Multi-page PDFs, multiple sheets | ✅ | tests; 1,000-page run |
| Poor image quality | ✅ | deskew, rotation, denoise, shadow removal; `ocr_eval` |
| Corrupted files, multiple uploads | ✅ | each file fails alone; end-to-end tests |
| Nine invoice fields including line items, JSON | ✅ | `/documents/:id/results` |
| Missing and uncertain values, nothing invented | ✅ | null + status; grounding check for LLM output |
| AI extraction with an LLM API | ⚠️ | OpenAI and Anthropic providers, tested with stubs only; default is offline rules |
| Missing field, numeric, duplicate, subtotal, tax, line, total checks | ✅ | `app/validation.py`, `records.service.ts` |
| Manual review flag and access | ✅ | "Needs review" status and filter |
| PDF↔PDF and PDF↔Excel verification | ✅ | automatic on matching invoice numbers, and on demand |
| Six API capabilities | ✅ | `docs/API.md`; end-to-end tests |
| Background OCR and AI processing | ✅ | BullMQ queues with retries |
| Store metadata, text, results, errors, history | ✅ | `docs/DATABASE.md` |
| Keyword search and semantic search | ✅ | full text + filters; pgvector |
| React/Next.js: upload, progress, inspect, errors, corrections, search | ✅ | walkthrough video |
| Automated tests for the seven categories | ✅ | 66 pytest + 17 Jest; `docs/test-results/`. The web app has no unit tests; it was exercised by the walkthrough script |
| Labelled dataset and four metrics, measured | ⚠️ | synthetic data; rules mode only, LLM accuracy not measured |
| Performance, scalability, reliability, security | ⚠️ | measured single runs, separate queues; no load test; security gaps listed in ARCHITECTURE.md |
| Git repository, README, setup | ✅ | this repository (push to GitHub/GitLab to submit) |
| Architecture diagram and database schema | ✅ | `docs/` |
| Working backend and frontend | ✅ | local setup; ⚠️ Docker images not built |
| Recorded walkthrough | ✅ | `deliverables/walkthrough.mp4` (captions, no voice) |
| AI prompts and disclosure | ✅ | `docs/AI_DISCLOSURE.md` |
