#!/usr/bin/env bash
# End-to-end check of Directus's own database login (nuoikenh#89, BA AC2–AC7, TL additions) on a real
# Directus, through its REST API, run from any directory. Its own Compose project and ports, so it never
# touches the default local stack:
#   fresh install → AC5 Directus migrates itself as directus_rw and owns every directus_* table
#   → AC2 review_mode refused through the REST API (also with the read-only flag removed), row unchanged
#   → AC3 a niche and the listed channel settings work, a column off the list is refused
#   → AC4 the token secrets are refused
#   → AC7 rotation: after migrate with a new DIRECTUS_DB_PASSWORD the old one no longer logs in
#   → start-up check: Directus refuses to start as the owner, or with SESSION_COOKIE_SAME_SITE=None
#   → AC6 an install from before #89 (Directus as the owner, with a user and settings) moves to directus_rw
#     on the next migrate, with its data; a second migrate changes nothing.
# Exits 0 only if every check passes. Cleans up after itself.
set -euo pipefail
cd "$(dirname "$0")/../.."

export COMPOSE_PROJECT_NAME=nk-directus-login
export POSTGRES_HOST_PORT=55492 API_HOST_PORT=33392 DIRECTUS_HOST_PORT=58092 MINIO_HOST_PORT=59092 MINIO_CONSOLE_HOST_PORT=59093
export DIRECTUS_DB_PASSWORD=directus-login-test-only # throwaway test values
API_SERVICE_TOKEN="$(openssl rand -base64 48 | tr -d '\n')"
export API_SERVICE_TOKEN
compose=(docker compose)
url="http://127.0.0.1:$DIRECTUS_HOST_PORT"
email="${DIRECTUS_ADMIN_EMAIL:-admin@example.com}"
password="${DIRECTUS_ADMIN_PASSWORD:-local-admin-change-me}"
override="$(mktemp)"
cleanup() {
  "${compose[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f -- "$override"
}
trap cleanup EXIT

fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok: $*"; }
quiet() { "$@" >/dev/null 2>&1; }
# grep reads captured text, never a pipe: grep -q stops early, and pipefail would fail the writer with SIGPIPE.
has() { grep -q -- "$2" <<<"$1"; }

owner_sql() { "${compose[@]}" exec -T postgres psql -U nuoikenh -d nuoikenh -XtAc "$1"; }
# By the service name, not 127.0.0.1: the image trusts loopback, and the password must count (AC7).
directus_sql() { # PASSWORD SQL
  "${compose[@]}" exec -T -e PGPASSWORD="$1" postgres psql -h postgres -U directus_rw -d nuoikenh -XtA -v VERBOSITY=verbose -c "$2"
}
token() { curl -fsS -X POST "$url/auth/login" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\"}" | jq -r .data.access_token; }
# api METHOD PATH [JSON] → prints "<status> <body>"
api() {
  local body
  body="$(curl -sS -o /dev/stdout -w '\n%{http_code}' -X "$1" "$url$2" -H "authorization: Bearer $tok" -H 'content-type: application/json' ${3:+-d "$3"})"
  echo "$(tail -n 1 <<<"$body") $(sed '$d' <<<"$body")"
}
status() { cut -d' ' -f1 <<<"$1"; }
directus_owners() { owner_sql "select string_agg(distinct relowner::regrole::text, ' ') from pg_class where relnamespace = 'public'::regnamespace and relname like 'directus\_%'"; }

"${compose[@]}" build migrate directus-setup >/dev/null

# --- AC5: a fresh install -------------------------------------------------------------------------
"${compose[@]}" up -d --wait directus >/dev/null 2>&1 || fail "AC5: Directus did not become healthy as directus_rw: $("${compose[@]}" logs directus | tail -n 20)"
[ "$(directus_owners)" = "directus_rw" ] || fail "AC5: directus_* tables are owned by '$(directus_owners)'"
[ "$(owner_sql "select count(*) > 20 from pg_class where relnamespace = 'public'::regnamespace and relname like 'directus\_%' and relkind = 'r'")" = "t" ] \
  || fail "AC5: Directus did not create its tables"
has "$("${compose[@]}" logs directus 2>&1)" 'database login checked: directus_rw' || fail "AC5: the login check did not run"
tok="$(token)"; [ -n "$tok" ] && [ "$tok" != null ] || fail "AC5: admin sign-in"
quiet "${compose[@]}" run --rm migrate || fail "AC5: migrate after Directus's own tables (foreign-object check)"
ok "AC5: Directus starts as directus_rw on an empty database, owns all its directus_* tables, admin signs in, migrate passes"

