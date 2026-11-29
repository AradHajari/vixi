#!/bin/sh
# Incremental debug build of the .app (staging by default). Takes the shared heavy-job lock.
cd "$(dirname "$0")/.." || exit 1
export PATH=~/.rustup/toolchains/stable-aarch64-apple-darwin/bin:$PATH
until mkdir /tmp/vixi-heavy.lock 2>/dev/null; do sleep 15; done
TAVIX_ENV=${TAVIX_ENV:-staging} pnpm tauri build --debug --bundles app 2>&1 | grep -E "error|Finished 1"
rmdir /tmp/vixi-heavy.lock
