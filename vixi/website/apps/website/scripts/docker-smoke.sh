#!/bin/sh
# Smoke-test the website image: runs it with runtime env, checks routes, health and non-root user, then removes it.
# Usage (repo root): docker build -f apps/website/Dockerfile -t hermes-website:test . && sh apps/website/scripts/docker-smoke.sh
set -u
IMG=${1:-hermes-website:test}
PORT=${SMOKE_PORT:-3999}
NAME=hermes-web-smoke
echo "# image"
docker image ls "$IMG" --format '{{.Repository}}:{{.Tag}} size={{.Size}}'
docker rm -f $NAME >/dev/null 2>&1
docker run -d --name $NAME -p $PORT:3000 \
  -e HERMES_API_URL=https://api.example.test -e HERMES_EDGE_URL=https://edge.example.test "$IMG" >/dev/null
sleep 5
echo "# user inside container"; docker exec $NAME id
echo "# GET /config.json"; curl -s localhost:$PORT/config.json; echo
for p in / /pricing /downloads /docs /privacy /terms /status /signin /signup /app /app/connections /app/settings /install/node.sh /dl/vixi-ai-chrome.zip; do
  echo "GET $p -> $(curl -s -o /dev/null -w '%{http_code} %{size_download}B' localhost:$PORT$p)"
done
echo "# APK link from runtime env: $(curl -s localhost:$PORT/downloads | grep -o 'https://dl.example.test/h.apk' | head -1)"
i=0; while [ $i -lt 20 ]; do s=$(docker inspect -f '{{.State.Health.Status}}' $NAME); [ "$s" = healthy ] && break; sleep 3; i=$((i+1)); done
echo "# health: $(docker inspect -f '{{.State.Health.Status}}' $NAME)"
docker rm -f $NAME >/dev/null && echo "# container removed"
