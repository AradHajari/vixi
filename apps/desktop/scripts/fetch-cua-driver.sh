#!/bin/sh
# Fetch the pinned cua-driver for one platform, verify its sha256, and lay out only what the app ships:
#   fetch-cua-driver.sh linux-x86_64|windows-x86_64 <out-dir>
# Linux: cua-driver, cua-cursor-theme, wayland-helper/, LICENSE, THIRD_PARTY_NOTICES.md
# Windows: cua-driver.exe, cua-driver-uia.exe, cua-cursor-theme.exe, LICENSE, THIRD_PARTY_NOTICES.md
# The SDK library, node addon and C header are for embedding the driver in-process; the app runs the executable, so they stay out.
# Run inside the build containers (scripts/linux/Dockerfile*); needs curl, sha256sum, tar or unzip.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/cua-driver.env"
plat=$1; out=$2
case "$plat" in
  linux-x86_64) asset=$CUA_DRIVER_LINUX_X86_64; sum=$CUA_DRIVER_LINUX_X86_64_SHA256 ;;
  linux-arm64) asset=$CUA_DRIVER_LINUX_ARM64; sum=$CUA_DRIVER_LINUX_ARM64_SHA256 ;;
  windows-x86_64) asset=$CUA_DRIVER_WINDOWS_X86_64; sum=$CUA_DRIVER_WINDOWS_X86_64_SHA256 ;;
  windows-arm64) asset=$CUA_DRIVER_WINDOWS_ARM64; sum=$CUA_DRIVER_WINDOWS_ARM64_SHA256 ;;
  *) echo "unknown platform $plat" >&2; exit 2 ;;
esac
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
if [ -f "$here/$asset" ]; then cp "$here/$asset" "$tmp/$asset"   # pre-fetched by build-linux.sh (~/.cache/vixi-cua), same sha check below
else curl -fsSL --retry 6 --retry-delay 10 --retry-all-errors -o "$tmp/$asset" "$CUA_DRIVER_URL_BASE/$asset"; fi   # GitHub release downloads 504 at times
echo "$sum  $tmp/$asset" | sha256sum -c -
mkdir -p "$tmp/x" "$out"
case "$asset" in
  *.zip) unzip -q "$tmp/$asset" -d "$tmp/x" ;;
  *) tar -xzf "$tmp/$asset" -C "$tmp/x" ;;
esac
src=$(find "$tmp/x" -mindepth 1 -maxdepth 1 -type d | head -1)
case "$plat" in
  linux-*) cp "$src/cua-driver" "$src/cua-cursor-theme" "$out/"; cp -R "$src/wayland-helper" "$out/"; chmod 0755 "$out/cua-driver" "$out/cua-cursor-theme" ;;
  windows-*) cp "$src/cua-driver.exe" "$src/cua-driver-uia.exe" "$src/cua-cursor-theme.exe" "$out/" ;;
esac
cp "$src/LICENSE" "$out/LICENSE"; cp "$src/THIRD_PARTY_NOTICES.md" "$out/THIRD_PARTY_NOTICES.md"
printf 'Vixi AI bundles cua-driver %s (https://github.com/trycua/cua), MIT licensed: see LICENSE and THIRD_PARTY_NOTICES.md.\n' "$CUA_DRIVER_VERSION" > "$out/README.txt"
ls -la "$out"
