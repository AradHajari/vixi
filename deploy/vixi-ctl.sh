#!/usr/bin/env bash
# Manage a self-hosted Vixi (run it from the install folder, or by its full path).

usage() {
  cat <<'USAGE'
Usage: vixi-ctl.sh <command>
  up                  start everything
  down                stop everything, sandboxes included (data is never deleted)
  status              what is running
  logs [service]      follow the logs
  backup [folder]     save the databases, files, user data and .env (default: ./backups/<time>)
  upgrade [version]   back up, then move to a version (default: pull the current one again); stops if the backup fails
  doctor              check Docker, the settings, the signing keys, the services and sandbox isolation
  compose ...         run docker compose with this install's settings
USAGE
}

say() { printf '%s\n' "$*"; }
die() { printf 'vixi-ctl: %s\n' "$*" >&2; exit 1; }
env_get() { sed -n "s/^$1=//p" "$DIR/.env" | tail -n 1; }

BUSYBOX=busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec

# This install's sandboxes: the ones labelled with its own id.
sandboxes() { docker ps "$@" -q --filter label=hermes.managed=control --filter "label=hermes.env=$(env_get VIXI_ENV_ID)"; }
stop_sandboxes() {
  local ids; ids=$(sandboxes)
  [ -z "$ids" ] && return 0
  say "Stopping sandboxes (up to 75 seconds, so running work is saved) ..."
  # shellcheck disable=SC2086
  docker stop -t 75 $ids >/dev/null
}
save_volume() { # volume, file: contents as a tar (read-only, no network)
  docker run --rm --network none --read-only -v "$1:/v:ro" "$BUSYBOX" tar -C /v -cf - . | gzip > "$2"
}

cmd_backup() {
  local out=${1:-$DIR/backups/$(date -u +%Y%m%dT%H%M%SZ)} project db vol n=0
  umask 077
  [ ! -e "$out" ] || die "$out already exists"
  mkdir -p "$out"; chmod 700 "$out"
  project=$(env_get COMPOSE_PROJECT_NAME); db=$(env_get POSTGRES_DB)
  say "Backing up to $out (Vixi stops for a moment, so the copies agree with each other) ..."
  # Whatever happens below, control and the edge come back (unless upgrade asks for them to stay stopped).
  # shellcheck disable=SC2064
  trap "cd '$DIR' && docker compose up -d --no-recreate control edge >/dev/null 2>&1" EXIT
  docker compose up -d --no-recreate --wait postgres >/dev/null
  docker compose stop -t 30 edge control >/dev/null
  stop_sandboxes
  install -m 600 "$DIR/.env" "$out/env"
  docker compose exec -T postgres pg_dump -U vixi -Fc "$db" > "$out/vixi.dump"
  docker compose exec -T postgres pg_dump -U vixi -Fc litellm > "$out/litellm.dump"
  # A dump that pg_restore cannot list is not a backup.
  docker compose exec -T postgres pg_restore -l < "$out/vixi.dump" >/dev/null
  docker compose exec -T postgres pg_restore -l < "$out/litellm.dump" >/dev/null
  save_volume "${project}_blobs" "$out/blobs.tar.gz"
  mkdir -p "$out/instances"
  local vols; vols=$(docker volume ls -q --filter "label=hermes.env=$(env_get VIXI_ENV_ID)")
  for vol in $vols; do
    [[ "$vol" =~ ^hermes-user-[a-z0-9]{6,64}$ ]] || continue
    save_volume "$vol" "$out/instances/$vol.tar.gz"; n=$((n + 1))
  done
  find "$out" -type f -exec chmod 600 {} +
  : > "$out/COMPLETE"
  say "Backup done: 2 databases, files, $n user volumes and .env. It holds every secret: store it encrypted."
  if [ "${KEEP_STOPPED:-0}" = 1 ]; then trap - EXIT; return 0; fi
  trap - EXIT
  docker compose up -d --no-recreate control edge >/dev/null
}

