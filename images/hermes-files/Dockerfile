# syntax=docker/dockerfile:1.7
# hermes-files: the per-worker document/media service (REBUILD-PLAN §2.9, audit K2 §2). The toolkit that used to be
# baked into every hermes-user instance (LibreOffice, pandoc, tesseract, ffmpeg, the CPython 3.12 venv, the baked
# STT/TTS models) now runs once per worker behind hermes_files/server.py; instances reach it through
# hermes_cloud/hermes_plugin/files_client.py on 172.17.0.1:8700 (scripts/worker-files-service.sh).
#
# Build context = python/hermes_files:  images/hermes-files/build.sh   (-> hermes-files:dev on the build host)
# Toolkit tests inside the image:       images/hermes-files/build.sh --target test --progress=plain
ARG PY_IMAGE=python:3.12-slim-trixie@sha256:cb33f7f771ecec2ef1225cf39b159591a040391bd73e4c01f00fdfc4c47611d2
ARG UV_VERSION=0.13.1
ARG UV_SHA256_AMD64=eadd9d27c134ab5ac1ffd4473b97a741407f3ea238288f03121fc4deddf90220
ARG UV_SHA256_ARM64=9041c73c99fdc5892cf128140beb354eca9231d502068cc36e6cb53a8e59ad14

