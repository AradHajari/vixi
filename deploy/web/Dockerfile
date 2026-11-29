# syntax=docker/dockerfile:1.7
# vixi-web: the web app (apps/shell) as static files. Build from the repository root:
#   docker buildx build -f deploy/web/Dockerfile -t vixi-web .
# The build stage runs on the builder's own platform: its output is the same for every architecture.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=pnpm-store-web,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter . --filter "@vixi/shell..."
RUN pnpm --filter @vixi/shell build

FROM caddy:2.11.9-alpine
COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY --chmod=0755 deploy/web/start.sh /usr/local/bin/vixi-web
COPY --from=build /repo/apps/shell/dist /srv
# The packaged binary may bind ports below 1024, which makes it refuse to start without that capability. This server
# listens on 8080, so drop it and run as an ordinary user with no capabilities at all.
RUN apk add --no-cache libcap-utils && setcap -r /usr/bin/caddy && apk del libcap-utils && mkdir -p /run/vixi && chown 1000:1000 /run/vixi
ENV XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s CMD wget -q -O /dev/null http://127.0.0.1:8080/config.json || exit 1
CMD ["vixi-web"]
