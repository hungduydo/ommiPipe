#!/usr/bin/env bash
# Sets the 30-day expiry (D21) on the backup bucket and prints it back.
#   apply-lifecycle.sh [--create-bucket]   (--create-bucket is for local MinIO; the R2 bucket is made by the owner)
source "$(dirname "$0")/common.sh"
if [ "${1:-}" = "--create-bucket" ] && ! s3 s3api head-bucket --bucket "$BACKUP_BUCKET" 2>/dev/null; then
  s3 s3api create-bucket --bucket "$BACKUP_BUCKET" >/dev/null
  log info "created bucket $BACKUP_BUCKET"
fi
s3 s3api put-bucket-lifecycle-configuration --bucket "$BACKUP_BUCKET" \
  --lifecycle-configuration "file://$(dirname "$0")/lifecycle.json"
s3 s3api get-bucket-lifecycle-configuration --bucket "$BACKUP_BUCKET"
