#!/usr/bin/env bash
# Vixi self-host installer (Linux and macOS).
#   curl -fsSL https://raw.githubusercontent.com/AradHajari/vixi/v0.2.1/deploy/install.sh | bash
#   ./install.sh --non-interactive --domain vixi.example.com
#
# Safe to run again: an existing .env and everything in it is kept. Nothing here installs Docker or changes the firewall.

usage() {
  cat <<'USAGE'
Usage: install.sh [options]
  --dir DIR            where to install (default: ~/vixi, or this folder when run from a downloaded copy)
  --domain NAME        public domain with automatic HTTPS (needs ports 80 and 443; DNS must point here)
  --public-url URL     public URL when your own proxy or PaaS handles HTTPS (Caddy stays on 127.0.0.1)
  --port PORT          local port when there is no domain (default 8080)
  --profiles LIST      optional parts: files,browser,ollama (default: files,browser; "none" = core only)
  --gvisor             run sandboxes on the gVisor network layout (Linux, see docs/GVISOR.md)
  --version TAG        release to install (default v0.2.1)
  --non-interactive    never ask; provider keys come from OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY,
                       OPENROUTER_API_KEY, or OLLAMA_BASE_URL with OLLAMA_MODEL, or are added later in the setup wizard
  --env-only           write .env and stop (for Coolify, Dokploy and similar); pulls only the control image
  --no-start           write .env and pull the images, but do not start anything
  --no-pull            use images already on this machine (VIXI_REGISTRY and --version name your own local build)
USAGE
}

say() { printf '%s\n' "$*"; }
die() { printf 'install: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required but was not found"; }

# Hex from the kernel's CSPRNG: safe in URLs, .env files and compose without any quoting.
rand_hex() { head -c "$1" /dev/urandom | od -An -v -tx1 | tr -d ' \n'; }
rand_b64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
sha256_text() {
  if command -v sha256sum >/dev/null 2>&1; then printf '%s' "$1" | sha256sum | cut -d' ' -f1
  else printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1; fi
}

# The value of one key in .env, read as text (never sourced or evaluated).
env_get() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

# One line from the terminal. stdin may be this script itself (curl | bash), so always use /dev/tty.
REPLY_TEXT=""
ask() { # prompt, default, [secret]
  REPLY_TEXT=""
  if [ "${3:-}" = secret ]; then
    printf '%s' "$1" > /dev/tty; IFS= read -rs REPLY_TEXT < /dev/tty || true; printf '\n' > /dev/tty
  else
    printf '%s' "$1" > /dev/tty; IFS= read -r REPLY_TEXT < /dev/tty || true
  fi
  [ -n "$REPLY_TEXT" ] || REPLY_TEXT="$2"
}

check_domain() {
  [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]] || die "not a domain name: $1"
}
check_value() { # name, value: one line of printable text without characters that compose or a shell would expand
  case "$2" in *[!A-Za-z0-9._:/@%+=,~-]*) die "$1 has a character that is not allowed in .env" ;; esac
}

check_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    say "Docker is not installed. Install it first, then run this again:"
    say "  Linux: https://docs.docker.com/engine/install/"
    say "  macOS: https://docs.docker.com/desktop/setup/install/mac-install/ (or OrbStack)"
    exit 1
  fi
  docker info >/dev/null 2>&1 || die "cannot reach Docker: is it running, and may this user use it?"
  local v major minor
  v=$(docker compose version --short 2>/dev/null) || die "the Docker Compose plugin is required (2.24 or newer)"
  v=${v#v}; major=${v%%.*}; minor=${v#*.}; minor=${minor%%.*}
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || die "cannot read the Docker Compose version: $v"
  if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 24 ]; }; then die "Docker Compose 2.24 or newer is required (found $v)"; fi
}

get_image() { # image: pull it, or with --no-pull require a local copy
  if [ "$PULL" = 1 ]; then docker pull -q "$1" >/dev/null || die "could not pull $1"
  else docker image inspect "$1" >/dev/null 2>&1 || die "$1 is not on this machine (--no-pull)"; fi
}

