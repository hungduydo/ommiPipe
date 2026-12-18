#!/usr/bin/env bash
# End-to-end check of backup and restore (nuoikenh#72, extended by nuoikenh#79 AC1–AC8), run from any
# directory. It uses its own Compose project and ports, so it never touches the default local stack:
#   source: migrations, the vector extension (with a comment), one audit row, one marker row, one pg-boss
#   job sent as app_rw
#   → encrypted backup to MinIO → restore into a fresh Postgres ("second machine", same owner name)
#   → AC1 roles, grants and rows (with nuoikenh#86's connector_rw grants, and nuoikenh#89 AC8: directus_rw, its
#     grants and a directus_* table it owns) · AC2 migrate · AC3 app_rw cannot update audit_log, can insert
#   · AC4 pgboss owned by app_rw · AC5 pg-boss starts as app_rw and finds the job
#   → a restore into the now non-empty database is refused (exit 3) and changes nothing
#   → AC6 same cluster (roles already there), database dropped and created again: restore, same checks
#   → AC7 a target with another owner name: restore.sh stops (exit 3) and leaves it untouched
#   → nuoikenh#90 AC1: ≥ 10 MiB of incompressible rows, a second backup far above the 64 KiB pipe buffer:
#     the pre-check passes (no SIGPIPE, no exit 141), the restore exits 0, the rows match, and the restore
#     container writes no file at all (so no plaintext dump)
#   → nuoikenh#90 AC3: a wrong age key and a truncated object each stop the pre-check with exit 3, no
#     success message, and a fresh target is left untouched (no tables, no roles)
#   → the 30-day lifecycle rule is on the bucket.
# Exits 0 only if every check passes. Cleans up after itself.
set -euo pipefail
cd "$(dirname "$0")/../.."

export COMPOSE_PROJECT_NAME=nk-roundtrip
export POSTGRES_HOST_PORT=55490 API_HOST_PORT=33390 MINIO_HOST_PORT=59090 MINIO_CONSOLE_HOST_PORT=59091
export APP_DB_PASSWORD=roundtrip-only-app-pw CONNECTOR_DB_PASSWORD=roundtrip-only-connector-pw DIRECTUS_DB_PASSWORD=roundtrip-only-directus-pw # throwaway test values
compose=(docker compose --profile backup)
network="${COMPOSE_PROJECT_NAME}_default"
target=nk-roundtrip-target
other=nk-roundtrip-other-owner
untouched=nk-roundtrip-untouched
keys="$(mktemp -d)"
wrong_keys="$(mktemp -d)"
cleanup() {
  docker rm -f "$target" "$other" "$untouched" >/dev/null 2>&1 || true
  "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$keys" "$wrong_keys"
}
trap cleanup EXIT

fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok: $*"; }
quiet() { "$@" >/dev/null 2>&1; }

