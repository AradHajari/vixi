#!/usr/bin/env bash
# Build a debug APK and run it on a booted emulator or connected device.
# Usage: scripts/android-emu.sh   (env: VIXI_ENV, VIXI_BASE_DOMAIN as for `npm run sync`)
#
# Against the local mock use VIXI_BASE_DOMAIN=10.0.2.2.nip.io:8787 (and start the mock with
# MOCK_BASE=10.0.2.2.nip.io): Android's resolver does not map *.localhost to loopback the way
# macOS and the iOS Simulator do, and 10.0.2.2 is the emulator's address for the host.
set -euo pipefail
cd "$(dirname "$0")/.."
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$SDK/platform-tools/adb"
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@21 ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
fi

npm run build
npx cap sync android
(cd android && ./gradlew -q assembleDebug)
"$ADB" wait-for-device
"$ADB" install -r android/app/build/outputs/apk/debug/app-debug.apk
"$ADB" shell am start -n dev.tavix.vixi/.MainActivity
