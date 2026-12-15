#!/usr/bin/env bash
# Upgrade test (M17, P5-4). Builds the previous version (SCHOTY_UPGRADE_FROM, default: the
# commit before the newest migration) and the current tree, then checks:
#   1. in-place upgrade: data written by the old version survives `docker compose up`
#      with the new compose.yaml and image, whose migrate service runs before the app;
#      afterwards the app holds no owner setting or secret (ADR 0069);
#   2. no blind downgrade: the old image refuses to serve the upgraded schema;
#   3. recovery: a backup taken by the old version restores into a clean new install.
# `schoty admin upgrade check` must report the jump as supported before it is made.
# The old version starts with its own compose.yaml. An Atlas-named build (the v0.1.0 tag,
# ATLAS_* settings, role atlas_app, owner atlas_owner, database atlas, /var/lib/atlas-*)
# additionally checks that the new image refuses it unchanged, that migrate-atlas refuses
# an unrelated database and is a no-op the second time; the new image then runs with
# SCHOTY_* settings and an override keeping the owner role and database name (ADR 0062).
# Owner-role commands of the old version run in its `app` (up to v0.9) or `backup`
# service; those of the new one in `migrate` and `backup`.
set -euo pipefail
cd "$(dirname "$0")/.."
# The old version's data goes into the Workspace workspace and its Starter project, which new
# instances only get with SCHOTY_SEED_STARTER (Taskfile.yml sets it too; this script also runs on its own).
export SCHOTY_SEED_STARTER=true
work="$PWD/.build/upgrade-test"
port=${SCHOTY_UPGRADE_PORT:-18092} port_b=${SCHOTY_UPGRADE_PORT_B:-18093}
migrations=apps/server/internal/db/migrations
if [ -z "${SCHOTY_UPGRADE_FROM:-}" ]; then
  if [ -n "$(git status --porcelain -- "$migrations")" ]; then SCHOTY_UPGRADE_FROM=HEAD
  else SCHOTY_UPGRADE_FROM="$(git log -1 --format=%H -- "$migrations")^"; fi
fi
from="$(git rev-parse --short "$SCHOTY_UPGRADE_FROM")"
old_image="schoty-upgrade-old:$from" new_image="schoty-upgrade-new:local"
as_a() { COMPOSE_PROJECT_NAME=schoty-upgrade-a SCHOTY_PORT=$port SCHOTY_BASE_URL="http://localhost:$port" SCHOTY_SECRETS_DIR="$work/secrets-a" \
  ATLAS_PORT=$port ATLAS_BASE_URL="http://localhost:$port" ATLAS_SECRETS_DIR="$work/secrets-a" "$@"; }