# The kit's files for this release, when the script was piped from curl.
fetch_kit() {
  need curl; need tar
  local tmp
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  say "Downloading Vixi $VERSION ..."
  curl -fsSL --proto '=https' --retry 3 -o "$tmp/vixi.tgz" "https://github.com/AradHajari/vixi/archive/refs/tags/$VERSION.tar.gz"
  mkdir "$tmp/src"
  tar -xzf "$tmp/vixi.tgz" -C "$tmp/src" --strip-components=1
  [ -f "$tmp/src/deploy/docker-compose.yml" ] || die "the $VERSION release has no deploy/docker-compose.yml"
  mkdir -p "$DIR"
  cp -R "$tmp/src/deploy/." "$DIR/"
  chmod +x "$DIR/install.sh" "$DIR/vixi-ctl.sh"
}

# The Ed25519 pair that signs access tokens: control gets the private half, the edge the public half. Made and checked by
# node inside the control image, because macOS's LibreSSL may not support Ed25519. Keys only travel through pipes.
keys_run() { docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint node "$CONTROL_IMAGE" -e "$1"; }
KEYGEN_JS='const c=require("node:crypto");const k=c.generateKeyPairSync("ed25519");
console.log(k.privateKey.export({format:"der",type:"pkcs8"}).toString("base64")+" "+k.publicKey.export({format:"der",type:"spki"}).toString("base64"));'
KEYCHECK_JS='const c=require("node:crypto");try{const [p,q]=require("node:fs").readFileSync(0,"utf8").trim().split(" ");
const priv=c.createPrivateKey({key:Buffer.from(p,"base64"),format:"der",type:"pkcs8"});
const pub=c.createPublicKey({key:Buffer.from(q,"base64"),format:"der",type:"spki"});
const m=c.randomBytes(32);
process.exit(priv.asymmetricKeyType==="ed25519"&&pub.asymmetricKeyType==="ed25519"&&c.verify(null,m,pub,c.sign(null,m,priv))?0:1);}catch{process.exit(1);}'
keys_match() { printf '%s %s\n' "$1" "$2" | keys_run "$KEYCHECK_JS" >/dev/null 2>&1; }

