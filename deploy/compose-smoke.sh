#!/usr/bin/env bash
# Fresh-install smoke test (M01): builds the image, starts the services in a disposable
# compose project, checks health/readiness/metrics/web/DB isolation and that only the
# migrate and backup services hold the owner role (ADR 0069), completes setup, then
# verifies the same session and workspace after restart and a backup requested through
# the API, run by the backup worker.
# curl output is piped to grep without -q: grep -q exits at the first match and curl then
# fails with error 23 under pipefail.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=schoty-smoke SCHOTY_PORT=${SCHOTY_SMOKE_PORT:-18080} SCHOTY_SEED_STARTER=true # the Starter project check below; also standalone
export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT" SCHOTY_SECRETS_DIR="$PWD/.build/smoke-secrets"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() { status=$?; [ $status -ne 0 ] && dc logs --no-color --tail 80 migrate app backup || true; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$SCHOTY_SECRETS_DIR"; exit $status; }
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
base="http://127.0.0.1:$SCHOTY_PORT"

rm -rf "$SCHOTY_SECRETS_DIR"; ./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null
step "build and start"; dc up -d --build --wait --wait-timeout 180
step "health";   curl -fsS "$base/api/v4/health" | tee /dev/stderr | grep "\"version\":\"${SCHOTY_VERSION:-4.0.0}\"" >/dev/null
step "ready";    curl -fsS "$base/api/v4/ready"; echo
step "metrics requires token"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/metrics")" = 401
curl -fsS -H "Authorization: Bearer $(cat "$SCHOTY_SECRETS_DIR/metrics_token")" "$base/metrics" | grep schoty_http_request_duration_seconds >/dev/null
step "web app embedded"; curl -fsS "$base/" | grep '<div id="root">' >/dev/null
step "database not published" # (`docker compose port` prints ":0" for an unpublished port)
test -z "$(docker inspect -f '{{range $port, $bindings := .NetworkSettings.Ports}}{{if $bindings}}{{$port}} {{end}}{{end}}' "$(dc ps -q db)")"
step "app runs as non-root and the app role cannot bypass RLS"
test "$(docker inspect -f '{{.Config.User}}' "$(dc ps -q app)")" = "nonroot:nonroot"
dc exec -T db psql -U schoty_owner -d schoty -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='schoty_app'" | grep -qx f
step "migrations ran in migrate; the app holds no owner setting or secret"
test "$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$(dc ps -aq migrate)")" = "exited 0"
dc logs --no-color migrate | grep '"migrations applied"' >/dev/null
app="$(dc ps -q app)"
test "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$app" | { grep -c '^SCHOTY_DB_OWNER' || true; })" = 0
test "$(docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$app" | { grep -c '^/run/secrets/db_owner_password$' || true; })" = 0
docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$app" | grep '^/run/secrets/db_app_password$' >/dev/null
docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$(dc ps -q backup)" | grep '^/run/secrets/db_owner_password$' >/dev/null
step "guarded setup, full restart, read back"
setup_token="$(dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
setup_password="$(openssl rand -hex 24)"
cookie_jar="$SCHOTY_SECRETS_DIR/smoke-cookie"
printf '{"setupToken":"%s","email":"operator@example.test","displayName":"Smoke Operator","password":"%s"}' "$setup_token" "$setup_password" |
  curl -fsS -o /dev/null -c "$cookie_jar" -H "Origin: $SCHOTY_BASE_URL" -H 'Content-Type: application/json' --data-binary @- "$base/api/v4/setup"
unset setup_token setup_password
step "a backup requested through the API is queued (the worker's first scheduled run may still be active)"
for _ in {1..30}; do
  code="$(curl -s -o "$SCHOTY_SECRETS_DIR/run.json" -w '%{http_code}' -b "$cookie_jar" -X POST -H "Origin: $SCHOTY_BASE_URL" "$base/api/v4/admin/backups/runs")"
  [ "$code" = 202 ] && break
  sleep 1
done
test "$code" = 202
run_id="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])' < "$SCHOTY_SECRETS_DIR/run.json")"
dc down; dc up -d --wait --wait-timeout 120
curl -fsS "$base/api/v4/ready" | grep '"ready"' >/dev/null
curl -fsS -b "$cookie_jar" "$base/api/v4/workspaces" | python3 -c '
import json, sys
items = json.load(sys.stdin)["items"]
assert len(items) == 1 and items[0]["slug"] == "workspace" and items[0]["role"] == "owner"
'
test "$(dc exec -T db psql -U schoty_owner -d schoty -tAc "SELECT count(*) FROM projects WHERE key='START' AND visibility='private'")" = 1
step "River dispatches the committed setup events"
for _ in {1..20}; do
  dispatches="$(dc exec -T db psql -U schoty_owner -d schoty -tAc "SELECT count(*) FROM outbox_dispatches")"
  [ "$dispatches" = 2 ] && break
  sleep 1
done
test "$dispatches" = 2 # workspace and project (no team since ADR 0083)
step "the backup worker runs the requested backup"
for _ in {1..90}; do
  state="$(curl -fsS -b "$cookie_jar" "$base/api/v4/admin/backups" | python3 -c '
import json, sys
st = json.load(sys.stdin)
assert st["available"], st
print(next(r["state"] for r in st["runs"] if r["id"] == sys.argv[1]))' "$run_id")"
  [ "$state" = succeeded ] && break
  sleep 1
done
test "$state" = succeeded
dc exec -T backup /usr/local/bin/schoty admin backup list | grep schoty-backup- >/dev/null
step "compose-smoke: PASS"
