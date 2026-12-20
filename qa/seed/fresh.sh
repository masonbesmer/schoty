#!/usr/bin/env bash
# Creates a disposable Schoty instance and seeds it:  qa/seed/fresh.sh <project-name> <port> <image>
#   project-name  must start with "schoty-" (never the default "schoty")
#   port          host port, published on 127.0.0.1 (e.g. 18350); URL http://localhost:<port>
#   image         an existing local or pulled image, e.g. schoty-ux:local or ghcr.io/masonbesmer/schoty:3.0.1
# Instance env: SCHOTY_SEED_UI=false (the kit needs no /seed page), SCHOTY_SEED_STARTER=true, SCHOTY_PUBLIC_BOARDS=true.
# Extra seed.mjs options can follow after "--", e.g. qa/seed/fresh.sh schoty-a 18350 schoty-ux:local -- --skip s13
set -euo pipefail
name="${1:-}"; port="${2:-}"; image="${3:-}"
usage() { echo "usage: $0 <project-name schoty-*> <port> <image> [-- seed options]" >&2; exit 2; }
[ -n "$name" ] && [ -n "$port" ] || usage
case "$name" in schoty) echo "refusing the default project name 'schoty'" >&2; exit 2 ;; schoty-*) ;; *) echo "project name must start with 'schoty-'" >&2; exit 2 ;; esac
case "$port" in ''|*[!0-9]*) echo "port must be a number" >&2; exit 2 ;; esac
if [ -z "$image" ]; then
  echo "no image given. Name one explicitly (the newest local schoty* image is not a safe guess), e.g.:" >&2
  docker images --format '  {{.Repository}}:{{.Tag}}  ({{.CreatedSince}})' | grep -i schoty >&2 || true
  echo "or build one: docker build -f deploy/Dockerfile -t schoty-seed:local ." >&2
  exit 2
fi
shift 3; [ "${1:-}" = "--" ] && shift
docker image inspect "$image" >/dev/null 2>&1 || { echo "image $image not found locally; pull or build it first" >&2; exit 2; }
kit="$(cd "$(dirname "$0")" && pwd)"; repo="$(cd "$kit/../.." && pwd)"
url="http://localhost:$port"
out="$kit/out/localhost-$port"
if [ -n "$(docker compose -p "$name" ps -a -q 2>/dev/null)" ]; then echo "compose project $name already exists; run qa/seed/destroy.sh $name first" >&2; exit 2; fi
if [ -e "$out" ]; then echo "out dir $out exists (state of an earlier instance on this port); run destroy.sh for it or remove it" >&2; exit 2; fi
if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then echo "port $port is in use" >&2; exit 2; fi
start=$(date +%s)
mkdir -p "$out"
printf '%s\n' "$name" > "$out/fresh.marker"   # destroy.sh only acts on projects with this marker
"$repo/deploy/init-secrets.sh" "$out/secrets" >/dev/null
to_native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
export SCHOTY_IMAGE="$image" SCHOTY_PORT="127.0.0.1:$port" SCHOTY_BASE_URL="$url" SCHOTY_SECRETS_DIR="$(to_native "$out/secrets")"
export SCHOTY_SEED_UI=false SCHOTY_SEED_STARTER=true SCHOTY_PUBLIC_BOARDS=true
dc() { docker compose -p "$name" -f "$(to_native "$repo/compose.yaml")" "$@"; }
echo "starting $name ($image) on $url"
dc up -d --no-build --pull never --wait --wait-timeout 240
# /usr/local is a container path: keep Git Bash from rewriting it.
token="$(MSYS2_ARG_CONV_EXCL='/usr/local' dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p' | tr -d '\r')"
[ -n "$token" ] || { echo "no setup token from the instance" >&2; exit 1; }
node "$kit/seed.mjs" --url "$url" --setup-token "$token" --out "$out" "$@"
end=$(date +%s)
echo
echo "URL:      $url   (sign in as owner@example.test)"
echo "Accounts: $out/accounts.txt"
echo "Summary:  $out/summary.md"
echo "Wall time: $((end - start)) s   Destroy: qa/seed/destroy.sh $name"
