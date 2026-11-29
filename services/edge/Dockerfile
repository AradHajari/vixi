# Hermes edge. Build from the repo root:  docker build -f services/edge/Dockerfile -t hermes-edge .
# Multi-arch: docker buildx build --platform linux/amd64,linux/arm64 -f services/edge/Dockerfile .
# Build stage runs natively on the builder: the esbuild bundle is platform-independent.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY services/edge services/edge
RUN pnpm install --frozen-lockfile --filter @hermes/edge... \
 && pnpm --filter @hermes/edge build

FROM node:22-slim
ARG GIT_SHA=unknown
ENV NODE_ENV=production PORT=8080 GIT_SHA=$GIT_SHA
WORKDIR /app
# The bundle is self-contained (ws, jose, ioredis, zod and @hermes/protocol are inlined).
COPY --from=build --chown=node:node /repo/services/edge/dist ./dist
USER node
EXPOSE 8080
# Healthcheck in bash (/dev/tcp), not `node -e fetch`: a node start costs ~115 ms CPU per probe (perf 2026-11-15).
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${PORT:-8080} && printf 'GET /healthz HTTP/1.0\\r\\nHost: x\\r\\n\\r\\n' >&3 && read -r l <&3 && [[ $l == *' 200 '* ]]"]
CMD ["node", "--enable-source-maps", "dist/main.cjs"]
