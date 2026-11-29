# syntax=docker/dockerfile:1.7
# hermes-browser: the per-worker read-only browser volume (REBUILD-PLAN §2.9, audit K2 §2).
# chrome-headless-shell (Chrome for Testing) + node + agent-browser, built once per Chromium bump and copied
# into the named volume `hermes-browser-<rev>` on every worker (scripts/browser-volume.sh). Instances mount it
# at /opt/browser:ro; nothing of it is in the instance image. /opt/browser/lib carries libgbm + mesa-libgallium +
# libLLVM (the headless shell needs libgbm; the instance image sets LD_LIBRARY_PATH=/opt/browser/lib).
ARG CHROME=156.0.8078.47
ARG CHROME_SHA256=0d5acc62c3e213f8c87d3c298d66ffcf9a236d12ea4b9f85318bf85dbc279daa
ARG CHROME_SHA256_ARM64=955059fa7020d7be85eb503e21339fd4d718f51f5996d3b60633fbf908bda132
ARG NODE=24.22.1
ARG NODE_SHA256=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
ARG NODE_SHA256_ARM64=dbabf7a1cbf947e6059ffad2c27b80041db97dea1e553b62afdee7f13fca336e
ARG AGENT_BROWSER=0.39.1

FROM debian:trixie-slim AS build
ARG TARGETARCH
ARG CHROME
ARG CHROME_SHA256
ARG CHROME_SHA256_ARM64
ARG NODE
ARG NODE_SHA256
ARG NODE_SHA256_ARM64
ARG AGENT_BROWSER
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) triplet=x86_64-linux-gnu; chrome_arch=linux64; chrome_sha=$CHROME_SHA256; node_arch=x64; node_sha=$NODE_SHA256 ;; \
      arm64) triplet=aarch64-linux-gnu; chrome_arch=linux-arm64; chrome_sha=$CHROME_SHA256_ARM64; node_arch=arm64; node_sha=$NODE_SHA256_ARM64 ;; \
      *) echo "unsupported arch ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    apt-get update; DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl unzip xz-utils libgbm1; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /opt/browser/lib /tmp/dl; cd /tmp/dl; \
    L=/usr/lib/$triplet; cp -a $L/libgbm.so.1* $L/libgallium-*.so $L/libwayland-server.so.0* /opt/browser/lib/; \
    for f in $L/libgallium-*.so $L/libgbm.so.1; do ldd "$f"; done | awk '{print $3}' | grep '^/' | sort -u \
      | grep -vE '/lib(c|m|dl|pthread|rt|gcc_s)\.so' | while read -r so; do cp -aL "$so" /opt/browser/lib/; done; \
    du -sh /opt/browser/lib; \
    curl -fsSL --retry 3 -o hs.zip "https://storage.googleapis.com/chrome-for-testing-public/${CHROME}/${chrome_arch}/chrome-headless-shell-${chrome_arch}.zip"; \
    echo "${chrome_sha}  hs.zip" | sha256sum -c -; \
    unzip -q hs.zip; mv "chrome-headless-shell-${chrome_arch}" /opt/browser/shell; \
    curl -fsSL --retry 3 -o node.tar.xz "https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-${node_arch}.tar.xz"; \
    echo "${node_sha}  node.tar.xz" | sha256sum -c -; \
    mkdir -p /opt/browser/node; tar -xJf node.tar.xz -C /opt/browser/node --strip-components=1; \
    rm -rf /opt/browser/node/include /opt/browser/node/share /opt/browser/node/lib/node_modules/npm/docs; \
    export PATH=/opt/browser/node/bin:$PATH; \
    npm_config_prefix=/opt/browser/npm npm install -g --no-audit --no-fund "agent-browser@${AGENT_BROWSER}"; \
    npm cache clean --force; rm -rf /tmp/dl /root/.npm; \
    cd /opt/browser/npm/lib/node_modules/agent-browser/bin && ls && for f in agent-browser-*; do case "$f" in agent-browser-linux-${node_arch}*) ;; *) rm -f "$f";; esac; done; \
    printf '%s\n' "chrome=${CHROME}" "node=${NODE}" "agent-browser=${AGENT_BROWSER}" > /opt/browser/VERSION; \
    chmod -R a+rX,go-w /opt/browser; \
    /opt/browser/npm/bin/agent-browser --version; \
    /opt/browser/shell/chrome-headless-shell --version 2>/dev/null || true

FROM debian:trixie-slim
COPY --from=build /opt/browser /opt/browser
# scripts/browser-volume.sh: docker run --rm -v hermes-browser-<rev>:/vol <image>  (copies /opt/browser into the volume)
CMD ["sh", "-c", "rm -rf /vol/* && cp -a /opt/browser/. /vol/ && cat /vol/VERSION"]
