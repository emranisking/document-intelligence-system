#!/bin/sh
# Empties the database, queue and local file storage used for demos. Usage: scripts/reset_demo.sh "$DATABASE_URL"
set -e
psql "${1:-postgres://docintel:docintel@localhost:5432/docintel}" -qc \
  "TRUNCATE documents, invoices, document_comparisons, document_chunks, outbox_events, processing_history CASCADE"
