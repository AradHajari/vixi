#!/bin/sh
# Self-hosted Vixi installer (release @VIXI_VERSION@).
#
#   curl -fsSL https://github.com/AradHajari/vixi/releases/latest/download/install.sh | sh
#
# Sets up the Vixi stack (accounts, agents with the web app, the model proxy) on this server with
# Docker Compose: checks Docker, asks for your domain, email and model provider key (or reads them
# from the environment), generates the secrets, writes .env (mode 600), downloads the compose file
# from the same release and starts it. Safe to run again: existing secrets and settings are kept,
# and values you pass in the environment replace the stored ones.
#
# Environment (all optional; asked for when missing and a terminal is available):
#   VIXI_DOMAIN          domain with a wildcard DNS record (*.<domain>) pointing here, or <ip>.sslip.io
#   VIXI_EMAIL           your email: Let's Encrypt account and the only address allowed to sign up
#   VIXI_MODEL_PROVIDER  anthropic (default), openai, gemini or openrouter
#   VIXI_MODEL_API_KEY   that provider's API key
#   VIXI_MODEL_BEST, VIXI_MODEL_FAST, VIXI_MODEL_API_BASE   override the provider's default models
#   VIXI_ALLOWED_EMAILS  who may sign up (default: VIXI_EMAIL), "a@x.com,@team.com"
#   RESEND_API_KEY, EMAIL_FROM   send sign-up email through Resend (otherwise it goes to the log)
#   VIXI_DIR             install directory (default /opt/vixi as root, ~/vixi otherwise)
#   VIXI_TLS             letsencrypt (default) or internal: a private CA, for a LAN or a test box
#   VIXI_COMPOSE_FILE    use this local compose file instead of downloading it
#   VIXI_NONINTERACTIVE  1: never prompt; fail when a required value is missing
#   VIXI_NO_START        1: write the files but do not start the stack
set -eu

VIXI_RELEASE="@VIXI_VERSION@"
VIXI_REPOSITORY="@VIXI_REPOSITORY@"
case "$VIXI_REPOSITORY" in @*) VIXI_REPOSITORY="AradHajari/vixi" ;; esac
MIN_COMPOSE="2.24.0"

