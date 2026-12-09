# Deploying 0.25.0 to hermes-worker-1

Vixi 0.25.0 is the first release on upstream canary.20261209T001517Z-v1.0.0. On the server it means: a new agent
image (every user's agent moves to it: new upstream, the paired-computers route
`GET /api/plugins/vixi-cloud/machines`, a Vixi-branded sign-in page), the `retired-api` responder for the old
desktop app's hosts, and the download links moved to 0.25.0. Accounts (no migration, no new env var), LiteLLM,
Traefik, Sablier, the firewall and the monitor have no changes in this release (rebuilding them is harmless).

Paired computers: the desktop declares its computer over the agent's `/api/ws` WebSocket. The agent routers the
provisioner writes are plain Traefik HTTP routers, which pass WebSocket upgrades as they are; nothing to
configure. A sleeping agent is woken by Sablier's blocking strategy for non-browser requests, so the socket
connects once the agent is up (90 s at most).

Run everything as root on `hermes-worker-1` unless it says "on the Mac". `C` below is the compose command:

```sh
cd /opt/vixi/vixi/cloud/deploy
C() { docker compose -f compose.yaml -f compose.hetzner.yaml "$@"; }
```

## 0. Before

- The GitHub release `v0.25.0` is **published and marked Latest**, with `Vixi-0.25.0-mac-arm64.dmg`,
  `Vixi-0.25.0-win-x64.exe`, `Vixi-0.25.0-linux-x86_64.AppImage` and `Vixi-android.apk`. The download links use
  `releases/latest/download/<file>`: a draft, a pre-release or a missing file is a 404 for every download.

  ```sh
  for f in Vixi-0.25.0-mac-arm64.dmg Vixi-0.25.0-win-x64.exe Vixi-0.25.0-linux-x86_64.AppImage Vixi-android.apk; do
    printf '%s ' "$f"; curl -sIL -o /dev/null -w '%{http_code}\n' "https://github.com/AradHajari/vixi/releases/latest/download/$f"
  done                                                         # all 200
  ```

- DNS (Cloudflare, proxy off): `api.tavix.dev` and `edge.tavix.dev` point at this host, like `app` and `models`.
  `dig +short api.tavix.dev edge.tavix.dev` shows the server's IP. Add the two A records if not (the wildcard
  certificate already covers them).
- Note the running state, to compare after: `C ps --format '{{.Service}} {{.Image}} {{.Status}}'`,
  `curl -s https://tavix.dev/status.json | jq -c '{status, checks: [.checks[] | {id, status}]}'`.

## 1. Update /opt/vixi from the public tarball (no GitHub token)

The repository is public, so codeload needs no credentials. Use the tag (or the exact commit SHA the release was
cut from). `.env` and the other git-ignored files are kept; everything else matches the tag exactly.

```sh
REF=v0.25.0                                       # or the release commit SHA
rm -rf /opt/vixi.new && mkdir /opt/vixi.new
curl -fsSL "https://codeload.github.com/AradHajari/vixi/tar.gz/$REF" | tar -xz -C /opt/vixi.new --strip-components=1
test -f /opt/vixi.new/vixi/cloud/deploy/compose.hetzner.yaml && test -f /opt/vixi.new/vixi/cloud/deploy/retired-api/nginx.conf
cp -a /opt/vixi /opt/vixi.prev-$(date +%Y%m%d%H%M)  # rollback copy (includes .env)
rsync -a --delete --inplace \
  --exclude /vixi/cloud/deploy/.env --exclude /vixi/cloud/deploy/dev-ca/ --exclude /vixi/cloud/deploy/dev-monitor/ \
  /opt/vixi.new/ /opt/vixi/
rm -rf /opt/vixi.new
cd /opt/vixi/vixi/cloud/deploy && C config --quiet && echo compose-ok
```

