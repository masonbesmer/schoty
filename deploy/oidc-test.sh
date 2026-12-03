#!/usr/bin/env bash
# OIDC release check (M02, G0 item 2): a disposable Authentik (pinned, deploy/oidc/) as
# the identity provider for a disposable Atlas. Everything is created here and removed on
# exit: a throwaway CA and certificate for authentik.localhost (served by a pinned nginx), random secrets, a test
# user, and both Compose projects. Nothing is installed in the system or browser trust.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build
# A fresh path each run: Docker Desktop can serve stale entries for a re-created bind source.
work="$(mktemp -d "$PWD/.build/oidc.XXXXXXXX")"
idp_port=${ATLAS_OIDC_IDP_PORT:-9443} port=${ATLAS_OIDC_PORT:-18095}
export ATLAS_OIDC_WORK="$work" ATLAS_OIDC_IDP_PORT="$idp_port"
export COMPOSE_PROJECT_NAME=atlas-oidc ATLAS_PORT="$port" ATLAS_BASE_URL="http://localhost:$port" ATLAS_SECRETS_DIR="$work/atlas-secrets"
idp() { docker compose -p atlas-oidc-idp -f deploy/oidc/compose.authentik.yaml "$@"; }
app() { docker compose -p atlas-oidc -f compose.yaml -f deploy/oidc/compose.atlas-oidc.yaml "$@"; }
cleanup() {
  status=$?
  if [ -n "${ATLAS_OIDC_KEEP:-}" ]; then echo "kept: $work (ATLAS_OIDC_KEEP)"; exit $status; fi
  if [ $status -ne 0 ]; then app logs --no-color --tail 30 app || true; idp logs --no-color --tail 30 server worker || true; fi
  app down -v --remove-orphans >/dev/null 2>&1 || true
  idp down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
  exit $status
}
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }

