# Proof of the Windows/Linux screen-control path on a REAL cua-driver (Linux 0.38.0) with a real X11 desktop (Xvfb + Openbox +
# AT-SPI + Mousepad). Context: this folder plus hermes_node/ (python/hermes_node without tests), see run.sh. ~1 min, ~600 MB image.
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends xvfb dbus-x11 at-spi2-core mousepad openbox python3 python3-venv curl ca-certificates xauth \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSLo /tmp/d.tgz https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.38.0/cua-driver-rs-0.38.0-linux-x86_64.tar.gz \
 && echo "a305cbd531f94d6413c5db300c33df68e3adbe8b92b9604cf8e645c5f6cb1fa3  /tmp/d.tgz" | sha256sum -c - \
 && mkdir -p /opt/cua && tar -xzf /tmp/d.tgz -C /opt/cua --strip-components=1 && rm /tmp/d.tgz
COPY hermes_node /src/hermes_node
RUN python3 -m venv /v && /v/bin/pip install -q /src/hermes_node
COPY probe.py e2e.py desktop.sh /p/
CMD ["sh", "/p/desktop.sh"]
