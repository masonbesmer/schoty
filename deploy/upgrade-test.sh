#!/usr/bin/env bash
# Upgrade test (M17, P5-4). Builds the previous version (SCHOTY_UPGRADE_FROM, default: the
# commit before the newest migration) and the current tree, then checks:
#   1. in-place upgrade: data written by the old version survives `docker compose up`
#      with the new image, which migrates on start;
#   2. no blind downgrade: the old image refuses to serve the upgraded schema;
#   3. recovery: a backup taken by the old version restores into a clean new install.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$PWD/.build/upgrade-test"
port=${SCHOTY_UPGRADE_PORT:-18092} port_b=${SCHOTY_UPGRADE_PORT_B:-18093}
migrations=apps/server/internal/db/migrations
if [ -z "${SCHOTY_UPGRADE_FROM:-}" ]; then
  if [ -n "$(git status --porcelain -- "$migrations")" ]; then SCHOTY_UPGRADE_FROM=HEAD
  else SCHOTY_UPGRADE_FROM="$(git log -1 --format=%H -- "$migrations")^"; fi
fi
from="$(git rev-parse --short "$SCHOTY_UPGRADE_FROM")"
old_image="schoty-upgrade-old:$from" new_image="schoty-upgrade-new:local"
as_a() { COMPOSE_PROJECT_NAME=schoty-upgrade-a SCHOTY_PORT=$port SCHOTY_BASE_URL="http://localhost:$port" SCHOTY_SECRETS_DIR="$work/secrets-a" "$@"; }
as_b() { COMPOSE_PROJECT_NAME=schoty-upgrade-b SCHOTY_PORT=$port_b SCHOTY_BASE_URL="http://localhost:$port_b" SCHOTY_SECRETS_DIR="$work/secrets-b" "$@"; }
dc() { docker compose -p "$1" "${@:2}"; }
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then as_a dc schoty-upgrade-a logs --no-color --tail 40 app || true; as_b dc schoty-upgrade-b logs --no-color --tail 40 app || true; fi
  as_a dc schoty-upgrade-a down -v --remove-orphans >/dev/null 2>&1 || true
  as_b dc schoty-upgrade-b down -v --remove-orphans >/dev/null 2>&1 || true
  git worktree remove --force "$work/old" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit $status
}
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
schema() { as_a dc schoty-upgrade-a exec -T db psql -U schoty_owner -d schoty -tAc "SELECT max(version_id) FROM goose_db_version WHERE is_applied"; }

rm -rf "$work"; mkdir -p "$work"
step "build old ($from) and new images"
git worktree add --detach "$work/old" "$SCHOTY_UPGRADE_FROM" >/dev/null
docker build -q -f "$work/old/deploy/Dockerfile" -t "$old_image" "$work/old" >/dev/null
docker build -q -f deploy/Dockerfile -t "$new_image" . >/dev/null
./deploy/init-secrets.sh "$work/secrets-a" >/dev/null
./deploy/init-secrets.sh "$work/secrets-b" >/dev/null

step "old version: install, set up, write data, back up"
as_a env SCHOTY_IMAGE="$old_image" docker compose -p schoty-upgrade-a up -d --wait --wait-timeout 180
old_schema="$(schema)"
a="http://127.0.0.1:$port" origin="http://localhost:$port"
token="$(as_a dc schoty-upgrade-a exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
password="$(openssl rand -hex 24)" jar="$work/cookie"
printf '{"setupToken":"%s","email":"upgrade@example.test","displayName":"Upgrade Operator","password":"%s"}' "$token" "$password" |
  curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$a/api/v1/setup"
org="$(curl -fsS -b "$jar" "$a/api/v1/orgs" | json 'd["items"][0]["id"]')"
project="$(curl -fsS -b "$jar" "$a/api/v1/orgs/$org/projects" | json '[p["id"] for p in d["items"] if p["key"]=="START"][0]')"
post() { curl -fsS -b "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' "$@"; }
issue="$(post -H 'Idempotency-Key: upgrade-issue' --data "{\"projectId\":\"$project\",\"title\":\"Written by $from\"}" "$a/api/v1/orgs/$org/issues" | json 'd["id"]')"
head -c 500000 /dev/urandom > "$work/payload.bin"
sum="$(shasum -a 256 "$work/payload.bin" | cut -d' ' -f1)"
asset="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: upgrade-file' --data "{\"name\":\"payload.bin\",\"byteSize\":500000,\"sha256\":\"$sum\"}" \
  "$a/api/v1/orgs/$org/issues/$issue/attachments/initiate" | json 'd["id"]')"
curl -fsS -o /dev/null -b "$jar" -X PUT -H "Origin: $origin" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
  --data-binary @"$work/payload.bin" "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: upgrade-done' "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/complete"
archive="$(as_a dc schoty-upgrade-a exec -T app /usr/local/bin/schoty admin backup create --no-encrypt | json 'd["archive"]')"
mkdir -p "$work/restore"
as_a dc schoty-upgrade-a cp "app:/var/lib/schoty-backups/$archive" "$work/restore/$archive"
chmod 0644 "$work/restore/$archive"

step "in-place upgrade to the current tree"
as_a env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-a up -d --wait --wait-timeout 180
new_schema="$(schema)"
echo "schema $old_schema -> $new_schema"
test "$new_schema" -gt "$old_schema"
curl -fsS "$a/api/v1/ready" | grep '"ready"' >/dev/null
test "$(curl -fsS -b "$jar" "$a/api/v1/orgs/$org/issues/$issue" | json 'd["title"]')" = "Written by $from"
curl -fsS -b "$jar" -o "$work/after.bin" "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
test "$(shasum -a 256 "$work/after.bin" | cut -d' ' -f1)" = "$sum"
# A feature of the new version works on the upgraded data.
curl -fsS -b "$jar" "$a/api/v1/admin/backups" | json 'd["available"]' | grep -qx True

step "the old image refuses the upgraded schema"
as_a dc schoty-upgrade-a stop app
! as_a env SCHOTY_IMAGE="$old_image" docker compose -p schoty-upgrade-a run --rm --no-deps -T app serve >"$work/downgrade.log" 2>&1
grep -Eq "schema version|newer|binary expects|migrat" "$work/downgrade.log"
as_a env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-a up -d --wait --wait-timeout 120

step "recovery: the old version's backup restores into a clean new install"
cp "$work/secrets-a/master_key" "$work/secrets-b/master_key"
as_b env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-b up -d --wait db
as_b env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-b run --rm --no-deps -T -v "$work/restore:/restore:ro" app \
  admin backup restore --input "/restore/$archive" --allow-unauthenticated-archive | json 'd["schema_version"]'
as_b env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-b up -d --wait --wait-timeout 120
b="http://127.0.0.1:$port_b" origin_b="http://localhost:$port_b" jar_b="$work/cookie-b"
printf '{"email":"upgrade@example.test","password":"%s"}' "$password" |
  curl -fsS -o /dev/null -c "$jar_b" -H "Origin: $origin_b" -H 'Content-Type: application/json' --data-binary @- "$b/api/v1/auth/login"
test "$(curl -fsS -b "$jar_b" "$b/api/v1/orgs/$org/issues/$issue" | json 'd["title"]')" = "Written by $from"
curl -fsS -b "$jar_b" -o "$work/restored.bin" "$b/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
test "$(shasum -a 256 "$work/restored.bin" | cut -d' ' -f1)" = "$sum"
step "test-upgrade: PASS (from $from, schema $old_schema -> $new_schema)"