mkdir -p "$work/certs"
step "throwaway CA and certificate for authentik.localhost (2 days)"
(
  cd "$work"; umask 077
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj "/CN=Atlas OIDC test CA" \
    -keyout ca.key -out ca.pem -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" 2>/dev/null
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=authentik.localhost" \
    -keyout certs/privkey.pem -out leaf.csr 2>/dev/null
  printf 'subjectAltName=DNS:authentik.localhost\nextendedKeyUsage=serverAuth\n' > ext
  openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 -extfile ext -out certs/fullchain.pem 2>/dev/null
  rm ca.key leaf.csr ext
  openssl rand -hex 32 > authentik_secret_key; openssl rand -hex 16 > authentik_pg_password; openssl rand -hex 24 > oidc_client_secret
  # Containers run as other users; the directory itself stays private to this user.
  chmod 755 certs; chmod 644 ca.pem certs/* authentik_secret_key authentik_pg_password oidc_client_secret
)
chmod 700 "$work"
spki="$(openssl x509 -in "$work/certs/fullchain.pem" -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64)"
export ATLAS_OIDC_CLIENT_SECRET="$(cat "$work/oidc_client_secret")" ATLAS_OIDC_TEST_PASSWORD="idp-$(openssl rand -hex 12)"
export ATLAS_OIDC_REDIRECT_URI="$ATLAS_BASE_URL/api/v1/auth/oidc/callback"

step "Authentik 2026.8.5 behind TLS, with the Atlas blueprint"
idp up -d --wait --wait-timeout 300
issuer="https://authentik.localhost:$idp_port/application/o/atlas/"
# The blueprint looks up the flows, scope mappings, and signing key that Authentik's
# system blueprints create at start-up; wait for them, then apply it.
ready="SELECT (SELECT count(*) FROM authentik_crypto_certificatekeypair WHERE name = 'authentik Self-signed Certificate')
  + (SELECT count(*) FROM authentik_core_propertymapping WHERE managed IN ('goauthentik.io/providers/oauth2/scope-openid',
     'goauthentik.io/providers/oauth2/scope-email', 'goauthentik.io/providers/oauth2/scope-profile'))
  + (SELECT count(*) FROM authentik_flows_flow WHERE slug IN ('default-provider-authorization-implicit-consent',
     'default-provider-invalidation-flow', 'default-authentication-flow'))"
for i in $(seq 1 90); do
  [ "$(idp exec -T db psql -U authentik -d authentik -tAc "$ready" 2>/dev/null)" = 7 ] && break
  [ "$i" = 90 ] && { echo "Authentik did not create its default flows, scope mappings, and signing key" >&2; exit 1; }
  sleep 2
done
idp exec -T worker ak apply_blueprint custom/atlas.yaml > "$work/blueprint.log" 2>&1 || { grep -E "invalid|rror" "$work/blueprint.log" | tail -5 >&2; exit 1; }
for i in $(seq 1 30); do
  if curl -fsS -o /dev/null --cacert "$work/ca.pem" --resolve "authentik.localhost:$idp_port:127.0.0.1" "${issuer}.well-known/openid-configuration" 2>/dev/null; then break; fi
  [ "$i" = 30 ] && { echo "Authentik never served the Atlas provider over the test certificate" >&2; exit 1; }
  sleep 2
done
echo "issuer $issuer verified against the test CA"

step "Atlas with OIDC configured"
./deploy/init-secrets.sh "$ATLAS_SECRETS_DIR" >/dev/null
app up -d --build --wait --wait-timeout 180
app exec -T app /usr/local/bin/atlas config check | grep -q '"oidc_issuer": *"https://authentik.localhost'
token="$(app exec -T app /usr/local/bin/atlas admin setup-token | sed -n '2p')"
atlas_password="atlas-$(openssl rand -hex 12)"
printf '{"setupToken":"%s","email":"owner@example.test","displayName":"OIDC Owner","password":"%s"}' "$token" "$atlas_password" |
  curl -fsS -o /dev/null -H "Origin: $ATLAS_BASE_URL" -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:$port/api/v1/setup"
curl -fsS "http://127.0.0.1:$port/api/v1/instance" | grep '"oidcProvider":"Authentik"' >/dev/null

[ -n "${ATLAS_OIDC_KEEP:-}" ] && printf 'export ATLAS_E2E_URL=%q ATLAS_OIDC_SPKI=%q ATLAS_OIDC_ATLAS_EMAIL=owner@example.test ATLAS_OIDC_ATLAS_PASSWORD=%q ATLAS_OIDC_USERNAME=atlas-oidc-tester ATLAS_OIDC_PASSWORD=%q\n' \
  "$ATLAS_BASE_URL" "$spki" "$atlas_password" "$ATLAS_OIDC_TEST_PASSWORD" > "$work/rerun.env"
step "browser: unlinked refusal, link, sign-in with Authentik"
ATLAS_E2E_URL="$ATLAS_BASE_URL" ATLAS_OIDC_SPKI="$spki" ATLAS_OIDC_ATLAS_EMAIL=owner@example.test ATLAS_OIDC_ATLAS_PASSWORD="$atlas_password" \
  ATLAS_OIDC_USERNAME=atlas-oidc-tester ATLAS_OIDC_PASSWORD="$ATLAS_OIDC_TEST_PASSWORD" \
  pnpm --filter @atlas/web exec playwright test -c playwright.oidc.config.ts

step "server records: one link, refusals audited, no email-based linking"
q() { app exec -T db psql -U atlas_owner -d atlas -tAc "$1"; }
test "$(q "SELECT count(*) FROM oidc_identities WHERE issuer = '$issuer'")" = 1
test "$(q "SELECT count(*) FROM audit_events WHERE action = 'auth.oidc_linked'")" = 1
test "$(q "SELECT count(*) FROM audit_events WHERE action = 'auth.oidc_not_linked'")" -ge 1
test "$(q "SELECT count(*) FROM users")" = 1
step "test-oidc: PASS"