cmd_upgrade() {
  local cur new=${1:-} registry tmp
  cur=$(env_get VIXI_VERSION); new=${new:-$cur}; registry=$(env_get VIXI_REGISTRY)
  [[ "$new" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || die "not a version: $new"
  # Pull first: a version that does not exist costs no downtime.
  say "Pulling $new ..."
  VIXI_VERSION=$new docker compose pull -q
  docker pull -q "$registry/vixi-user:$new" >/dev/null
  # set -e stops here when any part of the backup fails.
  KEEP_STOPPED=1 cmd_backup
  if [ "$new" != "$cur" ]; then
    umask 077
    tmp=$(mktemp "$DIR/.env.XXXXXX")
    # Only the version and the two volumes named after it change; every secret line is copied as it is.
    sed -e "s/^VIXI_VERSION=.*/VIXI_VERSION=$new/" \
        -e "s/^\(HERMES_BROWSER_VOLUME=hermes-browser-.*\)-$cur\$/\1-$new/" \
        -e "s/^\(HERMES_DEVTOOLS_VOLUME=hermes-devtools-.*\)-$cur\$/\1-$new/" "$DIR/.env" > "$tmp"
    chmod 600 "$tmp"; mv "$tmp" "$DIR/.env"
  fi
  say "Starting $new (database migrations run when control starts) ..."
  docker compose up -d --remove-orphans
  say "Upgraded $cur -> $new. If something is wrong, the backup above has the previous data (docs/BACKUP.md)."
  say "Release notes may ask for newer kit files: they are in deploy/ of the same release."
}

cmd_doctor() {
  local bad=0 perms image
  check() { if "${@:2}" >/dev/null 2>&1; then say "ok    $1"; else say "FAIL  $1"; bad=1; fi; }
  check "Docker answers" docker info
  check "compose configuration is valid" docker compose config -q
  perms=$(stat -c %a "$DIR/.env" 2>/dev/null || stat -f %Lp "$DIR/.env")
  check ".env is readable only by you (mode $perms)" [ "$perms" = 600 ]
  image="$(env_get VIXI_REGISTRY)/vixi-control:$(env_get VIXI_VERSION)"
  # shellcheck disable=SC2016
  if printf '%s %s\n' "$(env_get JWT_PRIVATE_KEY)" "$(env_get JWT_PUBLIC_KEYS)" | docker run --rm -i --network none --read-only --cap-drop ALL --entrypoint node "$image" -e '
    const c=require("node:crypto");try{const [p,q]=require("node:fs").readFileSync(0,"utf8").trim().split(" ");
    const m=c.randomBytes(32);const s=c.sign(null,m,c.createPrivateKey({key:Buffer.from(p,"base64"),format:"der",type:"pkcs8"}));
    process.exit(c.verify(null,m,c.createPublicKey({key:Buffer.from(q,"base64"),format:"der",type:"spki"}),s)?0:1);}catch{process.exit(1);}' >/dev/null 2>&1
  then say "ok    the signing keys match"; else say "FAIL  the signing keys match"; bad=1; fi
  check "control is healthy" docker compose exec -T caddy wget -q -O /dev/null http://control:8080/healthz
  check "edge is healthy" docker compose exec -T caddy wget -q -O /dev/null http://edge:8080/healthz
  check "web is healthy" docker compose exec -T caddy wget -q -O /dev/null http://web:8080/config.json
  check "model proxy is healthy" docker compose exec -T gateway wget -q -O /dev/null http://model-proxy:4000/health/liveliness
  # Real connections from a throwaway sandbox position (docs/SECURITY-MODEL.md). No answer at all is a failure too.
  # shellcheck disable=SC2016
  if docker compose exec -T docker-proxy node -e '
    fetch("http://127.0.0.1:2375/vixi/firewall-check",{headers:{authorization:"Bearer "+process.env.PROXY_TOKEN},signal:AbortSignal.timeout(60000)}).then(async r=>{const j=await r.json();
    if(!r.ok)throw new Error(j.message);
    console.log("info  isolation under "+j.runtime+": "+j.tested.length+" targets confirmed up and tried from a sandbox position, "+j.reached.length+" reached");
    if(j.untested.length)console.log("info  not testable here (nothing answered a trusted probe either): "+j.untested.join(", "));
    for(const p of j.problems)console.log("      "+p);process.exit(j.ok?0:1)}).catch(e=>{console.log("      "+e.message);process.exit(1)})'
  then say "ok    sandboxes are isolated"; else say "FAIL  SANDBOXES ARE NOT ISOLATED, or it could not be checked: no sandbox will start"; bad=1; fi
  say "info  sandboxes run under: $(docker info --format '{{.DefaultRuntime}}' 2>/dev/null || echo unknown) (gVisor hardening: docs/GVISOR.md)"
  [ "$bad" = 0 ] || die "something is wrong; see ./vixi-ctl.sh logs"
}

main() {
  set -euo pipefail
  DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  cd "$DIR"
  local cmd=${1:-}
  [ $# -eq 0 ] || shift
  case "$cmd" in ""|-h|--help|help) usage; exit 0 ;; esac
  [ -f "$DIR/.env" ] || die "no .env here: run ./install.sh first"
  command -v docker >/dev/null 2>&1 || die "docker was not found"
  case "$cmd" in
    up) docker compose up -d ;;
    # No -v here, ever: volumes hold the data.
    down) docker compose stop -t 30 edge control; stop_sandboxes; docker compose down ;;
    status) docker compose ps; say "awake sandboxes: $(sandboxes --filter name=hermes-u- | wc -l | tr -d ' ')" ;;
    logs) docker compose logs -f --tail 200 "$@" ;;
    backup) cmd_backup "$@" ;;
    upgrade) cmd_upgrade "$@" ;;
    doctor) cmd_doctor ;;
    compose) docker compose "$@" ;;
    *) usage >&2; die "unknown command: $cmd" ;;
  esac
}

main "$@"