# pg-boss as app_rw, the way the worker runs it (schema pgboss, which it must not create).
pgboss_js='
import { PgBoss } from "pg-boss";
const boss = new PgBoss({ connectionString: process.env.CHECK_URL, schema: "pgboss", createSchema: false, supervise: false, schedule: false });
boss.on("error", (e) => { console.error(e.message); process.exitCode = 1; });
await boss.start();
if (process.env.MODE === "send") {
  await boss.createQueue("backup.check");
  console.log(await boss.send("backup.check", { marker: process.env.MARKER }));
} else {
  const job = await boss.getJobById("backup.check", process.env.JOB_ID);
  if (job) console.log("found " + job.id); else { console.error("job not found"); process.exitCode = 1; }
}
await boss.stop({ graceful: false, timeout: 1000 });
'
pgboss() { # MODE URL [JOB_ID]
  "${compose[@]}" run --rm --no-deps -T -w /repo/apps/worker -e MODE="$1" -e CHECK_URL="$2" -e JOB_ID="${3:-}" -e MARKER="$marker" \
    worker node --input-type=module -e "$pgboss_js" 2>/dev/null | tail -n 1
}
start_target() { # NAME OWNER
  docker run -d --name "$1" --network "$network" -e POSTGRES_USER="$2" -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restored \
    pgvector/pgvector:0.8.7-pg16-bookworm >/dev/null
  until docker exec "$1" pg_isready -U "$2" -d restored >/dev/null 2>&1; do sleep 1; done
  sleep 1 # the image restarts the server once after init
  until docker exec "$1" pg_isready -U "$2" -d restored >/dev/null 2>&1; do sleep 1; done
}
restore() { # TARGET_URL
  "${compose[@]}" run --rm --no-deps -v "$keys:/keys:ro" -e BACKUP_AGE_IDENTITY_FILE=/keys/id.txt -e TARGET_DATABASE_URL="$1" \
    backup restore.sh latest
}
# restore.sh in a container that then lists every regular file written on its own filesystem during the
# run (temp and working directories included), one 'NEWFILE <path>' line each, and exits with restore.sh's
# code. A plaintext dump on disk would show up here.
restore_watched() { # TARGET_URL KEY_DIR OBJECT_KEY
  "${compose[@]}" run --rm --no-deps -v "$2:/keys:ro" -e BACKUP_AGE_IDENTITY_FILE=/keys/id.txt -e TARGET_DATABASE_URL="$1" \
    backup bash -c 'start="$(mktemp)"; restore.sh "$1"; rc=$?
      find / -xdev \( -path /proc -o -path /sys -o -path /dev \) -prune -o -type f -newer "$start" -print 2>/dev/null | sed "s/^/NEWFILE /"
      exit "$rc"' restore "$3"
}
q() { docker exec "$target" psql -U nuoikenh -d restored -XtAc "$1"; }
src() { "${compose[@]}" exec -T postgres psql -U nuoikenh -d nuoikenh -XtAc "$1"; }
migration_count="$(ls packages/db/migrations/*.sql | wc -l | tr -d ' ')"
as_directus_rw() { docker exec -e PGPASSWORD="$DIRECTUS_DB_PASSWORD" "$target" psql -h 127.0.0.1 -U directus_rw -d restored -XtA -v VERBOSITY=verbose -c "$1"; }
as_connector_rw() { docker exec -e PGPASSWORD="$CONNECTOR_DB_PASSWORD" "$target" psql -h 127.0.0.1 -U connector_rw -d restored -XtA -v VERBOSITY=verbose -c "$1"; }
as_app_rw() { docker exec -e PGPASSWORD="$APP_DB_PASSWORD" "$target" psql -h 127.0.0.1 -U app_rw -d restored -XtA -v VERBOSITY=verbose -c "$1"; }

# --- Source ---------------------------------------------------------------------------------------
"${compose[@]}" build backup migrate >/dev/null
"${compose[@]}" up -d --wait postgres minio >/dev/null
quiet "${compose[@]}" run --rm migrate || fail "migrate on the source"

docker run --rm -v "$keys:/k" --user "$(id -u):$(id -g)" nuoikenh-backup:local age-keygen -o /k/id.txt 2>/dev/null
chmod 644 "$keys/id.txt" # throwaway test key; the restore runs as the postgres user
recipient="$(grep -o 'age1[0-9a-z]*' "$keys/id.txt")"

marker="check-$(date -u +%s)"
"${compose[@]}" exec -T postgres psql -U nuoikenh -d nuoikenh -qXc \
  "create extension if not exists vector; comment on extension vector is 'pgvector, as the schema cards will use';
   create table backup_check (marker text primary key, at timestamptz default now()); insert into backup_check (marker) values ('$marker');
   create table directus_roundtrip (id serial primary key, marker text); alter table directus_roundtrip owner to directus_rw;
   insert into directus_roundtrip (marker) values ('$marker');
   insert into audit_log (actor_kind, actor, action, subject_type) values ('system', 'roundtrip', 'backup.check.$marker', 'test');"
job_id="$(pgboss send "postgres://app_rw:$APP_DB_PASSWORD@postgres:5432/nuoikenh")"
[[ "$job_id" =~ ^[0-9a-f-]{36}$ ]] || fail "could not send the pg-boss job as app_rw (got '$job_id')"
ok "source seeded: audit row, marker row, pg-boss job $job_id"

quiet "${compose[@]}" run --rm --no-deps backup apply-lifecycle.sh --create-bucket
"${compose[@]}" run --rm --no-deps -e BACKUP_AGE_RECIPIENTS="$recipient" backup backup.sh

# --- Restore into a fresh target with the same owner name ------------------------------------------
target_url="postgres://nuoikenh:restore@$target:5432/restored"
start_target "$target" nuoikenh
[ -z "$(q "select 1 from pg_roles where rolname in ('app', 'app_rw', 'connector', 'publisher', 'connector_rw', 'directus_rw')")" ] || fail "the fresh target already has the roles"

