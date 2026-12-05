# Shared by upgrade-test.sh, rollback-test.sh and restore-cross-arch.sh (source it; needs $work).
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

# seed URL SETUP_TOKEN: the first administrator, an issue and a 500 kB attachment.
# Sets password, org, issue, asset, sum.
seed() {
  local a=$1 origin=${1/127.0.0.1/localhost} jar="$work/cookie-seed"
  password="$(openssl rand -hex 24)"
  printf '{"setupToken":"%s","email":"drill@example.test","displayName":"Drill Operator","password":"%s"}' "$2" "$password" |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$a/api/v1/setup"
  post() { curl -fsS -b "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' "$@"; }
  org="$(curl -fsS -b "$jar" "$a/api/v1/orgs" | json 'd["items"][0]["id"]')"
  local project
  project="$(curl -fsS -b "$jar" "$a/api/v1/orgs/$org/projects" | json '[p["id"] for p in d["items"] if p["key"]=="START"][0]')"
  issue="$(post -H 'Idempotency-Key: drill-issue' --data "{\"projectId\":\"$project\",\"title\":\"Drill issue\"}" "$a/api/v1/orgs/$org/issues" | json 'd["id"]')"
  head -c 500000 /dev/urandom > "$work/payload.bin"
  sum="$(shasum -a 256 "$work/payload.bin" | cut -d' ' -f1)"
  asset="$(post -H 'If-Match: "1"' -H 'Idempotency-Key: drill-file' --data "{\"name\":\"payload.bin\",\"byteSize\":500000,\"sha256\":\"$sum\"}" \
    "$a/api/v1/orgs/$org/issues/$issue/attachments/initiate" | json 'd["id"]')"
  curl -fsS -o /dev/null -b "$jar" -X PUT -H "Origin: $origin" -H 'If-Match: "1"' -H 'Content-Type: application/octet-stream' \
    --data-binary @"$work/payload.bin" "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
  post -o /dev/null -X POST -H 'If-Match: "2"' -H 'Idempotency-Key: drill-done' "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/complete"
}

# check URL: signs in and compares the issue title and the attachment checksum with seed's.
check() {
  local a=$1 origin=${1/127.0.0.1/localhost} jar="$work/cookie-check"
  rm -f "$jar"
  printf '{"email":"drill@example.test","password":"%s"}' "$password" |
    curl -fsS -o /dev/null -c "$jar" -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- "$a/api/v1/auth/login"
  test "$(curl -fsS -b "$jar" "$a/api/v1/orgs/$org/issues/$issue" | json 'd["title"]')" = "Drill issue"
  curl -fsS -b "$jar" -o "$work/restored.bin" "$a/api/v1/orgs/$org/issues/$issue/attachments/$asset/content"
  test "$(shasum -a 256 "$work/restored.bin" | cut -d' ' -f1)" = "$sum"
  echo "data and attachment checksum verified at $a"
}
