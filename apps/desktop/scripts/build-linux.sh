#!/bin/sh
# Build the Linux bundles (.deb, .AppImage, .rpm) on the Linux build host (worker-1) in a container with the Tauri
# Linux deps, and run the Rust tests there. Needs `pnpm -C apps/desktop build` (dist/) done first. Output: $OUT (default /tmp/vixi-linux-out).
# DOCKERFILE=Dockerfile.windows builds the Windows NSIS installer instead (cross-compiled, same host).
# Version: scripts/release/version.mjs (from the commit; VIXI_DESKTOP_VERSION overrides). Channel: TAVIX_ENV (default production) picks the
# cloud and the update feed baked into the app. $OUT gets version.txt and channel.txt for scripts/publish-desktop.mjs.
# Builds on this laptop by default (local buildx builder vixi-laptop); BUILD_CONTEXT=worker1 uses the old remote host.
set -eu
cd "$(dirname "$0")/.."
OUT=${OUT:-/tmp/vixi-linux-out}; CTX=$(mktemp -d)
CHANNEL=${TAVIX_ENV:-production}; case "$CHANNEL" in staging|production) ;; *) echo "TAVIX_ENV must be staging or production" >&2; exit 1;; esac
VERSION=$(node scripts/release/version.mjs); echo "Vixi AI $VERSION ($CHANNEL), ${DOCKERFILE:-Dockerfile}"; [ -n "${TAVIX_ENV:-}" ] || echo "TAVIX_ENV not set: baking the production channel (use TAVIX_ENV=staging for the staging feed)" >&2
mkdir -p "$CTX/src-tauri"
rsync -a --exclude target --exclude gen --exclude 'binaries/*' --exclude swift src-tauri/ "$CTX/src-tauri/"
mkdir -p "$CTX/src-tauri/binaries"; cp -R dist "$CTX/dist"; cp "scripts/linux/${DOCKERFILE:-Dockerfile}" "$CTX/Dockerfile"
cp scripts/linux/deb-control.mjs scripts/linux/tauri-bundle.sh scripts/linux/AppRun-glibc.sh scripts/linux/appimage-glibc-guard.sh "$CTX/"
# The pinned screen-control driver (cua-driver, sha256-checked inside the build): both Dockerfiles bundle it as the resource cua-driver/.
mkdir -p "$CTX/cua"; cp scripts/cua-driver.env scripts/fetch-cua-driver.sh "$CTX/cua/"
for f in "$HOME"/.cache/vixi-cua/cua-driver-rs-*; do [ -f "$f" ] && cp "$f" "$CTX/cua/"; done   # optional local copies (sha-checked in the build)
# The node sources: both Dockerfiles build the real node sidecar from them (Linux: PyInstaller onefile; Windows: embeddable Python).
rsync -a --exclude .venv --exclude __pycache__ --exclude .pytest_cache --exclude tests ../../python/hermes_node/ "$CTX/hermes_node/"
# Default (2026-11-17): build on this laptop with the local 18-way builder (amd64 via Rosetta). BUILD_CONTEXT=worker1 = the old remote host.
BCTX=${BUILD_CONTEXT:-local}
if [ "$BCTX" = local ]; then
  docker buildx inspect vixi-laptop >/dev/null 2>&1 || { echo "local builder vixi-laptop missing: run scripts/ship once (it creates it)" >&2; exit 1; }
  # All cores for cargo (the old worker capped it at 4 to bound memory). The Windows Dockerfile runs natively ($BUILDPLATFORM).
  BX="docker buildx build --builder vixi-laptop --platform linux/amd64 --build-arg CARGO_JOBS=$(sysctl -n hw.ncpu 2>/dev/null || nproc)"
else
  sh ../../scripts/build-host.sh >/dev/null 2>&1 || true
  BX="docker --context $BCTX buildx build --builder vixi-build"
fi
# A fresh $OUT, so no bundle of an earlier version is left next to this one.
case "$OUT" in /tmp/?*|/private/tmp/?*) rm -rf "$OUT" ;; *) [ ! -e "$OUT" ] || { echo "OUT=$OUT exists: use a new folder (or one under /tmp)" >&2; exit 1; } ;; esac
# The full build output (bundler errors included, see linux/tauri-bundle.sh) goes to $LOG; the terminal gets its tail.
LOG=${BUILD_LOG:-${OUT%/}.build.log}; mkdir -p "$(dirname "$LOG")"
BUILD_RC=0
$BX --target out --output "type=local,dest=$OUT" --progress plain \
  --build-arg "VIXI_VERSION=$VERSION" --build-arg "TAVIX_ENV=$CHANNEL" "$CTX" > "$LOG" 2>&1 || BUILD_RC=$?
tail -"${TAIL:-60}" "$LOG" || true; rm -rf "$CTX"
[ "$BUILD_RC" = 0 ] || { echo "docker build failed (exit $BUILD_RC); full log: $LOG" >&2; exit 1; }
# A run counts only when its bundles are there.
case "${DOCKERFILE:-Dockerfile}" in
  *windows*) ls "$OUT"/nsis/*_"$VERSION"_*-setup.exe >/dev/null 2>&1 || { echo "no Windows installer for $VERSION in $OUT (log: $LOG)" >&2; exit 1; } ;;
  *) ls "$OUT"/appimage/*_"$VERSION"_*.AppImage "$OUT"/deb/*_"$VERSION"_*.deb >/dev/null 2>&1 || { echo "no AppImage/.deb for $VERSION in $OUT (log: $LOG)" >&2; exit 1; } ;;
esac
# ...and only when they are intact: a build once exited 0 with a truncated NSIS installer (QA r4). Re-reads each artifact (NSIS CRC
# and declared length, AppImage squashfs size, .deb ar/tar layout) and fails the run on a corrupt one.
case "${DOCKERFILE:-Dockerfile}" in *windows*) KIND=windows ;; *) KIND=linux ;; esac
python3 scripts/linux/verify-bundles.py "$KIND" "$OUT" "$VERSION" || { echo "corrupt bundle in $OUT: do not publish it (log: $LOG)" >&2; exit 1; }
echo "build log: $LOG"
printf '%s\n' "$VERSION" > "$OUT/version.txt"; printf '%s\n' "$CHANNEL" > "$OUT/channel.txt"
echo "output: $OUT"
