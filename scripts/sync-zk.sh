#!/usr/bin/env bash
# Copy compiled circuits + proving keys into the web app (single source used by browser, node scripts and tests).
set -euo pipefail
cd "$(dirname "$0")/.."
for c in deposit withdraw open close liquidate merge; do
  cp circuits/artifacts/${c}_js/${c}.wasm web/public/zk/
  cp circuits/keys/${c}.zkey web/public/zk/
done
node scripts/export-vks.mjs