check_restored() { # ROUND
  local round="$1"
  [ "$(q "select string_agg(rolname || ':' || rolcanlogin || ':' || pg_has_role(rolname, 'app', 'member'), ' ' order by rolname) from pg_roles where rolname in ('app', 'app_rw')")" = "app:false:true app_rw:true:true" ] \
    || fail "AC1 ($round): roles app (NOLOGIN) and app_rw (LOGIN, in app)"
  [ "$(q "select concat_ws(' ', has_table_privilege('app', 'audit_log', 'SELECT')::text, has_table_privilege('app', 'audit_log', 'INSERT')::text, has_table_privilege('app', 'audit_log', 'UPDATE')::text, has_table_privilege('app', 'audit_log', 'DELETE')::text)")" = "true true false false" ] \
    || fail "AC1 ($round): app grants on audit_log are select and insert only"
  [ "$(q "select count(*) from audit_log where action = 'backup.check.$marker'")" = "1" ] || fail "AC1 ($round): the audit row"
  [ "$(q "select marker from backup_check where marker = '$marker'")" = "$marker" ] || fail "AC1 ($round): the marker row"
  [ "$(q "select extname from pg_extension where extname = 'vector'")" = "vector" ] || fail "AC1 ($round): the vector extension"
  [ "$(q "select string_agg(rolname || ':' || rolcanlogin || ':' || pg_has_role(rolname, 'connector', 'member'), ' ' order by rolname) from pg_roles where rolname in ('connector', 'connector_rw', 'publisher')")" = "connector:false:true connector_rw:true:true publisher:false:false" ] \
    || fail "AC1 ($round): roles connector, publisher (NOLOGIN) and connector_rw (LOGIN, in connector)"
  [ "$(q "select concat_ws(' ', has_function_privilege('connector_rw', 'decrypt_token(uuid)', 'EXECUTE')::text, has_function_privilege('app_rw', 'decrypt_token(uuid)', 'EXECUTE')::text, has_column_privilege('app_rw', 'channel_tokens', 'ciphertext', 'SELECT')::text, has_column_privilege('app_rw', 'channel_tokens', 'last_check_ok', 'SELECT')::text)")" = "true false false true" ] \
    || fail "AC1 ($round): connector_rw executes decrypt_token; app_rw neither executes it nor reads the ciphertext"
  got="$(q "select concat_ws(' ', rolcanlogin, rolsuper, pg_has_role(oid, 'app', 'member'), pg_has_role(oid, 'connector', 'member'), has_schema_privilege(oid, 'public', 'CREATE')) from pg_roles where rolname = 'directus_rw'")"
  [ "$got" = "t f t f t" ] \
    || fail "#89 AC8 ($round): directus_rw is a login in app, not a superuser or in connector, with CREATE on public (login, superuser, app, connector, create: '$got')"
  [ "$(q "select relowner::regrole::text || ' ' || (select marker from directus_roundtrip) from pg_class where relname = 'directus_roundtrip'")" = "directus_rw $marker" ] \
    || fail "#89 AC8 ($round): directus_roundtrip is owned by directus_rw with its row"
  [ "$(q "select count(*) from pg_class c, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname not like 'directus%' and has_table_privilege('app', c.oid, p) <> has_table_privilege('directus_rw', c.oid, p)")" = "0" ] \
    || fail "#89 AC8 ($round): directus_rw's table grants differ from app's"
  ok "AC1 ($round): roles, app grants (select, insert; no update, delete), connector_rw grants, directus_rw with app's grants and its own directus_* table, audit and marker rows and the vector extension restored"

  quiet "${compose[@]}" run --rm --no-deps -e DATABASE_URL="$target_url" migrate || fail "AC2 ($round): migrate on the restored database"
  [ "$(q "select count(*) from drizzle.__drizzle_migrations")" = "$migration_count" ] || fail "AC2 ($round): all $migration_count migrations recorded as applied"
  [ "$(as_connector_rw "select count(*) from decrypt_token(gen_random_uuid())")" = "0" ] || fail "AC2 ($round): connector_rw logs in and executes decrypt_token"
  [ "$(as_directus_rw "select current_user || ' ' || (select count(*) from directus_roundtrip)")" = "directus_rw 1" ] || fail "#89 AC8 ($round): directus_rw logs in and reads its table"
  ok "AC2 ($round): migrate exits 0 and sets the app_rw, connector_rw and directus_rw passwords"

  local denied
  denied="$(as_app_rw "update audit_log set action = 'tampered' where action = 'backup.check.$marker'" 2>&1 || true)"
  grep -q '42501' <<<"$denied" || fail "AC3 ($round): update as app_rw was not refused with 42501: $denied"
  [ "$(q "select count(*) from audit_log where action = 'backup.check.$marker'")" = "1" ] || fail "AC3 ($round): the row changed"
  as_app_rw "insert into audit_log (actor_kind, actor, action, subject_type) values ('job', 'roundtrip', 'backup.check.insert', 'test')" >/dev/null \
    || fail "AC3 ($round): insert as app_rw"
  ok "AC3 ($round): as app_rw, update audit_log → 42501 and the row is unchanged; insert works"

  [ "$(q "select nspowner::regrole from pg_namespace where nspname = 'pgboss'")" = "app_rw" ] || fail "AC4 ($round): pgboss owner"
  ok "AC4 ($round): schema pgboss is owned by app_rw"

  [ "$(pgboss check "postgres://app_rw:$APP_DB_PASSWORD@$target:5432/restored" "$job_id")" = "found $job_id" ] \
    || fail "AC5 ($round): pg-boss as app_rw did not start or did not find job $job_id"
  ok "AC5 ($round): pg-boss starts as app_rw on schema pgboss and finds job $job_id"
}

restore "$target_url"
check_restored "first restore"

# A second restore over the restored database is refused before any change (pg_restore --clean cannot
# clean pg-boss's partitioned tables).
set +e
out="$(restore "$target_url" 2>&1)"
code=$?
set -e
if [ "$code" != "3" ] || ! grep -q 'target database is not empty' <<<"$out"; then
  fail "restore into a non-empty target: exit $code. Output: $out"
fi
[ "$(q "select count(*) from audit_log where action = 'backup.check.$marker'")" = "1" ] || fail "the refused restore changed the target"
ok "a restore into a non-empty database → exit 3, 'not empty', target unchanged"

# AC6: same cluster, so app and app_rw already exist; the database is dropped and created again.
docker exec "$target" psql -U nuoikenh -d postgres -qXc 'drop database restored with (force)' -c 'create database restored'
restore "$target_url" || fail "AC6: restore into a target where app and app_rw already exist"
check_restored "AC6, roles already there"

# AC7: another owner name. restore.sh stops before changing anything.
start_target "$other" other
set +e
out="$(restore "postgres://other:restore@$other:5432/restored" 2>&1)"
code=$?
set -e
[ "$code" = "3" ] || fail "AC7: restore.sh exit code is $code, expected 3. Output: $out"
grep -q 'backup owner is nuoikenh, target login is other; the names must match' <<<"$out" || fail "AC7: message. Output: $out"
grep -q '"level":"info"' <<<"$out" && fail "AC7: a success message was printed. Output: $out"
[ "$(docker exec "$other" psql -U other -d restored -XtAc "select coalesce(to_regclass('public.audit_log')::text, 'none') || ' ' || (select count(*) from pg_roles where rolname in ('app', 'app_rw'))")" = "none 0" ] \
  || fail "AC7: the target was changed"
ok "AC7: another owner name → exit 3, 'names must match', no success message, target untouched (no tables, no roles)"

# --- nuoikenh#90 AC1: a dump far above the pipe buffer ---------------------------------------------
# 12,000 audit rows of 1 KiB random hex each (≈ 12 MiB; hex halves under compression, so the dump stays
# several MiB). pg_restore --list reads only the table of contents; before nuoikenh#90 the rest of the
# stream hit a closed pipe and the pre-check died with SIGPIPE (exit 141).
src "insert into audit_log (actor_kind, actor, action, subject_type, details)
     select 'system', 'roundtrip', 'backup.bulk', 'test',
            jsonb_build_object('blob', (select string_agg(md5(random()::text || g || i), '') from generate_series(1, 32) i))
       from generate_series(1, 12000) g" >/dev/null
bulk_bytes="$(src "select sum(octet_length(details::text)) from audit_log where action = 'backup.bulk'")"
[ "$bulk_bytes" -ge $((10 * 1024 * 1024)) ] || fail "#90 AC1: only $bulk_bytes bytes of bulk rows, expected ≥ 10 MiB"
bulk_sum="$(src "select count(*) || ':' || md5(string_agg(details::text, ',' order by id)) from audit_log where action = 'backup.bulk'")"
sleep 1 # the object key has one-second resolution; this backup must be the newest
"${compose[@]}" run --rm --no-deps -e BACKUP_AGE_RECIPIENTS="$recipient" backup backup.sh
large_key="$("${compose[@]}" run --rm --no-deps backup bash -c 'source /opt/backup/common.sh; s3 s3 ls --recursive "s3://$BACKUP_BUCKET/$BACKUP_PREFIX/"' \
  | awk '{print $3, $4}' | grep '\.dump\.age$' | sort -k2 | tail -n 1)"
