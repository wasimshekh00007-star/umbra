#!/usr/bin/env bash
# Keeps the Umbra price relayer and keeper bot alive. Run with: nohup scripts/watchdog.sh >/dev/null 2>&1 &
cd "$(dirname "$0")/.."
LOGDIR=${LOGDIR:-/workspace/umbra-private}
while true; do
  pgrep -f "node scripts/relayer.mjs" >/dev/null || { echo "$(date -Is) starting relayer" >> "$LOGDIR/watchdog.log"; nohup node scripts/relayer.mjs >> "$LOGDIR/relayer.log" 2>&1 & }
  pgrep -f "node scripts/keeper.mjs" >/dev/null || { echo "$(date -Is) starting keeper" >> "$LOGDIR/watchdog.log"; nohup node scripts/keeper.mjs >> "$LOGDIR/keeper.log" 2>&1 & }
  sleep 30
done
