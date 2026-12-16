#!/usr/bin/env bash
# Builds the release archives of the reference agent adapter (ADR 0132):
#   scripts/agent-dist.sh <version> <output directory>
# One schoty-agent_<version>_<os>_<arch>.tar.gz per target, each holding the static binary
# (stamped with the version), the self-hosted runner templates (ADR 0079), LICENSE and
# NOTICE, plus SHA256SUMS over the archives. The archives are reproducible for a given
# commit, Go version and SOURCE_DATE_EPOCH (default: the commit time). Needs GNU tar.
set -euo pipefail

version=${1:-}
out=${2:-}
if [[ ! "$version" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ || -z "$out" ]]; then
  echo "usage: $0 <version> <output directory>" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd)
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git -C "$root" log -1 --format=%ct)}
targets=${SCHOTY_AGENT_TARGETS:-"linux/amd64 linux/arm64 darwin/amd64 darwin/arm64"}

mkdir -p "$out"
out=$(cd "$out" && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

for target in $targets; do
  os=${target%/*} arch=${target#*/}
  name="schoty-agent_${version}_${os}_${arch}"
  dir="$stage/$name"
  mkdir -p "$dir/selfhosted"
  (cd "$root/apps/agent" && CGO_ENABLED=0 GOOS=$os GOARCH=$arch \
    go build -trimpath -buildvcs=false -ldflags "-s -w -X main.version=$version" -o "$dir/schoty-agent" .)
  install -m 0755 "$root/apps/agent/selfhosted/schoty-claude" "$dir/selfhosted/schoty-claude"
  install -m 0644 "$root/apps/agent/selfhosted/settings.json" "$dir/selfhosted/settings.json"
  install -m 0644 "$root/LICENSE" "$root/NOTICE" "$dir/"
  tar --sort=name --owner=0 --group=0 --numeric-owner --mode=u+rwX,go+rX,go-w --mtime="@$SOURCE_DATE_EPOCH" \
    --format=gnu -C "$stage" -cf - "$name" | gzip -9n > "$out/$name.tar.gz"
done

(cd "$out" && sha256sum schoty-agent_"${version}"_*.tar.gz > SHA256SUMS && cat SHA256SUMS)
