#!/usr/bin/env bash
# Reference performance run (M20, P5-4). Starts a fresh instance limited to 2 vCPU and
# 1 GB in total (deploy/compose.perf.yaml), seeds 10 users, 10 projects, and 10k issues
# through the API, runs 10 concurrent users for SCHOTY_PERF_DURATION, and reports
# latency percentiles, event delivery, and peak container memory. Hardware is recorded
# from the host; numbers apply only to that host. SCHOTY_PERF_HOST (default localhost) is the
# address the load and event clients use, e.g. the host's LAN address to measure over the LAN (M20).
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=schoty-perf SCHOTY_PORT=${SCHOTY_PERF_PORT:-18094}
host="${SCHOTY_PERF_HOST:-localhost}"
export SCHOTY_SECRETS_DIR="$PWD/.build/perf-secrets"
out="${SCHOTY_PERF_OUT:-$PWD/.build/perf-report.json}"
files=(-f compose.yaml -f deploy/compose.perf.yaml); tls=()
if [ "$host" = localhost ] || [ "$host" = 127.0.0.1 ]; then
  export SCHOTY_BASE_URL="http://$host:$SCHOTY_PORT"
else
  # The server allows plain http only on loopback: use a throwaway certificate for this host.
  export SCHOTY_BASE_URL="https://$host:$SCHOTY_PORT"
  files+=(-f deploy/compose.perf-tls.yaml); tls=(-ca-file "$SCHOTY_SECRETS_DIR/tls/cert.pem")
fi
dc() { docker compose -p schoty-perf "${files[@]}" "$@"; }
cleanup() { status=$?; [ -n "${SCHOTY_PERF_LOGS:-}" ] && dc logs --no-color app > "$PWD/.build/perf-app.log" 2>&1; [ -n "${sampler:-}" ] && kill "$sampler" 2>/dev/null; dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$SCHOTY_SECRETS_DIR"; exit $status; }
trap cleanup EXIT
rm -rf "$SCHOTY_SECRETS_DIR"; ./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null
if [ ${#tls[@]} -gt 0 ]; then
  case "$host" in *[!0-9.]*) san="DNS:$host" ;; *) san="IP:$host" ;; esac
  mkdir -p "$SCHOTY_SECRETS_DIR/tls"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 -subj "/CN=$host" \
    -addext "subjectAltName=$san" -keyout "$SCHOTY_SECRETS_DIR/tls/key.pem" -out "$SCHOTY_SECRETS_DIR/tls/cert.pem" 2>/dev/null
  chmod 644 "$SCHOTY_SECRETS_DIR/tls/key.pem" # throwaway test key, read by the container user, removed on exit
fi
dc up -d --build --wait --wait-timeout 180
token="$(dc exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')"
mem="$PWD/.build/perf-mem.txt"; : > "$mem"
( while true; do docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' "$(dc ps -q app)" "$(dc ps -q db)" >> "$mem" 2>/dev/null; sleep 2; done ) &
sampler=$!
(cd apps/server && go run ./cmd/perf -url "$SCHOTY_BASE_URL" ${tls[@]+"${tls[@]}"} -setup-token "$token" -metrics-token-file "$SCHOTY_SECRETS_DIR/metrics_token" -duration "${SCHOTY_PERF_DURATION:-2m}") > "$out.tmp"
kill "$sampler"; sampler=
python3 - "$out.tmp" "$mem" "$out" <<'PY'
import json, os, re, sys, platform, subprocess
report = json.load(open(sys.argv[1]))
units = {"B": 1, "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3}
peak = {}
for line in open(sys.argv[2]):
    m = re.match(r"(\S+) ([\d.]+)(\w+) /", line)
    if m:
        role = "app" if "-app-" in m[1] else "db"
        peak[role] = max(peak.get(role, 0), float(m[2]) * units[m[3]])
report["peak_memory_mib"] = {k: round(v / 1024**2, 1) for k, v in peak.items()}
report["peak_memory_mib"]["total"] = round(sum(peak.values()) / 1024**2, 1)
report["limits"] = {"cpus": 2, "memory_mib": 1024}
report["base_url"] = os.environ["SCHOTY_BASE_URL"]
def sh(*a):
    try: return subprocess.check_output(a, text=True).strip()
    except Exception: return "unknown"
report["host"] = {"os": platform.platform(), "machine": platform.machine(), "cpu": sh("sysctl", "-n", "machdep.cpu.brand_string"),
                  "docker_vm": sh("docker", "info", "--format", "{{.OperatingSystem}} {{.Architecture}} {{.NCPU}} CPU {{.MemTotal}} B")}
json.dump(report, open(sys.argv[3], "w"), indent=2)
print(json.dumps(report, indent=2))
PY
rm -f "$out.tmp"
