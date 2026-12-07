#!/usr/bin/env bash
# Signed, notarized and stapled Intel (x64) macOS release of Vixi, from the unsigned build that
# .github/workflows/vixi-mac-x64.yml makes on a GitHub Intel runner (vixi/UPSTREAM-EDITS.md).
#
#   vixi/desktop/mac/release-x64.sh --version X.Y.Z --run RUN_ID [--out DIR] [--publish]
#
# The Developer ID certificate never goes to GitHub: this downloads the run's artifact
# (vixi-<version>-darwin-x64-unsigned), signs the .app here exactly as a release build does
# (vixi/desktop/mac/sign_x64.mjs: upstream's nested payload signing, the builder's mac.sign with
# hardened runtime and entitlements, notarization and stapling), then rebuilds the packages from the
# signed app:
#   Vixi-<version>-mac-x64.zip    ditto, as Squirrel.Mac expects
#   Vixi-<version>-mac-x64.dmg    the CI DMG (its layout and background) with the signed app swapped
#                                 in, then signed, notarized and stapled
#   *.blockmap                    app-builder-lib's buildBlockMap, as electron-builder writes them
#   stable-mac.yml                the x64 feed (sha512, size), merged into the release's feed with
#                                 merge_feed.py, which keeps every arm64 entry
# codesign and notarytool handle x64 binaries on Apple Silicon without Rosetta.
#
# --publish uploads the DMG, zip and blockmaps to the v<version> release of $VIXI_RELEASE_REPO
# (default AradHajari/vixi), then the merged stable-mac.yml LAST (the app reads the latest release's
# feed, which must never name a file the release does not hold yet).
#
# Optional environment: CSC_NAME (narrows the keychain's Developer ID Application identity),
# APPLE_NOTARY_PROFILE (default vixi-notary), VIXI_MAC_SIGNATURE_CACHE (default
# <repo>/.cache/mac-payload-signatures-x64).
set -euo pipefail

version=
run=
out=
publish=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:?--version needs X.Y.Z}"; shift 2 ;;
    --run) run="${2:?--run needs a workflow run id}"; shift 2 ;;
    --out) out="${2:?--out needs a directory}"; shift 2 ;;
    --publish) publish=1; shift ;;
    -h|--help) sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "release-x64: unknown argument $1 (see --help)" >&2; exit 2 ;;
  esac
done
fail() { echo "release-x64: $*" >&2; exit 1; }
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail "--version X.Y.Z is required"
[[ "$run" =~ ^[0-9]+$ ]] || fail "--run <id of a successful vixi-mac-x64.yml run> is required"
[ "$(uname -s)" = Darwin ] || fail "needs macOS"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
release_repo="${VIXI_RELEASE_REPO:-AradHajari/vixi}"
[ -n "$out" ] || out="$repo/.build/mac-x64-release/$version"
work="$out/work"
rm -rf "$work"
mkdir -p "$work"
out="$(cd "$out" && pwd)"; work="$out/work"

# The payload hash refresh (scripts/bundles/payload.py rehash, standard library only) runs under
# HERMES_PYTHON, which a full build points at its prepared interpreter; any Python 3.11+ will do.
if [ -z "${HERMES_PYTHON:-}" ]; then
  for candidate in python3 python; do
    if command -v "$candidate" >/dev/null 2>&1 &&
       "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
      HERMES_PYTHON="$(command -v "$candidate")"; break
    fi
  done
fi
[ -n "${HERMES_PYTHON:-}" ] || fail "needs Python 3.11+ on PATH (or HERMES_PYTHON)"
export HERMES_PYTHON
export APPLE_NOTARY_PROFILE="${APPLE_NOTARY_PROFILE:-vixi-notary}"
export HERMES_MAC_SIGNATURE_CACHE="${VIXI_MAC_SIGNATURE_CACHE:-$repo/.cache/mac-payload-signatures-x64}"
unset CSC_LINK CSC_KEY_PASSWORD CSC_KEYCHAIN APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
xcrun notarytool history --keychain-profile "$APPLE_NOTARY_PROFILE" --output-format json >/dev/null ||
  fail "notarytool cannot use keychain profile $APPLE_NOTARY_PROFILE"
grep -q '"Developer ID Application: ' <<< "$(security find-identity -v -p codesigning)" ||
  fail "no Developer ID Application identity in the keychain"

dmg_name="Vixi-$version-mac-x64.dmg"
zip_name="Vixi-$version-mac-x64.zip"