if [ -t 2 ]; then B="$(printf '\033[1m')" R="$(printf '\033[0m')" Y="$(printf '\033[33m')" E="$(printf '\033[31m')"; else B="" R="" Y="" E=""; fi
say() { printf '%s\n' "$*" >&2; }
step() { printf '%s==>%s %s\n' "$B" "$R" "$*" >&2; }
warn() { printf '%swarning:%s %s\n' "$Y" "$R" "$*" >&2; }
die() { printf '%serror:%s %s\n' "$E" "$R" "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# ---- prompts (read from the terminal even when this script arrives on stdin) ----
TTY=""
if [ "${VIXI_NONINTERACTIVE:-0}" != "1" ] && (: </dev/tty) 2>/dev/null; then TTY=/dev/tty; fi

ask() { # ask VAR "Question" [default] [secret]
    _var="$1" _q="$2" _def="${3:-}" _secret="${4:-}"
    eval "_cur=\${$_var:-}"
    [ -n "$_cur" ] && return 0
    [ -n "$TTY" ] || { [ -n "$_def" ] && { eval "$_var=\$_def"; return 0; }; die "$_var is required (set it in the environment)"; }
    while :; do
        if [ -n "$_def" ]; then printf '%s [%s]: ' "$_q" "$_def" >&2; else printf '%s: ' "$_q" >&2; fi
        if [ -n "$_secret" ]; then
            stty -echo <"$TTY" 2>/dev/null || true
            IFS= read -r _ans <"$TTY" || _ans=""
            stty echo <"$TTY" 2>/dev/null || true
            printf '\n' >&2
        else
            IFS= read -r _ans <"$TTY" || _ans=""
        fi
        [ -n "$_ans" ] || _ans="$_def"
        [ -n "$_ans" ] && break
    done
    eval "$_var=\$_ans"
}

# ---- .env helpers ----
env_get() { # env_get KEY: the value stored in .env, or nothing
    [ -f "$ENV_FILE" ] || return 0
    sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}
keep() { # keep VAR: use the environment's value, else the stored one
    eval "_v=\${$1:-}"
    [ -n "$_v" ] || { _v="$(env_get "$1")"; eval "$1=\$_v"; }
}
rand_hex() { openssl rand -hex "$1"; }
rand_b64() { openssl rand -base64 32 | tr -d '\n'; }

version_ge() { # version_ge A B: A >= B (dotted numbers)
    [ "$(printf '%s\n%s\n' "$2" "$1" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" = "$2" ]
}

# ---- 1. requirements ----
step "Checking requirements"
[ "$(uname -s)" = "Linux" ] || die "self-hosted Vixi runs on a Linux server (this is $(uname -s))"
have openssl || die "openssl is required (apt-get install openssl)"
have curl || [ -n "${VIXI_COMPOSE_FILE:-}" ] || die "curl is required (apt-get install curl)"
have docker || die "Docker is not installed. Install Docker Engine: https://docs.docker.com/engine/install/"

SUDO=""
if [ "$(id -u)" != "0" ] && have sudo; then SUDO="sudo"; fi
DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
    if [ -n "$SUDO" ] && sudo docker info >/dev/null 2>&1; then DOCKER="sudo docker"
    else die "cannot reach the Docker daemon: run as root, or add $(id -un) to the docker group"; fi
fi
$DOCKER compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing: https://docs.docker.com/compose/install/linux/ (apt-get install docker-compose-plugin from Docker's repository, or docker-compose-v2 on Ubuntu's docker.io)"
compose_version="$($DOCKER compose version --short 2>/dev/null | sed 's/^v//; s/[-+].*//')"
version_ge "$compose_version" "$MIN_COMPOSE" || die "Docker Compose $compose_version is too old; $MIN_COMPOSE or later is needed"
say "  Docker $($DOCKER version --format '{{.Server.Version}}' 2>/dev/null), Compose $compose_version"

# Agents are kept apart by iptables rules on their bridge (the agent-firewall service), which
# need bridged traffic to pass through iptables.
if [ "$(cat /proc/sys/net/bridge/bridge-nf-call-iptables 2>/dev/null || echo 0)" != "1" ]; then
    step "Enabling bridge filtering (br_netfilter) for agent isolation"
    if [ "$(id -u)" = "0" ] || [ -n "$SUDO" ]; then
        echo br_netfilter | $SUDO tee /etc/modules-load.d/vixi-br_netfilter.conf >/dev/null
        echo 'net.bridge.bridge-nf-call-iptables = 1' | $SUDO tee /etc/sysctl.d/99-vixi-bridge.conf >/dev/null
        $SUDO modprobe br_netfilter 2>/dev/null || true
        $SUDO sysctl -q -w net.bridge.bridge-nf-call-iptables=1 >/dev/null 2>&1 || true
    fi
    [ "$(cat /proc/sys/net/bridge/bridge-nf-call-iptables 2>/dev/null || echo 0)" = "1" ] ||
        die "could not enable net.bridge.bridge-nf-call-iptables; run as root, or: modprobe br_netfilter && sysctl -w net.bridge.bridge-nf-call-iptables=1"
fi

# gVisor gives every agent its own kernel. Without it, agents run under runc (still isolated
# by namespaces, seccomp, dropped capabilities and the agent firewall).
# shellcheck disable=SC2016 # a Go template, not a shell expansion
if $DOCKER info --format '{{range $k, $v := .Runtimes}}{{$k}} {{end}}' 2>/dev/null | tr ' ' '\n' | grep -qx runsc; then
    AGENT_RUNTIME="runsc"
    say "  gVisor (runsc) found: agents run under gVisor"
else
    AGENT_RUNTIME=""
    warn "gVisor (runsc) is not installed: agents will run under runc. For a stronger sandbox install it (https://gvisor.dev/docs/user_guide/install/), then run this script again."
fi

# ---- 2. settings ----
if [ -z "${VIXI_DIR:-}" ]; then
    if [ "$(id -u)" = "0" ]; then VIXI_DIR=/opt/vixi; else VIXI_DIR="$HOME/vixi"; fi
fi
if [ ! -d "$VIXI_DIR" ]; then
    mkdir -p "$VIXI_DIR" 2>/dev/null || { $SUDO mkdir -p "$VIXI_DIR" && $SUDO chown "$(id -u):$(id -g)" "$VIXI_DIR"; }
fi
VIXI_DIR="$(cd "$VIXI_DIR" && pwd)"
ENV_FILE="$VIXI_DIR/.env"
[ ! -f "$ENV_FILE" ] || [ -r "$ENV_FILE" ] || die "$ENV_FILE is not readable by $(id -un); run as its owner"
step "Settings ($VIXI_DIR)"

keep VIXI_DOMAIN
keep VIXI_MODEL_API_KEY
keep VIXI_MODEL_BEST
keep VIXI_MODEL_FAST
keep VIXI_MODEL_API_BASE
keep VIXI_ALLOWED_EMAILS
keep RESEND_API_KEY
keep EMAIL_FROM
[ -n "${VIXI_EMAIL:-}" ] || VIXI_EMAIL="$(env_get ACME_EMAIL)"
[ -n "${VIXI_TLS:-}" ] || VIXI_TLS="$(env_get VIXI_TLS)"
VIXI_TLS="${VIXI_TLS:-letsencrypt}"
case "$VIXI_TLS" in letsencrypt|internal) ;; *) die "VIXI_TLS must be letsencrypt or internal" ;; esac

