#!/bin/bash
# clip2kc.sh NAME [min_len] — store the clipboard in Keychain (service hermes-agent) without printing it, then clear the clipboard.
set -euo pipefail
v="$(pbpaste | tr -d '[:space:]')"; min="${2:-8}"
[ "${#v}" -ge "$min" ] || { echo "clipboard too short (${#v}); nothing stored" >&2; exit 1; }
prev="$(security find-generic-password -s hermes-agent -a "$1" -w 2>/dev/null || true)"
[ "$prev" = "$v" ] && echo "note: same value already stored"
security add-generic-password -U -s hermes-agent -a "$1" -l "Hermes Agent: $1" -T /usr/bin/security -w "$v"
printf '' | pbcopy
echo "stored $1 (${#v} chars, sha $(printf '%s' "$v" | shasum | cut -c1-6))"
