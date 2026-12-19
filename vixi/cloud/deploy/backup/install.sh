#!/usr/bin/env bash
# Install (or update) the Postgres backup script and its systemd timers on the host. Run as root.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
install -m 755 "$here/vixi-pg-backup" /usr/local/sbin/vixi-pg-backup
for u in vixi-pg-backup.service vixi-pg-backup.timer vixi-pg-restore-test.service vixi-pg-restore-test.timer; do
  install -m 644 "$here/$u" "/etc/systemd/system/$u"
done
install -d -m 700 /etc/vixi
[ -e /etc/vixi/pg-backup.env ] || install -m 600 "$here/pg-backup.env.example" /etc/vixi/pg-backup.env
systemctl daemon-reload
systemctl enable --now vixi-pg-backup.timer vixi-pg-restore-test.timer
systemctl list-timers 'vixi-pg-*' --no-pager
