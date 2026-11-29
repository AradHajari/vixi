# syntax=docker/dockerfile:1.7
# Build from the repo root: docker build -f services/control/Dockerfile .
# Build stage runs natively on the builder (arm64 on the laptop): the output is a platform-independent esbuild bundle.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .npmrc ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/client/package.json packages/client/
COPY services/control/package.json services/control/
RUN --mount=type=cache,id=pnpm-store-control,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@hermes/control..."
COPY packages/protocol packages/protocol
COPY packages/client packages/client
COPY services/control services/control
RUN pnpm --filter @hermes/control build

# Native/wasm dependencies (prebuilt binaries for linux x64/arm64 glibc) for the TARGET platform, installed flat for the
# runtime stage. Its own stage, independent of the source, so it stays cached across ships.
FROM node:22-slim AS native
RUN mkdir /native && cd /native && npm init -y >/dev/null && npm pkg set "overrides.@xmldom/xmldom=0.9.12" && npm install --omit=dev --no-audit --no-fund argon2@0.45.1 sharp@0.35.5 @hyzyla/pdfium@3.0.0 @myriaddreamin/typst-ts-node-compiler@0.7.0 libheif-js@1.23.2 mathjax-full@3.2.2 @resvg/resvg-wasm@2.6.2

# Docker policy proxy (src/docker-proxy.ts): one bundled file, no dependencies. Runs as root because it holds the manager's
# Docker socket (root:docker 660); it only forwards the calls its policy allows. Built with --target docker-proxy.
FROM node:22-slim AS docker-proxy
WORKDIR /app
COPY --from=build /repo/services/control/dist/docker-proxy.mjs ./docker-proxy.mjs
EXPOSE 2375
# Healthcheck in bash (/dev/tcp), not `node -e`: a node start costs ~115 ms CPU per probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${PORT:-2375}"]
CMD ["node", "docker-proxy.mjs"]

FROM node:22-slim
# scripts/ship passes the commit (+ -wHHMMSS when the tree was dirty) so GET /version says what is running.
ARG GIT_SHA=unknown
ENV NODE_ENV=production PORT=8080 GIT_SHA=$GIT_SHA
# nftables, iproute2: the self-hosting kit runs docker-proxy from this image, and its sandbox firewall helper too (sandbox-firewall.ts).
# Fonts for the feedback PDFs (edu/pdf.ts), all OFL: Noto for most scripts, Noto CJK for Chinese, Japanese and Korean.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-core fonts-noto-cjk nftables iproute2 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=native /native/node_modules ./node_modules
COPY --from=build /repo/services/control/dist ./dist
COPY --from=build /repo/services/control/drizzle ./drizzle
USER node
EXPOSE 8080
# Healthcheck in bash (/dev/tcp), not `node -e fetch`: a node start costs ~115 ms CPU per probe (perf 2026-11-15).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${PORT:-8080} && printf 'GET /healthz HTTP/1.0\\r\\nHost: x\\r\\n\\r\\n' >&3 && read -r l <&3 && [[ $l == *' 200 '* ]]"]
# No --enable-source-maps (perf 2026-11-15): Node parsed the 28 MB map at start (~90 MB heap) and decoded it on the first
# logged stack, ~half of control's 320-400 MB idle heap. Stacks name dist/server.mjs:<line>:<col>; decode them with
# dist/server.mjs.map (e.g. `npx source-map-cli resolve dist/server.mjs.map <line> <col>` on a build of the same commit).
CMD ["node", "dist/server.mjs"]
