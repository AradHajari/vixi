# syntax=docker/dockerfile:1.7
# hermes-user: the per-user Vixi AI instance (headless, < 1 GB). Slim recipe from the rebuild line, FIX-LINE payload
# (docs/handoffs/slim-image-port-notes.md; rollbacks use immutable @sha256 digests in $STATE/digests.log).
#
# Stages:
#   base     Debian slim + CPython 3.14 + s6-overlay + the headless-shell runtime libs + restic (rebuilt rarely)
#   agent    upstream hermes-agent at a pinned commit, its venv built by its own pm.build_env with only the
#            web/mcp/anthropic/sms extras, plus our guarded source patches (images/hermes-user/patches)
#   nodepkgs the two node programs that stay (WhatsApp bridge, Shopify Dev MCP): installed here, RUN with the node of
#            the per-worker browser volume (/opt/browser/node/bin), so the image itself holds no node
#   sidecar  the hermes_cloud wheel (tunnel, files client, activity, plugin payload) in its own venv
#   final    sidecar + rootfs overlay (010-vixi, s6 services, config_init, skills_sync, skill tree, SOUL, vixi-memory)
#
# Not in the image any more: Claude Code/Codex (the product uses the user's own through a paired node), LibreOffice,
# pandoc, tesseract, ffmpeg and the files toolkit (the per-worker hermes-files service, images/hermes-files), Chromium
# and mesa (the read-only per-worker volume hermes-browser-<rev>, images/hermes-browser, at /opt/browser), the
# dashboard/TUI, gh/uv/CPython 3.12, build-essential, node/npm.
#
# Build (on the build host, never the laptop):
#   docker buildx build --builder vixi-local --platform linux/amd64 --load -t hermes-user:<test-tag> \
#     --build-context pkg=python/hermes_cloud -f images/hermes-user/Dockerfile images/hermes-user
ARG PY_IMAGE=python:3.14-slim-trixie@sha256:0514bc76712d64f8bb48adcb95b1ab0d88c69fee95d62fe4c18ee948bee9b1e1
# nousresearch/hermes-agent v0.23.0 (tag commit, "The Hearth Release", 2026-11-05). Upgrades = bump this, rebuild, run the smoke test; every
# patch in patches/ asserts its exact seam and fails the build on drift.
ARG HERMES_SHA=2bd378ed1b8d6bf2192cb26e0a55ff3091e6bd19
ARG HERMES_VERSION=0.23.0
# Where the hermes-agent source comes from. github (default): the pinned commit's tarball from codeload.github.com.
# registry: <HERMES_SRC_REGISTRY>/hermes-agent-src:<HERMES_SHA>, a FROM scratch image of the extracted commit tree, for
# builders with a faster mirror (--build-arg HERMES_SRC=registry --build-arg HERMES_SRC_REGISTRY=<host>). The default
# host only keeps the FROM below parseable: BuildKit never resolves the stage HERMES_SRC does not select.
ARG HERMES_SRC=github
ARG HERMES_SRC_REGISTRY=registry.invalid

