#!/usr/bin/env bash
# Restore a backup into TARGET_DATABASE_URL (an empty database on the second machine).
#   restore.sh [latest | <object key>] [--allow-stale]
# Needs BACKUP_AGE_IDENTITY_FILE (the age private key). Fails when the backup is older than
# BACKUP_MAX_AGE_HOURS (default 24, the RPO in D21) unless --allow-stale is given.
source "$(dirname "$0")/common.sh"
: "${TARGET_DATABASE_URL:?set TARGET_DATABASE_URL}"
: "${BACKUP_AGE_IDENTITY_FILE:?set BACKUP_AGE_IDENTITY_FILE (path to the age private key)}"
max_age_h="${BACKUP_MAX_AGE_HOURS:-24}"

which="${1:-latest}"
allow_stale=false
[ "${2:-}" = "--allow-stale" ] && allow_stale=true

if [ "$which" = "latest" ]; then
  # Keys sort by time because the path and file name are UTC timestamps.
  key="$(s3 s3 ls --recursive "s3://$BACKUP_BUCKET/$BACKUP_PREFIX/" | awk '{print $4}' | grep '\.dump\.age$' | sort | tail -n 1 || true)"
  [ -n "$key" ] || { log error "no backups under s3://$BACKUP_BUCKET/$BACKUP_PREFIX/"; exit 1; }
else
  key="$which"
fi

stamp="$(basename "$key" .dump.age)"; stamp="${stamp#nuoikenh-}"
taken="$(date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z" +%s)"
age_h=$(( ($(date -u +%s) - taken) / 3600 ))
if [ "$age_h" -ge "$max_age_h" ] && [ "$allow_stale" != true ]; then
  log error "newest backup $key is ${age_h} h old (limit ${max_age_h} h); pass --allow-stale to restore it anyway"
  exit 2
fi

# Stream download → decrypt → restore: neither the decrypted nor the encrypted dump touches the disk.
# pipefail (common.sh) fails the restore if any stage fails, e.g. a wrong key or a truncated object.
s3 s3 cp --only-show-errors "s3://$BACKUP_BUCKET/$key" - \
  | age -d -i "$BACKUP_AGE_IDENTITY_FILE" \
  | pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --dbname="$TARGET_DATABASE_URL"
log info "restored $key (taken ${age_h} h ago) into the target database"