quiet "${compose[@]}" run --rm directus-setup || fail "directus-setup"
tok="$(token)"

# --- AC3: normal editing --------------------------------------------------------------------------
r="$(api POST /items/niches '{"name":"Directus login check"}')"
[ "$(status "$r")" = "200" ] || fail "AC3: create a niche: $r"
niche="$(cut -d' ' -f2- <<<"$r" | jq -r .data.id)"
channel="$(owner_sql "insert into channels (niche_id, platform, external_account_id, display_name, language, timezone, status)
  values ('$niche', 'facebook', gen_random_uuid()::text, 'Page', 'en', 'UTC', 'setup') returning id" | head -n 1)"
r="$(api PATCH "/items/channels/$channel" '{"display_name":"Renamed in Directus","posting_plan":{"posts_per_day":2,"shorts_per_week":1}}')"
[ "$(status "$r")" = "200" ] || fail "AC3: edit listed channel settings: $r"
[ "$(owner_sql "select display_name || ' ' || (posting_plan->>'posts_per_day') from channels where id = '$channel'")" = "Renamed in Directus 2" ] || fail "AC3: the edit did not land"
before="$(owner_sql "select row_to_json(c)::text from channels c where id = '$channel'")"
r="$(api PATCH "/items/channels/$channel" '{"platform":"threads"}')"
[ "$(status "$r")" -ge 400 ] || fail "AC3: a column off the update list was accepted: $r"
[ "$(owner_sql "select row_to_json(c)::text from channels c where id = '$channel'")" = "$before" ] || fail "AC3: the refused edit changed the row"
ok "AC3: a niche and the listed channel settings save through Directus; platform (off the list) → $(status "$r"), row unchanged"

# --- AC2: review_mode ---------------------------------------------------------------------------
mode_rows() { owner_sql "select count(*) from channel_mode_changes where channel_id = '$channel'"; }
r="$(api PATCH "/items/channels/$channel" '{"review_mode":"auto_publish"}')"
[ "$(status "$r")" -ge 400 ] || fail "AC2: review_mode accepted through the REST API: $r"
# The read-only flag is only a convenience in the UI: remove it, and the database still refuses.
quiet api PATCH /fields/channels/review_mode '{"meta":{"readonly":false}}'
[ "$(owner_sql "select readonly from directus_fields where collection = 'channels' and field = 'review_mode'")" = "f" ] || fail "AC2: could not remove the read-only flag"
r="$(api PATCH "/items/channels/$channel" '{"review_mode":"auto_publish"}')"
[ "$(status "$r")" -ge 400 ] || fail "AC2: review_mode accepted with the read-only flag removed: $r"
r2="$(api POST /items/channels "{\"niche_id\":\"$niche\",\"platform\":\"threads\",\"external_account_id\":\"x-$RANDOM\",\"display_name\":\"P\",\"language\":\"en\",\"timezone\":\"UTC\",\"review_mode\":\"auto_publish\"}")"
[ "$(status "$r2")" -ge 400 ] || fail "AC2: a channel inserted with review_mode: $r2"
[ "$(owner_sql "select row_to_json(c)::text from channels c where id = '$channel'")" = "$before" ] && [ "$(mode_rows)" = "0" ] || fail "AC2: the row or channel_mode_changes changed"
denied="$(directus_sql "$DIRECTUS_DB_PASSWORD" "update channels set review_mode = 'auto_publish' where id = '$channel'" 2>&1 || true)"
grep -q 42501 <<<"$denied" || fail "AC2: psql as directus_rw was not refused with 42501: $denied"
ok "AC2: review_mode through the REST API → $(status "$r") (also without the read-only flag), insert → $(status "$r2"), psql → 42501; row and mode log unchanged"

# --- AC4: token secrets ---------------------------------------------------------------------------
r="$(api GET '/items/channel_tokens?fields=ciphertext')"
[ "$(status "$r")" -ge 400 ] || fail "AC4: the ciphertext was readable through Directus: $r"
denied="$(directus_sql "$DIRECTUS_DB_PASSWORD" "select ciphertext from channel_tokens" 2>&1 || true)"
grep -q 42501 <<<"$denied" || fail "AC4: psql as directus_rw read the ciphertext: $denied"
ok "AC4: channel_tokens.ciphertext through Directus → $(status "$r"), psql → 42501"

