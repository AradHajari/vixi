#!/bin/sh
# Tauri release build for the Linux and Windows Dockerfiles: compiles the app once (`tauri build --no-bundle`), then makes the
# bundles with `tauri bundle`, retried up to $BUNDLE_ATTEMPTS (default 5) times. Only the bundling is retried (linuxdeploy,
# makensis and Tauri's GitHub downloads fail now and then under load), never the ~4.5 min compile, and each attempt starts
# from an empty bundle folder (a half-written AppDir from a failed attempt is not reused).
# Exit status is tauri's (no pipe hides it), and every failure prints the bundler's own output (`tauri bundle --verbose`), so
# the cause, e.g. linuxdeploy's error, is in the build log.
#   tauri-bundle.sh <bundle dir> <bundles> <cargo runner or -> -- <args for both steps: --config ..., --target ...>
# Env: BUNDLE_ATTEMPTS (5), BUNDLE_RETRY_SLEEP (20 s, doubled per attempt), BUNDLE_LOG_DIR (/tmp), FAIL_LINES (400).
set -u
[ $# -ge 3 ] || { echo "usage: tauri-bundle.sh <bundle dir> <bundles> <runner|-> -- <tauri args>" >&2; exit 2; }
dir=$1 bundles=$2 runner=$3; shift 3; [ "${1:-}" = -- ] && shift
logs=${BUNDLE_LOG_DIR:-/tmp}; n=${BUNDLE_ATTEMPTS:-5}; pause=${BUNDLE_RETRY_SLEEP:-20}; lines=${FAIL_LINES:-400}
mkdir -p "$logs"

if [ "$runner" = - ]; then tauri build --no-bundle "$@" > "$logs/tauri-build.log" 2>&1
else tauri build --runner "$runner" --no-bundle "$@" > "$logs/tauri-build.log" 2>&1; fi
rc=$?
if [ $rc != 0 ]; then echo "tauri build failed (exit $rc):"; tail -"$lines" "$logs/tauri-build.log"; exit $rc; fi
grep -E 'Finished|warning: unused' "$logs/tauri-build.log" | tail -3

i=1
while :; do
  rm -rf "$dir"
  tauri bundle --verbose --bundles "$bundles" "$@" > "$logs/tauri-bundle.log" 2>&1
  rc=$?
  # tauri has exited 0 after printing "failed to bundle project" for one of several bundles: count that as a failure too.
  if [ $rc = 0 ] && ! grep -qi 'failed to bundle' "$logs/tauri-bundle.log"; then
    grep -E 'Finished|Bundling|bundles? at' "$logs/tauri-bundle.log" | tail -12
    [ $i = 1 ] || echo "bundled on attempt $i/$n"
    exit 0
  fi
  [ $rc != 0 ] || rc=1
  echo "bundle attempt $i/$n failed (exit $rc); bundler output (last $lines lines of $logs/tauri-bundle.log):"
  tail -"$lines" "$logs/tauri-bundle.log"
  cp "$logs/tauri-bundle.log" "$logs/tauri-bundle.attempt$i.log" 2>/dev/null || true
  [ $i -lt "$n" ] || { echo "bundling failed $n times" >&2; exit $rc; }
  sleep "$pause"; pause=$((pause * 2)); i=$((i + 1))
done
