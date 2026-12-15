#!/usr/bin/env bash
# task test-plugin (V6-4): the real server and PostgreSQL in a disposable compose project
# with examples/plugin-hello behind a throwaway CA, driven by
# examples/plugin-hello/test/plugin.test.ts. Ports and project name differ from
# task test-e2e so both can run at once.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME="${SCHOTY_PLUGIN_TEST_PROJECT:-schoty-plugin-test}"
export SCHOTY_PORT="${SCHOTY_PLUGIN_TEST_PORT:-18281}"
export SCHOTY_PLUGIN_PORT="${SCHOTY_PLUGIN_TEST_PLUGIN_PORT:-18283}"
export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT"
export SCHOTY_IMAGE="schoty-plugin-test:local"
# The test installs into the Workspace workspace and its Starter project, which new instances
# only get with SCHOTY_SEED_STARTER (Taskfile.yml sets it too; this script also runs on its own).
export SCHOTY_SEED_STARTER=true
mkdir -p .build
work="$(mktemp -d "$PWD/.build/plugin-test.XXXXXXXX")"
export SCHOTY_PLUGIN_TEST_DIR="$work" SCHOTY_SECRETS_DIR="$work/secrets"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" -f compose.yaml -f deploy/compose.plugin-test.yaml "$@"; }
cleanup() {
    status=$?
    if [ "$status" -ne 0 ]; then dc logs --no-color app plugin 2>&1 | tail -n 60 >&2 || true; fi
    dc down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$work"
    exit "$status"
}
trap cleanup EXIT
mkdir -p "$SCHOTY_SECRETS_DIR" "$work/tls" "$work/credentials"
./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null

# Throwaway CA (key deleted once it has signed) and a certificate for the host name "plugin".
tls="$work/tls"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=Schoty plugin test CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" \
    -keyout "$tls/ca.key" -out "$tls/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=plugin" -keyout "$tls/plugin.key" -out "$tls/plugin.csr" 2>/dev/null
printf 'subjectAltName=DNS:plugin\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > "$tls/ext.cnf"
openssl x509 -req -in "$tls/plugin.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca.key" -CAcreateserial -days 1 \
    -extfile "$tls/ext.cnf" -out "$tls/plugin.pem" 2>/dev/null
rm -f "$tls/ca.key" "$tls/plugin.csr" "$tls/ext.cnf" "$tls/ca.srl"
chmod 644 "$tls/ca.pem" "$tls/plugin.pem" "$tls/plugin.key"

dc up -d --build --wait --wait-timeout 180 >&2
setup="$(dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
test -n "$setup"
SCHOTY_PLUGIN_TEST_URL="$SCHOTY_BASE_URL" SCHOTY_PLUGIN_TEST_SETUP_TOKEN="$setup" \
    SCHOTY_PLUGIN_TEST_PLUGIN_PORT="$SCHOTY_PLUGIN_PORT" SCHOTY_PLUGIN_TEST_CA_FILE="$tls/ca.pem" \
    SCHOTY_PLUGIN_TEST_CREDENTIALS_DIR="$work/credentials" node examples/plugin-hello/test/plugin.test.ts
