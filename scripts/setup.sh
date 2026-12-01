#!/usr/bin/env bash
# Create a private .env and a private data directory.
# Safe to re-run: an existing .env is never overwritten or printed.

set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v openssl >/dev/null 2>&1; then
  echo "openssl is required to generate BRIDGE_TOKEN." >&2
  exit 1
fi

if [[ ! -f .env.example ]]; then
  echo ".env.example is missing." >&2
  exit 1
fi

if [[ -f .env ]]; then
  echo ".env already exists; leaving it unchanged."
else
  token="$(openssl rand -hex 32)"
  umask 077
  sed "s/^BRIDGE_TOKEN=.*/BRIDGE_TOKEN=${token}/" .env.example > .env
  chmod 600 .env
  echo "Wrote .env (mode 600) with a new BRIDGE_TOKEN."
  echo "Fill in GROKBOT_WEBHOOK_URL and GROKBOT_WEBHOOK_SECRET before starting."
fi

mkdir -p data
chmod 700 data
echo "data/ is ready (mode 700)."
echo "Next: npm install && npm run login && npm run build && npm start"
