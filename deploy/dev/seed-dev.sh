#!/bin/sh
# Run by the operator's CI after deploy-dev.sh, in the same checkout, in a Node 22 image (ADR 0087, amendment "Seeded by
# default"). Fills the fresh dev database with the QA seed kit (qa/seed, from `develop` like this script) through
# the HTTP API, as the dev
# administrator. The variable SEED=false skips it. Variables: DEV_URL, DEV_ADMIN_EMAIL, DEV_ADMIN_PASSWORD.
set -eu

case "${SEED:-true}" in
  false | 0 | no | off) echo "SEED=$SEED: not seeding."; exit 0 ;;
esac
url="${DEV_URL:?DEV_URL missing}"
url="${url%/}"
: "${DEV_ADMIN_EMAIL:?DEV_ADMIN_EMAIL missing}"
: "${DEV_ADMIN_PASSWORD:?DEV_ADMIN_PASSWORD missing}"

# The deploy step writes the version it deployed; wait until the new build answers with it (the container may still
# be starting, or the old one still serving), at most 5 minutes.
want=$(cat .deployed-version 2>/dev/null || true)
i=0
while :; do
  have=$(wget -qO- "$url/api/v4/health" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true)
  if [ -n "$have" ] && { [ -z "$want" ] || [ "$have" = "$want" ]; }; then break; fi
  i=$((i + 1))
  [ "$i" -lt 60 ] || { echo "Dev did not report ${want:-a version} within 5 minutes (last: '${have:-no answer}')." >&2; exit 1; }
  sleep 5
done
echo "Dev is up as $have; seeding."

out=$(mktemp -d)
pw="$out/password"
umask 077
printf '%s' "$DEV_ADMIN_PASSWORD" > "$pw"
# seed.mjs exits non-zero only when it cannot start (instance unreachable, sign-in or workspace missing); steps that
# fail or are unsupported are listed in the summary and the run continues.
status=0
node qa/seed/seed.mjs --url "$url" --owner-email "$DEV_ADMIN_EMAIL" --owner-password-file "$pw" --out "$out/kit" || status=$?
rm -f "$pw"
# The summary (section table, version, inventory). accounts.txt holds the fixture logins and stays out of the log.
[ -f "$out/kit/summary.md" ] && cat "$out/kit/summary.md"
if [ -s "$out/kit/failures.log" ]; then echo "--- failures.log"; cat "$out/kit/failures.log"; fi
exit "$status"
