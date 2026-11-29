#!/bin/sh
# `ship` (the `files` part) builds and deploys this image itself on the build host; this script is the manual and --target test entry point.
# Build the per-worker hermes-files service image on the build host (REBUILD-PLAN D13: never the laptop) and push it
# to the registry over the private network (a --load would stream the tarball through the laptop). Extra args go to `docker buildx build`.
#   images/hermes-files/build.sh                         # -> registry/hermes-files:dev
#   TAG=hermes-files:sha-abc1234 images/hermes-files/build.sh
#   images/hermes-files/build.sh --target test --progress=plain   # the toolkit's pytest suite inside the image
# Build host = the docker context in $BUILD_CONTEXT (default worker1 = ssh://worker-1) with the bounded
# docker-container builder $BUILDER (vixi-build, created once for images/hermes-user/build.sh).
# Build context = python/hermes_files (requirements.lock, hermes_files/, tests/).
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
[ ! -f "$ROOT/infra/cluster.env" ] || . "$ROOT/infra/cluster.env"
TAG="${TAG:-${VIXI_REGISTRY_HOST:?set TAG or VIXI_REGISTRY_HOST}/hermes-files:dev}"
BUILD_CONTEXT="${BUILD_CONTEXT:-worker1}"
BUILDER="${BUILDER:-vixi-build}"
exec docker --context "$BUILD_CONTEXT" buildx build --builder "$BUILDER" --platform linux/amd64 --push --provenance=false \
    -f "$ROOT/images/hermes-files/Dockerfile" -t "$TAG" "$@" "$ROOT/python/hermes_files"
