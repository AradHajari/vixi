#!/usr/bin/env bash
# Signed, notarized and stapled macOS arm64 release build of Vixi, on this Mac (vixi/UPSTREAM-EDITS.md).
#
#   vixi/desktop/mac/release.sh [--version X.Y.Z] [--out DIR] [--repo CHECKOUT]
#
# --repo builds another clean checkout's HEAD (default: the checkout this script is in), so a
# commit that predates this script can still be released with it.
#
# Drives upstream's release path exactly as its build-darwin job does (desktop-bundled-release.yml):
# scripts/bundles/desktop.py --tag v<version> --release-commit <HEAD> --prepare-only, then --prepared,
# with the release identity ("Vixi", dev.tavix.vixi). Unlike scripts/build-bundle.sh it signs: the
# Developer ID comes from the login keychain (CSC_NAME, never a .p12) and notarization from a
# notarytool keychain profile (APPLE_NOTARY_PROFILE, default vixi-notary). Upstream's hooks do the
# rest: nested payload/Chromium signing (after-pack), the payload signature cache
# (HERMES_MAC_SIGNATURE_CACHE), hardened runtime + entitlements (mac-sign.mjs), app notarization
# (notarize.mjs) and DMG signing + notarization (notarize-dmg.mjs).
#
# Preparation admits a stable tag only with a claim tag, so this makes a LOCAL annotated tag
# rc.900-v<version> (as vixi-windows.yml does), and deletes it when the build ends. Never push it.
#
# The build relinks node_modules and holds the Vixi icon render over tracked files while it
# packages: run nothing else in this checkout until it ends.
#
# Optional environment: CSC_NAME (default: the keychain's only "Developer ID Application" identity),
# APPLE_NOTARY_PROFILE (default vixi-notary), VIXI_DESKTOP_CACHE (dependency cache to seed from),
# VIXI_MAC_SIGNATURE_CACHE (verified payload signatures kept across builds; default <repo>/.cache).
set -euo pipefail

version=0.23.6
out=
repo=
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:?--version needs X.Y.Z}"; shift 2 ;;
    --out) out="${2:?--out needs a directory}"; shift 2 ;;
    --repo) repo="$(cd "${2:?--repo needs a checkout}" && pwd)"; shift 2 ;;
    -h|--help) sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "release: unknown argument $1 (see --help)" >&2; exit 2 ;;
  esac
done
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "release: version must be X.Y.Z" >&2; exit 2; }
[ "$(uname -s)/$(uname -m)" = Darwin/arm64 ] || { echo "release: needs an Apple Silicon Mac" >&2; exit 1; }

[ -n "$repo" ] || repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$repo"
fail() { echo "release: $*" >&2; exit 1; }

python=
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 &&
     "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
    python="$candidate"; break
  fi
done
[ -n "$python" ] || fail "needs Python 3.11+ on PATH"

[ -z "$(git status --porcelain --untracked-files=all)" ] || fail "the checkout has uncommitted changes; the build packages HEAD"
sha="$(git rev-parse HEAD)"

# Signing: keychain identity only. Drop any .p12/API-key variables from the caller's shell.
unset CSC_LINK CSC_KEY_PASSWORD CSC_KEYCHAIN CSC_IDENTITY_AUTO_DISCOVERY APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
if [ -z "${CSC_NAME:-}" ]; then
  ids="$(security find-identity -v -p codesigning | sed -n 's/.*"Developer ID Application: \(.*\)"$/\1/p' | sort -u)"
  [ "$(printf '%s\n' "$ids" | grep -c .)" = 1 ] || fail "set CSC_NAME: found $(printf '%s\n' "$ids" | grep -c .) Developer ID Application identities"
  CSC_NAME="$ids"
fi
CSC_NAME="${CSC_NAME#Developer ID Application: }"
security find-identity -v -p codesigning | grep -qF "\"Developer ID Application: $CSC_NAME\"" ||
  fail "no Developer ID Application: $CSC_NAME in the keychain"
export CSC_NAME
export APPLE_NOTARY_PROFILE="${APPLE_NOTARY_PROFILE:-vixi-notary}"
# The CI notary preflight, for a keychain profile: fail in seconds, not after signing.
xcrun notarytool history --keychain-profile "$APPLE_NOTARY_PROFILE" --output-format json >/dev/null ||
  fail "notarytool cannot use keychain profile $APPLE_NOTARY_PROFILE"

# electron-builder compiles the macOS 26 layered icon (icon.icon) only with actool >= 26.
actool_version="$(xcrun actool --version | "$python" -c 'import plistlib, sys; print(plistlib.loads(sys.stdin.buffer.read())["com.apple.actool.version"]["short-bundle-version"])')"
case "$actool_version" in 2[6-9].*|[3-9][0-9].*) ;; *) fail "actool $actool_version cannot compile .icon packages (need Xcode >= 26)" ;; esac

