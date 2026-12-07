#!/usr/bin/env bash
# Archive and export a signed iOS build into build/ios-release/; upload it to TestFlight only when
# VIXI_IOS_UPLOAD=1.
#
# Required: VIXI_IOS_TEAM_ID (Apple Developer team id). Signing is automatic, either through
# Xcode's signed-in account or, with an App Store Connect API key, through Apple's cloud signing
# (no Xcode sign-in): VIXI_ASC_KEY_PATH (the AuthKey .p8), VIXI_ASC_KEY_ID and VIXI_ASC_ISSUER_ID.
# Or set VIXI_IOS_SIGNING=manual with VIXI_IOS_PROFILE (the app's provisioning profile name),
# VIXI_IOS_SHARE_PROFILE (the share extension's, bundle id dev.tavix.vixi.share) and a
# distribution certificate in the keychain. Both App IDs need the App Group group.dev.tavix.vixi.
# Optional: VIXI_ENV (production), VIXI_BUILD_NUMBER (1; must grow with every upload),
# VIXI_VERSION_NAME (the marketing version, e.g. 0.24.0), VIXI_IOS_EXPORT_METHOD
# (app-store-connect | release-testing | debugging), VIXI_IOS_UPLOAD=1 (upload the .ipa with
# altool and the API key above; never submits for App Review).
set -euo pipefail
cd "$(dirname "$0")/.."

: "${VIXI_IOS_TEAM_ID:?Set VIXI_IOS_TEAM_ID to your Apple Developer team id}"
export VIXI_ENV="${VIXI_ENV:-production}"
build_number="${VIXI_BUILD_NUMBER:-1}"
method="${VIXI_IOS_EXPORT_METHOD:-app-store-connect}"
signing="${VIXI_IOS_SIGNING:-automatic}"
out="build/ios-release"
archive="$out/Vixi.xcarchive"

npm run build
npx cap sync ios
mkdir -p "$out"

sign_args=(DEVELOPMENT_TEAM="$VIXI_IOS_TEAM_ID" CURRENT_PROJECT_VERSION="$build_number")
[ -z "${VIXI_VERSION_NAME:-}" ] || sign_args+=(MARKETING_VERSION="$VIXI_VERSION_NAME")

# App Store Connect API key: cloud signing for xcodebuild, and the upload. All three or none.
auth_args=()
if [ -n "${VIXI_ASC_KEY_PATH:-}${VIXI_ASC_KEY_ID:-}${VIXI_ASC_ISSUER_ID:-}" ]; then
  : "${VIXI_ASC_KEY_PATH:?Set VIXI_ASC_KEY_PATH with VIXI_ASC_KEY_ID}"
  : "${VIXI_ASC_KEY_ID:?Set VIXI_ASC_KEY_ID with VIXI_ASC_KEY_PATH}"
  : "${VIXI_ASC_ISSUER_ID:?Set VIXI_ASC_ISSUER_ID with VIXI_ASC_KEY_PATH}"
  [ -r "$VIXI_ASC_KEY_PATH" ] || { echo "ios-release: cannot read $VIXI_ASC_KEY_PATH" >&2; exit 1; }
  auth_args=(-authenticationKeyPath "$VIXI_ASC_KEY_PATH" -authenticationKeyID "$VIXI_ASC_KEY_ID"
    -authenticationKeyIssuerID "$VIXI_ASC_ISSUER_ID")
fi
if [ "${VIXI_IOS_UPLOAD:-0}" = 1 ] && [ ${#auth_args[@]} -eq 0 ]; then
  echo "ios-release: VIXI_IOS_UPLOAD=1 needs VIXI_ASC_KEY_PATH, VIXI_ASC_KEY_ID and VIXI_ASC_ISSUER_ID" >&2
  exit 1
fi
if [ "$signing" = manual ]; then
  : "${VIXI_IOS_PROFILE:?Set VIXI_IOS_PROFILE for manual signing}"
  : "${VIXI_IOS_SHARE_PROFILE:?Set VIXI_IOS_SHARE_PROFILE to the share extension profile for manual signing}"
  # Each target reads its own profile (project.pbxproj: PROVISIONING_PROFILE_SPECIFIER =
  # $(VIXI_APP_PROFILE) / $(VIXI_SHARE_PROFILE)); one PROVISIONING_PROFILE_SPECIFIER here would
  # put the app's profile on the extension too.
  sign_args+=(CODE_SIGN_STYLE=Manual VIXI_APP_PROFILE="$VIXI_IOS_PROFILE" VIXI_SHARE_PROFILE="$VIXI_IOS_SHARE_PROFILE"
    CODE_SIGN_IDENTITY="Apple Distribution")
else
  sign_args+=(CODE_SIGN_STYLE=Automatic)
fi

xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$archive" \
  -allowProvisioningUpdates ${auth_args[@]+"${auth_args[@]}"} archive "${sign_args[@]}"

# Export options are written per run so the team id never lands in git. destination=export keeps
# the .ipa on disk; the upload below runs only with VIXI_IOS_UPLOAD=1.
plist="$out/ExportOptions.plist"
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>$method</string>
  <key>destination</key><string>export</string>
  <key>teamID</key><string>$VIXI_IOS_TEAM_ID</string>
  <key>signingStyle</key><string>$signing</string>
  <key>uploadSymbols</key><true/>
EOF
if [ "$signing" = manual ]; then
  cat >> "$plist" <<EOF
  <key>provisioningProfiles</key>
  <dict>
    <key>dev.tavix.vixi</key><string>$VIXI_IOS_PROFILE</string>
    <key>dev.tavix.vixi.share</key><string>$VIXI_IOS_SHARE_PROFILE</string>
  </dict>
EOF
fi
echo '</dict></plist>' >> "$plist"

# A leftover .ipa from an earlier run must not pass for this export's (xcodebuild rewrites the options plist
# after reading it, so a timestamp test against it cannot tell them apart).
find "$out" -maxdepth 1 -name '*.ipa' -delete 2>/dev/null || true
# Xcode's IPA step runs the first rsync on PATH and fails ("Copy failed") with Homebrew's rsync 3.x.
PATH="/usr/bin:$PATH" xcodebuild -exportArchive -archivePath "$archive" -exportPath "$out" \
  -exportOptionsPlist "$plist" -allowProvisioningUpdates ${auth_args[@]+"${auth_args[@]}"}
ipa="$(find "$out" -maxdepth 1 -name '*.ipa' | head -n 1)"
[ -n "$ipa" ] || { echo "ios-release: the export wrote no .ipa into $out" >&2; exit 1; }
ipa="$(cd "$(dirname "$ipa")" && pwd)/$(basename "$ipa")"
echo "Exported: $ipa"

if [ "${VIXI_IOS_UPLOAD:-0}" = 1 ]; then
  # To App Store Connect (TestFlight processing). Not a submission for review.
  xcrun altool --upload-app -f "$ipa" -t ios \
    --api-key "$VIXI_ASC_KEY_ID" --api-issuer "$VIXI_ASC_ISSUER_ID" --p8-file-path "$VIXI_ASC_KEY_PATH"
  echo "Uploaded build $build_number to App Store Connect; it appears in TestFlight after processing."
fi
