#!/usr/bin/env bash
# Rollback drill (V8-3, ADR 0062). The previous release (SCHOTY_ROLLBACK_FROM, default:
# the newest tag) is installed, gets data and an attachment, and takes the pre-upgrade
# backup. The upgrade then fails: the image is the current tree plus two test-only
# migrations, built from a scratch copy and never committed; the first applies, the
# second fails. Both images must refuse the half-upgraded database. Rollback removes the
# failed volumes and restores the pre-upgrade backup with the previous image; the data
# and the attachment checksum must come back. Owner-role commands run in the service that
# holds the owner role: `app` up to v0.9, `migrate` and `backup` since (ADR 0069).
set -euo pipefail
cd "$(dirname "$0")/.."
# The drill data goes into the Workspace workspace and its Starter project, which new instances
# only get with SCHOTY_SEED_STARTER (Taskfile.yml sets it too; this script also runs on its own).
export SCHOTY_SEED_STARTER=true
work="$PWD/.build/rollback-test"
port=${SCHOTY_ROLLBACK_PORT:-18094}
from=${SCHOTY_ROLLBACK_FROM:-$(git describe --tags --abbrev=0)}
prev_image="schoty-rollback-prev:local" bad_image="schoty-rollback-bad:local"
as_r() { COMPOSE_PROJECT_NAME=schoty-rollback SCHOTY_PORT=$port SCHOTY_BASE_URL="http://localhost:$port" SCHOTY_SECRETS_DIR="$work/secrets" "$@"; }
prev() { as_r env SCHOTY_IMAGE="$prev_image" docker compose -p schoty-rollback -f "$work/prev/compose.yaml" "$@"; }
bad() { as_r env SCHOTY_IMAGE="$bad_image" docker compose -p schoty-rollback -f compose.yaml "$@"; }
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then cat "$work"/*.log 2>/dev/null || true; prev logs --no-color --tail 40 app || true; bad logs --no-color --tail 40 migrate app backup || true; fi
  bad down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$prev_image" "$bad_image" >/dev/null 2>&1 || true
  git worktree remove --force "$work/prev" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit $status
}
trap cleanup EXIT
source deploy/drill-lib.sh
schema() { prev exec -T db psql -U schoty_owner -d schoty -tAc "SELECT max(version_id) FROM goose_db_version WHERE is_applied"; }

rm -rf "$work"; mkdir -p "$work/restore"
step "build the previous release ($from) and the failing upgrade"
git worktree prune; git worktree add --detach "$work/prev" "$from" >/dev/null
docker build -q -f "$work/prev/deploy/Dockerfile" -t "$prev_image" "$work/prev" >/dev/null
pb=app; grep -q '^  backup:' "$work/prev/compose.yaml" && pb=backup # the previous release's backup service
git ls-files -co --exclude-standard | rsync -a --files-from=- . "$work/bad/"
cat > "$work/bad/apps/server/internal/db/migrations/90000_rollback_drill.sql" <<'SQL'
-- +goose Up
CREATE TABLE rollback_drill (id int);
-- +goose Down
DROP TABLE rollback_drill;
SQL
cat > "$work/bad/apps/server/internal/db/migrations/90001_rollback_drill_fails.sql" <<'SQL'
-- +goose Up
SELECT 1 / 0;
-- +goose Down
SELECT 1;
SQL
docker build -q -f "$work/bad/deploy/Dockerfile" -t "$bad_image" "$work/bad" >/dev/null
./deploy/init-secrets.sh "$work/secrets" >/dev/null

step "previous release: install, data, pre-upgrade backup"
prev up -d --wait --wait-timeout 180
before="$(schema)"
seed "http://127.0.0.1:$port" "$(prev exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
archive="$(prev exec -T "$pb" /usr/local/bin/schoty admin backup create --no-encrypt | json 'd["archive"]')"
prev cp "$pb:/var/lib/schoty-backups/$archive" "$work/restore/$archive"
chmod 0644 "$work/restore/$archive"

step "the upgrade fails half-way"
prev stop app "$pb"
refuses "$work/failed.log" bad run --rm --no-deps -T migrate
grep -q "90001" "$work/failed.log"
test "$(schema)" = 90000
echo "schema $before -> 90000 (90001 failed)"

step "both images refuse the half-upgraded database"
refuses "$work/bad.log" bad run --rm --no-deps -T app serve
grep -q "90001" "$work/bad.log"
refuses "$work/prev.log" prev run --rm --no-deps -T app serve
grep -q "newer than this binary" "$work/prev.log"
test "$(schema)" = 90000

step "rollback: fresh volumes, restore the pre-upgrade backup with the previous image (timed)"
started=$(date +%s)
prev down -v --remove-orphans
prev up -d --wait db
prev run --rm --no-deps -T -v "$work/restore:/restore:ro" "$pb" admin backup restore --input "/restore/$archive" | json 'd["schema_version"]'
prev up -d --wait --wait-timeout 120
echo "rollback seconds: $(( $(date +%s) - started ))"
test "$(schema)" = "$before"
check "http://127.0.0.1:$port"
step "test-rollback: PASS (from $from, schema $before)"
