#!/usr/bin/env bash
# Clean-instance restore drill (M16, P5-3): install A gets data and an attachment, takes
# an encrypted backup while serving, then a fresh install B (new volumes, new database
# passwords, A's master key only) restores it offline and must serve the same data.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$PWD/.build/restore-drill"
port_a=${SCHOTY_DRILL_PORT_A:-18090} port_b=${SCHOTY_DRILL_PORT_B:-18091}
dc() { docker compose -p "$1" "${@:2}"; }
as_a() { COMPOSE_PROJECT_NAME=schoty-drill-a SCHOTY_PORT=$port_a SCHOTY_BASE_URL="http://localhost:$port_a" SCHOTY_SECRETS_DIR="$work/secrets-a" "$@"; }
as_b() { COMPOSE_PROJECT_NAME=schoty-drill-b SCHOTY_PORT=$port_b SCHOTY_BASE_URL="http://localhost:$port_b" SCHOTY_SECRETS_DIR="$work/secrets-b" "$@"; }
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then as_a dc schoty-drill-a logs --no-color --tail 40 app || true; as_b dc schoty-drill-b logs --no-color --tail 40 app || true; fi
  as_a dc schoty-drill-a down -v --remove-orphans >/dev/null 2>&1 || true
  as_b dc schoty-drill-b down -v --remove-orphans >/dev/null 2>&1 || true
  [ $status -ne 0 ] && cat "$work/refused.log" 2>/dev/null; rm -rf "$work"
  exit $status
}
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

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
  curl -fsS -o /dev/null -c "$jar_a" -H "Origin: $origin_a" -H 'Content-Type: application/json' --data-binary @- "$a/api/v1/setup"
org="$(curl -fsS -b "$jar_a" "$a/api/v1/orgs" | json 'd["items"][0]["id"]')"
project="$(curl -fsS -b "$jar_a" "$a/api/v1/orgs/$org/projects" | json '[p["id"] for p in d["items"] if p["key"]=="START"][0]')"
post() { curl -fsS -b "$jar_a" -H "Origin: $origin_a" -H 'Content-Type: application/json' "$@"; }
issue="$(post -H 'Idempotency-Key: drill-issue' --data "{\"projectId\":\"$project\",\"title\":\"Drill issue\"}" "$a/api/v1/orgs/$org/issues" | json 'd["id"]')"
head -c 2000000 /dev/urandom > "$work/payload.bin"
sum="$(shasum -a 256 "$work/payload.bin" | cut -d' ' -f1)"
asset="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: drill-file' --data "{\"name\":\"payload.bin\",\"byteSize\":2000000,\"sha256\":\"$sum\"}" \
  "$a/api/v1/orgs/$org/issues/$issue/attachments/initiate" | json 'd["id"]')"
curl -fsS -o /dev/null -b "$jar_a" -X PUT -H "Origin: $origin_a" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
  --data-binary @"$work/payload.bin" "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: drill-done' "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/complete"

step "online backup of A to its backup volume"
as_a dc schoty-drill-a exec -T app /usr/local/bin/schoty admin backup create | tee "$work/create.json"
archive="$(json 'd["archive"]' < "$work/create.json")"
test "$(json 'd["encrypted"] and d["attachments"]' < "$work/create.json")" = 1
curl -fsS -b "$jar_a" "$a/api/v1/orgs/$org/issues/$issue" >/dev/null # A kept serving
as_a dc schoty-drill-a cp "app:/var/lib/schoty-backups/$archive" "$work/restore/$archive"
chmod 0644 "$work/restore/"*
as_a dc schoty-drill-a exec -T app /usr/local/bin/schoty admin backup list | grep -q "$archive"

step "install B: fresh volumes and database passwords, A's master key"
cp "$work/secrets-a/master_key" "$work/secrets-b/master_key"
as_b docker compose -p schoty-drill-b build -q
as_b dc schoty-drill-b up -d --wait db
run_b() { as_b dc schoty-drill-b run --rm --no-deps -T -v "$work/restore:/restore:ro" app "$@"; }

step "verify refuses without the identity, then passes with it"
! run_b admin backup verify --input "/restore/$archive" 2>"$work/refused.log"
grep -q "an age identity is required" "$work/refused.log"
run_b admin backup verify --input "/restore/$archive" --identity /restore/identity.txt

step "restore offline (timed)"
started=$(date +%s)
run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt | tee "$work/restore.json"
echo "restore seconds: $(( $(date +%s) - started ))"
test "$(json 'd["sessions_revoked"]' < "$work/restore.json")" = True

step "B serves A's data; old sessions are gone"
as_b dc schoty-drill-b up -d --wait --wait-timeout 120
b="http://127.0.0.1:$port_b" origin_b="http://localhost:$port_b"
test "$(curl -s -o /dev/null -w '%{http_code}' -b "$jar_a" "$b/api/v1/orgs")" = 401
jar_b="$work/cookie-b"
printf '{"email":"drill@example.test","password":"%s"}' "$password" |
  curl -fsS -o /dev/null -c "$jar_b" -H "Origin: $origin_b" -H 'Content-Type: application/json' --data-binary @- "$b/api/v1/auth/login"
test "$(curl -fsS -b "$jar_b" "$b/api/v1/orgs/$org/issues/$issue" | json 'd["title"]')" = "Drill issue"
curl -fsS -b "$jar_b" -o "$work/restored.bin" "$b/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
test "$(shasum -a 256 "$work/restored.bin" | cut -d' ' -f1)" = "$sum"

step "B refuses a second restore while running and into used data"
! run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt 2>"$work/refused.log"
grep -q "Schoty server is connected" "$work/refused.log"
as_b dc schoty-drill-b stop app
! run_b admin backup restore --input "/restore/$archive" --identity /restore/identity.txt 2>"$work/refused.log"
grep -q "restore target is not empty" "$work/refused.log"
step "test-restore: PASS"