echo "release-x64: downloading run $run"
gh run download "$run" --repo "$release_repo" --name "vixi-$version-darwin-x64-unsigned" --dir "$work/unsigned"
tar="$work/unsigned/Vixi-$version-mac-x64-unsigned-app.tar"
for f in "$tar" "$work/unsigned/$dmg_name"; do [ -e "$f" ] || fail "the artifact has no $(basename "$f")"; done
mkdir "$work/app"
tar -C "$work/app" -xf "$tar"
app="$work/app/Vixi.app"
[ -d "$app" ] || fail "the tar holds no Vixi.app"
[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version" ] || fail "the app is not $version"
grep -qx x86_64 <<< "$(lipo -archs "$app/Contents/MacOS/Vixi")" || fail "the app is not x86_64"
grep -q "releases/latest/download" "$app/Contents/Resources/app-update.yml" || fail "app-update.yml has no release feed"

echo "release-x64: signing and notarizing the app"
(cd "$repo" && PYTHONUTF8=1 node vixi/desktop/mac/sign_x64.mjs app "$app")
codesign --verify --deep --strict --verbose=2 "$app"
xcrun stapler validate "$app"
assessment="$(spctl -a -vvv -t exec "$app" 2>&1)" || true; echo "$assessment"
[[ "$assessment" == *"accepted"*"source=Notarized Developer ID"* ]] || fail "Gatekeeper did not accept the app as notarized"

echo "release-x64: zip"
rm -f "$out/$zip_name"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out/$zip_name"

echo "release-x64: DMG (the CI layout, the signed app)"
rw="$work/rw.dmg"
hdiutil convert "$work/unsigned/$dmg_name" -format UDRW -o "$rw" -quiet
format="$(hdiutil imageinfo "$work/unsigned/$dmg_name" | sed -n 's/^Format: //p' | head -1)"
[ -n "$format" ] || format=UDZO
app_mb=$(( $(du -sm "$app" | cut -f1) + 400 ))
hdiutil resize -size "${app_mb}m" "$rw" -quiet || true
mnt="$work/mnt"; mkdir -p "$mnt"
hdiutil attach "$rw" -nobrowse -noverify -noautoopen -mountpoint "$mnt" -quiet
trap 'hdiutil detach "$mnt" -quiet -force 2>/dev/null || true' EXIT
[ -d "$mnt/Vixi.app" ] || fail "the CI DMG holds no Vixi.app"
rm -rf "$mnt/Vixi.app"
ditto "$app" "$mnt/Vixi.app"
codesign --verify --deep --strict "$mnt/Vixi.app"
hdiutil detach "$mnt" -quiet
trap - EXIT
rm -f "$out/$dmg_name"
hdiutil convert "$rw" -format "$format" -o "$out/$dmg_name" -quiet
(cd "$repo" && node vixi/desktop/mac/sign_x64.mjs dmg "$out/$dmg_name")

echo "release-x64: blockmaps and the x64 feed"
(cd "$repo/apps/desktop" && node --input-type=module -e '
  const { buildBlockMap } = await import(process.argv[1])
  for (const f of process.argv.slice(2)) await buildBlockMap(f, "gzip", `${f}.blockmap`)
' "$(cd "$repo/apps/desktop" && node -p 'require.resolve("app-builder-lib/internal")')" "$out/$zip_name" "$out/$dmg_name")
python3 -I - "$out" "$version" "$zip_name" "$dmg_name" > "$out/stable-mac-x64.yml" <<'EOF'
import base64, datetime, hashlib, os, sys
out, version, *names = sys.argv[1:]
print(f"version: {version}")
print("files:")
for name in names:
    data = open(os.path.join(out, name), "rb").read()
    print(f"  - url: {name}")
    print(f"    sha512: {base64.b64encode(hashlib.sha512(data).digest()).decode()}")
    print(f"    size: {len(data)}")
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
print(f"releaseDate: '{now}'")
EOF
cat "$out/stable-mac-x64.yml"
(cd "$out" && shasum -a 256 "$dmg_name" "$zip_name" | tee SHA256SUMS-mac-x64.txt)

gh release download "v$version" --repo "$release_repo" --pattern stable-mac.yml --dir "$work/released" --clobber
python3 -I "$repo/vixi/desktop/mac/merge_feed.py" "$work/released/stable-mac.yml" "$out/stable-mac-x64.yml" > "$out/stable-mac.yml"
grep -q "url: Vixi-$version-mac-arm64.zip" "$out/stable-mac.yml" || fail "the merged feed lost the arm64 zip"
grep -q "url: $zip_name" "$out/stable-mac.yml" || fail "the merged feed has no x64 zip"
cat "$out/stable-mac.yml"

if [ "$publish" = 1 ]; then
  echo "release-x64: uploading to $release_repo v$version (stable-mac.yml last)"
  gh release upload "v$version" --repo "$release_repo" --clobber -- \
    "$out/$dmg_name" "$out/$zip_name" "$out/$dmg_name.blockmap" "$out/$zip_name.blockmap" "$out/SHA256SUMS-mac-x64.txt"
  gh release upload "v$version" --repo "$release_repo" --clobber -- "$out/stable-mac.yml"
fi
echo "release-x64: done. $out"