as_b() { COMPOSE_PROJECT_NAME=schoty-upgrade-b SCHOTY_PORT=$port_b SCHOTY_BASE_URL="http://localhost:$port_b" SCHOTY_SECRETS_DIR="$work/secrets-b" "$@"; }
dc() { docker compose -p "$1" "${@:2}"; }
new=(-f compose.yaml)
old_a() { as_a env SCHOTY_IMAGE="$old_image" ATLAS_IMAGE="$old_image" docker compose -p schoty-upgrade-a "${old[@]}" "$@"; }
new_a() { as_a env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-a "${new[@]}" "$@"; }
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then cat "$work"/*.log 2>/dev/null || true; as_a dc schoty-upgrade-a logs --no-color --tail 40 migrate app backup || true; as_b dc schoty-upgrade-b logs --no-color --tail 40 migrate app backup || true; fi
  [ -z "${sampler:-}" ] || kill "$sampler" 2>/dev/null || true
  new_a down -v --remove-orphans >/dev/null 2>&1 || true
  as_b dc schoty-upgrade-b down -v --remove-orphans >/dev/null 2>&1 || true
  git worktree remove --force "$work/old" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit $status
}
trap cleanup EXIT
source deploy/drill-lib.sh
psql_a() { as_a dc schoty-upgrade-a exec -T db psql -U "$owner" -d "$dbname" -tAc "$1"; }
schema() { psql_a "SELECT max(version_id) FROM goose_db_version WHERE is_applied"; }

rm -rf "$work"; mkdir -p "$work"
step "build old ($from) and new images"
git worktree prune; git worktree add --detach "$work/old" "$SCHOTY_UPGRADE_FROM" >/dev/null
old=(-f "$work/old/compose.yaml") name=schoty owner=schoty_owner dbname=schoty atlas= ob=app
grep -q '^  backup:' "$work/old/compose.yaml" && ob=backup
if grep -q ATLAS_BASE_URL "$work/old/compose.yaml"; then
  atlas=1 name=atlas owner=atlas_owner dbname=atlas new+=(-f "$work/atlas.yaml")
  cat > "$work/atlas.yaml" <<'YAML'
services:
  db:
    environment: { POSTGRES_USER: atlas_owner, POSTGRES_DB: atlas }
    healthcheck: { test: ["CMD", "pg_isready", "-U", "atlas_owner", "-d", "atlas"] }
  migrate:
    environment: { SCHOTY_DB_OWNER_USER: atlas_owner, SCHOTY_DB_NAME: atlas }
  app:
    environment: { SCHOTY_DB_NAME: atlas }
  backup:
    environment: { SCHOTY_DB_OWNER_USER: atlas_owner, SCHOTY_DB_NAME: atlas }
YAML
fi
docker build -q -f "$work/old/deploy/Dockerfile" -t "$old_image" "$work/old" >/dev/null
docker build -q -f deploy/Dockerfile -t "$new_image" . >/dev/null
./deploy/init-secrets.sh "$work/secrets-a" >/dev/null
./deploy/init-secrets.sh "$work/secrets-b" >/dev/null

step "old version: install, set up, write data, back up"
old_a up -d --wait --wait-timeout 180
old_schema="$(schema)"
a="http://127.0.0.1:$port" origin="http://localhost:$port"
token="$(as_a dc schoty-upgrade-a exec -T app "/usr/local/bin/$name" admin setup-token | sed -n '2p')"
password="$(openssl rand -hex 24)" jar="$work/cookie"
read -r old_api old_tenants <<<"$(api_of "$a")" # the old release
printf '{"setupToken":"%s","email":"upgrade@example.test","displayName":"Upgrade Operator","password":"%s"}' "$token" "$password" |
  curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$old_api/setup"
workspace="$(curl -fsS -b "$jar" "$old_api/$old_tenants" | json 'd["items"][0]["id"]')"
project="$(curl -fsS -b "$jar" "$old_api/$old_tenants/$workspace/projects" | json '[p["id"] for p in d["items"] if p["key"]=="START"][0]')"
post() { curl -fsS -b "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' "$@"; }
issue="$(post -H 'Idempotency-Key: upgrade-issue' --data "{\"projectId\":\"$project\",\"title\":\"Written by $from\"}" "$old_api/$old_tenants/$workspace/issues" | json 'd["id"]')"
head -c 500000 /dev/urandom > "$work/payload.bin"
sum="$(shasum -a 256 "$work/payload.bin" | cut -d' ' -f1)"
asset="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: upgrade-file' --data "{\"name\":\"payload.bin\",\"byteSize\":500000,\"sha256\":\"$sum\"}" \
  "$old_api/$old_tenants/$workspace/issues/$issue/attachments/initiate" | json 'd["id"]')"
curl -fsS -o /dev/null -b "$jar" -X PUT -H "Origin: $origin" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
  --data-binary @"$work/payload.bin" "$old_api/$old_tenants/$workspace/issues/$issue/attachments/$asset/content"
post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: upgrade-done' "$old_api/$old_tenants/$workspace/issues/$issue/attachments/$asset/complete"
if [ -n "$atlas" ]; then # an image in a stored document; migrate-atlas renames its atlas-attachment: reference
  printf '%s' iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg== | base64 -d > "$work/pixel.png"
  image="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: upgrade-image' --data \
    "{\"name\":\"pixel.png\",\"byteSize\":$(wc -c < "$work/pixel.png"),\"sha256\":\"$(shasum -a 256 "$work/pixel.png" | cut -d' ' -f1)\"}" \
    "$old_api/$old_tenants/$workspace/issues/$issue/attachments/initiate" | json 'd["id"]')"
  curl -fsS -o /dev/null -b "$jar" -X PUT -H "Origin: $origin" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
    --data-binary @"$work/pixel.png" "$old_api/$old_tenants/$workspace/issues/$issue/attachments/$image/content"
  post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: upgrade-image-done' "$old_api/$old_tenants/$workspace/issues/$issue/attachments/$image/complete"
  etag="$(curl -fsS -D - -o /dev/null -b "$jar" "$old_api/$old_tenants/$workspace/issues/$issue" | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
  post -o /dev/null -X PATCH -H "If-Match: $etag" --data \
    "{\"description\":{\"type\":\"doc\",\"schemaVersion\":1,\"content\":[{\"type\":\"image\",\"attrs\":{\"src\":\"atlas-attachment:$image\"}}]}}" \
    "$old_api/$old_tenants/$workspace/issues/$issue"
fi
# A member of the team owning the starter project (Schoty 1) keeps their access when 2.0
# turns team access into direct grants (ADR 0083, gate W03).
member_password="$(openssl rand -hex 24)" member_jar="$work/cookie-member" team_member=
if [ "$(curl -s -o "$work/teams.json" -w '%{http_code}' -b "$jar" "$old_api/$old_tenants/$workspace/teams")" = 200 ]; then
  step "a member of the starter project's owning team (teams exist in $from)"
  team_member=1 team="$(json 'd["items"][0]["id"]' < "$work/teams.json")"
  invite="$(post --data '{"email":"member@example.test","role":"member"}' "$old_api/$old_tenants/$workspace/invites" | json 'd["token"]')"
  printf '{"token":"%s","displayName":"Team Member","password":"%s"}' "$invite" "$member_password" |
    curl -fsS -o /dev/null -c "$member_jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$old_api/$old_tenants/$workspace/invites/redeem"
  member="$(curl -fsS -b "$member_jar" "$old_api/me" | json 'd["id"]')"
  team_tag="$(curl -fsS -D - -o /dev/null -b "$jar" "$old_api/$old_tenants/$workspace/teams/$team" | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
  post -o /dev/null -X PUT -H "If-Match: $team_tag" --data '{"role":"member"}' "$old_api/$old_tenants/$workspace/teams/$team/members/$member"
  test "$(curl -fsS -b "$member_jar" "$old_api/$old_tenants/$workspace/projects/$project" | json 'd["capabilities"]["mutateIssues"]')" = True
fi
# member_can BASE JAR: signs the team member in at BASE and checks they still contribute to the starter project.
member_can() {
  [ -n "$team_member" ] || return 0
  step "the team member still contributes to the starter project at $1"
  printf '{"email":"member@example.test","password":"%s"}' "$member_password" |
    curl -fsS -o /dev/null -c "$2" -H "Origin: ${1/127.0.0.1/localhost}" -H 'Content-Type: application/json' --data-binary @- "$1/api/v2/auth/login"
  test "$(curl -fsS -b "$2" "$1/api/v2/workspaces/$workspace/projects/$project" | json '[d["capabilities"]["mutateIssues"], d["capabilities"]["administer"]]')" = "[True, False]"
}
archive="$(as_a dc schoty-upgrade-a exec -T "$ob" "/usr/local/bin/$name" admin backup create --no-encrypt | json 'd["archive"]')"
mkdir -p "$work/restore"
as_a dc schoty-upgrade-a cp "$ob:/var/lib/$name-backups/$archive" "$work/restore/$archive"
chmod 0644 "$work/restore/$archive"

if [ -n "$atlas" ]; then
  step "Atlas: the new image refuses the Atlas database and changes nothing"
  refuses "$work/atlas.log" new_a run --rm --no-deps -T migrate admin migrate-atlas # the Atlas server is still connected
  grep -q "other connections to this database" "$work/atlas.log"
  old_a stop app
  refuses "$work/atlas.log" new_a run --rm --no-deps -T migrate
  grep -q "created by an Atlas build" "$work/atlas.log"
  test "$(schema)" = "$old_schema"
  test "$(psql_a "SELECT count(*) FROM pg_roles WHERE rolname = 'atlas_app'")" = 1
  step "migrate-atlas: refuses an unrelated database, renames once, then is a no-op"
  psql_a "CREATE DATABASE unrelated" >/dev/null
  refuses "$work/atlas.log" new_a run --rm --no-deps -T -e SCHOTY_DB_NAME=unrelated migrate admin migrate-atlas
  grep -q "neither an Atlas nor a Schoty database" "$work/atlas.log"
  new_a run --rm --no-deps -T migrate admin migrate-atlas | json 'd["changed"]' | grep -qx True
  new_a run --rm --no-deps -T migrate admin migrate-atlas | json 'd["changed"]' | grep -qx False
  test "$(psql_a "SELECT count(*) FROM pg_policies WHERE qual LIKE '%schoty.org_id%'")" -gt 0
fi

step "upgrade check reports the jump as supported"
new_a run --rm --no-deps -T backup admin upgrade check | tee "$work/check.json"
test "$(json 'd["supported"] and d["current_schema"]' < "$work/check.json")" = "$old_schema"

step "in-place upgrade to the current tree (readiness sampled every 0.5 s: Compose stops the old app before migrate runs)"
( while true; do printf '%s %s\n' "$(date +%s)" "$({ c="$(curl -s -o /dev/null -w '%{http_code}' "$a/api/v2/ready")"; [ "$c" = 200 ] || c="$(curl -s -o /dev/null -w '%{http_code}' "$a/api/v1/ready")"; echo "$c"; })"; sleep 0.5; done ) > "$work/ready-samples.txt" &
sampler=$!
new_a up -d --wait --wait-timeout 180
kill "$sampler"; wait "$sampler" 2>/dev/null || true
echo "readiness during the upgrade: $(grep -c ' 200$' "$work/ready-samples.txt") ready, $(grep -vc ' 200$' "$work/ready-samples.txt") not ready samples (0.5 s apart)"
test "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$(new_a ps -aq migrate)")" = "exited 0"
test "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$(new_a ps -q app)" | { grep -c '^SCHOTY_DB_OWNER' || true; })" = 0
test "$(docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$(new_a ps -q app)" | { grep -c '^/run/secrets/db_owner_password$' || true; })" = 0
new_schema="$(schema)"
echo "schema $old_schema -> $new_schema"
test "$new_schema" -ge "$old_schema" # equal when the old version already has the newest migration
curl -fsS "$a/api/v2/ready" | grep '"ready"' >/dev/null
if [ -n "$atlas" ]; then # the session cookie was renamed (atlas_session -> schoty_session): sign in again
  printf '{"email":"upgrade@example.test","password":"%s"}' "$password" |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$a/api/v2/auth/login"
  curl -fsS -b "$jar" "$a/api/v2/workspaces/$workspace/issues/$issue" | grep -q "\"schoty-attachment:$image\""
fi
test "$(curl -fsS -b "$jar" "$a/api/v2/workspaces/$workspace/issues/$issue" | json 'd["title"]')" = "Written by $from"
curl -fsS -b "$jar" -o "$work/after.bin" "$a/api/v2/workspaces/$workspace/issues/$issue/attachments/$asset/content"
test "$(shasum -a 256 "$work/after.bin" | cut -d' ' -f1)" = "$sum"
member_can "$a" "$member_jar"
step "a backup requested through the API is run by the backup worker"
backup_via_worker "$a" "$jar" new_a restart backup
if [ -n "$atlas" ]; then # an Atlas archive restores only with the Atlas image (ADR 0062): recover from a new one
  archive="$(as_a dc schoty-upgrade-a exec -T backup /usr/local/bin/schoty admin backup create --no-encrypt | json 'd["archive"]')"
  as_a dc schoty-upgrade-a cp "backup:/var/lib/schoty-backups/$archive" "$work/restore/$archive"
  chmod 0644 "$work/restore/$archive"
fi

if [ "$new_schema" -gt "$old_schema" ]; then
  step "the old image refuses the upgraded schema"
  as_a dc schoty-upgrade-a stop app
  refuses "$work/downgrade.log" old_a run --rm --no-deps -T app serve
  grep -Eq "newer than this binary|binary expects" "$work/downgrade.log"
  new_a up -d --wait --wait-timeout 120
fi

step "recovery: the old version's backup restores into a clean new install"
cp "$work/secrets-a/master_key" "$work/secrets-b/master_key"
as_b env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-b up -d --wait db
as_b env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-b run --rm --no-deps -T -v "$work/restore:/restore:ro" backup \
  admin backup restore --input "/restore/$archive" --allow-unauthenticated-archive | json 'd["schema_version"]'
as_b env SCHOTY_IMAGE="$new_image" docker compose -p schoty-upgrade-b up -d --wait --wait-timeout 120
b="http://127.0.0.1:$port_b" origin_b="http://localhost:$port_b" jar_b="$work/cookie-b"
printf '{"email":"upgrade@example.test","password":"%s"}' "$password" |
  curl -fsS -o /dev/null -c "$jar_b" -H "Origin: $origin_b" -H 'Content-Type: application/json' --data-binary @- "$b/api/v2/auth/login"
test "$(curl -fsS -b "$jar_b" "$b/api/v2/workspaces/$workspace/issues/$issue" | json 'd["title"]')" = "Written by $from"
curl -fsS -b "$jar_b" -o "$work/restored.bin" "$b/api/v2/workspaces/$workspace/issues/$issue/attachments/$asset/content"
test "$(shasum -a 256 "$work/restored.bin" | cut -d' ' -f1)" = "$sum"
member_can "$b" "$work/cookie-member-b"
step "test-upgrade: PASS (from $from, schema $old_schema -> $new_schema)"
