#!/bin/bash
# Run everything locally without Docker. Needs PostgreSQL (with pgvector), Redis, Tesseract, Python 3.12+, Node 22.
# Usage: scripts/dev.sh        Stop with Ctrl+C.
set -e
cd "$(dirname "$0")/.."
[ -f .env.local ] && set -a && . ./.env.local && set +a
export INTERNAL_TOKEN="${INTERNAL_TOKEN:-dev-internal-token}"

[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -q -r processing/requirements.txt
python scripts/fetch_models.py
[ -d backend/node_modules ] || (cd backend && npm ci)
[ -d frontend/node_modules ] || (cd frontend && npm ci)
(cd backend && npm run build)
(cd frontend && npm run build)

trap 'kill 0' EXIT
(cd processing && exec uvicorn app.main:app --port 8000) &
(cd backend && exec node dist/main.js) &
(cd frontend && exec npm start) &
wait