# ---------------------------------------------------------------------------------------------- sqlite
# Debian trixie ships SQLite 3.46.1, which has the WAL-reset corruption bug (sqlite.org/wal.html#walresetbug); Hermes
# then refuses WAL on every database. Same fixed build upstream uses (its Dockerfile sqlite_build stage).
FROM debian:13.4@sha256:e2d08da6f42ef4b09b165d55528a12727aeed8240dc9edf888e3ec07e10ef9da AS sqlite_build
ARG SQLITE_AUTOCONF_VERSION=3530400
ARG SQLITE_SHA256=0e9483900e92cd5de8fd48d16bf9200145a61f7fd5be542a5ac81d8a9516eb9c
RUN set -eu; apt-get -o Acquire::Retries=3 update; \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends build-essential ca-certificates curl; \
    rm -rf /var/lib/apt/lists/*; \
    curl -fsSL --retry 3 -o /tmp/sqlite.tar.gz "https://sqlite.org/2026/sqlite-autoconf-${SQLITE_AUTOCONF_VERSION}.tar.gz"; \
    echo "${SQLITE_SHA256}  /tmp/sqlite.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/sqlite.tar.gz -C /tmp; cd "/tmp/sqlite-autoconf-${SQLITE_AUTOCONF_VERSION}"; \
    CFLAGS="-O2 -DSQLITE_ENABLE_FTS3 -DSQLITE_ENABLE_FTS3_PARENTHESIS -DSQLITE_ENABLE_FTS4 -DSQLITE_ENABLE_FTS5 \
        -DSQLITE_ENABLE_RTREE -DSQLITE_ENABLE_GEOPOLY -DSQLITE_ENABLE_COLUMN_METADATA -DSQLITE_ENABLE_UNLOCK_NOTIFY \
        -DSQLITE_ENABLE_DBSTAT_VTAB -DSQLITE_ENABLE_DBPAGE_VTAB -DSQLITE_ENABLE_MATH_FUNCTIONS -DSQLITE_ENABLE_PREUPDATE_HOOK \
        -DSQLITE_ENABLE_SESSION -DSQLITE_SECURE_DELETE -DSQLITE_THREADSAFE=1 -DSQLITE_MAX_VARIABLE_NUMBER=250000" \
        ./configure --prefix=/opt/sqlite-fixed --disable-static; \
    make -j"$(nproc)"; make install; ls -la /opt/sqlite-fixed/lib; find /opt/sqlite-fixed/lib -name 'libsqlite3.so*' -type f -exec strip {} +

# ---------------------------------------------------------------------------------------------- base
FROM ${PY_IMAGE} AS base
COPY --from=sqlite_build /opt/sqlite-fixed/lib/ /usr/local/lib/
ARG TARGETARCH
ARG S6_OVERLAY_VERSION=3.2.3.0
ARG S6_OVERLAY_NOARCH_SHA256=b720f9d9340efc8bb07528b9743813c836e4b02f8693d90241f047998b4c53cf
ARG S6_OVERLAY_X86_64_SHA256=a93f02882c6ed46b21e7adb5c0add86154f01236c93cd82c7d682722e8840563
ARG S6_OVERLAY_AARCH64_SHA256=0952056ff913482163cc30e35b2e944b507ba1025d78f5becbb89367bf344581
ARG S6_OVERLAY_SYMLINKS_SHA256=a60dc5235de3ecbcf874b9c1f18d73263ab99b289b9329aa950e8729c4789f0e
ARG RESTIC_VERSION=0.19.1
ARG RESTIC_SHA256_AMD64=f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c
ARG RESTIC_SHA256_ARM64=a5f64aaab53d51e311fa3829124c5b703f2d14cf187d8640b6be3b2b49376465
# git: pm/upstream tooling and the user's cloud workspace. curl/jq: health probes and the backup scripts.
# The lib* set is what chrome-headless-shell (mounted from the browser volume) needs at run time; no X server,
# no mesa, no llvm. fonts-dejavu-core so page screenshots have a font. procps: ps / pgrep / pkill / free, which the
# agent's terminal reaches for to check its own background processes (QA-OTHER-5: "pgrep: command not found", exit 127).
# python3-pil: Pillow for the distro python (/usr/bin/python3). The agent's shell `python3` is the image's CPython 3.14
# (/usr/local/bin), which cannot load Debian's 3.13 build; the final stage links the agent venv's Pillow into it
# (vixi-pillow.pth), because pip cannot reach PyPI from a sandboxed run (bench R3-1/R4-2: "No module named 'PIL'",
# then 2-6 wasted calls per screenshot task).
# /usr/local/lib (the fixed SQLite) must come before the distro's multiarch dir in ld.so.conf.d: on arm64 the stock
# aarch64-linux-gnu.conf sorts before libc.conf, so apt's libsqlite3 3.46 won there (amd64's x86_64-* sorts after).
RUN set -eu; \
    printf '/usr/local/lib\n' > /etc/ld.so.conf.d/000-local-first.conf; \
    apt-get -o Acquire::Retries=3 update; \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        ca-certificates curl git jq xz-utils bzip2 unzip fonts-dejavu-core procps python3-pil \
        libnss3 libnspr4 libglib2.0-0t64 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 \
        libdbus-1-3 libexpat1 libdrm2 libasound2t64 libx11-6 libxcb1 libxcomposite1 libxdamage1 \
        libxext6 libxfixes3 libxkbcommon0 libxrandr2 libpango-1.0-0 libcairo2; \
    rm -rf /var/lib/apt/lists/*; ldconfig; \
    python3 -c 'import sqlite3; v = sqlite3.sqlite_version_info; assert v >= (3, 51, 3), v'; \
    pgrep -V >/dev/null; ps -V >/dev/null; /usr/bin/python3 -c 'import PIL.Image'; \
    case "${TARGETARCH:-amd64}" in \
      amd64) s6_arch=x86_64; s6_sha=$S6_OVERLAY_X86_64_SHA256; restic_sha=$RESTIC_SHA256_AMD64 ;; \
      arm64) s6_arch=aarch64; s6_sha=$S6_OVERLAY_AARCH64_SHA256; restic_sha=$RESTIC_SHA256_ARM64 ;; \
      *) echo "unsupported arch ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    cd /tmp; base="https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}"; \
    curl -fsSL --retry 3 -o s6-noarch.tar.xz "${base}/s6-overlay-noarch.tar.xz"; \
    curl -fsSL --retry 3 -o s6-arch.tar.xz "${base}/s6-overlay-${s6_arch}.tar.xz"; \
    curl -fsSL --retry 3 -o s6-symlinks.tar.xz "${base}/s6-overlay-symlinks-noarch.tar.xz"; \
    printf '%s  s6-noarch.tar.xz\n%s  s6-arch.tar.xz\n%s  s6-symlinks.tar.xz\n' \
        "$S6_OVERLAY_NOARCH_SHA256" "$s6_sha" "$S6_OVERLAY_SYMLINKS_SHA256" | sha256sum -c -; \
    tar -C / -Jxpf s6-noarch.tar.xz; tar -C / -Jxpf s6-arch.tar.xz; tar -C / -Jxpf s6-symlinks.tar.xz; \
    curl -fsSL --retry 3 -o restic.bz2 "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_${TARGETARCH:-amd64}.bz2"; \
    echo "${restic_sha}  restic.bz2" | sha256sum -c -; \
    bunzip2 restic.bz2; install -m 0755 restic /usr/local/bin/restic; \
    rm -rf /tmp/*; \
    useradd -u 10000 -m -d /opt/data hermes; \
    mkdir -p /etc/hermes /run/hermes-runtime; chmod 0700 /run/hermes-runtime; chown hermes:hermes /run/hermes-runtime

# ---------------------------------------------------------------------------------------------- hermes source
# Each src_* stage holds the pinned commit's tree at /; BuildKit builds only the one HERMES_SRC selects.
FROM ${HERMES_SRC_REGISTRY}/hermes-agent-src:${HERMES_SHA} AS src_registry

# A tarball of the pinned commit, not a git ADD: BuildKit's git source fetches the full history (685k objects,
# >1 GB), which took 30+ min on the laptop; the commit snapshot is ~90 MB. The repo has no submodules (checked 2026-11-19).
FROM base AS src_github_fetch
ARG HERMES_SHA
ADD https://codeload.github.com/NousResearch/hermes-agent/tar.gz/${HERMES_SHA} /tmp/hermes-agent.tgz
RUN mkdir /src && tar -xzf /tmp/hermes-agent.tgz --strip-components=1 -C /src && rm /tmp/hermes-agent.tgz
FROM scratch AS src_github
COPY --from=src_github_fetch /src/ /

FROM src_${HERMES_SRC} AS hermes_src

# ---------------------------------------------------------------------------------------------- agent
FROM base AS agent
ARG HERMES_SHA
ARG HERMES_VERSION
WORKDIR /opt/hermes
ENV HERMES_RUNTIME_DIR=/opt/hermes/tools \
    PYTHONDONTWRITEBYTECODE=1
COPY --from=hermes_src / /opt/hermes
# Build the venv the way upstream's own image does (pm.build_env, frozen uv.lock, sealed) but with only the
# extras the API server needs. pm fetches its pinned uv into HERMES_RUNTIME_DIR (the only store entry we keep).
# Everything the gateway never runs headless is removed first: TUI/web dashboards, docs, tests, desktop apps.
RUN set -eu; \
    rm -rf tests website apps web ui-tui docs evals .github .git; \
    python3 -m pm.build_env --source /opt/hermes --python /usr/local/bin/python3 --cache /tmp/uv-cache \
        --out /opt/hermes/.venv --no-install-project --sealed --record-selection \
        --extra web --extra mcp --extra anthropic --extra sms --extra telegram; \
    # PM's own resident runtime (upstream's image does the same): with distribution "docker" upstream refuses to
    # resolve PM without a stamped pmRuntime (pm/runtime.py _resident_runtime), which parked WhatsApp (item 110).
    python3 -m pm.build_env --manager-runtime --source /opt/hermes/pm --python /usr/local/bin/python3 \
        --cache /tmp/uv-cache --out /opt/hermes/pm-runtime; \
    python3 -c 'import json, os; from pathlib import Path; rt = Path("/opt/hermes/pm-runtime"); sites = list(rt.glob("lib/python*/site-packages")); assert len(sites) == 1, sites; (rt / "pm-runtime.json").write_text(json.dumps({"python": os.path.relpath(Path("/usr/local/bin/python3").resolve(), rt), "sitePackages": sites[0].relative_to(rt).as_posix()}) + "\n")'; \
    chmod 0644 /opt/hermes/pm-runtime/pm-runtime.json; rm -f /opt/hermes/pm-runtime/.lock; \
    rm -rf /tmp/uv-cache /root/.cache; \
    # pm fetched its own CPython (386 MB) + uv (54 MB) into the store to build the venv; the venv runs on the image
    # python (pyvenv.cfg home=/usr/local/bin), so drop both and their store facts.
    python3 -c 'import json, shutil; from pathlib import Path; store = Path("/opt/hermes/tools"); facts = store / "facts.json"; data = json.loads(facts.read_text()); [shutil.rmtree(store / e["entry"], ignore_errors=True) for e in (data.get("packages", {}).pop(n, None) for n in ("python", "uv")) if e and e.get("entry")]; facts.write_text(json.dumps(data, indent=2) + "\n")'; \
    rm -rf /opt/hermes/optional-skills; \
    printf 'docker\n' > /opt/hermes/.install_method; \
    printf '{"schemaVersion":2,"commit":"%s","distribution":"docker","source":"vixi","updateMechanism":"external","pmRuntime":"/opt/hermes/pm-runtime"}\n' "$HERMES_SHA" > /opt/hermes/install-stamp.json; \
    printf '{"schema":1,"deployment_kind":"image","manager":"docker","image":"vixi/hermes-user","version":"%s","revision":"%s"}\n' "$HERMES_VERSION" "$HERMES_SHA" > /etc/hermes/image-provenance.json; \
    chmod 0444 /etc/hermes/image-provenance.json; \
    mkdir -p /opt/hermes/bin; \
    cp docker/hermes-exec-shim.sh /opt/hermes/bin/hermes; chmod 0755 /opt/hermes/bin/hermes; \
    printf '#!/bin/sh\n# hermes console entry (the project is not pip-installed; upstream mints the same through scripts/build/launchers.py).\nexport PYTHONPATH=/opt/hermes\nexec /opt/hermes/.venv/bin/python -P -c '"'"'import sys; sys.argv[0] = "hermes"; from hermes_cli.main import main; sys.exit(main())'"'"' "$@"\n' > /opt/hermes/.venv/bin/hermes; \
    chmod 0755 /opt/hermes/.venv/bin/hermes; \
    /opt/hermes/.venv/bin/hermes --version; \
    rm -f /opt/hermes/.venv/.lock

