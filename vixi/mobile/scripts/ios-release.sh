#!/usr/bin/env bash
# Archive and export a signed iOS build into build/ios-release/. Nothing is uploaded.
#
# Required: VIXI_IOS_TEAM_ID (Apple Developer team id). Signing is automatic through Xcode's
# signed-in account, or set VIXI_IOS_SIGNING=manual with VIXI_IOS_PROFILE (the app's provisioning
# profile name), VIXI_IOS_SHARE_PROFILE (the share extension's, bundle id dev.tavix.vixi.share) and
# a distribution certificate in the keychain. Both App IDs need the App Group group.dev.tavix.vixi.
# Optional: VIXI_ENV (production), VIXI_BUILD_NUMBER (1), VIXI_IOS_EXPORT_METHOD
# (app-store-connect | release-testing | debugging).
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
  -allowProvisioningUpdates archive "${sign_args[@]}"

# Export options are written per run so the team id never lands in git. destination=export keeps
# the .ipa on disk; uploading is a separate, deliberate step (Transporter or altool).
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

xcodebuild -exportArchive -archivePath "$archive" -exportPath "$out" \
  -exportOptionsPlist "$plist" -allowProvisioningUpdates
echo "Exported: $out/App.ipa"