# ---------------------------------------------------------------- system tools (docs/FILES.md §4)
# LibreOffice (headless, no GUI), pandoc, tesseract (eng), ffmpeg, 7-Zip + unar (RAR), rsvg-convert, Pango for
# WeasyPrint, fonts (DejaVu, Liberation, Noto core; CJK/emoji left out for size), libmagic's `file`.
FROM ${PY_IMAGE} AS runtime
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
        libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
        pandoc tesseract-ocr tesseract-ocr-eng ffmpeg 7zip unar librsvg2-bin file curl ca-certificates \
        libpango-1.0-0 libpangoft2-1.0-0 \
        fonts-dejavu-core fonts-liberation2 fonts-noto-core && \
    rm -rf /var/lib/apt/lists/* && \
    soffice --version && pandoc --version | head -1 && tesseract --version 2>&1 | head -1 && ffmpeg -version | head -1

# ---------------------------------------------------------------- venv + baked models
FROM runtime AS build
ARG TARGETARCH
ARG UV_VERSION
ARG UV_SHA256_AMD64
ARG UV_SHA256_ARM64
# Speech-to-text: faster-whisper "base" (multilingual, CTranslate2), pinned HF revision + sha256 per file.
ARG WHISPER_REPO=Systran/faster-whisper-base
ARG WHISPER_REV=ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66
ARG WHISPER_SHA256_MODEL=d01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9
ARG WHISPER_SHA256_CONFIG=56a6d8110d311f19c8f0471e562832c7527f146b567275bfca59fcf7c184da9a
ARG WHISPER_SHA256_TOKENIZER=fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab
ARG WHISPER_SHA256_VOCAB=34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913
# Text-to-speech: piper voice en_US-lessac-medium, pinned HF revision + sha256.
ARG PIPER_VOICES_REV=c10ece1aade47bb51c153c893d14e5bf8e5b7117
ARG PIPER_SHA256_ONNX=5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f
ARG PIPER_SHA256_JSON=efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0
COPY requirements.lock /src/hermes_files/requirements.lock
# uv (pinned) + a venv on the image's own CPython 3.12; hashed deps only.
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) uv_arch=x86_64; uv_sha=$UV_SHA256_AMD64 ;; \
      arm64) uv_arch=aarch64; uv_sha=$UV_SHA256_ARM64 ;; \
      *) echo "unsupported arch ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    cd /tmp; \
    curl -fsSL --retry 3 -o uv.tgz "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${uv_arch}-unknown-linux-gnu.tar.gz"; \
    echo "${uv_sha}  uv.tgz" | sha256sum -c -; \
    tar -xzf uv.tgz; install -m 0755 "uv-${uv_arch}-unknown-linux-gnu/uv" /usr/local/bin/uv; rm -rf /tmp/*; \
    uv venv --no-cache --python /usr/local/bin/python3 /opt/files; \
    uv pip install --no-cache --python /opt/files/bin/python --require-hashes -r /src/hermes_files/requirements.lock
RUN set -eu; \
    m=/opt/files/models; mkdir -p "$m/faster-whisper-base" "$m/piper"; cd "$m/faster-whisper-base"; \
    hf="https://huggingface.co/${WHISPER_REPO}/resolve/${WHISPER_REV}"; \
    for f in model.bin config.json tokenizer.json vocabulary.txt; do curl -fsSL --retry 3 -o "$f" "$hf/$f"; done; \
    printf '%s  model.bin\n%s  config.json\n%s  tokenizer.json\n%s  vocabulary.txt\n' \
        "$WHISPER_SHA256_MODEL" "$WHISPER_SHA256_CONFIG" "$WHISPER_SHA256_TOKENIZER" "$WHISPER_SHA256_VOCAB" | sha256sum -c -; \
    cd "$m/piper"; \
    pv="https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES_REV}/en/en_US/lessac/medium"; \
    curl -fsSL --retry 3 -o en_US-lessac-medium.onnx "$pv/en_US-lessac-medium.onnx"; \
    curl -fsSL --retry 3 -o en_US-lessac-medium.onnx.json "$pv/en_US-lessac-medium.onnx.json"; \
    printf '%s  en_US-lessac-medium.onnx\n%s  en_US-lessac-medium.onnx.json\n' \
        "$PIPER_SHA256_ONNX" "$PIPER_SHA256_JSON" | sha256sum -c -
COPY hermes_files /src/hermes_files/hermes_files
RUN set -eu; \
    site="$(/opt/files/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"; \
    cp -r /src/hermes_files/hermes_files "$site/"; \
    find "$site/hermes_files" -name __pycache__ -prune -exec rm -rf {} +; \
    /opt/files/bin/python -m compileall -q -j 0 "$site" >/dev/null || true; \
    printf '#!/bin/sh\nexec /opt/files/bin/python -m hermes_files "$@"\n' > /opt/files/bin/hermes-files; \
    chmod 0755 /opt/files/bin/hermes-files; \
    chmod -R a+rX,go-w /opt/files; \
    /opt/files/bin/python -c 'import hermes_files.cli, hermes_files.server, faster_whisper, piper, pymupdf, trimesh, cascadio, sympy, ziamath, lark'

# ---------------------------------------------------------------- toolkit tests (build with --target test)
FROM runtime AS test
RUN apt-get -o Acquire::Retries=3 update && \
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends espeak-ng && \
    rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/files /opt/files
COPY --from=build /usr/local/bin/uv /usr/local/bin/uv
ENV HERMES_FILES_WHISPER_MODEL=/opt/files/models/faster-whisper-base HERMES_FILES_VOICES=/opt/files/models/piper
# Test-only (never in the final image): pytest from PyPI, not hash-pinned.
RUN uv pip install --no-cache --python /opt/files/bin/python "pytest==8.4.2"
COPY tests /src/hermes_files/tests
COPY pyproject.toml /src/hermes_files/pyproject.toml
ARG PYTEST_ARGS="-q -rs --durations=15"
# PYTEST_STRICT=0 keeps the stage (e.g. to --load it and poke around) even when tests fail.
ARG PYTEST_STRICT=1
RUN set -eu; \
    cd /src/hermes_files; HOME=/tmp /opt/files/bin/python -m pytest -p no:cacheprovider -s $PYTEST_ARGS \
      2>&1 | tee /tmp/pytest.log | grep -v '^$'; \
    if [ "$PYTEST_STRICT" = 1 ]; then \
      grep -qE '[0-9]+ passed' /tmp/pytest.log && ! grep -qE '[0-9]+ (failed|error)' /tmp/pytest.log; fi

# ---------------------------------------------------------------- service image
FROM runtime
COPY --from=build /opt/files /opt/files
ENV HERMES_FILES_WHISPER_MODEL=/opt/files/models/faster-whisper-base \
    HERMES_FILES_VOICES=/opt/files/models/piper \
    HERMES_FILES_BIND=172.17.0.1:8700 \
    HERMES_FILES_CONCURRENCY=4 \
    HOME=/tmp/hermes-files-home \
    PYTHONUNBUFFERED=1
# Build-time smoke test against the real LibreOffice/pandoc/tesseract: info/inspect a PDF, a CAS integral, a math PDF,
# a docx whose title shows once (pandoc + python-docx), and an xlsx whose XIRR LibreOffice computes and stores.
RUN set -eu; \
    ln -sf /opt/files/bin/hermes-files /usr/local/bin/hermes-files; \
    /opt/files/bin/python -c "import pymupdf; d = pymupdf.open(); d.new_page().insert_text((72, 72), 'smoke'); d.save('/tmp/smoke.pdf')"; \
    hermes-files info /tmp/smoke.pdf | grep -q '"pages": 1'; \
    HERMES_FILES_TMP=/tmp/hf-smoke hermes-files inspect /tmp/smoke.pdf | grep -q 'smoke'; \
    soffice --version; pandoc --version | head -1; tesseract --version 2>&1 | head -1; ffmpeg -version | head -1; \
    test -s /opt/files/models/faster-whisper-base/model.bin; \
    test -s /opt/files/models/piper/en_US-lessac-medium.onnx; \
    printf '{"task":"integrate","expr":"x^2","lower":"0","upper":"3"}' > /tmp/edu-smoke.json; \
    hermes-files edu math --spec /tmp/edu-smoke.json | grep -q '"result": "9"'; \
    printf '{"kind":"notes","title":"Smoke","markdown":"$$\\\\int_0^1 x^2\\\\,dx = \\\\frac{1}{3}$$"}' > /tmp/edu-smoke.json; \
    hermes-files edu pdf --spec /tmp/edu-smoke.json --out /tmp/edu-smoke.pdf | grep -q '"pages": 1'; \
    printf '{"title":"Smoke Title","markdown":"# Smoke Title\\n\\nBody"}' > /tmp/doc-smoke.json; \
    hermes-files create-document --format docx --spec /tmp/doc-smoke.json --out /tmp/doc-smoke.docx | grep -q '"outline"'; \
    /opt/files/bin/python -c "import docx; d = docx.Document('/tmp/doc-smoke.docx'); t = [p.text for p in d.paragraphs]; assert t.count('Smoke Title') == 1 and d.core_properties.title == 'Smoke Title', t"; \
    printf '{"sheets":[{"name":"S","rows":[["Flow","Date"],[-1000,45000],[1100,45365],["=XIRR(A2:A3,B2:B3)","=SUM(A2:A3)"]]}]}' > /tmp/xlsx-smoke.json; \
    hermes-files create-spreadsheet --spec /tmp/xlsx-smoke.json --out /tmp/xlsx-smoke.xlsx --format xlsx > /tmp/xlsx-smoke.out; \
    grep -q '"value": 100' /tmp/xlsx-smoke.out; if grep -q 'could not be computed' /tmp/xlsx-smoke.out; then exit 1; fi; \
    hermes-files info /tmp/xlsx-smoke.xlsx | grep -q '"pages": 1'; \
    rm -rf /tmp/smoke.pdf /tmp/hf-smoke /tmp/hermes-files /tmp/hermes-files-home /tmp/edu-smoke.json /tmp/edu-smoke.pdf \
      /tmp/doc-smoke.json /tmp/doc-smoke.docx /tmp/xlsx-smoke.json /tmp/xlsx-smoke.xlsx /tmp/xlsx-smoke.out; \
    groupadd -r -g 10700 files && useradd -r -u 10700 -g files -d /tmp/hermes-files-home -s /usr/sbin/nologin files
# Runs read-only with a tmpfs /tmp (scratch dirs, LibreOffice profiles, matplotlib cache all live there).
USER files
EXPOSE 8700
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD curl -fsS "http://${HERMES_FILES_BIND}/healthz" >/dev/null || exit 1
CMD ["/opt/files/bin/python", "-m", "hermes_files.server"]
