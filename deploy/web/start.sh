#!/bin/sh
# Writes /config.json (the shape of PublicRuntimeConfig in packages/ui/src/lib/env.ts), then serves the app.
set -eu
url=${PUBLIC_URL:-}
url=${url%/}
case "$url" in
  http://*|https://*) ;;
  *) echo "vixi-web: PUBLIC_URL must be an http(s) URL" >&2; exit 1 ;;
esac
# Only characters a plain origin can have, so nothing needs escaping below.
case "$url" in *[!A-Za-z0-9.:/_\[\]-]*) echo "vixi-web: PUBLIC_URL has characters an origin cannot have" >&2; exit 1 ;; esac
umask 022
printf '{"apiUrl":"%s","edgeUrl":"%s","androidApkUrl":null,"webUrl":"%s","sameOriginHosts":[]}\n' "$url" "$url" "$url" > /run/vixi/config.json
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
