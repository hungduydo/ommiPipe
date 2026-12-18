#!/usr/bin/env bash
# Restore a backup into TARGET_DATABASE_URL (an empty database on the second machine), logged in as the
# same owner role as the source (POSTGRES_USER), a superuser. To restore again, drop and recreate the
# database first; the roles stay (they are cluster-wide) and roles.sql leaves them as they are.
#   restore.sh [latest | <object key>] [--allow-stale]
# Exit codes: 1 error, 2 backup too old, 3 pre-check failed (target untouched), including a backup whose
# table of contents can't be read (wrong age key, truncated or corrupt object).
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

# Stream download → decrypt (→ restore): neither the decrypted nor the encrypted dump touches the disk.
# pipefail (common.sh) fails the step if any stage fails, e.g. a wrong key or a truncated object.
fetch() { s3 s3 cp --only-show-errors "s3://$BACKUP_BUCKET/$key" - | age -d -i "$BACKUP_AGE_IDENTITY_FILE"; }

# 1. Pre-check, read-only (nuoikenh#79, TL ruling on AC7): the target is left untouched when it fails.
#    The dump's table of contents names the owner of every object. Apart from pg_database_owner, app,
#    app_rw and directus_rw (Directus's own tables, nuoikenh#89) there must be exactly one owner, and it must be the target login, a superuser: that role
#    runs the restore and gives objects back to app_rw. A backup with no grants (ACL entries) was taken
#    with --no-privileges before nuoikenh#79; pg_dump keeps owners in a custom-format dump anyway, so the
#    missing grants are what identify it.
#    pg_restore --list reads only the table of contents and exits. `cat` drains the rest of the stream, or
#    the download and age would write into a closed pipe and die with SIGPIPE once the dump outgrows the
#    pipe buffer (exit 141; nuoikenh#90). pg_restore's own result is kept, and pipefail still fails the
#    pipeline when s3, age or pg_restore fail, so a wrong key, a truncated object or a signal never passes.
list_toc() { pg_restore --list; local rc=$?; cat >/dev/null; return "$rc"; }
if ! toc="$(fetch | list_toc)"; then
  log error "could not read the backup's table of contents (wrong age key, truncated or corrupt object); nothing was changed"
  exit 3
fi
if ! grep -qE '^[0-9]+; [0-9]+ [0-9]+ ACL ' <<<"$toc"; then
  log error "backup $key has no grants: it was taken before nuoikenh#79 and is not restorable (runbook §6). Nothing was changed."
  exit 3
fi
# Entries with no owner (an extension and a comment on it) end in an empty owner field, a trailing space.
owners="$(grep -vE '^;|^$| $' <<<"$toc" | awk '{print $NF}' | grep -vxE 'pg_database_owner|app|app_rw|directus_rw' | sort -u | paste -sd ' ' -)"
read -r target_user target_super <<<"$(psql -X -tA -F ' ' --dbname="$TARGET_DATABASE_URL" -c "select current_user, rolsuper from pg_roles where rolname = current_user")"
if [ "$owners" != "$target_user" ]; then
  log error "backup owner is ${owners:-none}, target login is $target_user; the names must match (runbook §6). Nothing was changed: drop the target and start again with the right POSTGRES_USER."
  exit 3
fi
if [ "$target_super" != "t" ]; then
  log error "target login $target_user is not a superuser; the restore must run as the owner role, a superuser (runbook §6). Nothing was changed."
  exit 3
fi
# The target database must be empty. pg_restore --clean cannot clean an earlier restore: it fails on the
# inherited keys of pg-boss's partitioned tables and leaves the target half restored.
objects="$(psql -X -tA --dbname="$TARGET_DATABASE_URL" -c "
  select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%')
       + (select count(*) from pg_namespace where nspname not in ('public', 'pg_catalog', 'information_schema') and nspname not like 'pg\_%')")"
if [ "$objects" != "0" ]; then
  log error "target database is not empty ($objects tables, schemas or other relations); restore into an empty database (runbook §6). Nothing was changed."
  exit 3
fi

# 2. The roles the dump's owners and grants name (cluster-wide, so pg_dump never carries them).
psql -X -q -v ON_ERROR_STOP=1 --dbname="$TARGET_DATABASE_URL" -f "$(dirname "$0")/roles.sql"

# 3. The restore itself, into the empty database, keeping owners and grants. One transaction: a failure
#    part-way leaves the database empty again, so the restore can simply be retried.
fetch | pg_restore --single-transaction --exit-on-error --dbname="$TARGET_DATABASE_URL"
log info "restored $key (taken ${age_h} h ago) into the target database with its owners and grants; run migrate next (runbook §6 step 5)"
