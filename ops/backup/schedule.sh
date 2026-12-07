#!/usr/bin/env bash
# Keeps the last successful backup younger than 23 h. Checks every BACKUP_CHECK_SECONDS (900), so a
# laptop that slept through the night backs up soon after it wakes. A failed run is retried at the
# next check; the container health check turns unhealthy when the last success is older than 26 h.
set -uo pipefail
STATE_DIR="${BACKUP_STATE_DIR:-/state}"
every="${BACKUP_CHECK_SECONDS:-900}"
while true; do
  last="$(cat "$STATE_DIR/last-success" 2>/dev/null || echo 0)"
  if [ $(( $(date -u +%s) - last )) -ge $(( 23 * 3600 )) ]; then
    backup.sh || printf '{"time":"%s","service":"backup","level":"error","msg":"backup failed; retrying at the next check"}\n' "$(date -u +%FT%TZ)"
  fi
  sleep "$every"
done
