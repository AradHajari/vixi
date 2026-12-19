# syntax=docker/dockerfile:1.7
#
# One image for Vixi Cloud accounts, three entry points:
#   web          node web/server.js           (Next.js standalone, port 3000)
#   provisioner  node worker/provisioner.js   (needs the Docker socket)
#   migrate      node worker/migrate.js       (Drizzle migrations + OIDC client seed; run once per deploy)

ARG NODE_IMAGE=node:26-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@10.18.0 && pnpm --version
WORKDIR /src

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod

FROM deps AS build
# The brand tokens are generated into src/app/tokens.css and committed; the build does not read
# ../../brand, so this context is just the accounts directory.
COPY . .
RUN pnpm build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN groupadd --system --gid 10001 vixi && useradd --system --uid 10001 --gid vixi --no-create-home vixi \
  # Share links without R2 (local dev, self-host): a volume mounted here inherits this owner.
  && mkdir -p /data/shares && chown vixi:vixi /data/shares
COPY --from=build --chown=vixi:vixi /src/.next/standalone ./web
COPY --from=build --chown=vixi:vixi /src/.next/static ./web/.next/static
COPY --from=build --chown=vixi:vixi /src/public ./web/public
COPY --from=prod-deps --chown=vixi:vixi /src/node_modules ./worker/node_modules
COPY --from=build --chown=vixi:vixi /src/dist ./worker
COPY --from=build --chown=vixi:vixi /src/drizzle ./worker/drizzle
USER vixi
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "web/server.js"]
