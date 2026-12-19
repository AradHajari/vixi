# syntax=docker/dockerfile:1.7
#
# Vixi uptime monitor (vixi/cloud/deploy/README.md "Monitoring"): plain Node, no dependencies.
# Runs as root with every capability dropped (compose.yaml): the history volume and the host's
# alert hook file (root-owned on production) are then readable without granting more.
ARG NODE_IMAGE=node:26-trixie-slim
FROM ${NODE_IMAGE}
ENV NODE_ENV=production MONITOR_DATA_DIR=/data PORT=8080
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir -p /data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/main.mjs"]