ip=""
if [ -z "${VIXI_DOMAIN:-}" ] && [ -n "$TTY" ]; then
    ip="$(curl -fsS4 --max-time 5 https://api.ipify.org 2>/dev/null || true)"
    say "  Vixi needs a domain whose wildcard record (*.your-domain) points at this server."
    [ -n "$ip" ] && say "  No domain? ${ip}.sslip.io works for a first try (Let's Encrypt can issue for it)."
fi
ask VIXI_DOMAIN "Domain (e.g. vixi.example.com)" "${ip:+$ip.sslip.io}"
VIXI_DOMAIN="$(printf '%s' "$VIXI_DOMAIN" | tr '[:upper:]' '[:lower:]' | sed 's#^https\{0,1\}://##; s#/.*$##; s/^\*\.//')"
printf '%s' "$VIXI_DOMAIN" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' ||
    die "\"$VIXI_DOMAIN\" is not a domain name"

ask VIXI_EMAIL "Your email (Let's Encrypt, and the account allowed to sign up)"
printf '%s' "$VIXI_EMAIL" | grep -Eq '^[^@ ]+@[^@ ]+\.[^@ ]+$' || die "\"$VIXI_EMAIL\" is not an email address"
VIXI_ALLOWED_EMAILS="${VIXI_ALLOWED_EMAILS:-$VIXI_EMAIL}"

if [ -z "${VIXI_MODEL_API_KEY:-}" ]; then
    ask VIXI_MODEL_PROVIDER "Model provider (anthropic, openai, gemini, openrouter)" "anthropic"
    ask VIXI_MODEL_API_KEY "$VIXI_MODEL_PROVIDER API key" "" secret
fi
case "${VIXI_MODEL_PROVIDER:-}" in
    "") ;;
    anthropic) best=anthropic/claude-sonnet-5-5 fast=anthropic/claude-haiku-5-5 ;;
    openai) best=openai/gpt-5 fast=openai/gpt-5-mini ;;
    gemini|google) best=gemini/gemini-2.5-pro fast=gemini/gemini-2.5-flash ;;
    openrouter) best=openrouter/anthropic/claude-sonnet-4.5 fast=openrouter/anthropic/claude-haiku-4.5 ;;
    *) die "unknown model provider \"$VIXI_MODEL_PROVIDER\" (anthropic, openai, gemini, openrouter; or set VIXI_MODEL_BEST and VIXI_MODEL_FAST to LiteLLM model ids)" ;;
esac
if [ -n "${VIXI_MODEL_PROVIDER:-}" ]; then
    # A provider named now picks its models, unless they are given too.
    [ -n "$(printenv VIXI_MODEL_BEST 2>/dev/null || true)" ] || VIXI_MODEL_BEST="$best"
    [ -n "$(printenv VIXI_MODEL_FAST 2>/dev/null || true)" ] || VIXI_MODEL_FAST="$fast"
fi
VIXI_MODEL_BEST="${VIXI_MODEL_BEST:-anthropic/claude-sonnet-5-5}"
VIXI_MODEL_FAST="${VIXI_MODEL_FAST:-anthropic/claude-haiku-5-5}"

