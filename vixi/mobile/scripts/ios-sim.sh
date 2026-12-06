#!/usr/bin/env bash
# Build the web bundle, sync it into the iOS project, build for the Simulator and launch.
# Usage: scripts/ios-sim.sh ["iPhone 18 Pro"]     (env: VIXI_ENV, VIXI_BASE_DOMAIN as for `npm run sync`)
set -euo pipefail
cd "$(dirname "$0")/.."
DEVICE="${1:-iPhone 18 Pro}"
DERIVED="${DERIVED_DATA:-build/ios-derived}"

npm run build
npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -sdk iphonesimulator -destination "platform=iOS Simulator,name=${DEVICE}" \
  -derivedDataPath "$DERIVED" build | grep -E "error:|BUILD (SUCCEEDED|FAILED)"

UDID="$(xcrun simctl list devices available | grep -F "${DEVICE} (" | head -1 | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')"
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
xcrun simctl install "$UDID" "$DERIVED/Build/Products/Debug-iphonesimulator/App.app"
xcrun simctl launch "$UDID" dev.tavix.vixi
echo "Launched on ${DEVICE} (${UDID})"
