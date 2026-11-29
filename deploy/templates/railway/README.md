# Railway

There is no Railway template. Railway gives apps no access to a Docker daemon, and Vixi needs one to start a sandbox for
each user. Without sandboxes, people could sign in but the agent could not run.

Use a server with Docker and `install.sh`, or [Coolify](../coolify/README.md) / [Dokploy](../dokploy/README.md) on your
own server. A managed Postgres does not change this.