read -r large_size large_key <<<"$large_key"
[ "$large_size" -ge $((1024 * 1024)) ] || fail "#90 AC1: the large backup is only $large_size bytes"

docker exec "$target" psql -U nuoikenh -d postgres -qXc 'drop database restored with (force)' -c 'create database restored'
set +e
out="$(restore_watched "$target_url" "$keys" latest 2>&1)"
code=$?
set -e
[ "$code" = "0" ] || fail "#90 AC1: restore of a $large_size-byte backup exited $code (141 = SIGPIPE in the pre-check). Output: $out"
grep -q '^NEWFILE ' <<<"$out" && fail "#90 AC1: the restore wrote files to disk: $(grep '^NEWFILE ' <<<"$out" | tr '\n' ' ')"
[ "$(q "select count(*) || ':' || md5(string_agg(details::text, ',' order by id)) from audit_log where action = 'backup.bulk'")" = "$bulk_sum" ] \
  || fail "#90 AC1: the restored bulk rows differ from the source"
ok "#90 AC1: $bulk_bytes bytes of rows, a $large_size-byte backup: pre-check passes, restore exits 0, rows match, no file written"

# --- nuoikenh#90 AC3: an unreadable dump stops the pre-check with exit 3 ----------------------------
# A fresh target with the right owner name, so the unreadable dump is the only reason to stop.
start_target "$untouched" nuoikenh
untouched_url="postgres://nuoikenh:restore@$untouched:5432/restored"
docker run --rm -v "$wrong_keys:/k" --user "$(id -u):$(id -g)" nuoikenh-backup:local age-keygen -o /k/id.txt 2>/dev/null
chmod 644 "$wrong_keys/id.txt" # throwaway test key that decrypts nothing here
# Half of the large object: the table of contents decrypts and lists fine, then age hits the cut. Only the
# drain plus pipefail can see that, so this is the case a pre-check that stops reading early would pass.
truncated_key="truncated/$(basename "$large_key")"
"${compose[@]}" run --rm --no-deps backup bash -c 'source /opt/backup/common.sh
  s3 s3 cp --only-show-errors "s3://$BACKUP_BUCKET/$1" - | { head -c "$2"; cat >/dev/null; } | s3 s3 cp --only-show-errors - "s3://$BACKUP_BUCKET/$3"' \
  truncate "$large_key" "$((large_size / 2))" "$truncated_key"

