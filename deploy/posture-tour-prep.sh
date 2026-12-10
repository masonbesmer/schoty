#!/usr/bin/env bash
# Prepares WorkspacePostureTourUITests for a physical device, whose test runner cannot
# reach a LAN server: the Mac signs in to the fixture account, creates the tour issue
# and mints a one-time native sign-in code. Prints TEST_RUNNER_ exports for xcodebuild.
# Usage: deploy/posture-tour-prep.sh https://host.local:8443 [curl CA file]
set -euo pipefail
base="${1:?server URL}"
ca=(); [ -n "${2:-}" ] && ca=(--cacert "$2")
jar="$(mktemp)"; trap 'rm -f "$jar"' EXIT
api() { curl -fsS ${ca[@]+"${ca[@]}"} -b "$jar" -c "$jar" -H "Origin: $base" -H 'Content-Type: application/json' "$@"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

api -o /dev/null --data '{"email":"simulator@example.test","password":"simulator fixture password"}' "$base/api/v2/auth/login"
workspace="$(api "$base/api/v2/workspaces" | jq -r '.items[0].id')"
project="$(api "$base/api/v2/workspaces/$workspace/projects" | jq -r '.items[] | select(.key=="START") | .id')"
title="Fold $(openssl rand -hex 3)"
key="$(api -H "Idempotency-Key: $(uuidgen)" --data "$(jq -n --arg p "$project" --arg t "$title" '{projectId:$p,title:$t}')" \
    "$base/api/v2/workspaces/$workspace/issues" | jq -r '.key')"
verifier="$(openssl rand 32 | b64url)"
challenge="$(printf %s "$verifier" | openssl dgst -sha256 -binary | b64url)"
state="$(uuidgen)"
redirect="$(api --data "$(jq -n --arg c "$challenge" --arg s "$state" \
    '{clientId:"schoty-ios",redirectUri:"schoty://auth/callback",codeChallenge:$c,codeChallengeMethod:"S256",state:$s}')" \
    "$base/api/v2/auth/authorize" | jq -r '.redirectTo')"
code="$(printf %s "$redirect" | sed -n 's/.*[?&]code=\([^&]*\).*/\1/p')"
printf 'export TEST_RUNNER_SCHOTY_PRODUCT_URL=%q TEST_RUNNER_SCHOTY_TOUR_CODE=%q TEST_RUNNER_SCHOTY_TOUR_VERIFIER=%q TEST_RUNNER_SCHOTY_TOUR_ISSUE=%q TEST_RUNNER_SCHOTY_TOUR_TITLE=%q\n' \
    "$base" "$code" "$verifier" "$key" "$title"
