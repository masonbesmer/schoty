#!/usr/bin/env bash
# Clean-instance restore drill (M16, P5-3): install A gets data and an attachment, takes
# an encrypted backup while serving, then a fresh install B (new volumes, new database
# passwords, A's master key only) restores it offline and must serve the same data. A
# plugin install and a public board of A come back disabled and revoked (V6-7 F3). A custom
# field value proves deferred foreign keys restore (A12-1).
# Backup commands run in the backup service, which holds the owner role (ADR 0069).
set -euo pipefail
cd "$(dirname "$0")/.."
# The drill data goes into the Workspace workspace and its Starter project, which new instances
# only get with SCHOTY_SEED_STARTER (Taskfile.yml sets it too; this script also runs on its own).
export SCHOTY_SEED_STARTER=true
work="$PWD/.build/restore-drill"
port_a=${SCHOTY_DRILL_PORT_A:-18090} port_b=${SCHOTY_DRILL_PORT_B:-18091}
dc() { docker compose -p "$1" "${@:2}"; }
as_a() { SCHOTY_PUBLIC_BOARDS=true COMPOSE_PROJECT_NAME=schoty-drill-a SCHOTY_PORT=$port_a SCHOTY_BASE_URL="http://localhost:$port_a" SCHOTY_SECRETS_DIR="$work/secrets-a" "$@"; }
as_b() { SCHOTY_PUBLIC_BOARDS=true COMPOSE_PROJECT_NAME=schoty-drill-b SCHOTY_PORT=$port_b SCHOTY_BASE_URL="http://localhost:$port_b" SCHOTY_SECRETS_DIR="$work/secrets-b" "$@"; }
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then as_a dc schoty-drill-a logs --no-color --tail 40 migrate app backup || true; as_b dc schoty-drill-b logs --no-color --tail 40 migrate app backup || true; fi
  as_a dc schoty-drill-a down -v --remove-orphans >/dev/null 2>&1 || true
  as_b dc schoty-drill-b down -v --remove-orphans >/dev/null 2>&1 || true
  [ $status -ne 0 ] && cat "$work/refused.log" 2>/dev/null; rm -rf "$work"
  exit $status
}
trap cleanup EXIT
source deploy/drill-lib.sh

rm -rf "$work"; mkdir -p "$work/restore"
./deploy/init-secrets.sh "$work/secrets-a" >/dev/null
./deploy/init-secrets.sh "$work/secrets-b" >/dev/null
step "age key pair for the drill (identity stays outside both installs)"
(cd apps/server && go tool age-keygen -o "$work/restore/identity.txt") 2>"$work/recipient.txt"
recipient="$(sed -n 's/^Public key: //p' "$work/recipient.txt")"
test -n "$recipient"

step "install A: build, start, set up"
as_a env SCHOTY_BACKUP_AGE_RECIPIENTS="$recipient" docker compose -p schoty-drill-a up -d --build --wait --wait-timeout 180
a="http://127.0.0.1:$port_a" origin_a="http://localhost:$port_a"
token="$(as_a dc schoty-drill-a exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
password="$(openssl rand -hex 24)"
jar_a="$work/cookie-a"
printf '{"setupToken":"%s","email":"drill@example.test","displayName":"Drill Operator","password":"%s"}' "$token" "$password" |
  curl -fsS -o /dev/null -c "$jar_a" -H "Origin: $origin_a" -H 'Content-Type: application/json' --data-binary @- "$a/api/v4/setup"
workspace="$(curl -fsS -b "$jar_a" "$a/api/v4/workspaces" | json 'd["items"][0]["id"]')"
project="$(curl -fsS -b "$jar_a" "$a/api/v4/workspaces/$workspace/projects" | json '[p["id"] for p in d["items"] if p["key"]=="START"][0]')"
post() { curl -fsS -b "$jar_a" -H "Origin: $origin_a" -H 'Content-Type: application/json' "$@"; }
issue="$(post -H 'Idempotency-Key: drill-issue' --data "{\"projectId\":\"$project\",\"title\":\"Drill issue\"}" "$a/api/v4/workspaces/$workspace/issues" | json 'd["id"]')"
head -c 2000000 /dev/urandom > "$work/payload.bin"
sum="$(shasum -a 256 "$work/payload.bin" | cut -d' ' -f1)"
asset="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: drill-file' --data "{\"name\":\"payload.bin\",\"byteSize\":2000000,\"sha256\":\"$sum\"}" \
  "$a/api/v4/workspaces/$workspace/issues/$issue/attachments/initiate" | json 'd["id"]')"