check_unreadable() { # CASE KEY_DIR OBJECT_KEY
  set +e
  out="$(restore_watched "$untouched_url" "$2" "$3" 2>&1)"
  code=$?
  set -e
  [ "$code" = "3" ] || fail "#90 AC3 ($1): restore.sh exit code is $code, expected 3. Output: $out"
  grep -q "could not read the backup's table of contents" <<<"$out" || fail "#90 AC3 ($1): message. Output: $out"
  grep -q '"level":"info"' <<<"$out" && fail "#90 AC3 ($1): a success message was printed. Output: $out"
  grep -q '^NEWFILE ' <<<"$out" && fail "#90 AC3 ($1): files written: $(grep '^NEWFILE ' <<<"$out" | tr '\n' ' ')"
  [ "$(docker exec "$untouched" psql -U nuoikenh -d restored -XtAc "select coalesce(to_regclass('public.audit_log')::text, 'none') || ' ' || (select count(*) from pg_roles where rolname in ('app', 'app_rw'))")" = "none 0" ] \
    || fail "#90 AC3 ($1): the target was changed"
  ok "#90 AC3 ($1): exit 3, 'could not read the table of contents', no success message, target untouched"
}
check_unreadable "wrong age key" "$wrong_keys" "$large_key"
check_unreadable "truncated object" "$keys" "$truncated_key"

rules="$("${compose[@]}" run --rm --no-deps backup aws --endpoint-url http://minio:9000 s3api get-bucket-lifecycle-configuration --bucket nuoikenh-backups --query 'Rules[0].Expiration.Days' --output text)"
[ "$rules" = "30" ] || fail "lifecycle expiry is '$rules', expected 30"
ok "lifecycle rule expires backups after 30 days"
echo "PASS: backup and restore round trip (nuoikenh#72, nuoikenh#79 AC1–AC7, nuoikenh#89 AC8, nuoikenh#90 AC1 and AC3)"
