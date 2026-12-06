# Hermes website + web app — build from the repo root:  docker build -f apps/website/Dockerfile -t hermes-website .
# One image for every environment: hostnames come from runtime env (HERMES_API_URL, HERMES_EDGE_URL, …), not build args.
# Build stage runs on the builder's own platform: the output is platform-independent JS (no next/image, sharp stripped).
# The Mac/Linux helper (hermes-node) wheel, served at /dl/ for /install/node.sh.
FROM --platform=$BUILDPLATFORM python:3.12-alpine AS nodewheel
COPY python/hermes_node /src
RUN pip wheel --no-deps --no-cache-dir /src -w /out

# Only what pnpm install reads: the lockfile, workspace config and every package.json. This stage re-runs on any change,
# but its output is byte-identical unless a manifest changed, so the install layer below stays cached for source edits.
FROM --platform=$BUILDPLATFORM alpine:3.22 AS manifests
WORKDIR /repo
COPY . .
RUN find . -type f ! -name package.json ! -name pnpm-lock.yaml ! -name pnpm-workspace.yaml ! -name .npmrc -delete \
 && find . -depth -type d -empty -delete

FROM --platform=$BUILDPLATFORM node:22-alpine AS build
RUN npm install -g --no-audit --no-fund pnpm@10.18.0
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=manifests /repo/ ./
# Cache mounts (scripts/ship): the pnpm store and Next's build cache survive across builds, so small changes rebuild fast.
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @hermes/website... --filter @hermes/browser-extension...
# Sources last: node_modules is dockerignored, so this does not touch the installed tree.
COPY . .
RUN pnpm --filter @hermes/browser-extension build
COPY --from=nodewheel /out/ apps/website/public/dl/
RUN --mount=type=cache,id=next-cache-website,target=/repo/apps/website/.next/cache \
    pnpm --filter @hermes/website build

# The built files only, pre-split into one folder per image layer (scripts/ship local mode: rsynced to the host and wrapped
# there by Dockerfile.runtime). Stable parts (node_modules, public, static) stay byte-identical across builds, so the host
# reuses those layers; only pages/ (the prerendered routes) and rest/ change with code.
FROM --platform=$BUILDPLATFORM alpine:3.22 AS websplit
COPY --from=build /repo/apps/website/.next/standalone /s
COPY --from=build /repo/apps/website/.next/static /out/static
COPY --from=build /repo/apps/website/public /out/public
RUN mv /s/node_modules /out/node_modules \
 && rm -rf /out/node_modules/sharp /out/node_modules/@img /out/node_modules/.pnpm/sharp@* /out/node_modules/.pnpm/@img+* \
 && mv /s/apps/website/.next/server/app /out/pages && mv /s /out/rest
FROM scratch AS webfiles
COPY --from=websplit /out /
COPY apps/website/Dockerfile.runtime /Dockerfile.runtime

FROM node:22-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/website/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/website/.next/static ./apps/website/.next/static
COPY --from=build --chown=node:node /repo/apps/website/public ./apps/website/public
RUN rm -rf node_modules/sharp node_modules/@img node_modules/.pnpm/sharp@* node_modules/.pnpm/@img+* 2>/dev/null; true
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/config.json >/dev/null || exit 1
CMD ["node", "apps/website/server.js"]
