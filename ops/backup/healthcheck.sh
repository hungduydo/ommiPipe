#!/usr/bin/env bash
# Healthy when the last successful backup is younger than 26 h (24 h RPO + slack).
last="$(cat "${BACKUP_STATE_DIR:-/state}/last-success" 2>/dev/null || echo 0)"
[ $(( $(date -u +%s) - last )) -lt $(( 26 * 3600 )) ]
