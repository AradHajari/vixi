# Self-hosted Vixi bundle

The two files the site's self-host guide (`/docs/self-host`) links, published on every release by
`.github/workflows/vixi-images.yml`:

| File | What |
|---|---|
| `docker-compose.yml` | The Vixi Cloud stack (`../deploy/compose.yaml`) for one server: prebuilt images from GHCR, Let's Encrypt through the HTTP challenge, one wildcard DNS record (`app.`, `models.` and every agent at `<slug>.<domain>`), sign-up limited to `VIXI_ALLOWED_EMAILS`, your own model key behind the Best and Fast aliases |
| `install.sh` | POSIX sh installer: checks Docker and Compose (2.24+), enables `br_netfilter` for the agent firewall, uses gVisor when Docker has `runsc` (runc with a warning otherwise), writes `.env` (mode 600) with generated secrets, downloads the compose file from its own release and starts the stack. Idempotent; `VIXI_TLS=internal` uses a private CA instead of Let's Encrypt (LAN, tests) |

The release job replaces `@VIXI_VERSION@` and `@VIXI_REPOSITORY@` in both files.

## Images

`vixi-images.yml` (manual dispatch: `version`, `publish`, `arm64`, `images`) builds, natively per
architecture on GitHub-hosted runners:

- `ghcr.io/aradhajari/vixi-agent`: upstream's `Dockerfile`, then `vixi/cloud/images/agent`
- `ghcr.io/aradhajari/vixi-accounts`: `vixi/cloud/accounts`
- `ghcr.io/aradhajari/vixi-agent-firewall`: `vixi/cloud/deploy/agent-firewall`

tagged `<version>` and `latest` (multi-arch) and `<version>-<arch>`. Updating a server is
`docker compose pull && docker compose up -d`; the provisioner then recreates each agent on the new
image, keeping its volume.

The packages are created by this public repository's `GITHUB_TOKEN`, so they are linked to it and
inherit its visibility: public, pullable without a login (checked by the manifest job). If one ever
shows as private, there is no API for a container package's visibility: open
`https://github.com/users/AradHajari/packages/container/<name>/settings` → Change visibility → Public.

## Test

`VIXI_TLS=internal VIXI_DOMAIN=vixi.localhost VIXI_EMAIL=... VIXI_MODEL_API_KEY=... sh install.sh`
on a throwaway Linux VM with Docker brings the stack up with a private CA (`certs/ca.pem`); curl
`https://app.vixi.localhost/api/health --cacert certs/ca.pem` answers, and an account's agent is
reachable at `https://<slug>.vixi.localhost`.
