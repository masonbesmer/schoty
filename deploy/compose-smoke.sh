#!/usr/bin/env bash
# Fresh-install smoke test (M01): builds the image, starts the two services in a
# disposable compose project, checks health/readiness/metrics/web/DB isolation, completes
# setup, then verifies the same session and workspace after restart.
# curl output is piped to grep without -q: grep -q exits at the first match and curl then
# fails with error 23 under pipefail.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=schoty-smoke SCHOTY_PORT=${SCHOTY_SMOKE_PORT:-18080}
export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT" SCHOTY_SECRETS_DIR="$PWD/.build/smoke-secrets"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() { status=$?; [ $status -ne 0 ] && dc logs --no-color --tail 80 app || true; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$SCHOTY_SECRETS_DIR"; exit $status; }
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
base="http://127.0.0.1:$SCHOTY_PORT"

rm -rf "$SCHOTY_SECRETS_DIR"; ./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null
step "build and start"; dc up -d --build --wait --wait-timeout 180
step "health";   curl -fsS "$base/api/v1/health"; echo
step "ready";    curl -fsS "$base/api/v1/ready"; echo
step "metrics requires token"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/metrics")" = 401
curl -fsS -H "Authorization: Bearer $(cat "$SCHOTY_SECRETS_DIR/metrics_token")" "$base/metrics" | grep schoty_http_request_duration_seconds >/dev/null
step "web app embedded"; curl -fsS "$base/" | grep '<div id="root">' >/dev/null
step "database not published"; ! dc port db 5432 >/dev/null 2>&1
step "app runs as non-root and the app role cannot bypass RLS"
test "$(docker inspect -f '{{.Config.User}}' "$(dc ps -q app)")" = "nonroot:nonroot"
dc exec -T db psql -U schoty_owner -d schoty -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='schoty_app'" | grep -qx f
step "guarded setup, full restart, read back"
setup_token="$(dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
setup_password="$(openssl rand -hex 24)"
cookie_jar="$SCHOTY_SECRETS_DIR/smoke-cookie"
printf '{"setupToken":"%s","email":"operator@example.test","displayName":"Smoke Operator","password":"%s"}' "$setup_token" "$setup_password" |
  curl -fsS -o /dev/null -c "$cookie_jar" -H "Origin: $SCHOTY_BASE_URL" -H 'Content-Type: application/json' --data-binary @- "$base/api/v1/setup"
unset setup_token setup_password
dc down; dc up -d --wait --wait-timeout 120
curl -fsS "$base/api/v1/ready" | grep '"ready"' >/dev/null
curl -fsS -b "$cookie_jar" "$base/api/v1/orgs" | python3 -c '
import json, sys
items = json.load(sys.stdin)["items"]
assert len(items) == 1 and items[0]["slug"] == "workspace" and items[0]["role"] == "owner"
'
test "$(dc exec -T db psql -U schoty_owner -d schoty -tAc "SELECT count(*) FROM projects WHERE key='START' AND visibility='private'")" = 1
step "River dispatches the committed setup events"
for _ in {1..20}; do
  dispatches="$(dc exec -T db psql -U schoty_owner -d schoty -tAc "SELECT count(*) FROM outbox_dispatches")"
  [ "$dispatches" = 3 ] && break
  sleep 1
done
test "$dispatches" = 3
step "compose-smoke: PASS"
