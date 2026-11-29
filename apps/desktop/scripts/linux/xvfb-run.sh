#!/bin/sh
# Inside a throwaway ubuntu:24.04 container: install the .deb, run it under Xvfb and take screenshots.
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -y -qq --no-install-recommends xvfb x11-utils imagemagick dbus-x11 xdotool libgl1-mesa-dri fonts-dejavu-core ca-certificates /in/app.deb >/dev/null 2>&1
mkdir -p /out
export HOME=/root VIXI_DEV_SECRETS_FILE=/tmp/s.json HERMES_NODE_HOME=/tmp/nodehome TAVIX_ENV=staging WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1
Xvfb :99 -screen 0 1280x800x24 >/tmp/xvfb.log 2>&1 &
export DISPLAY=:99; sleep 2
dbus-run-session -- sh -c '
  vixi-ai >/out/app.log 2>&1 &
  sleep 15
  xdotool search --name "Vixi AI" | head -3 > /out/windows.txt; xwininfo -root -tree | grep -i vixi > /out/xwininfo.txt || true
  import -window root /out/linux-signin.png
  xdotool key ctrl+alt+space; sleep 3
  xwininfo -root -tree | grep -ci "quick\|vixi" > /out/after-hotkey-count.txt || true
  import -window root /out/linux-after-hotkey.png
'
find /root -name "*.log" -exec tail -n 30 {} + > /out/logs.txt 2>&1 || true
cat /out/app.log | tail -30
