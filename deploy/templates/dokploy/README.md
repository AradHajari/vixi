# Dokploy

Dokploy must run on your own server: Vixi needs that server's Docker to start sandboxes. Use a server that runs nothing else
([why](../../docs/SECURITY-MODEL.md)).

1. Create the settings on your computer, as the [templates guide](../README.md) describes. Pick a port that is free on
   the server, for example `--port 8480 --public-url https://vixi.example.com`.
2. In Dokploy, create a Docker Compose app from https://github.com/AradHajari/vixi, tag `v0.1.0`. Set the base folder to
   `deploy` and the compose file to `docker-compose.yml`.
3. Import your `.env` as secret environment variables. Set `COMPOSE_PROJECT_NAME` to the project name Dokploy uses, or the
   sandbox network's name will not match and sandboxes will not start. Keep every other value.
4. Point the domain at the `caddy` service, port 80. Dokploy's proxy handles HTTPS. Set `VIXI_TRUSTED_PROXIES` to the
   address of that proxy as Caddy sees it.
5. Pull the sandbox image on the server once, and again after each upgrade:
   `docker pull ghcr.io/aradhajari/vixi-user:v0.1.0`
6. Deploy. To create the owner account, open `https://vixi.example.com/#setup=<SETUP_TOKEN from your .env>`.

These steps have not been tested on a live Dokploy server yet. Backups: Dokploy's own database backup does not include the user
volumes or your secrets. See [BACKUP.md](../../docs/BACKUP.md).
