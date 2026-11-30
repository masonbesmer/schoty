#!/usr/bin/env bash
# Real, disposable PostgreSQL and Atlas for the P1-5 client auth gates.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:?use browser or ios}"
case "$mode" in browser|ios) ;; *) exit 2 ;; esac
export COMPOSE_PROJECT_NAME="atlas-auth-$mode"
export ATLAS_PORT="${ATLAS_AUTH_PORT:-18081}"
export ATLAS_BASE_URL="http://localhost:$ATLAS_PORT"
export ATLAS_IMAGE="atlas-auth-$mode:local"
mkdir -p .build
export ATLAS_SECRETS_DIR="$(mktemp -d "$PWD/.build/client-auth.XXXXXXXX")"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() {
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$ATLAS_SECRETS_DIR"
}
trap cleanup EXIT
./deploy/init-secrets.sh "$ATLAS_SECRETS_DIR" >/dev/null
dc up -d --build --wait --wait-timeout 180
setup="$(dc exec -T app /usr/local/bin/atlas admin setup-token | sed -n '2p')"
test -n "$setup"
if [ "$mode" = browser ]; then
    ATLAS_E2E_URL="$ATLAS_BASE_URL" ATLAS_E2E_SETUP_TOKEN="$setup" pnpm --filter @atlas/web exec playwright test
else
    printf '{"setupToken":"%s","email":"simulator@example.test","displayName":"Simulator","password":"simulator fixture password"}' "$setup" |
        curl -fsS -o /dev/null -H "Origin: $ATLAS_BASE_URL" -H 'Content-Type: application/json' --data-binary @- "$ATLAS_BASE_URL/api/v1/setup"
    unset setup
    TEST_RUNNER_ATLAS_PRODUCT_URL="$ATLAS_BASE_URL" make test-ios
fi
