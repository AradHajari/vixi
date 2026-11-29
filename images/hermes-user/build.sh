#!/bin/sh
# Build the hermes-user image. Extra args go to `docker buildx build`.
#   images/hermes-user/build.sh --load                                   # native arch, into docker
#   images/hermes-user/build.sh --platform linux/amd64 --load
#   images/hermes-user/build.sh --target files-test --progress=plain      # files toolkit tests (native arch)
#   images/hermes-user/build.sh --platform linux/amd64,linux/arm64 --output type=oci,dest=hermes-user.oci.tar
#   TAG=registry.example.com/hermes-user:0.1.0 images/hermes-user/build.sh --platform linux/amd64,linux/arm64 --push
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TAG="${TAG:-hermes-user:dev}"
# hermes-agent source: GitHub, unless the operator's own cluster settings (infra/cluster.env) name a registry mirror.
# An explicit --build-arg HERMES_SRC=... on the command line comes last and wins.
if [ -f "$ROOT/infra/cluster.env" ]; then
    . "$ROOT/infra/cluster.env"
    set -- --build-arg HERMES_SRC=registry --build-arg "HERMES_SRC_REGISTRY=$VIXI_REGISTRY_HOST" "$@"
fi
exec docker buildx build \
    --build-context pkg="$ROOT/python/hermes_cloud" \
    --build-context files="$ROOT/python/hermes_files" \
    -f "$ROOT/images/hermes-user/Dockerfile" \
    -t "$TAG" \
    --label "org.opencontainers.image.source=hermes-cloud/images/hermes-user" \
    --label "org.opencontainers.image.version=${VERSION:-0.1.0}" \
    "$@" "$ROOT/images/hermes-user"