# Secrets: generated once, then kept (changing VIXI_ENCRYPTION_KEY or LITELLM_SALT_KEY later would
# make stored keys unreadable).
POSTGRES_PASSWORD="$(env_get POSTGRES_PASSWORD)"; POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-$(rand_hex 24)}"
LITELLM_DB_PASSWORD="$(env_get LITELLM_DB_PASSWORD)"; LITELLM_DB_PASSWORD="${LITELLM_DB_PASSWORD:-$(rand_hex 24)}"
LITELLM_MASTER_KEY="$(env_get LITELLM_MASTER_KEY)"; LITELLM_MASTER_KEY="${LITELLM_MASTER_KEY:-sk-$(rand_hex 24)}"
LITELLM_SALT_KEY="$(env_get LITELLM_SALT_KEY)"; LITELLM_SALT_KEY="${LITELLM_SALT_KEY:-$(rand_b64)}"
BETTER_AUTH_SECRET="$(env_get BETTER_AUTH_SECRET)"; BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:-$(rand_b64)}"
VIXI_ENCRYPTION_KEY="$(env_get VIXI_ENCRYPTION_KEY)"; VIXI_ENCRYPTION_KEY="${VIXI_ENCRYPTION_KEY:-$(rand_b64)}"

# ---- 3. TLS: Let's Encrypt (HTTP challenge), or a private CA ----
CA_PATH=""
if [ "$VIXI_TLS" = "internal" ]; then
    step "Creating a private CA for *.$VIXI_DOMAIN (VIXI_TLS=internal)"
    certs="$VIXI_DIR/certs"
    mkdir -p "$certs"
    if [ ! -s "$certs/ca.pem" ] || [ ! -s "$certs/ca-key.pem" ]; then
        (umask 077 && openssl ecparam -name prime256v1 -genkey -noout -out "$certs/ca-key.pem")
        openssl req -x509 -new -key "$certs/ca-key.pem" -sha256 -days 3650 -subj "/CN=Vixi self-host CA ($VIXI_DOMAIN)" \
            -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" -out "$certs/ca.pem"
    fi
    if [ ! -s "$certs/edge.pem" ] || ! openssl x509 -in "$certs/edge.pem" -noout -text 2>/dev/null | grep -q "DNS:\*\.$VIXI_DOMAIN"; then
        (umask 077 && openssl ecparam -name prime256v1 -genkey -noout -out "$certs/edge-key.pem")
        openssl req -new -key "$certs/edge-key.pem" -subj "/CN=$VIXI_DOMAIN" -out "$certs/edge.csr"
        printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s,DNS:*.%s\n' \
            "$VIXI_DOMAIN" "$VIXI_DOMAIN" > "$certs/edge.ext"
        openssl x509 -req -in "$certs/edge.csr" -CA "$certs/ca.pem" -CAkey "$certs/ca-key.pem" -CAcreateserial \
            -days 825 -sha256 -extfile "$certs/edge.ext" -out "$certs/edge.pem" 2>/dev/null
        rm -f "$certs/edge.csr" "$certs/edge.ext"
        # Traefik reads the key as its own user (root); agents read only ca.pem.
        chmod 644 "$certs/ca.pem" "$certs/edge.pem"
    fi
    CA_PATH="$certs/ca.pem"
fi

# ---- 4. .env ----
step "Writing $ENV_FILE"
tmp="$ENV_FILE.tmp.$$"
(
    umask 077
    cat > "$tmp" <<EOF
# Self-hosted Vixi. Written by install.sh; keep a copy somewhere safe (a password manager).
# Never change VIXI_ENCRYPTION_KEY or LITELLM_SALT_KEY once the stack has run.
VIXI_DOMAIN=$VIXI_DOMAIN
ACME_EMAIL=$VIXI_EMAIL
VIXI_ALLOWED_EMAILS=$VIXI_ALLOWED_EMAILS
VIXI_TLS=$VIXI_TLS

VIXI_MODEL_API_KEY=$VIXI_MODEL_API_KEY
VIXI_MODEL_BEST=$VIXI_MODEL_BEST
VIXI_MODEL_FAST=$VIXI_MODEL_FAST
VIXI_MODEL_API_BASE=${VIXI_MODEL_API_BASE:-}

POSTGRES_PASSWORD=$POSTGRES_PASSWORD
LITELLM_DB_PASSWORD=$LITELLM_DB_PASSWORD
LITELLM_MASTER_KEY=$LITELLM_MASTER_KEY
LITELLM_SALT_KEY=$LITELLM_SALT_KEY
BETTER_AUTH_SECRET=$BETTER_AUTH_SECRET
VIXI_ENCRYPTION_KEY=$VIXI_ENCRYPTION_KEY

VIXI_AGENT_RUNTIME=$AGENT_RUNTIME
VIXI_AGENT_CA_BUNDLE_HOST_PATH=$CA_PATH
RESEND_API_KEY=${RESEND_API_KEY:-}
EMAIL_FROM=${EMAIL_FROM:-}
EOF
)
# Settings added by hand (VIXI_DAILY_USD, VIXI_VERSION, ...) are carried over.
if [ -f "$ENV_FILE" ]; then
    grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV_FILE" | while IFS= read -r line; do
        key="${line%%=*}"
        grep -q "^$key=" "$tmp" || printf '%s\n' "$line" >> "$tmp"
    done
