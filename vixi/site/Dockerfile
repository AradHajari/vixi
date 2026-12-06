# The Vixi AI marketing site: a static export served by nginx.
#   docker build -f vixi/site/Dockerfile -t vixi-site vixi      (context = vixi/, so the build can read vixi/brand)
#   docker run --rm -p 8080:8080 vixi-site
FROM node:22-alpine AS build
WORKDIR /src/site
COPY site/package.json site/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY brand /src/brand
COPY site ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM nginx:1.29-alpine
COPY site/nginx.conf /etc/nginx/conf.d/default.conf
COPY site/nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /src/site/out /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
