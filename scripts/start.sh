#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f .venv/bin/python ]; then
  python3 -m venv .venv
fi
if [ ! -f .venv/.go-coach-installed ]; then
  .venv/bin/python -m pip install -r backend/requirements.txt
  touch .venv/.go-coach-installed
fi
if [ ! -f .env ]; then
  cp .env.example .env
fi
exec .venv/bin/python scripts/run.py "$@"