curl -fsS -o /dev/null -b "$jar_a" -X PUT -H "Origin: $origin_a" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
  --data-binary @"$work/payload.bin" "$a/api/v4/workspaces/$workspace/issues/$issue/attachments/$asset/content"
post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: drill-done' "$a/api/v4/workspaces/$workspace/issues/$issue/attachments/$asset/complete"

step "A: an enabled plugin with a queued webhook and a live public board"
etag="$(curl -fsS -D - -o /dev/null -b "$jar_a" "$a/api/v4/workspaces/$workspace" | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
post -o /dev/null -X PATCH -H "If-Match: $etag" --data '{"name":"Workspace","publicBoards":"admins"}' "$a/api/v4/workspaces/$workspace"
post --data "{\"name\":\"Drill board\",\"layout\":\"list\",\"fields\":[\"key\"],\"issueIds\":[\"$issue\"]}" \
  "$a/api/v4/workspaces/$workspace/projects/$project/publications" > "$work/publication.json"
publication="$(json 'd["publication"]["id"]' < "$work/publication.json")"
board="$(json 'd["url"].rsplit("/p/", 1)[1]' < "$work/publication.json")"
test "$(curl -fsS "$a/api/v4/public/boards/$board" | json 'd["issues"][0]["title"]')" = "Drill issue"
manifest='{"manifestVersion":1,"id":"dev.schoty.drill","name":"Drill plugin","publisher":"Schoty drill","version":"1.0.0","description":"Restore drill.","apiVersion":4,"endpoint":"https://hooks.example.com/webhooks","scopes":["issues:read"],"events":["issue.created"],"configSchema":{"type":"object","properties":{}},"links":[]}'
post --data "{\"manifest\":$manifest,\"scopes\":[\"issues:read\"],\"events\":[\"issue.created\"],\"projects\":[\"$project\"],\"grant\":\"viewer\",\"config\":{}}" \
  "$a/api/v4/workspaces/$workspace/plugins" > "$work/plugin.json"
plugin="$(json 'd["install"]["id"]' < "$work/plugin.json")"
post -o /dev/null -H 'Idempotency-Key: drill-webhook' --data "{\"projectId\":\"$project\",\"title\":\"Queued webhook\"}" "$a/api/v4/workspaces/$workspace/issues"
test "$(curl -fsS -b "$jar_a" "$a/api/v4/workspaces/$workspace/plugins/$plugin" | json 'd["enabled"]')" = True

step "A: a custom field value (its deferred foreign key once made restore fail, A12-1)"
field="$(post --data '{"name":"Customer","kind":"short-text","maxLength":120,"active":true}' "$a/api/v4/workspaces/$workspace/fields" | json 'd["id"]')"
type="$(curl -fsS -b "$jar_a" "$a/api/v4/workspaces/$workspace/issues/$issue" | json 'd["type"]')"
etag="$(curl -fsS -D - -o /dev/null -b "$jar_a" "$a/api/v4/workspaces/$workspace/projects/$project" | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
post -o /dev/null -X PUT -H "If-Match: $etag" --data "{\"active\":true,\"fields\":[{\"fieldId\":\"$field\",\"required\":false}]}" \
  "$a/api/v4/workspaces/$workspace/projects/$project/issue-types/$type"
etag="$(curl -fsS -D - -o /dev/null -b "$jar_a" "$a/api/v4/workspaces/$workspace/issues/$issue" | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
post -o /dev/null -X PATCH -H "If-Match: $etag" --data "{\"customFields\":[{\"fieldId\":\"$field\",\"value\":{\"text\":\"Acme\"}}]}" \
  "$a/api/v4/workspaces/$workspace/issues/$issue"
customer='[v["value"]["text"] for v in d["customFields"] if v["fieldId"]=="'"$field"'"][0]'
test "$(curl -fsS -b "$jar_a" "$a/api/v4/workspaces/$workspace/issues/$issue" | json "$customer")" = Acme

