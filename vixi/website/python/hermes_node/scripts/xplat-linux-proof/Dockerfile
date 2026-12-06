# Proof of the Windows/Linux screen-control path on a REAL cua-driver (the pinned Linux build) with a real X11 desktop (Xvfb + Openbox +
# AT-SPI + Mousepad). Context: this folder plus hermes_node/ (python/hermes_node without tests), see run.sh. ~1 min, ~600 MB image.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends xvfb dbus-x11 at-spi2-core mousepad openbox python3 python3-venv curl ca-certificates xauth \
 && rm -rf /var/lib/apt/lists/*
# The pinned Linux driver (apps/desktop/scripts/cua-driver.env), for the image's architecture
ARG TARGETARCH
RUN case "$TARGETARCH" in arm64) a=linux-arm64 s=9de29342086582a48896af55c99600b81dc43ad09e5d622d4561bd4b58fcb436 ;; \
      *) a=linux-x86_64 s=a74ffb82b5bfdee5416bf8b654851e26e2aed1e1a0ff7f7aa490947ace188d92 ;; esac \
 && curl -fsSLo /tmp/d.tgz https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.72.0/cua-driver-rs-0.72.0-$a.tar.gz \
 && echo "$s  /tmp/d.tgz" | sha256sum -c - \
 && mkdir -p /opt/cua && tar -xzf /tmp/d.tgz -C /opt/cua --strip-components=1 && rm /tmp/d.tgz
COPY hermes_node /src/hermes_node
RUN python3 -m venv /v && /v/bin/pip install -q /src/hermes_node
COPY probe.py e2e.py desktop.sh /p/
CMD ["sh", "/p/desktop.sh"]
