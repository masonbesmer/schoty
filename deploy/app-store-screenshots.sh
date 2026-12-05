#!/usr/bin/env bash
# App Store screenshots (V10-5): a disposable server seeded with the fictional demo organization
# (deploy/app-store-seed.py), then AppStoreScreenshotUITests on one simulator per required size,
# light mode, status bar fixed at 9:41. PNGs go to docs/evidence/v1.0/app-store/<size>/.
# SCHOTY_SCREENS_PORT (default 18085) moves the server.
set -euo pipefail
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=schoty-screens SCHOTY_PORT="${SCHOTY_SCREENS_PORT:-18085}" SCHOTY_IMAGE=schoty-screens:local
export SCHOTY_BASE_URL="http://localhost:$SCHOTY_PORT"
mkdir -p .build
export SCHOTY_SECRETS_DIR="$(mktemp -d "$PWD/.build/screens.XXXXXXXX")"
dd="$PWD/.build/ios-screens"
out="$PWD/docs/evidence/v1.0/app-store"
booted=()
cleanup() {
    for udid in ${booted[@]+"${booted[@]}"}; do xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true; done
    docker compose down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$SCHOTY_SECRETS_DIR"
}
trap cleanup EXIT
./deploy/init-secrets.sh "$SCHOTY_SECRETS_DIR" >/dev/null
docker compose up -d --build --wait --wait-timeout 180
issue="$(python3 deploy/app-store-seed.py "$SCHOTY_BASE_URL" "$(docker compose exec -T app /usr/local/bin/schoty admin setup-token | sed -n '2p')")"

(cd apps/ios && xcodebuild -quiet -project Schoty.xcodeproj -scheme Schoty -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$dd" build-for-testing)

# size directory, device type, pixels
while read -r size type pixels; do
    name="Schoty Screens $type"
    udid="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
print(next((d["udid"] for r, v in sorted(json.load(sys.stdin)["devices"].items(), reverse=True) for d in v if d["name"] == sys.argv[1]), ""))' "$name")"
    if [ -z "$udid" ]; then
        runtime="$(xcrun simctl list runtimes -j | python3 -c '
import json, sys
print([r["identifier"] for r in json.load(sys.stdin)["runtimes"] if r["platform"] == "iOS" and r["isAvailable"]
       and any(t["identifier"].endswith("." + sys.argv[1]) for t in r["supportedDeviceTypes"])][-1])' "$type")"
        udid="$(xcrun simctl create "$name" "com.apple.CoreSimulator.SimDeviceType.$type" "$runtime")"
    fi
    xcrun simctl bootstatus "$udid" -b >/dev/null
    booted+=("$udid")
    xcrun simctl ui "$udid" appearance light
    xcrun simctl status_bar "$udid" override --time 9:41 --dataNetwork wifi --wifiMode active --wifiBars 3 \
        --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100
    rm -rf "${out:?}/$size"; mkdir -p "$out/$size"
    (cd apps/ios && TEST_RUNNER_SCHOTY_PRODUCT_URL="$SCHOTY_BASE_URL" TEST_RUNNER_SCHOTY_SCREENSHOT_DIR="$out/$size" \
        TEST_RUNNER_SCHOTY_SCREENSHOT_ISSUE="$issue" xcodebuild -quiet -project Schoty.xcodeproj -scheme Schoty \
        -destination "id=$udid" -derivedDataPath "$dd" test-without-building \
        -only-testing:SchotyUITests/AppStoreScreenshotUITests)
    test "$(find "$out/$size" -name '*.png' | wc -l)" -eq 5
    for f in "$out/$size"/*.png; do
        test "$(sips -g pixelWidth -g pixelHeight "$f" | awk '/pixel/ {printf "%s ", $2}')" = "$pixels " || { echo "$f is not $pixels" >&2; exit 1; }
        sips -g hasAlpha "$f" | grep -q 'hasAlpha: no' || { echo "$f has an alpha channel" >&2; exit 1; }
    done
    ls "$out/$size"
done <<'EOF'
6.3 iPhone-17 1206 2622
6.9 iPhone-17-Pro-Max 1320 2868
EOF
