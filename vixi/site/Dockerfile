# The Vixi AI marketing site: a static export served by nginx.
#   docker build -f vixi/site/Dockerfile -t vixi-site .      (context = the repo root: the build reads vixi/brand,
#                                                              the brand transform in vixi/desktop, upstream's docs in
#                                                              website/docs and the CLI installers in scripts/)
#   docker run --rm -p 8080:8080 vixi-site
FROM node:22-alpine AS build
WORKDIR /src/vixi/site
COPY vixi/site/package.json vixi/site/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vixi/brand /src/vixi/brand
COPY vixi/desktop/brand-transform.mjs vixi/desktop/services.ts /src/vixi/desktop/
COPY website/docs /src/website/docs
COPY website/docusaurus.config.ts /src/website/
COPY scripts/install.sh scripts/install.ps1 scripts/install.cmd /src/scripts/
COPY vixi/site ./
ENV NEXT_TELEMETRY_DISABLED=1
# The desktop installers' version (lib/downloads.ts); unset, the buttons open the latest release page.
ARG VIXI_DESKTOP_VERSION=
ENV VIXI_DESKTOP_VERSION=$VIXI_DESKTOP_VERSION
RUN npm run build

FROM nginx:1.29-alpine
COPY vixi/site/nginx.conf /etc/nginx/conf.d/default.conf
COPY vixi/site/nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /src/vixi/site/out /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