claim="rc.900-v$version"
git rev-parse -q --verify "refs/tags/$claim" >/dev/null && fail "tag $claim already exists; delete it (git tag -d $claim) if it is a stale local claim"
git -c user.name=vixi-release -c user.email=release@invalid -c tag.gpgSign=false tag -a "$claim" -m 'local build claim' "$sha"
trap 'git tag -d "$claim" >/dev/null 2>&1 || true' EXIT
export RELEASE_CLAIM_TAG="$claim" RELEASE_CLAIM_OBJECT="$(git rev-parse "refs/tags/$claim")"
export HERMES_DESKTOP_VARIANT=bundled HERMES_PAYLOAD_TAG="v$version" HERMES_PAYLOAD_VERSION="$version" HERMES_RELEASE_COMMIT="$sha"
unset HERMES_BUILD_COMMIT CHANNEL_BUILD HERMES_BUNDLE_ENV_JSON

work="$repo/.build/desktop-job"
cache="$repo/.cache/desktop-inputs"
if [ ! -d "$cache" ] && [ -n "${VIXI_DESKTOP_CACHE:-}" ] && [ -d "$VIXI_DESKTOP_CACHE" ]; then
  mkdir -p "$(dirname "$cache")"
  cp -cR "$VIXI_DESKTOP_CACHE" "$cache"   # APFS clone: a copy, never shared with another checkout
fi
rm -rf "$repo/apps/desktop/release"

echo "release: preparing $sha as Vixi v$version (claim $claim)"
"$python" scripts/bundles/desktop.py --tag "v$version" --release-commit "$sha" --variant bundled \
  --prepare-only --work "$work" --cache "$cache"

echo "release: building, signing as $CSC_NAME, notarizing with profile $APPLE_NOTARY_PROFILE"
export HERMES_MAC_SIGNATURE_CACHE="${VIXI_MAC_SIGNATURE_CACHE:-$repo/.cache/mac-payload-signatures}"
export DEBUG='electron-osx-sign*,electron-notarize*' PYTHONUTF8=1
ulimit -n 16384 2>/dev/null || true
"$python" scripts/bundles/desktop.py --prepared "$work/prepared.json" --variant bundled

node="$("$python" -c 'import json, sys; print(json.load(open(sys.argv[1]))["node"])' "$work/prepared.json")"
"$node" apps/desktop/scripts/audit-bundle-arch.mjs --arch=arm64 --root=apps/desktop/release

release="$repo/apps/desktop/release"
app="$release/mac-arm64/Vixi.app"
dmg="$release/Vixi-$version-mac-arm64.dmg"
zip="$release/Vixi-$version-mac-arm64.zip"
feed="$release/stable-mac.yml"   # the updater feed (Squirrel installs the zip); see the builder config's mac.publish
for f in "$app" "$dmg" "$zip" "$feed" "$app/Contents/Resources/app-update.yml"; do [ -e "$f" ] || fail "missing $f"; done
grep -qx "version: $version" "$feed" || fail "$feed is not for $version"
grep -q "url: $(basename "$zip")" "$feed" || fail "$feed does not name $(basename "$zip")"
cat "$app/Contents/Resources/app-update.yml"
codesign --verify --deep --strict --verbose=2 "$app"
xcrun stapler validate "$app"
assessment="$(spctl -a -vvv -t exec "$app" 2>&1)" || true; echo "$assessment"
[[ "$assessment" == *"accepted"*"source=Notarized Developer ID"* ]] || fail "Gatekeeper did not accept the app as notarized"
xcrun stapler validate "$dmg"
assessment="$(spctl -a -t open --context context:primary-signature -vvv "$dmg" 2>&1)" || true; echo "$assessment"
[[ "$assessment" == *"accepted"* ]] || fail "Gatekeeper did not accept the DMG"
plutil -extract CFBundleName raw "$app/Contents/Info.plist"
plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist"
plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist"

if [ -n "$out" ]; then
  mkdir -p "$out"
  # Upload all of these to the v<version> release, stable-mac.yml last (the app's feed is the latest
  # release's stable-mac.yml, which must never name a zip the release does not hold yet).
  cp "$dmg" "$zip" "$feed" "$out/"
  for f in "$dmg.blockmap" "$zip.blockmap"; do [ ! -e "$f" ] || cp "$f" "$out/"; done
  (cd "$out" && shasum -a 256 "$(basename "$dmg")" "$(basename "$zip")" > SHA256SUMS && cat SHA256SUMS)
fi
echo "release: done. $dmg"
