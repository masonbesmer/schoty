#!/usr/bin/env bash
# Real, disposable PostgreSQL and Schoty for the P1-5 client auth gates.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:?use browser or ios}"
case "$mode" in browser|ios) ;; *) exit 2 ;; esac
export COMPOSE_PROJECT_NAME="schoty-auth-$mode"
# The browser journeys publish public boards (V6-5); the instance setting is off by default.
# Browser runs use a 1 MiB attachment limit, so the size-limit journey (V12-8) stays small.
# The journeys start from the Workspace workspace and its Starter project, which new instances only get with SCHOTY_SEED_STARTER.
if [ "$mode" = browser ]; then export SCHOTY_PUBLIC_BOARDS=true SCHOTY_ATTACHMENT_MAX_BYTES=1048576 SCHOTY_SEED_STARTER=true; fi
export SCHOTY_PORT="${SCHOTY_AUTH_PORT:-18081}"
export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT"
export SCHOTY_IMAGE="schoty-auth-$mode:local"
mkdir -p .build
export SCHOTY_SECRETS_DIR="$(mktemp -d "$PWD/.build/client-auth.XXXXXXXX")"
secrets_root="$SCHOTY_SECRETS_DIR"
projects=()
# The fake Git host overlay serves Git checks and branch creation to the client tests.
export SCHOTY_FAKEGIT_PORT="${SCHOTY_FAKEGIT_PORT:-18090}"
fakegit="http://127.0.0.1:$SCHOTY_FAKEGIT_PORT"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" -f compose.yaml -f deploy/compose.fakegit.yaml "$@"; }
cleanup() {
    for p in ${projects[@]+"${projects[@]}"}; do docker compose -p "$p" -f compose.yaml -f deploy/compose.fakegit.yaml down -v --remove-orphans >/dev/null 2>&1 || true; done
    rm -rf "$secrets_root"
}
trap cleanup EXIT
./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null

# Starts one disposable instance on $SCHOTY_PORT and prints its setup token. Callers
# record the project in the parent shell first so cleanup sees it.
start() {
    dc up -d --build --wait --wait-timeout 180 >&2
    dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p'
}
# Creates the same fixture account an operator would through /setup.
setup_account() {
    printf '{"setupToken":"%s","email":"simulator@example.test","displayName":"Simulator","password":"simulator fixture password"}' "$2" |
        curl -fsS -o /dev/null -H "Origin: $1" -H 'Content-Type: application/json' --data-binary @- "$1/api/v4/setup"
}

projects+=("$COMPOSE_PROJECT_NAME")
setup="$(start)"
test -n "$setup"
if [ "$mode" = browser ]; then
    SCHOTY_E2E_URL="$SCHOTY_BASE_URL" SCHOTY_E2E_SETUP_TOKEN="$setup" SCHOTY_E2E_FAKEGIT="$fakegit" pnpm --filter @schoty/web exec playwright test ${PLAYWRIGHT_ARGS:-}
else
    setup_account "$SCHOTY_BASE_URL" "$setup"
    first="$SCHOTY_BASE_URL"
    # A second independent instance (own database, instance ID and secrets) for
    # multi-server isolation.
    second_secrets="$secrets_root/b"
    mkdir -p "$second_secrets"
    ./deploy/init-secrets.sh "$second_secrets" >/dev/null
    export SCHOTY_SECRETS_DIR="$second_secrets" COMPOSE_PROJECT_NAME="schoty-auth-ios-b"
    export SCHOTY_PORT="${SCHOTY_AUTH_PORT_B:-$((SCHOTY_PORT + 1))}" SCHOTY_FAKEGIT_PORT="$((SCHOTY_FAKEGIT_PORT + 1))"
    export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT"
    projects+=("$COMPOSE_PROJECT_NAME")
    setup="$(start)"
    test -n "$setup"
    setup_account "$SCHOTY_BASE_URL" "$setup"
    unset setup
    # V20-2: the upgrade notice the 2.0 migration gives an administrator, here so that only
    # V20UITests, which signs in to this instance, sees the banner.
    dc exec -T db psql -U schoty_owner -d schoty -v ON_ERROR_STOP=1 -qc \
        "INSERT INTO upgrade_notices (user_id, key) SELECT id, 'workspaces-2.0' FROM users WHERE email_normalized = 'simulator@example.test'" >/dev/null
    roundtrip="$secrets_root/roundtrip"
    mkdir -p "$roundtrip"
    TEST_RUNNER_SCHOTY_PRODUCT_URL="$first" TEST_RUNNER_SCHOTY_PRODUCT_URL_B="$SCHOTY_BASE_URL" TEST_RUNNER_SCHOTY_FAKEGIT_URL="$fakegit" \
        TEST_RUNNER_SCHOTY_ROUNDTRIP_DIR="$roundtrip" task test-ios
    # Documents the app saved must load unchanged into the web editor.
    for f in seed description comment; do test -s "$roundtrip/$f.json" || { echo "missing iOS round-trip output $f.json" >&2; exit 1; }; done
    SCHOTY_ROUNDTRIP_DIR="$roundtrip" pnpm --filter @schoty/editor exec vitest run test/roundtrip.test.ts
fi
