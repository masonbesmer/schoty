#!/usr/bin/env bash
# Fresh-install smoke test (M01): builds the image, starts the two services in a
# disposable compose project, checks health/readiness/metrics/web/DB isolation, writes a
# row, restarts everything, and checks the row survived. Only this project's volumes are removed.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=atlas-smoke ATLAS_PORT=${ATLAS_SMOKE_PORT:-18080}
export ATLAS_BASE_URL="http://localhost:$ATLAS_PORT" ATLAS_SECRETS_DIR="$PWD/.build/smoke-secrets"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() { status=$?; [ $status -ne 0 ] && dc logs --no-color --tail 80 app || true; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$ATLAS_SECRETS_DIR"; exit $status; }
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
base="http://127.0.0.1:$ATLAS_PORT"

rm -rf "$ATLAS_SECRETS_DIR"; ./deploy/init-secrets.sh "$ATLAS_SECRETS_DIR" >/dev/null
step "build and start"; dc up -d --build --wait --wait-timeout 180
step "health";   curl -fsS "$base/api/v1/health"; echo
step "ready";    curl -fsS "$base/api/v1/ready"; echo
step "metrics requires token"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/metrics")" = 401
curl -fsS -H "Authorization: Bearer $(cat "$ATLAS_SECRETS_DIR/metrics_token")" "$base/metrics" | grep -q atlas_http_request_duration_seconds
step "web app embedded"; curl -fsS "$base/" | grep -q '<div id="root">'
step "database not published"; ! dc port db 5432 >/dev/null 2>&1
step "app runs as non-root and the app role cannot bypass RLS"
test "$(docker inspect -f '{{.Config.User}}' "$(dc ps -q app)")" = "nonroot:nonroot"
dc exec -T db psql -U atlas_owner -d atlas -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='atlas_app'" | grep -qx f
step "write, full restart, read back"
dc exec -T db psql -U atlas_owner -d atlas -qc "INSERT INTO organizations (slug, name) VALUES ('smoke-org', 'Smoke')"
dc down; dc up -d --wait --wait-timeout 120
curl -fsS "$base/api/v1/ready" | grep -q '"ready"'
test "$(dc exec -T db psql -U atlas_owner -d atlas -tAc "SELECT count(*) FROM organizations WHERE slug='smoke-org'")" = 1
step "compose-smoke: PASS"
