#!/usr/bin/env bash
# Build a signed Android App Bundle and APK. Nothing is uploaded.
#
# Signing: android/keystore.properties (storeFile, storePassword, keyAlias, keyPassword; storeFile
# relative to android/) or VIXI_ANDROID_KEYSTORE, VIXI_ANDROID_KEYSTORE_PASSWORD,
# VIXI_ANDROID_KEY_ALIAS, VIXI_ANDROID_KEY_PASSWORD. Without either the outputs are unsigned.
# Optional: VIXI_ENV (production), VIXI_BUILD_NUMBER (versionCode, default 1), VIXI_VERSION_NAME
# (versionName, default 0.1.0), JAVA_HOME (JDK 21). CI: .github/workflows/vixi-android.yml.
set -euo pipefail
cd "$(dirname "$0")/.."

export VIXI_ENV="${VIXI_ENV:-production}"
if [ -z "${JAVA_HOME:-}" ] && [ -d /opt/homebrew/opt/openjdk@21 ]; then
  export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
fi

npm run build
npx cap sync android
(cd android && ./gradlew --no-daemon bundleRelease assembleRelease)

echo "Bundle: android/app/build/outputs/bundle/release/app-release.aab"
ls android/app/build/outputs/apk/release/*.apk