step "online backup of A to its backup volume"
as_a dc schoty-drill-a exec -T backup /usr/local/bin/schoty admin backup create | tee "$work/create.json"
archive="$(json 'd["archive"]' < "$work/create.json")"
test "$(json 'd["encrypted"] and d["attachments"]' < "$work/create.json")" = 1
curl -fsS -b "$jar_a" "$a/api/v4/workspaces/$workspace/issues/$issue" >/dev/null # A kept serving
as_a dc schoty-drill-a cp "backup:/var/lib/schoty-backups/$archive" "$work/restore/$archive"
chmod 0644 "$work/restore/"*
as_a dc schoty-drill-a exec -T backup /usr/local/bin/schoty admin backup list | grep -q "$archive"

step "install B: fresh volumes and database passwords, A's master key"
cp "$work/secrets-a/master_key" "$work/secrets-b/master_key"
as_b docker compose -p schoty-drill-b build -q
as_b dc schoty-drill-b up -d --wait db
run_b() { as_b dc schoty-drill-b run --rm --no-deps -T -v "$work/restore:/restore:ro" backup "$@"; }

step "verify refuses without the identity, then passes with it (authenticated by the master key)"
refuses "$work/refused.log" run_b admin backup verify --input "/restore/$archive"
grep -q "an age identity is required" "$work/refused.log"
run_b admin backup verify --input "/restore/$archive" --identity /restore/identity.txt > "$work/verify.json"
test "$(json 'd["authenticated"]' < "$work/verify.json")" = True

step "restore offline (timed)"
started=$(date +%s)
run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt | tee "$work/restore.json"
echo "restore seconds: $(( $(date +%s) - started ))"
test "$(json 'd["sessions_revoked"]' < "$work/restore.json")" = True

step "B serves A's data; old sessions are gone"
as_b dc schoty-drill-b up -d --wait --wait-timeout 120
b="http://127.0.0.1:$port_b" origin_b="http://localhost:$port_b"
test "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar_a" "$b/api/v4/workspaces")" = 401
jar_b="$work/cookie-b"
printf '{"email":"drill@example.test","password":"%s"}' "$password" |
  curl -fsS -o /dev/null -c "$jar_b" -H "Origin: $origin_b" -H 'Content-Type: application/json' --data-binary @- "$b/api/v4/auth/login"
test "$(curl -fsS -b "$jar_b" "$b/api/v4/workspaces/$workspace/issues/$issue" | json 'd["title"]')" = "Drill issue"
test "$(curl -fsS -b "$jar_b" "$b/api/v4/workspaces/$workspace/issues/$issue" | json "$customer")" = Acme
curl -fsS -b "$jar_b" -o "$work/restored.bin" "$b/api/v4/workspaces/$workspace/issues/$issue/attachments/$asset/content"
test "$(shasum -a 256 "$work/restored.bin" | cut -d' ' -f1)" = "$sum"

step "B: the plugin is disabled with no pending delivery; the public board is revoked until reactivated (same URL)"
test "$(curl -fsS -b "$jar_b" "$b/api/v4/workspaces/$workspace/plugins/$plugin" | json 'd["enabled"]')" = False
test "$(curl -fsS -b "$jar_b" "$b/api/v4/workspaces/$workspace/plugins/$plugin/deliveries" | json 'sum(i["status"] in ("pending", "retrying") for i in d["items"])')" = 0
pub="$b/api/v4/workspaces/$workspace/projects/$project/publications/$publication"
test "$(curl -fsS -b "$jar_b" "$pub" | json 'd["active"]')" = False
test "$(curl -s -o /dev/null -w '%{http_code}' "$b/api/v4/public/boards/$board")" = 404
etag="$(curl -fsS -D - -o /dev/null -b "$jar_b" "$pub" | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]: //p')"
curl -fsS -o /dev/null -b "$jar_b" -X PUT -H "Origin: $origin_b" -H 'Content-Type: application/json' -H "If-Match: $etag" \
  --data "{\"name\":\"Drill board\",\"layout\":\"list\",\"fields\":[\"key\"],\"issueIds\":[\"$issue\"],\"active\":true}" "$pub"
test "$(curl -fsS "$b/api/v4/public/boards/$board" | json 'd["issues"][0]["title"]')" = "Drill issue"

step "B refuses a second restore while running and into used data"
refuses "$work/refused.log" run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt
grep -q "Schoty server is connected" "$work/refused.log"
as_b dc schoty-drill-b stop app
refuses "$work/refused.log" run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt
grep -q "the backup worker" "$work/refused.log" # the backup service is still running
as_b dc schoty-drill-b stop backup
refuses "$work/refused.log" run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt
grep -q "restore target is not empty" "$work/refused.log"
step "test-restore: PASS"
