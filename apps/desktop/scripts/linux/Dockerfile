# Linux build of the Vixi AI desktop app (deb + AppImage + rpm bundle attempt), run on the Linux build host.
# Context (made by ../build-linux.sh): src-tauri/ (no target), dist/ (frontend built on the Mac), hermes_node/ (python/hermes_node).

# ---------------------------------------------------------------- node sidecar: PyInstaller onefile of python/hermes_node
# Built on the same Ubuntu as the app, so it needs the same glibc (2.39+) as the .deb already does. The supervisor sends
# SIGTERM to the PyInstaller bootloader, which forwards it to Python.
FROM ubuntu:24.04 AS nodelinux
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-dev binutils ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY hermes_node /src/hermes_node
RUN set -eux; python3 -m venv /v \
 && /v/bin/pip install -q --no-cache-dir "pyinstaller==6.16.0" /src/hermes_node \
 && printf 'from hermes_node.cli import main\nraise SystemExit(main())\n' > /tmp/entry.py \
 && cd /tmp && /v/bin/pyinstaller --log-level WARN --onefile --name vixi-node --strip --noupx \
      --collect-submodules hermes_node --collect-data hermes_node /tmp/entry.py \
 && /tmp/dist/vixi-node --version && HERMES_NODE_HOME=/tmp/h /tmp/dist/vixi-node status --json | head -5 \
 && install -m 0755 /tmp/dist/vixi-node /vixi-node && ls -la /vixi-node

# ---------------------------------------------------------------- screen-control driver: pinned cua-driver, sha256-checked
FROM ubuntu:24.04 AS cuadriver
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY cua /cua
RUN sh /cua/fetch-cua-driver.sh linux-x86_64 /cua-driver && test -x /cua-driver/cua-driver

FROM ubuntu:24.04 AS build
ENV DEBIAN_FRONTEND=noninteractive RUSTUP_HOME=/rustup CARGO_HOME=/cargo PATH=/cargo/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential curl ca-certificates git file wget xz-utils pkg-config patchelf xdg-utils nodejs npm \
    libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev libsoup-3.0-dev \
    libdbus-1-dev libsecret-1-dev rpm squashfs-tools desktop-file-utils \
 && rm -rf /var/lib/apt/lists/*
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.90.0
RUN npm i -g @tauri-apps/cli@2
WORKDIR /work
COPY src-tauri /work/src-tauri
COPY dist /work/dist
COPY --from=nodelinux /vixi-node /work/src-tauri/binaries/vixi-node-x86_64-unknown-linux-gnu
# installed as <prefix>/lib/<app>/cua-driver/ (tauri.linux.conf.json); the node finds it there (tools/computer/xplat.driver_candidates)
COPY --from=cuadriver /cua-driver /work/src-tauri/cua-driver-linux
# computer.rs tests read the node's policy file at $CARGO_MANIFEST_DIR/../../../python/hermes_node (= /python/... here).
COPY hermes_node /python/hermes_node
# Tauri writes `Depends: libayatana-appindicator3-1` whenever the tray is compiled in; the app runs without a tray (QA-002), so the
# built .deb is repacked with it under Recommends (deb-control.mjs).
COPY deb-control.mjs /work/deb-control.mjs
COPY tauri-bundle.sh /work/tauri-bundle.sh
# The AppImage gets a glibc check in front of its AppRun (appimage-glibc-guard.sh, QA #78).
COPY AppRun-glibc.sh appimage-glibc-guard.sh /work/
# The app version (scripts/release/version.mjs) and channel (cloud + update feed) come from ../build-linux.sh.
ARG VIXI_VERSION=0.1.0
ARG TAVIX_ENV=production
ARG CARGO_JOBS=4
ENV APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=1 CARGO_BUILD_JOBS=${CARGO_JOBS} CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 TAVIX_ENV=${TAVIX_ENV}
ARG BUNDLES=deb,appimage,rpm
ARG TARGETARCH
# Tauri downloads its AppImage tools (linuxdeploy, AppRun, plugins) from GitHub into ~/.cache/tauri while bundling; GitHub
# answers 504 at times, so that cache persists between builds. tauri-bundle.sh compiles once and retries only the bundling
# (linuxdeploy also failed under heavy load), printing linuxdeploy's own output on each failure.
# /out gets only the finished bundles (no AppDir or unpacked deb/rpm trees: they were ~600 MB of the old output).
# Concurrent builds (QA #77): the bundle step wipes and rewrites target/release/bundle, so two builds sharing one target cache broke
# each other ("failed to run linuxdeploy"). The target and tauri caches have their own id per Dockerfile, arch and channel (the Windows
# build used the same /work/src-tauri/target id before) and sharing=locked, so a second build on the same channel waits for the
# first instead of bundling into the same folder. The cargo registry/git caches stay shared (cargo locks them itself).
RUN --mount=type=cache,target=/cargo/registry --mount=type=cache,target=/cargo/git \
    --mount=type=cache,id=vixi-linux-${TARGETARCH}-target-${TAVIX_ENV},sharing=locked,target=/work/src-tauri/target \
    --mount=type=cache,id=vixi-linux-${TARGETARCH}-tauri-${TAVIX_ENV},sharing=locked,target=/root/.cache/tauri \
    cd /work/src-tauri && test -s binaries/vixi-node-x86_64-unknown-linux-gnu \
 && (cargo test --release --lib > /tmp/t.log 2>&1; grep -E '^test result|FAILED|panicked|failed' /tmp/t.log; grep -q 'test result: ok' /tmp/t.log) \
 && sh /work/tauri-bundle.sh target/release/bundle "${BUNDLES}" - -- \
      --config "{\"build\":{\"beforeBuildCommand\":\"\"},\"version\":\"${VIXI_VERSION}\"}" \
 && case "${BUNDLES}" in *appimage*) ls target/release/bundle/appimage/*.AppImage \
      && sh /work/appimage-glibc-guard.sh /work/AppRun-glibc.sh target/release/bundle/appimage/*.AppImage ;; esac \
 && (dpkg -c target/release/bundle/deb/*.deb | grep -q 'cua-driver/cua-driver$') \
 && for d in target/release/bundle/deb/*.deb; do rm -rf /tmp/debx && dpkg-deb -R "$d" /tmp/debx \
      && node /work/deb-control.mjs /tmp/debx/DEBIAN/control libayatana-appindicator3-1 \
      && dpkg-deb --root-owner-group -Zxz --build /tmp/debx "$d" > /dev/null || exit 1; done \
 && dpkg-deb -f target/release/bundle/deb/*.deb Version Depends Recommends \
 && dpkg-deb -f target/release/bundle/deb/*.deb Version | grep -qx "${VIXI_VERSION}" \
 && ! dpkg-deb -f target/release/bundle/deb/*.deb Depends | grep -q appindicator \
 && dpkg-deb -f target/release/bundle/deb/*.deb Depends | grep -q 'libc6 (>= 2.39)' \
 && for f in target/release/bundle/appimage/*.AppImage target/release/bundle/deb/*.deb target/release/bundle/rpm/*.rpm; do \
      [ -f "$f" ] || continue; d=/out/$(basename "$(dirname "$f")"); mkdir -p "$d" && cp "$f" "$d/" || exit 1; done \
 && cp target/release/vixi-ai /out/ && ls -laR /out
FROM scratch AS out
COPY --from=build /out /
