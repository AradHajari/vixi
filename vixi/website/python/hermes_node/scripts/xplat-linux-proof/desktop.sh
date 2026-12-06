# Inside the container: a minimal X11 desktop, then the node end to end (e2e.py) and, with PROBE=1, the raw driver transcript (probe.py).
set -u
export DISPLAY=:99 XDG_SESSION_TYPE=x11 HOME=/root
Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
sleep 1
eval "$(dbus-launch --sh-syntax)"; export DBUS_SESSION_BUS_ADDRESS
/usr/libexec/at-spi-bus-launcher --launch-immediately >/dev/null 2>&1 &
sleep 2
openbox >/dev/null 2>&1 &
sleep 1
mousepad >/dev/null 2>&1 &
sleep 3
HERMES_NODE_CUA_DRIVER=/opt/cua/cua-driver timeout 200 /v/bin/python /p/e2e.py 2>&1 | grep '^##'
if [ "${PROBE:-0}" = 1 ]; then mkdir -p /out && timeout 200 python3 /p/probe.py /opt/cua/cua-driver /out all && cat /out/rec-bundle.json; fi