write_env() {
  local pair priv pub dbname env_id image_re tmp
  pair=$(keys_run "$KEYGEN_JS" </dev/null) || die "could not generate the signing keys with $CONTROL_IMAGE"
  priv=${pair%% *}; pub=${pair##* }
  [[ "$priv" =~ ^[A-Za-z0-9+/]+=*$ && "$pub" =~ ^[A-Za-z0-9+/]+=*$ ]] || die "the generated signing keys look wrong"
  keys_match "$priv" "$pub" || die "the generated signing keys do not match each other"
  # The database name makes this install's id unique, so two installs on one Docker host never touch each other's
  # sandboxes. VIXI_ENV_ID must equal control's envIdFromDatabaseUrl(): sha256("host:port/database"), 16 hex digits.
  dbname="vixi_$(rand_hex 4)"
  env_id=$(sha256_text "postgres:5432/$dbname" | cut -c1-16)
  # The only image docker-proxy lets a sandbox run.
  image_re="^$(printf '%s' "$REGISTRY" | sed 's/[.]/[.]/g')/vixi-user(:[A-Za-z0-9_.-]+)?(@sha256:[0-9a-f]+)?\$"
  tmp=$(mktemp "$DIR/.env.XXXXXX")
  chmod 600 "$tmp"
  {
    printf '# Vixi settings, written by install.sh. KEEP THIS FILE SECRET AND BACKED UP: without VAULT_MASTER_KEY and\n'
    printf '# LITELLM_SALT_KEY, saved connections and provider keys cannot be decrypted. install.sh never changes it.\n\n'
    printf 'COMPOSE_PROJECT_NAME=%s\n' "$PROJECT"
    printf 'COMPOSE_FILE=%s\n' "$COMPOSE_FILES"
    printf 'COMPOSE_PROFILES=%s\n\n' "$PROFILES"
    printf 'VIXI_VERSION=%s\n' "$VERSION"
    printf 'VIXI_REGISTRY=%s\n' "$REGISTRY"
    printf "VIXI_USER_IMAGE_RE='%s'\n" "$image_re"
    printf 'PUBLIC_URL=%s\n' "$PUBLIC_URL"
    printf 'VIXI_DOMAIN=%s\n' "$DOMAIN"
    printf 'VIXI_SITE_ADDRESS=%s\n' "$SITE_ADDRESS"
    printf 'VIXI_HTTP_PORT=%s\n' "$PORT"
    printf 'HERMES_BROWSER_VOLUME=%s\n' "$BROWSER_VOLUME"
    printf 'HERMES_DEVTOOLS_VOLUME=%s\n\n' "$DEVTOOLS_VOLUME"
    printf '# Model providers (optional here; the setup wizard can add them too)\n'
    printf 'OPENAI_API_KEY=%s\n' "${OPENAI_API_KEY:-}"
    printf 'ANTHROPIC_API_KEY=%s\n' "${ANTHROPIC_API_KEY:-}"
    printf 'GEMINI_API_KEY=%s\n' "${GEMINI_API_KEY:-}"
    printf 'OPENROUTER_API_KEY=%s\n' "${OPENROUTER_API_KEY:-}"
    printf 'OLLAMA_BASE_URL=%s\n' "${OLLAMA_BASE_URL:-}"
    printf 'OLLAMA_MODEL=%s\n\n' "${OLLAMA_MODEL:-}"
    printf '# Secrets, unique to this install\n'
    printf 'POSTGRES_DB=%s\n' "$dbname"
    printf 'VIXI_ENV_ID=%s\n' "$env_id"
    printf 'POSTGRES_PASSWORD=%s\n' "$(rand_hex 24)"
    printf 'REDIS_PASSWORD=%s\n' "$(rand_hex 24)"
    printf 'SETUP_TOKEN=%s\n' "$(rand_hex 24)"
    printf 'JWT_SECRET=%s\n' "$(rand_hex 32)"
    printf 'JWT_PRIVATE_KEY=%s\n' "$priv"
    printf 'JWT_PUBLIC_KEYS=%s\n' "$pub"
    printf 'VAULT_MASTER_KEY=%s\n' "$(rand_b64 32)"
    printf 'EDGE_SHARED_SECRET=%s\n' "$(rand_hex 24)"
    printf 'FILES_TOKEN_SECRET=%s\n' "$(rand_hex 32)"
    printf 'DOCKER_PROXY_TOKEN=%s\n' "$(rand_hex 24)"
    printf 'LITELLM_MASTER_KEY=sk-%s\n' "$(rand_hex 24)"
    printf 'LITELLM_SALT_KEY=sk-%s\n' "$(rand_hex 24)"
  } > "$tmp"
  # ln fails if .env exists (two installers at once): an existing file is never replaced.
  ln "$tmp" "$ENV_FILE" 2>/dev/null || { rm -f "$tmp"; die "$ENV_FILE already exists; it was not changed"; }
  rm -f "$tmp"
}

choose_settings() {
  if [ "$INTERACTIVE" = 1 ]; then
    if [ -z "$DOMAIN" ] && [ -z "$PUBLIC_URL" ]; then
      ask "Domain for this server (leave empty to use it on this computer only): " ""
      DOMAIN=$REPLY_TEXT
    fi
    if [ -z "${OPENAI_API_KEY:-}${ANTHROPIC_API_KEY:-}${GEMINI_API_KEY:-}${OPENROUTER_API_KEY:-}${OLLAMA_BASE_URL:-}" ]; then
      ask "Model provider (openai, anthropic, gemini, openrouter, ollama; empty = choose in the setup wizard): " ""
      case "$REPLY_TEXT" in
        openai) ask "API key: " "" secret; OPENAI_API_KEY=$REPLY_TEXT ;;
        anthropic) ask "API key: " "" secret; ANTHROPIC_API_KEY=$REPLY_TEXT ;;
        gemini) ask "API key: " "" secret; GEMINI_API_KEY=$REPLY_TEXT ;;
        openrouter) ask "API key: " "" secret; OPENROUTER_API_KEY=$REPLY_TEXT ;;
        ollama) ask "Ollama URL [http://host.docker.internal:11434]: " "http://host.docker.internal:11434"; OLLAMA_BASE_URL=$REPLY_TEXT
          ask "Ollama model (one you have pulled, with tool support): " ""; OLLAMA_MODEL=$REPLY_TEXT ;;
        "") ;;
        *) die "unknown provider: $REPLY_TEXT" ;;
      esac
    fi
  fi
  [ -z "$DOMAIN" ] || [ -z "$PUBLIC_URL" ] || die "use --domain or --public-url, not both"
  [[ "$PORT" =~ ^[0-9]{1,5}$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "not a port: $PORT"
  COMPOSE_FILES=docker-compose.yml
  if [ -n "$DOMAIN" ]; then
    check_domain "$DOMAIN"
    PUBLIC_URL="https://$DOMAIN"; SITE_ADDRESS=$DOMAIN
    COMPOSE_FILES="$COMPOSE_FILES:docker-compose.tls.yml"
  elif [ -n "$PUBLIC_URL" ]; then
    PUBLIC_URL=${PUBLIC_URL%/}
    [[ "$PUBLIC_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]] || die "--public-url must look like https://vixi.example.com"
    DOMAIN=${PUBLIC_URL#https://}; DOMAIN=${DOMAIN%%:*}; SITE_ADDRESS=:80
  else
    PUBLIC_URL="http://localhost:$PORT"; SITE_ADDRESS=:80
  fi
  if [ "$GVISOR" = 1 ]; then
    [ "$(uname -s)" = Linux ] || die "--gvisor needs Linux"
    COMPOSE_FILES="$COMPOSE_FILES:docker-compose.gvisor.yml"
  fi
  [ "$PROFILES" != none ] || PROFILES=""
  local p rest=$PROFILES
  while [ -n "$rest" ]; do
    p=${rest%%,*}; if [ "$p" = "$rest" ]; then rest=""; else rest=${rest#*,}; fi
    case "$p" in files|browser|ollama) ;; *) die "unknown profile: $p" ;; esac
  done
  case ",$PROFILES," in *,ollama,*) OLLAMA_BASE_URL=${OLLAMA_BASE_URL:-http://ollama:11434} ;; esac
  BROWSER_VOLUME=""; DEVTOOLS_VOLUME=""
  case ",$PROFILES," in *,browser,*) BROWSER_VOLUME="hermes-browser-$PROJECT-$VERSION"; DEVTOOLS_VOLUME="hermes-devtools-$PROJECT-$VERSION" ;; esac
  check_value OPENAI_API_KEY "${OPENAI_API_KEY:-}"; check_value ANTHROPIC_API_KEY "${ANTHROPIC_API_KEY:-}"
  check_value GEMINI_API_KEY "${GEMINI_API_KEY:-}"; check_value OPENROUTER_API_KEY "${OPENROUTER_API_KEY:-}"
  check_value OLLAMA_BASE_URL "${OLLAMA_BASE_URL:-}"; check_value OLLAMA_MODEL "${OLLAMA_MODEL:-}"
}

main() {
  set -euo pipefail
  umask 077
  VERSION=${VIXI_VERSION:-v0.2.1}; REGISTRY=${VIXI_REGISTRY:-ghcr.io/aradhajari}; PROJECT=${VIXI_PROJECT:-vixi}
  DIR=""; DOMAIN=""; PUBLIC_URL=""; PORT=8080; PROFILES=files,browser; GVISOR=0; INTERACTIVE=1; ENV_ONLY=0; START=1; PULL=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --dir|--domain|--public-url|--port|--profiles|--version)
        [ $# -ge 2 ] || die "$1 needs a value"
        case "$1" in
          --dir) DIR=$2 ;; --domain) DOMAIN=$2 ;; --public-url) PUBLIC_URL=$2 ;;
          --port) PORT=$2 ;; --profiles) PROFILES=$2 ;; --version) VERSION=$2 ;;
        esac
        shift 2 ;;
      --gvisor) GVISOR=1; shift ;;
      --non-interactive) INTERACTIVE=0; shift ;;
      --env-only) ENV_ONLY=1; shift ;;
      --no-start) START=0; shift ;;
      --no-pull) PULL=0; shift ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; die "unknown option: $1" ;;
    esac
  done
  case "$(uname -s)" in Linux|Darwin) ;; *) die "only Linux and macOS are supported (on Windows, use WSL 2)" ;; esac
  [[ "$VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || die "not a version: $VERSION"
  [[ "$REGISTRY" =~ ^[a-z0-9][a-z0-9./:_-]*$ ]] || die "not a registry: $REGISTRY"
  [[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]{0,30}$ ]] || die "not a project name: $PROJECT"
  if [ "$INTERACTIVE" = 1 ] && ! { : < /dev/tty; } 2>/dev/null; then die "no terminal to ask questions on: use --non-interactive"; fi
  need od; need sed; need base64; need tr
  check_docker

  local here=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); fi
  if [ -z "$DIR" ]; then
    if [ -n "$here" ] && [ -f "$here/docker-compose.yml" ]; then DIR=$here; else DIR=$HOME/vixi; fi
  fi
  mkdir -p "$DIR"; DIR=$(cd "$DIR" && pwd)
  ENV_FILE=$DIR/.env
  if [ ! -f "$DIR/docker-compose.yml" ]; then
    if [ -n "$here" ] && [ -f "$here/docker-compose.yml" ]; then cp -R "$here/." "$DIR/"; else fetch_kit; fi
  fi

  if [ -e "$ENV_FILE" ]; then
    say "Keeping the existing $ENV_FILE (options that would change it are ignored)."
    chmod 600 "$ENV_FILE"
    VERSION=$(env_get VIXI_VERSION); REGISTRY=$(env_get VIXI_REGISTRY); PUBLIC_URL=$(env_get PUBLIC_URL)
    CONTROL_IMAGE="$REGISTRY/vixi-control:$VERSION"
    get_image "$CONTROL_IMAGE"
    keys_match "$(env_get JWT_PRIVATE_KEY)" "$(env_get JWT_PUBLIC_KEYS)" ||
      die "JWT_PRIVATE_KEY and JWT_PUBLIC_KEYS in .env are missing or do not match. Restore .env from a backup; nothing was changed."
  else
    choose_settings
    CONTROL_IMAGE="$REGISTRY/vixi-control:$VERSION"
    say "Getting $CONTROL_IMAGE ..."
    get_image "$CONTROL_IMAGE"
    write_env
    say "Wrote $ENV_FILE (only you can read it). Keep a copy somewhere safe."
  fi
  if [ "$ENV_ONLY" = 1 ]; then say "Done. Import $ENV_FILE into your platform's environment settings as secrets."; exit 0; fi

  cd "$DIR"
  docker compose config -q || die "the compose configuration is not valid"
  if [ "$PULL" = 1 ]; then
    say "Pulling images (several GB the first time) ..."
    docker compose pull -q
  fi
  get_image "$REGISTRY/vixi-user:$VERSION"
  if [ "$START" = 0 ]; then say "Ready. Start it with: cd $DIR && ./vixi-ctl.sh up"; exit 0; fi

  say "Starting Vixi ..."
  # Not --wait: it treats the one-shot jobs that have finished as failures.
  docker compose up -d
  local i ok=0
  for i in $(seq 1 90); do
    if docker compose exec -T caddy wget -q -O /dev/null http://control:8080/healthz 2>/dev/null &&
       docker compose exec -T caddy wget -q -O /dev/null http://edge:8080/healthz 2>/dev/null; then ok=1; break; fi
    sleep 2
  done
  [ "$ok" = 1 ] || die "Vixi did not become healthy in 3 minutes. Run: cd $DIR && ./vixi-ctl.sh doctor"

  say ""
  say "Vixi is running at $PUBLIC_URL"
  say "Create the owner account with this link (it works until an owner exists, so do not share it):"
  say "  $PUBLIC_URL/#setup=$(env_get SETUP_TOKEN)"
  say "Manage it with: cd $DIR && ./vixi-ctl.sh {status|logs|backup|upgrade|doctor}"
}

main "$@"
