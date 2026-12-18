#!/usr/bin/env bash
# Cross-architecture restore (V8-3, ADR 0062): a backup made by the linux/arm64 image
# restores into a linux/amd64 install (app and database), and a backup of that install
# restores back into a fresh linux/arm64 one. The other architecture runs under
# emulation (on a Mac: Docker Desktop's). Data and the attachment checksum are checked.
set -euo pipefail
cd "$(dirname "$0")/.."
# The drill data goes into the Workspace workspace and its Starter project, which new instances
# only get with SCHOTY_SEED_STARTER (Taskfile.yml sets it too; this script also runs on its own).
export SCHOTY_SEED_STARTER=true
work="$PWD/.build/restore-cross-arch"
port_a=${SCHOTY_XARCH_PORT_A:-18096} port_b=${SCHOTY_XARCH_PORT_B:-18097}
# inst ARCH PROJECT PORT SECRETS compose-args...: one install of the given architecture.
inst() {
  COMPOSE_PROJECT_NAME=$2 SCHOTY_PORT=$3 SCHOTY_BASE_URL="http://localhost:$3" SCHOTY_SECRETS_DIR="$work/$4" SCHOTY_IMAGE="schoty-xarch:$1" \
    docker compose -p "$2" -f compose.yaml -f "$work/$1.yaml" "${@:5}"
}
arm() { inst arm64 schoty-xarch-a "$port_a" secrets-a "$@"; }
amd() { inst amd64 schoty-xarch-b "$port_b" secrets-b "$@"; }
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then arm logs --no-color --tail 40 app || true; amd logs --no-color --tail 40 app || true; fi
  arm down -v --remove-orphans >/dev/null 2>&1 || true
  amd down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm schoty-xarch:arm64 schoty-xarch:amd64 >/dev/null 2>&1 || true
  docker image rm --platform linux/amd64 "$(sed -n 's/^ *image: \(postgres:.*\)$/\1/p' compose.yaml)" >/dev/null 2>&1 || true # the emulated database
  rm -rf "$work"
  exit $status
}
trap cleanup EXIT
source deploy/drill-lib.sh
# backup INSTALL: an unencrypted archive copied to $work/restore; prints its name.
backup() {
  local name
  name="$("$1" exec -T backup /usr/local/bin/schoty admin backup create --no-encrypt | json 'd["archive"]')"
  "$1" cp "backup:/var/lib/schoty-backups/$name" "$work/restore/$name" >/dev/null
  chmod 0644 "$work/restore/$name"
  echo "$name"
}
# restore INSTALL ARCHIVE ARCH: offline restore into fresh volumes, start, check the architecture.
restore() {
  "$1" up -d --wait db
  "$1" run --rm --no-deps -T -v "$work/restore:/restore:ro" backup admin backup restore --input "/restore/$2" | json 'd["schema_version"]'
  "$1" up -d --wait --wait-timeout 300
  for service in app backup db; do # the platform each container was created from
    test "$(docker inspect -f '{{.ImageManifestDescriptor.Platform.Architecture}}' "$("$1" ps -q "$service")")" = "$3"
  done
  echo "app, backup and db run linux/$3"
}

rm -rf "$work"; mkdir -p "$work/restore"
step "build linux/arm64 and linux/amd64 images"
for arch in arm64 amd64; do
  docker buildx build -q --platform "linux/$arch" --load -f deploy/Dockerfile -t "schoty-xarch:$arch" . >/dev/null
  printf 'services:\n' > "$work/$arch.yaml"
  for service in db migrate app backup; do printf '  %s: { platform: linux/%s }\n' "$service" "$arch" >> "$work/$arch.yaml"; done
done
./deploy/init-secrets.sh "$work/secrets-a" >/dev/null
./deploy/init-secrets.sh "$work/secrets-b" >/dev/null
cp "$work/secrets-a/master_key" "$work/secrets-b/master_key"

step "arm64 install: data, attachment, backup"
arm up -d --wait --wait-timeout 180
seed "http://127.0.0.1:$port_a" "$(arm exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
from_arm="$(backup arm)"

step "restore the arm64 backup into an amd64 install (timed)"
started=$(date +%s)
restore amd "$from_arm" amd64
echo "restore seconds: $(( $(date +%s) - started ))"
check "http://127.0.0.1:$port_b"
from_amd="$(backup amd)"

step "and back: the amd64 backup into a fresh arm64 install"
arm down -v --remove-orphans
restore arm "$from_amd" arm64
check "http://127.0.0.1:$port_a"
step "test-restore-cross-arch: PASS"