# Guarded source patches (audit K1 §13): each asserts its exact seam, the harness py_compiles every touched
# file and greps the result, so an upstream bump that moves a seam fails HERE, never at run time.
COPY patches/ /tmp/patches/
RUN set -eu; \
    /opt/hermes/.venv/bin/python /tmp/patches/install.py /opt/hermes; \
    rm -rf /tmp/patches; \
    # Bytecode for upstream's own `tools` package too (/opt/hermes/tools is both that package and the pm store dir): the old
    # exclusion regex had `tools` in it, so ~285 modules (107k lines) were compiled from source at every gateway start
    # (PYTHONDONTWRITEBYTECODE=1 means nothing is ever written back): ~1.5 s of the first-reply wake path.
    /opt/hermes/.venv/bin/python -m compileall -q -j 0 --invalidation-mode unchecked-hash \
        -x '/(\.venv|node_modules)/' /opt/hermes >/dev/null; \
    test "$(ls /opt/hermes/tools/__pycache__/*.pyc | wc -l)" -gt 200; \
    chmod 0644 /opt/hermes/tools/facts.json 2>/dev/null || true

# ---------------------------------------------------------------------------------------------- nodepkgs
# Pure-JS programs only; the final image holds no node. They run on /opt/browser/node/bin/node (browser volume) and
# say so in a model-visible way when the volume is missing (wrappers in rootfs/usr/local/bin).
FROM node:24-bookworm AS nodepkgs
ARG SHOPIFY_DEV_MCP_VERSION=1.11.0
COPY --from=agent /opt/hermes/scripts/whatsapp-bridge /opt/hermes-cloud/whatsapp-bridge
COPY whatsapp-bridge/ /tmp/hc-wa/
# WhatsApp linked-device bridge: upstream's Baileys bridge with its locked deps, plus our reviewable patch
# (hermes_cloud_store.js records the owner's other chats into a local inbox; POST /hc/send for whatsapp_send).
# The stamp is what the adapter's _ensure_bridge_deps checks (sha256(package.json)[:16]).
RUN set -eu; \
    cd /opt/hermes-cloud/whatsapp-bridge; \
    rm -f ./*.test.mjs; \
    cp /tmp/hc-wa/hermes_cloud_store.js ./; \
    patch -p1 --forward --no-backup-if-mismatch < /tmp/hc-wa/bridge.patch; \
    node --check bridge.js; \
    cp /tmp/hc-wa/hermes_cloud_store.test.mjs /tmp/hc-store.test.mjs; \
    sed -i "s#'./hermes_cloud_store.js'#'/opt/hermes-cloud/whatsapp-bridge/hermes_cloud_store.js'#" /tmp/hc-store.test.mjs; \
    node --test /tmp/hc-store.test.mjs; \
    npm ci --omit=dev --no-audit --no-fund --cache /tmp/npm-cache; \
    sha256sum package.json | cut -c1-16 | tr -d '\n' > node_modules/.hermes-pkg-hash; \
    node -e "import('/opt/hermes-cloud/whatsapp-bridge/node_modules/@whiskeysockets/baileys/lib/index.js').then(()=>console.log('baileys ok'))"; \
    rm -rf /tmp/npm-cache /tmp/hc-wa /tmp/hc-store.test.mjs
# Shopify Dev MCP (docs/SHOPIFY.md "Dev MCP"): 1.11.0 is the newest release that still ships introspect_graphql_schema
# (evidence/S1/devmcp/); do not bump without re-running that check.
RUN set -eu; mkdir -p /opt/hermes-cloud/shopify-dev-mcp; cd /opt/hermes-cloud/shopify-dev-mcp; \
    npm install --omit=dev --no-audit --no-fund --min-release-age=14 --cache /tmp/npm-cache "@shopify/dev-mcp@${SHOPIFY_DEV_MCP_VERSION}"; \
    test "$(node -p "require('/opt/hermes-cloud/shopify-dev-mcp/node_modules/@shopify/dev-mcp/package.json').version")" = "${SHOPIFY_DEV_MCP_VERSION}"; \
    test -s /opt/hermes-cloud/shopify-dev-mcp/node_modules/@shopify/dev-mcp/dist/index.js; \
    rm -rf /tmp/npm-cache

# ---------------------------------------------------------------------------------------------- sidecar
FROM base AS sidecar
COPY --from=pkg requirements.lock /src/hermes_cloud/requirements.lock
COPY --from=pkg hermes_cloud /src/hermes_cloud/hermes_cloud
# Hermetic: hashed deps from requirements.lock, the pure-Python package copied into site-packages. chmod in
# the SAME layer as the files it touches (a later chmod -R duplicates the whole tree in overlayfs).
RUN set -eu; \
    python3 -m venv /opt/hermes-cloud/venv; \
    /opt/hermes-cloud/venv/bin/pip install --no-cache-dir --disable-pip-version-check --require-hashes \
        -r /src/hermes_cloud/requirements.lock; \
    site="$(/opt/hermes-cloud/venv/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"; \
    cp -r /src/hermes_cloud/hermes_cloud "$site/"; \
    find "$site/hermes_cloud" -name __pycache__ -prune -exec rm -rf {} +; \
    /opt/hermes-cloud/venv/bin/python -m compileall -q "$site/hermes_cloud"; \
    printf '#!/bin/sh\nexec /opt/hermes-cloud/venv/bin/python -m hermes_cloud.agent "$@"\n' > /opt/hermes-cloud/venv/bin/hermes-cloud-agent; \
    chmod 0755 /opt/hermes-cloud/venv/bin/hermes-cloud-agent; \
    mkdir -p /opt/hermes-cloud/plugin; \
    cp /src/hermes_cloud/hermes_cloud/hermes_plugin/*.py /src/hermes_cloud/hermes_cloud/hermes_plugin/plugin.yaml /src/hermes_cloud/hermes_cloud/factory_policy.py /opt/hermes-cloud/plugin/; \
    /opt/hermes-cloud/venv/bin/python -m compileall -q /opt/hermes-cloud/plugin; \
    chmod -R a+rX,go-w /opt/hermes-cloud; \
    /opt/hermes-cloud/venv/bin/hermes-cloud-agent --help >/dev/null

# ---------------------------------------------------------------------------------------------- final
FROM agent
ARG HERMES_VERSION
COPY --from=sidecar /opt/hermes-cloud /opt/hermes-cloud
COPY --from=nodepkgs /opt/hermes-cloud/whatsapp-bridge /opt/hermes-cloud/whatsapp-bridge
COPY --from=nodepkgs /opt/hermes-cloud/shopify-dev-mcp /opt/hermes-cloud/shopify-dev-mcp
COPY --chmod=0755 rootfs/etc/cont-init.d/ /etc/cont-init.d/
COPY --chmod=0755 rootfs/etc/s6-overlay/ /etc/s6-overlay/
COPY --chmod=0755 rootfs/usr/local/bin/ /usr/local/bin/
COPY --chmod=0644 rootfs/opt/hermes-cloud/ /opt/hermes-cloud/
RUN set -eu; \
    chmod -R a+rX,go-w /opt/hermes-cloud/skills /opt/hermes-cloud/plugin /opt/hermes-cloud/plugins; \
    chmod 0755 /opt/hermes-cloud /opt/hermes-cloud/skills /opt/hermes-cloud/plugin /opt/hermes-cloud/plugins; \
    /opt/hermes-cloud/venv/bin/python /opt/hermes-cloud/skills_sync.py --write-manifest /opt/hermes-cloud/skills /opt/hermes-cloud/skills-manifest.json; \
    chmod 0644 /opt/hermes-cloud/skills-manifest.json; \
    ln -sf /opt/hermes-cloud/venv/bin/hermes-cloud-agent /usr/local/bin/hermes-cloud-agent; \
    printf 'docker+hermes-cloud\n' > /etc/hermes/hermes-cloud-flavor; \
    chmod -R a+rX,go-w /opt/hermes-cloud/whatsapp-bridge /opt/hermes-cloud/shopify-dev-mcp; \
    /opt/hermes-cloud/venv/bin/python -m compileall -q /opt/hermes-cloud >/dev/null; \
    # The python:3.14-slim image ships the standard library without bytecode (~550 modules), and nothing is written back at
    # run time (PYTHONDONTWRITEBYTECODE=1): the gateway, the sidecar and every python the model starts compiled the
    # stdlib they import on each start (~0.5 s each, QA 2026-11-02).
    /opt/hermes-cloud/venv/bin/python -m compileall -q -j 0 --invalidation-mode unchecked-hash \
        -x '/(site-packages|test|tests|idle_test)/' /usr/local/lib/python3.14 >/dev/null; \
    PYTHONPATH=/opt/hermes /opt/hermes/.venv/bin/python -P /opt/hermes-cloud/plugin/upstream_check.py; \
    # Pillow for the agent shell's python3 (CPython 3.14, same ABI as the venv): only PIL + its bundled libs, not the
    # whole venv site-packages, through a .pth in the interpreter's own site-packages (bench R4-2).
    vsite=$(/opt/hermes/.venv/bin/python -c 'import PIL, os; print(os.path.dirname(os.path.dirname(PIL.__file__)))'); \
    mkdir -p /opt/vixi-pylib; ln -sfn "$vsite/PIL" /opt/vixi-pylib/PIL; \
    if [ -d "$vsite/pillow.libs" ]; then ln -sfn "$vsite/pillow.libs" /opt/vixi-pylib/pillow.libs; fi; \
    printf '/opt/vixi-pylib\n' > "$(/usr/local/bin/python3 -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')/vixi-pillow.pth"; \
    env -i PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/python3 -c 'from PIL import Image; Image.new("RGB", (4, 4)).crop((0, 0, 2, 2))'; \
    ! command -v node >/dev/null; ! command -v soffice >/dev/null; ! command -v claude >/dev/null; ! command -v codex >/dev/null

# Instance defaults. API server on loopback only (all traffic arrives through the tunnel); no ports EXPOSEd.
# The browser comes from the read-only volume at /opt/browser and starts on the first browser_exec call
# (config_init sets browser.executable_path to its chrome-headless-shell).
# The file tools (write_file/patch) may write where the terminal can anyway: the data volume and /tmp (os.pathsep
# list; protected state and credential paths are denied before this root is checked). The gateway's runtime dir lives
# under /run (tmpfs, recreated by cont-init 010-vixi) so nothing under the writable /tmp can clobber its sockets.
ENV HERMES_HOME=/opt/data \
    HERMES_WRITE_SAFE_ROOT=/opt/data:/tmp \
    HERMES_PYTHON=/opt/hermes/.venv/bin/python \
    XDG_RUNTIME_DIR=/run/hermes-runtime \
    PATH="/opt/hermes/bin:/opt/hermes/.venv/bin:/opt/browser/npm/bin:/opt/browser/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    API_SERVER_ENABLED=true \
    API_SERVER_HOST=127.0.0.1 \
    API_SERVER_PORT=8642 \
    OPT_OUT_INSTRUMENTATION=true \
    HERMES_SKIP_CONFIG_MIGRATION=1 \
    HERMES_CLOUD_SOCKET=/run/hermes-cloud/agent.sock \
    HERMES_FILES_URL=http://172.17.0.1:8700 \
    HERMES_CLOUD_NODE=/opt/browser/node/bin/node \
    PYTHONUNBUFFERED=1 \
    LD_LIBRARY_PATH=/opt/browser/lib \
    S6_BEHAVIOUR_IF_STAGE2_FAILS=2 \
    S6_SERVICES_GRACETIME=70000 \
    S6_KILL_GRACETIME=5000 \
    S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0
LABEL org.opencontainers.image.source="hermes-cloud/images/hermes-user" \
      org.opencontainers.image.version="${HERMES_VERSION}"
VOLUME ["/opt/data"]
# s6-overlay: cont-init.d (010-vixi) then the two longruns (gateway, hermes-cloud-agent). No main program.
ENTRYPOINT ["/init"]
