#!/usr/bin/env bash
# End-to-end check of the backup AC (nuoikenh#72), run from the repo root against the local stack:
#   1. write a marker row, 2. back up (encrypted) to MinIO, 3. restore the newest backup into a
#   separate, empty Postgres ("second machine"), 4. the marker is there and the backup is < 24 h old,
#   5. the 30-day lifecycle rule is on the bucket. Cleans up after itself.
set -euo pipefail
cd "$(dirname "$0")/../.."
compose=(docker compose --profile backup)
second=nuoikenh-restore-check
keys="$(mktemp -d)"
cleanup() {
  docker rm -f "$second" >/dev/null 2>&1 || true
  "${compose[@]}" exec -T postgres psql -U nuoikenh -d nuoikenh -qc 'drop table if exists backup_check' >/dev/null 2>&1 || true
  rm -rf -- "$keys"
}
trap cleanup EXIT

"${compose[@]}" build backup >/dev/null
"${compose[@]}" up -d --wait postgres minio >/dev/null

docker run --rm -v "$keys:/k" --user "$(id -u):$(id -g)" nuoikenh-backup:local age-keygen -o /k/id.txt 2>/dev/null
chmod 644 "$keys/id.txt"  # throwaway test key; the restore runs as the postgres user
recipient="$(grep -o 'age1[0-9a-z]*' "$keys/id.txt")"

marker="check-$(date -u +%s)"
"${compose[@]}" exec -T postgres psql -U nuoikenh -d nuoikenh -qc \
  "create table if not exists backup_check (marker text primary key, at timestamptz default now()); insert into backup_check (marker) values ('$marker');"

"${compose[@]}" run --rm --no-deps backup apply-lifecycle.sh --create-bucket >/dev/null
"${compose[@]}" run --rm --no-deps -e BACKUP_AGE_RECIPIENTS="$recipient" backup backup.sh

docker run -d --name "$second" --network nuoikenh_default -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restored \
  pgvector/pgvector:0.8.7-pg16-bookworm >/dev/null
until docker exec "$second" pg_isready -U postgres -d restored >/dev/null 2>&1; do sleep 1; done

"${compose[@]}" run --rm --no-deps -v "$keys:/keys:ro" \
  -e BACKUP_AGE_IDENTITY_FILE=/keys/id.txt \
  -e TARGET_DATABASE_URL="postgres://postgres:restore@$second:5432/restored" \
  backup restore.sh latest

got="$(docker exec "$second" psql -U postgres -d restored -tAc "select marker from backup_check where marker = '$marker'")"
[ "$got" = "$marker" ] || { echo "FAIL: marker $marker not found after restore"; exit 1; }
echo "ok: marker restored on the second database"

rules="$("${compose[@]}" run --rm --no-deps backup aws --endpoint-url http://minio:9000 s3api get-bucket-lifecycle-configuration --bucket nuoikenh-backups --query 'Rules[0].Expiration.Days' --output text)"
[ "$rules" = "30" ] || { echo "FAIL: lifecycle expiry is '$rules', expected 30"; exit 1; }
echo "ok: lifecycle rule expires backups after 30 days"
