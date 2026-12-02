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
secrets_root="$ATLAS_SECRETS_DIR"
projects=()
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() {
    for p in ${projects[@]+"${projects[@]}"}; do docker compose -p "$p" down -v --remove-orphans >/dev/null 2>&1 || true; done
    rm -rf "$secrets_root"
}
trap cleanup EXIT
./deploy/init-secrets.sh "$ATLAS_SECRETS_DIR" >/dev/null

# Starts one disposable instance on $ATLAS_PORT and prints its setup token. Callers
# record the project in the parent shell first so cleanup sees it.
start() {
    dc up -d --build --wait --wait-timeout 180 >&2
    dc exec -T app /usr/local/bin/atlas admin setup-token | sed -n '2p'
}
# Creates the same fixture account an operator would through /setup.
setup_account() {
    printf '{"setupToken":"%s","email":"simulator@example.test","displayName":"Simulator","password":"simulator fixture password"}' "$2" |
        curl -fsS -o /dev/null -H "Origin: $1" -H 'Content-Type: application/json' --data-binary @- "$1/api/v1/setup"
}

projects+=("$COMPOSE_PROJECT_NAME")
setup="$(start)"
test -n "$setup"
if [ "$mode" = browser ]; then
    ATLAS_E2E_URL="$ATLAS_BASE_URL" ATLAS_E2E_SETUP_TOKEN="$setup" pnpm --filter @atlas/web exec playwright test ${PLAYWRIGHT_ARGS:-}
else
    setup_account "$ATLAS_BASE_URL" "$setup"
    first="$ATLAS_BASE_URL"
    # A second independent instance (own database, instance ID and secrets) for
    # multi-server isolation.
    second_secrets="$secrets_root/b"
    mkdir -p "$second_secrets"
    ./deploy/init-secrets.sh "$second_secrets" >/dev/null
    export ATLAS_SECRETS_DIR="$second_secrets" COMPOSE_PROJECT_NAME="atlas-auth-ios-b"
    export ATLAS_PORT="${ATLAS_AUTH_PORT_B:-$((ATLAS_PORT + 1))}"
    export ATLAS_BASE_URL="http://localhost:$ATLAS_PORT"
    projects+=("$COMPOSE_PROJECT_NAME")
    setup="$(start)"
    test -n "$setup"
    setup_account "$ATLAS_BASE_URL" "$setup"
    unset setup
    roundtrip="$secrets_root/roundtrip"
    mkdir -p "$roundtrip"
    TEST_RUNNER_ATLAS_PRODUCT_URL="$first" TEST_RUNNER_ATLAS_PRODUCT_URL_B="$ATLAS_BASE_URL" \
        TEST_RUNNER_ATLAS_ROUNDTRIP_DIR="$roundtrip" make test-ios
    # Documents the app saved must load unchanged into the web editor.
    for f in seed description comment; do test -s "$roundtrip/$f.json" || { echo "missing iOS round-trip output $f.json" >&2; exit 1; }; done
    ATLAS_ROUNDTRIP_DIR="$roundtrip" pnpm --filter @atlas/editor exec vitest run test/roundtrip.test.ts
fi