fi
chmod 600 "$tmp"
mv -f "$tmp" "$ENV_FILE"
# An empty EMAIL_FROM would override the compose default.
[ -n "${EMAIL_FROM:-}" ] || sed -i '/^EMAIL_FROM=$/d' "$ENV_FILE"

# ---- 5. compose file ----
compose="$VIXI_DIR/docker-compose.yml"
if [ -n "${VIXI_COMPOSE_FILE:-}" ]; then
    step "Using the compose file $VIXI_COMPOSE_FILE"
    [ "$(cd "$(dirname "$VIXI_COMPOSE_FILE")" && pwd)/$(basename "$VIXI_COMPOSE_FILE")" = "$compose" ] || cp "$VIXI_COMPOSE_FILE" "$compose.new"
else
    case "$VIXI_RELEASE" in
        @*) url="https://github.com/$VIXI_REPOSITORY/releases/latest/download/docker-compose.yml" ;;
        *) url="https://github.com/$VIXI_REPOSITORY/releases/download/v$VIXI_RELEASE/docker-compose.yml" ;;
    esac
    step "Downloading $url"
    curl -fsSL --retry 3 -o "$compose.new" "$url" || die "could not download the compose file"
fi
if [ -f "$compose.new" ]; then
    grep -q '^services:' "$compose.new" || die "the downloaded compose file is not a compose file"
    if [ -f "$compose" ] && ! cmp -s "$compose" "$compose.new"; then cp "$compose" "$compose.previous"; fi
    mv -f "$compose.new" "$compose"
fi

override="$VIXI_DIR/docker-compose.override.yml"
if [ "$VIXI_TLS" = "internal" ]; then
    cat > "$override" <<'EOF'
# Written by install.sh for VIXI_TLS=internal: the edge serves a certificate from the private CA
# in ./certs instead of Let's Encrypt, and agents trust that CA. Browsers and apps must trust
# certs/ca.pem too. Delete this file and run install.sh with VIXI_TLS=letsencrypt to switch.
services:
  traefik:
    command: !override
      - --global.checknewversion=false
      - --global.sendanonymoususage=false
      - --log.level=${TRAEFIK_LOG_LEVEL:-INFO}
      - --ping=true
      - --providers.docker=true
      - --providers.docker.exposedbydefault=false
      - --providers.docker.network=vixi-agents
      - --providers.file.filename=/etc/vixi/tls.yaml
      - --entrypoints.web.address=:80
      - --entrypoints.web.http.redirections.entrypoint.to=websecure
      - --entrypoints.web.http.redirections.entrypoint.scheme=https
      - --entrypoints.websecure.address=:443
      - --experimental.plugins.sablier.modulename=github.com/sablierapp/sablier-traefik-plugin
      - --experimental.plugins.sablier.version=v1.6.0
    volumes:
      - ./certs/edge.pem:/certs/edge.pem:ro
      - ./certs/edge-key.pem:/certs/edge-key.pem:ro
    configs:
      - source: traefik-tls
        target: /etc/vixi/tls.yaml
  accounts-web:
    labels: !override
      traefik.enable: "true"
      traefik.docker.network: vixi-edge
      traefik.http.routers.vixi-app.rule: Host(`app.${VIXI_DOMAIN}`)
      traefik.http.routers.vixi-app.entrypoints: websecure
      traefik.http.routers.vixi-app.tls: "true"
      traefik.http.services.vixi-app.loadbalancer.server.port: "3000"
  litellm:
    labels: !override
      traefik.enable: "true"
      traefik.docker.network: vixi-agents
      traefik.http.routers.vixi-models.rule: >-
        Host(`models.${VIXI_DOMAIN}`) && PathRegexp(`^/v1/(chat/completions|completions|models|embeddings|responses|messages)(/|$$)`)
      traefik.http.routers.vixi-models.entrypoints: websecure
      traefik.http.routers.vixi-models.tls: "true"
      traefik.http.services.vixi-models.loadbalancer.server.port: "4000"
  provisioner:
    environment:
      VIXI_TRAEFIK_CERTRESOLVER: ""

