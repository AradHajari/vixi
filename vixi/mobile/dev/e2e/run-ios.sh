#!/usr/bin/env bash
# Phone approvals, end to end on the iOS Simulator (see README.md in this folder).
#
#   dev/e2e/run-ios.sh <simulator-udid> [port]
#
# Needs: the app built for the Simulator against the mock (VIXI_ENV=dev VIXI_BASE_DOMAIN=localhost:<port>,
# then scripts/ios-sim.sh or xcodebuild into build/ios-derived) and the mock cloud running on <port>
# (PORT=<port> npm run mock). Screenshots land in build/e2e-shots.
set -euo pipefail

udid=${1:?simulator udid}
port=${2:-8787}
here=$(cd "$(dirname "$0")" && pwd)
mobile=$(cd "$here/../.." && pwd)
root=$(cd "$mobile/../.." && pwd)
out="$mobile/build/e2e-shots"
mock="http://app.localhost:$port"

rm -rf "$out" "$mobile/build/e2e-result"
mkdir -p "$out"
curl -fsS -X POST "$mock/__mock/reset" >/dev/null

xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid" -b >/dev/null
xcrun simctl uninstall "$udid" dev.tavix.vixi 2>/dev/null || true
xcrun simctl install "$udid" "$mobile/build/ios-derived/Build/Products/Debug-iphonesimulator/App.app"

xcodebuild build-for-testing -quiet -project "$here/ios/VixiE2E.xcodeproj" -scheme VixiE2E \
  -destination "platform=iOS Simulator,id=$udid" -derivedDataPath "$mobile/build/e2e-derived"

(cd "$root" && scripts/run-in-hermes-env python "$here/phone_approvals_agent.py" \
  --mock "$mock" --device "$udid" --ready-file "$out/ready") > "$out/agent.log" 2>&1 &
agent=$!

status=0
TEST_RUNNER_E2E_OUT="$out" xcodebuild test-without-building -project "$here/ios/VixiE2E.xcodeproj" -scheme VixiE2E \
  -destination "platform=iOS Simulator,id=$udid" -derivedDataPath "$mobile/build/e2e-derived" \
  -resultBundlePath "$mobile/build/e2e-result" > "$out/uitest.log" 2>&1 || status=$?
wait "$agent" || status=$?

grep -E '^\{"scenario"' "$out/agent.log" || true
grep -E "Test Case .* (passed|failed)|error:" "$out/uitest.log" || true
echo "screenshots: $out"
exit "$status"
