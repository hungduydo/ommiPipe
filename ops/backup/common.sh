# shellcheck shell=bash
# Shared settings for backup.sh, restore.sh, apply-lifecycle.sh. Sourced, not run.
set -euo pipefail

: "${BACKUP_BUCKET:?set BACKUP_BUCKET (the private R2 bucket, or the MinIO bucket locally)}"
: "${BACKUP_S3_ENDPOINT:?set BACKUP_S3_ENDPOINT (https://<account>.r2.cloudflarestorage.com, or http://minio:9000)}"
: "${AWS_ACCESS_KEY_ID:?set AWS_ACCESS_KEY_ID}"
: "${AWS_SECRET_ACCESS_KEY:?set AWS_SECRET_ACCESS_KEY}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"
BACKUP_PREFIX="${BACKUP_PREFIX:-postgres}"
STATE_DIR="${BACKUP_STATE_DIR:-/state}"

s3() { aws --endpoint-url "$BACKUP_S3_ENDPOINT" "$@"; }
log() { printf '{"time":"%s","service":"backup","level":"%s","msg":"%s"}\n' "$(date -u +%FT%TZ)" "$1" "$2"; }