configs:
  traefik-tls:
    content: |
      tls:
        stores:
          default:
            defaultCertificate:
              certFile: /certs/edge.pem
              keyFile: /certs/edge-key.pem
EOF
elif [ -f "$override" ] && grep -q 'VIXI_TLS=internal' "$override"; then
    rm -f "$override"
fi

compose_cmd() { (cd "$VIXI_DIR" && $DOCKER compose "$@"); }
compose_cmd config --quiet || die "the compose configuration does not validate (see above)"

if [ "${VIXI_NO_START:-0}" = "1" ]; then
    step "Files written; start the stack with: cd $VIXI_DIR && docker compose up -d"
    exit 0
fi

# ---- 6. start ----
if [ "$VIXI_TLS" = "letsencrypt" ] && have getent; then
    getent hosts "app.$VIXI_DOMAIN" >/dev/null 2>&1 ||
        warn "app.$VIXI_DOMAIN does not resolve yet: add a DNS record *.$VIXI_DOMAIN pointing at this server, or certificates cannot be issued"
fi
step "Pulling images"
compose_cmd pull --quiet
step "Starting Vixi"
compose_cmd up -d --remove-orphans

step "Waiting for the accounts service"
i=0
while :; do
    health="$($DOCKER inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' vixi-accounts-web-1 2>/dev/null || true)"
    [ "$health" = "healthy" ] && break
    i=$((i + 1))
    if [ "$i" -gt 90 ]; then
        compose_cmd ps -a >&2 || true
        die "the accounts service is not healthy after 3 minutes (status: ${health:-missing}); see: cd $VIXI_DIR && docker compose logs migrate accounts-web provisioner"
    fi
    sleep 2
done
for svc in provisioner agent-firewall litellm traefik; do
    state="$($DOCKER inspect --format '{{.State.Status}}' "vixi-$svc-1" 2>/dev/null || echo missing)"
    [ "$state" = "running" ] || warn "$svc is $state: cd $VIXI_DIR && docker compose logs $svc"
done

url="https://app.$VIXI_DOMAIN"
if [ "$VIXI_TLS" = "letsencrypt" ]; then
    i=0
    until curl -fsS --max-time 10 -o /dev/null "$url/api/health" 2>/dev/null; do
        i=$((i + 1))
        if [ "$i" -gt 12 ]; then
            warn "$url is not reachable with a valid certificate yet. Check DNS (*.$VIXI_DOMAIN -> this server), ports 80 and 443, and: cd $VIXI_DIR && docker compose logs traefik"
            break
        fi
        sleep 5
    done
fi

say ""
say "${B}Vixi is running.${R}"
say ""
say "  Open:        $url/sign-up   (sign up as $VIXI_ALLOWED_EMAILS)"
say "  Your agent:  created on first sign-in, at https://<name>.$VIXI_DOMAIN"
say "  Desktop app: sign in to Vixi Cloud with the server $url"
say "  Models:      https://models.$VIXI_DOMAIN/v1 (Best: $VIXI_MODEL_BEST, Fast: $VIXI_MODEL_FAST)"
if [ -z "${RESEND_API_KEY:-}" ]; then
    say ""
    say "  No email service is set (RESEND_API_KEY), so the sign-up confirmation link is in the log:"
    say "    cd $VIXI_DIR && docker compose logs accounts-web | grep -o 'https://app[^\" \\\\]*verify-email[^\" \\\\]*' | tail -n 1"
fi
[ -n "$CA_PATH" ] && say "" && say "  Private CA (VIXI_TLS=internal): trust $CA_PATH in your browser and devices."
say ""
say "  Settings:    $ENV_FILE (run this script again after editing, or: docker compose up -d)"
say "  Update:      cd $VIXI_DIR && docker compose pull && docker compose up -d"
say ""
