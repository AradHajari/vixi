#!/usr/bin/env bash
# Builds "Vixi AI Computer Use.app" and packs it inside the app as Contents/Resources/VixiAIComputerUse.zip.
#
# The app installs it at launch as its OWN app, ~/Applications/Vixi AI Computer Use.app (TavixCore/HelperAppInstaller.swift). It cannot
# stay nested in Vixi AI.app: macOS names a Privacy entry after the OUTERMOST app that contains the executable, so a nested helper
# showed up as "Vixi AI" and could never be "Vixi AI Computer Use". It holds the Accessibility and Screen Recording grants; the
# LaunchAgent runs its executable (VixiHelper), which starts the helper (hermes-node + the driver) as its child.
#   scripts/make-helper-app.sh <path to Vixi AI.app> <VixiHelper binary> <signing identity or -> [codesign extra args...]
set -euo pipefail
APP="$1"; BIN="$2"; ID="$3"; shift 3
cd "$(dirname "$0")/.."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
H="$T/Vixi AI Computer Use.app"
mkdir -p "$H/Contents/MacOS" "$H/Contents/Resources"
cp "$BIN" "$H/Contents/MacOS/VixiHelper"
cp Resources-Helper-Info.plist "$H/Contents/Info.plist"
cp AppIcon.icns "$H/Contents/Resources/AppIcon.icns" 2>/dev/null || true
codesign --force --sign "$ID" "$@" "$H/Contents/MacOS/VixiHelper" >/dev/null
codesign --force --sign "$ID" "$@" "$H" >/dev/null
mkdir -p "$APP/Contents/Resources"
rm -rf "$APP/Contents/Helpers/Vixi AI Computer Use.app"      # an older build kept it nested
ditto -c -k --keepParent "$H" "$APP/Contents/Resources/VixiAIComputerUse.zip"   # ditto keeps the signature intact
echo "helper app packed: $APP/Contents/Resources/VixiAIComputerUse.zip"
