#!/usr/bin/env bash
# Upgrade matrix (V8-3, ADR 0062): deploy/upgrade-test.sh from every supported release to
# the current tree, one at a time, then a pass/fail table; non-zero if any fails.
#   v0.1.0   the tag: Atlas-named (upgrade-test.sh runs migrate-atlas)
#   3d15abf  v0.1.0 as built from main after the rename to Schoty
#   852bc16  the v0.2 release state (never tagged)
# SCHOTY_UPGRADE_SOURCES overrides the list. Logs stay in .build/upgrade-matrix/.
set -uo pipefail
cd "$(dirname "$0")/.."
logs="$PWD/.build/upgrade-matrix"
rm -rf "$logs"; mkdir -p "$logs"
failed=0 rows=()
for from in ${SCHOTY_UPGRADE_SOURCES:-v0.1.0 3d15abf 852bc16 v0.3.0 v0.4.0 v0.5.0 v0.6.0 v0.7.0 v0.8.0 v0.9.0 v1.0.0 v1.0.1 v1.1.0 v1.2.0}; do
  printf '== %s ' "$from"
  started=$(date +%s) result=PASS
  SCHOTY_UPGRADE_FROM=$from ./deploy/upgrade-test.sh >"$logs/$from.log" 2>&1 || { result=FAIL failed=1; }
  echo "$result"
  rows+=("$(printf '%-8s  %-6s  %5ss  %s' "$from" "$result" $(( $(date +%s) - started )) \
    "$(sed -n 's/^schema \([0-9]*\) -> \([0-9]*\)$/\1 -> \2/p' "$logs/$from.log")")")
  docker image rm "schoty-upgrade-old:$(git rev-parse --short "$from")" >/dev/null 2>&1 || true
done
printf '\n%-8s  %-6s  %6s  %s\n' source result time schema
printf '%s\n' "${rows[@]}"
exit $failed
