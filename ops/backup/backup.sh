#!/usr/bin/env bash
# One backup: pg_dump (custom format) piped straight into age, so no plaintext dump touches disk,
# then upload to s3://$BACKUP_BUCKET/$BACKUP_PREFIX/YYYY/MM/DD/nuoikenh-<UTC>.dump.age.
# Needs DATABASE_URL and BACKUP_AGE_RECIPIENTS (one or more age public keys, space separated).
source "$(dirname "$0")/common.sh"
: "${DATABASE_URL:?set DATABASE_URL}"
: "${BACKUP_AGE_RECIPIENTS:?set BACKUP_AGE_RECIPIENTS (age public keys; the private key stays off this machine)}"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
key="$BACKUP_PREFIX/$(date -u +%Y/%m/%d)/nuoikenh-$stamp.dump.age"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

recipients=()
for r in $BACKUP_AGE_RECIPIENTS; do recipients+=(-r "$r"); done

# Owners and grants are kept (nuoikenh#79): the restored database must give `app` and `app_rw` the same
# rights, and `pgboss` the same owner. Run as the owner role (a superuser in Compose), which can read
# every schema, `pgboss` included.
pg_dump --format=custom --dbname="$DATABASE_URL" | age "${recipients[@]}" -o "$work/dump.age"
size="$(stat -c %s "$work/dump.age")"
[ "$size" -gt 0 ] || { log error "empty backup file"; exit 1; }

s3 s3 cp --only-show-errors "$work/dump.age" "s3://$BACKUP_BUCKET/$key"
remote="$(s3 s3api head-object --bucket "$BACKUP_BUCKET" --key "$key" --query ContentLength --output text)"
[ "$remote" = "$size" ] || { log error "uploaded size $remote != local size $size for $key"; exit 1; }

mkdir -p "$STATE_DIR"
date -u +%s > "$STATE_DIR/last-success"
log info "backup uploaded: s3://$BACKUP_BUCKET/$key ($size bytes)"