# --- AC7: rotation --------------------------------------------------------------------------------
old="$DIRECTUS_DB_PASSWORD"
export DIRECTUS_DB_PASSWORD=directus-login-test-rotated
quiet "${compose[@]}" run --rm migrate || fail "AC7: migrate with the new password"
directus_sql "$old" 'select 1' >/dev/null 2>&1 && fail "AC7: the old password still logs in"
[ "$(directus_sql "$DIRECTUS_DB_PASSWORD" 'select current_user')" = "directus_rw" ] || fail "AC7: the new password does not log in"
"${compose[@]}" up -d --wait --force-recreate --no-deps directus >/dev/null 2>&1 || fail "AC7: Directus with the new password"
tok="$(token)"; [ "$(status "$(api GET /items/niches?limit=1)")" = "200" ] || fail "AC7: Directus works after the rotation"
ok "AC7: after migrate with a new DIRECTUS_DB_PASSWORD the old one is refused, the new one works, Directus restarts on it"

# --- The start-up check (TL on #89) ---------------------------------------------------------------
set +e
out="$("${compose[@]}" run --rm --no-deps -e DB_USER=nuoikenh -e DB_PASSWORD="${POSTGRES_PASSWORD:-nuoikenh-local}" directus 2>&1)"; code=$?
set -e
[ "$code" != "0" ] && grep -q 'refusing to start Directus as database role nuoikenh' <<<"$out" || fail "Directus started as the owner (exit $code): $out"
set +e
out="$("${compose[@]}" run --rm --no-deps -e SESSION_COOKIE_SAME_SITE=None directus 2>&1)"; code=$?
set -e
[ "$code" != "0" ] && grep -q 'SESSION_COOKIE_SAME_SITE is none' <<<"$out" || fail "Directus started with SameSite=None (exit $code): $out"
ok "Directus refuses to start as the owner, and with SESSION_COOKIE_SAME_SITE=None"

# --- AC6: an install from before #89 --------------------------------------------------------------
"${compose[@]}" down -v --remove-orphans >/dev/null 2>&1
cat >"$override" <<'YAML'
services:
  directus:
    # As before nuoikenh#89: Directus logs in as the owner, without the login check.
    entrypoint: [docker-entrypoint.sh]
    environment:
      DB_USER: nuoikenh
      DB_PASSWORD: nuoikenh-local
YAML
"${compose[@]}" -f docker-compose.yml -f "$override" up -d --wait directus >/dev/null 2>&1 || fail "AC6: the pre-#89 Directus did not start"
[ "$(directus_owners)" = "nuoikenh" ] || fail "AC6: setup: directus_* tables are owned by '$(directus_owners)', expected the owner"
# --no-deps: `run` would otherwise start migrate again, which moves the tables before this step is done.
quiet "${compose[@]}" -f docker-compose.yml -f "$override" run --rm --no-deps directus-setup || fail "AC6: directus-setup on the pre-#89 install"
tok="$(token)"
quiet api POST /users '{"email":"editor@example.com","password":"editor-test-only-pw","role":null}'
quiet api PATCH /settings '{"project_name":"Kept across the move"}'
users_before="$(owner_sql "select count(*) from directus_users")"

out="$("${compose[@]}" run --rm migrate 2>&1)"
has "$out" 'directus tables moved to directus_rw' || fail "AC6: migrate did not move the directus_* tables: $out"
[ "$(directus_owners)" = "directus_rw" ] || fail "AC6: after migrate, directus_* tables are owned by '$(directus_owners)'"
out="$("${compose[@]}" run --rm migrate 2>&1)"
grep -q 'directus tables moved' <<<"$out" && fail "AC6: a second migrate moved tables again: $out"
"${compose[@]}" up -d --wait --force-recreate --no-deps directus >/dev/null 2>&1 || fail "AC6: Directus as directus_rw on the moved install: $("${compose[@]}" logs directus | tail -n 20)"
tok="$(token)"
[ "$(api GET /settings | cut -d' ' -f2- | jq -r .data.project_name)" = "Kept across the move" ] || fail "AC6: settings lost"
[ "$(owner_sql "select count(*) from directus_users")" = "$users_before" ] && [ "$(owner_sql "select count(*) from directus_users where email = 'editor@example.com'")" = "1" ] || fail "AC6: users lost"
[ "$(owner_sql "select count(*) from directus_collections where collection in ('niches', 'channels')")" = "2" ] || fail "AC6: collections lost"
r="$(api PATCH "/fields/channels/display_name" '{"meta":{"note":"edited after the move"}}')"
[ "$(status "$r")" = "200" ] || fail "AC6: Directus cannot write its own tables after the move: $r"
ok "AC6: a pre-#89 install moves to directus_rw on migrate with its users, settings and collections; a second migrate changes nothing"

echo "PASS: Directus's own database login (nuoikenh#89 AC2–AC7, TL additions)"