`--inplace` keeps the inode of every file a running container has bind-mounted (the site's nginx config, the
Sablier theme, LiteLLM's config), so a changed file is what the container sees.

## 2. .env: the desktop version

```sh
sed -i 's/^VIXI_DESKTOP_VERSION=.*/VIXI_DESKTOP_VERSION=0.25.0/' .env
grep -q '^VIXI_DESKTOP_VERSION=0.25.0$' .env || echo 'VIXI_DESKTOP_VERSION=0.25.0' >> .env
grep -E '^(VIXI_DESKTOP_VERSION|VIXI_AGENT_IMAGE|VIXI_IMAGE_TAG|VIXI_AGENT_RUNTIME)=' .env
```

Two things read it, and neither notices a change by itself:

| Where | What uses it | Needs |
|---|---|---|
| `website` (tavix.dev, the original site) | Traefik redirect labels `/files/vixi-ai-{mac.zip,windows-setup.exe,linux.AppImage}` → `releases/latest/download/Vixi-<version>-…` (labels are fixed when the container is created) | `C up -d website` (recreated because its labels changed) |
| `site` (vixi/site: /download/…, docs, installers) | build argument: the /downloads buttons are baked into the static export | `C build site && C up -d site` |

## 3. Agent image (every user's agent)

```sh
C --profile build build hermes-base agent        # upstream base, then vixi/agent (tags from VIXI_IMAGE_TAG / VIXI_AGENT_IMAGE)
docker image inspect "${VIXI_AGENT_IMAGE:-vixi/agent:dev}" --format '{{.Id}} {{.Created}}'
docker run --rm --entrypoint sh "${VIXI_AGENT_IMAGE:-vixi/agent:dev}" -c \
  'test -x /etc/cont-init.d/03-vixi-cloud && test -f /opt/vixi/plugins/vixi-cloud/plugin.yaml && /opt/hermes/.venv/bin/hermes --version'
```

(`VIXI_AGENT_IMAGE` here is the value from `.env`; export it first: `set -a; . ./.env; set +a`.)

How existing agents move to it: the provisioner compares each agent container's image id with the id the tag
names now (`imageMoved` in `accounts/src/provisioner/sync.ts`). A different id recreates the container on the same
volume (the user's home, chats and settings are on the volume, nothing is lost). It runs at provisioner start and
on the reconcile schedule (every 5 minutes):

- a **running** agent is recreated and started at once (a chat in progress is cut: the user sees it reconnect);
- a **sleeping** agent is recreated stopped and starts on the new image at its next visit (Sablier wakes it);
- `/etc/cont-init.d/03-vixi-cloud` re-copies the vixi-cloud and vixi-computer plugins and re-applies config.yaml
  at every start, so the new plugins come with the new image.
- New in this upstream: the first start of an agent on the new image installs upstream's default plugins from
  its public plugin catalog (the `google` plugin, then a few messaging platforms in the background; about 5 s,
  logged in the agent's `logs/default-plugins.log`). Agents have internet access, so nothing to do; a wake on
  the new image is a few seconds slower once.

To roll out now instead of within 5 minutes (best at a quiet hour):

```sh
C restart provisioner
C logs --since 5m provisioner | grep -E 'recreating|converged|error' | tail -40
docker ps -a --filter label=vixi.managed=true --format '{{.Names}} {{.Image}} {{.Status}}'
# Every agent's image id is the new one:
want=$(docker image inspect -f '{{.Id}}' "${VIXI_AGENT_IMAGE:-vixi/agent:dev}")
docker ps -aq --filter label=vixi.managed=true | xargs -r docker inspect -f '{{.Name}} {{.Image}}' | grep -v "$want" || echo all-agents-on-new-image
```

Rollback of the agent image: `docker tag <previous image id> "${VIXI_AGENT_IMAGE:-vixi/agent:dev}"` (the id from
step 0's notes, or `docker images --digests`; keep it until 0.25.0 is confirmed), then `C restart provisioner`.
After a week: `docker image prune` (dangling only; the agents' current image is tagged).

## 4. Accounts (sign-in, provisioner, migrations)

No accounts change and no new migration in 0.25.0. If the release you deploy does change `vixi/cloud/accounts`
(device pairing, for example), this is the whole procedure: `migrate` runs the Drizzle migrations and the OIDC
client seed to completion before `accounts-web` and `provisioner` start.

```sh
C build migrate                                   # vixi/accounts: web, provisioner and migrate share it
C up -d migrate accounts-web provisioner
C logs migrate | tail -20                         # "migrations applied" / exit 0
```

## 5. The rest

```sh
C build site && C up -d site                      # step 2
C up -d website retired-api                       # step 2 + the new api./edge. responder
C up -d                                           # anything else whose config changed; no-op otherwise
C ps
```

`retired-api` (nginx, `retired-api/nginx.conf`) answers every request on `api.tavix.dev` and `edge.tavix.dev`
with `410 {"error":{"code":"app_retired","message":"This version of Vixi AI has been retired. Download the new Vixi
app at tavix.dev/downloads."}}`. The old desktop app (dev.tavix.desktop) shows that text under "Can't open Vixi"
when it starts signed in; signed out, its sign-in page says it can't reach the server, and the same text appears
when the person tries to sign in.

## 6. Verify

```sh
# Status feed: everything up (the monitor needs two rounds, about 2 minutes, to clear a blip).
curl -s https://tavix.dev/status.json | jq -c '{status, checks: [.checks[] | {id, status, detail}]}'
# Sites, accounts, model proxy
curl -s -o /dev/null -w 'site %{http_code}\n' https://tavix.dev/
curl -s -o /dev/null -w 'downloads %{http_code}\n' https://tavix.dev/downloads
curl -s https://app.tavix.dev/api/health; echo
curl -s -o /dev/null -w 'models %{http_code} (401 expected)\n' https://models.tavix.dev/v1/models
curl -s -o /dev/null -w 'healthz %{http_code}\n' https://tavix.dev/healthz
curl -s -o /dev/null -w 'models/healthz %{http_code}\n' https://tavix.dev/models/healthz
# Downloads point at 0.25.0
for p in vixi-ai-mac.zip vixi-ai-windows-setup.exe vixi-ai-linux.AppImage; do
  curl -s -o /dev/null -w "$p -> %{redirect_url}\n" "https://tavix.dev/files/$p"
done                                              # …/Vixi-0.25.0-…
curl -s https://tavix.dev/downloads | grep -o 'Vixi-0\.25\.0-[a-z0-9_-]*\.[A-Za-z]*' | sort -u
# The retired API
curl -s -w '\n%{http_code}\n' https://api.tavix.dev/v1/me                # 410 + the JSON message
curl -s -w '\n%{http_code}\n' -X POST https://edge.tavix.dev/v1/auth/refresh
# An agent on the new image (the canary, if MONITOR_CANARY_URL is set; any slug otherwise)
canary=$(grep '^MONITOR_CANARY_URL=' .env | cut -d= -f2-)
curl -s "$canary"; echo                           # {"ok":true,…,"auth_required":true} (may take ~30 s to wake)
curl -s "${canary%/api/health}/login" | grep -o '<title>[^<]*'                 # "Sign in — Vixi"
curl -s "${canary%/api/health}/api/auth/providers"; echo                        # one provider: vixi, "Vixi AI"
curl -s -o /dev/null -w 'machines %{http_code} (401: route there, sign-in required)\n' "${canary%/api/health}/api/plugins/vixi-cloud/machines"
# The WebSocket upgrade reaches the agent through the edge: the agent's own 403 without a session (a 404 or 502 would be the edge):
curl -s -o /dev/null -w 'ws %{http_code}\n' --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "${canary%/api/health}/api/ws"   # 403
```

Then sign in at https://app.tavix.dev, open the agent, and send one message.

## Building on the server from the Mac (remote BuildKit, planned)

So the Mac drives builds while the server does the work and keeps the images, without a checkout or a GitHub
token on the server:

```sh
# on the Mac
docker context create worker1 --docker host=ssh://hermes-worker-1
# once: a BuildKit daemon on the server (runc: the host's default runtime is gVisor)
docker --context worker1 run -d --name vixi-buildkitd --restart unless-stopped --runtime runc --privileged \
  moby/buildkit:latest   # pin the version you test with
docker buildx create --name vixi-build --driver remote 'docker-container://vixi-buildkitd?context=worker1'
# a build, from a clean checkout of the release tag: the context goes up from the Mac, --load sends the image to
# the Docker of the current context, so DOCKER_CONTEXT=worker1 puts it on the server
export DOCKER_CONTEXT=worker1
docker buildx build --builder vixi-build --load -t vixi/hermes-base:dev .
docker buildx build --builder vixi-build --load \
  -f vixi/cloud/images/agent/Dockerfile --build-arg HERMES_BASE=vixi/hermes-base:dev -t vixi/agent:dev .
```

Check that `--load` lands in the server's Docker (`docker --context worker1 images vixi/agent`), not the Mac's,
before relying on it; the files compose mounts (`compose*.yaml`, `retired-api/`, `website/`, `sablier/`,
`litellm/`) still come from /opt/vixi (step 1).
