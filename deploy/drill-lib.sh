# Shared by upgrade-test.sh, rollback-test.sh, restore-drill.sh and restore-cross-arch.sh (source it; needs $work).
step() { printf '\n== %s\n' "$*"; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

# refuses LOG CMD...: CMD must fail within 120 s. Success, or a hang (killed), fails the drill.
refuses() {
  local log=$1 status=0 pid timer
  shift
  "$@" >"$log" 2>&1 &
  pid=$!
  (sleep 120; kill "$pid" 2>/dev/null) &
  timer=$!
  wait "$pid" || status=$?
  kill "$timer" 2>/dev/null || true
  if [ "$status" -eq 0 ] || [ "$status" -ge 128 ]; then echo "expected a refusal, got exit $status: $*" >&2; return 1; fi
}

# api_of URL: the API base and tenant path segment of the server at URL. Schoty 1 serves
# /api/v1/orgs; Schoty 2 and 3 serve /api/v2/workspaces and answer 410 under /api/v1 (ADR 0083);
# Schoty 4 serves /api/v4/workspaces and answers 410 under both (ADR 0182).
api_of() {
  local v
  for v in v4 v2; do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' "$1/api/$v/health")" = 200 ]; then echo "$1/api/$v workspaces"; return; fi
  done
  echo "$1/api/v1 orgs"
}

# backup_via_worker URL JAR RESTART...: requests a backup through the API as the instance
# administrator of JAR (retrying while the backup worker has not started or a run is
# active), runs RESTART... so the worker ticks at once, and waits for the run to succeed.
backup_via_worker() {
  local a=$1 jar=$2 origin=${1/127.0.0.1/localhost} code run state api tenants
  shift 2
  read -r api tenants <<<"$(api_of "$a")"
  for _ in {1..60}; do
    code="$(curl -s -o "$work/run.json" -w '%{http_code}' -b "$jar" -X POST -H "Origin: $origin" "$api/admin/backups/runs")"
    [ "$code" = 202 ] && break
    sleep 1
  done
  test "$code" = 202
  run="$(json 'd["id"]' < "$work/run.json")"
  "$@"
  for _ in {1..90}; do
    state="$(curl -fsS -b "$jar" "$api/admin/backups" | python3 -c '
import json, sys
print(next(r["state"] for r in json.load(sys.stdin)["runs"] if r["id"] == sys.argv[1]))' "$run")"
    [ "$state" = succeeded ] && break
    sleep 1
  done
  test "$state" = succeeded
  echo "backup $run succeeded through the worker"
}

# seed URL SETUP_TOKEN: the first administrator, an issue and a 500 kB attachment.
# Sets password, workspace, issue, asset, sum.
seed() {
  local a=$1 origin=${1/127.0.0.1/localhost} jar="$work/cookie-seed" api tenants
  read -r api tenants <<<"$(api_of "$a")"
  password="$(openssl rand -hex 24)"
  printf '{"setupToken":"%s","email":"drill@example.test","displayName":"Drill Operator","password":"%s"}' "$2" "$password" |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$api/setup"
  post() { curl -fsS -b "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' "$@"; }
  workspace="$(curl -fsS -b "$jar" "$api/$tenants" | json 'd["items"][0]["id"]')"
  local project
  project="$(curl -fsS -b "$jar" "$api/$tenants/$workspace/projects" | json '[p["id"] for p in d["items"] if p["key"]=="START"][0]')"
  issue="$(post -H 'Idempotency-Key: drill-issue' --data "{\"projectId\":\"$project\",\"title\":\"Drill issue\"}" "$api/$tenants/$workspace/issues" | json 'd["id"]')"
  head -c 500000 /dev/urandom > "$work/payload.bin"
  sum="$(shasum -a 256 "$work/payload.bin" | cut -d' ' -f1)"
  asset="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: drill-file' --data "{\"name\":\"payload.bin\",\"byteSize\":500000,\"sha256\":\"$sum\"}" \
    "$api/$tenants/$workspace/issues/$issue/attachments/initiate" | json 'd["id"]')"
  curl -fsS -o /dev/null -b "$jar" -X PUT -H "Origin: $origin" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
    --data-binary @"$work/payload.bin" "$api/$tenants/$workspace/issues/$issue/attachments/$asset/content"
  post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: drill-done' "$api/$tenants/$workspace/issues/$issue/attachments/$asset/complete"
}

# check URL: signs in and compares the issue title and the attachment checksum with seed's.
check() {
  local a=$1 origin=${1/127.0.0.1/localhost} jar="$work/cookie-check" api tenants
  read -r api tenants <<<"$(api_of "$a")"
  rm -f "$jar"
  printf '{"email":"drill@example.test","password":"%s"}' "$password" |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$api/auth/login"
  test "$(curl -fsS -b "$jar" "$api/$tenants/$workspace/issues/$issue" | json 'd["title"]')" = "Drill issue"
  curl -fsS -b "$jar" -o "$work/restored.bin" "$api/$tenants/$workspace/issues/$issue/attachments/$asset/content"
  test "$(shasum -a 256 "$work/restored.bin" | cut -d' ' -f1)" = "$sum"
  echo "data and attachment checksum verified at $a"
}
