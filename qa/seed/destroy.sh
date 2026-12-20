#!/usr/bin/env bash
# Removes a compose project made by fresh.sh (containers, volumes, network) and its out dir:  qa/seed/destroy.sh <project-name>
# Only acts on names starting with "schoty-" that have a fresh.sh marker in qa/seed/out/*/fresh.marker.
set -euo pipefail
name="${1:-}"
case "$name" in schoty-*) ;; *) echo "usage: $0 <schoty-* project made by fresh.sh>" >&2; exit 2 ;; esac
kit="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$kit/../.." && pwd)"
out=""
for m in "$kit"/out/*/fresh.marker; do [ -f "$m" ] && [ "$(tr -d '\r\n' < "$m")" = "$name" ] && out="$(dirname "$m")"; done
[ -n "$out" ] || { echo "no fresh.sh marker for $name under $kit/out; refusing" >&2; exit 2; }
to_native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
# compose.yaml requires these to parse; values do not matter for down.
export SCHOTY_BASE_URL=http://localhost SCHOTY_SECRETS_DIR="$(to_native "$out/secrets")"
docker compose -p "$name" -f "$(to_native "$repo/compose.yaml")" down -v --remove-orphans
rm -rf "$out"
echo "destroyed $name and removed $out"
