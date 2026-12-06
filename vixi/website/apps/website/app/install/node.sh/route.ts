// Installer for the Vixi AI computer connector (vixi-node) on macOS and Linux: `curl -fsSL <site>/install/node.sh | sh`.
// Installs the wheel this site serves from /dl/ with uv (or pipx), then sets up a login service
// (launchd on macOS, a systemd user unit on Linux). HERMES_NODE_INSTALLER_URL overrides it with another script.
// The service is dev.vixi.node (launchd) / vixi-node.service (systemd). A re-run first stops and removes the service
// older installers set up (dev.hermes.node, hermes-node.service), so an update never leaves two connectors running, and starts
// the new service again when the old one existed or the computer is already paired (an update must not take it offline).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { runtimeConfig } from "@vixi/ui/lib/env";

export const dynamic = "force-dynamic";

/** Same as the connector's built-in default (python/hermes_node config.DEFAULT_API). */
const PROD_API = "https://api.tavix.dev";

const sh = (s: string) => s.replace(/[^A-Za-z0-9_.:/@%+=-]/g, "");

function wheelName(): string | null {
  try {
    const w = readdirSync(join(process.cwd(), "public/dl")).filter((f) => /^hermes_node-[\w.]+-py3-none-any\.whl$/.test(f)).sort();
    return w.at(-1) ?? null;
  } catch {
    return null;
  }
}

function script(site: string, api: string, wheel: string, isProd: boolean): string {
  // Production is the connector's built-in default, so the login line needs no URL there.
  const login = isProd ? "$BIN login" : "$BIN login --api $API";
  return `#!/bin/sh
# Vixi AI computer connector installer (vixi-node). Re-run any time to update.
set -eu
SPEC="${site}/dl/${wheel}"
API="${api}"
say() { printf '%s\\n' "Vixi AI: $*"; }
die() { printf '%s\\n' "Vixi AI: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] && die "run this as your normal user, not root"
command -v curl >/dev/null 2>&1 || die "curl is required"
if ! command -v uv >/dev/null 2>&1 && [ ! -x "$HOME/.local/bin/uv" ]; then
  say "installing uv (Python tool manager, https://astral.sh/uv) for this user"
  curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh >/dev/null
fi
UV="$(command -v uv 2>/dev/null || echo "$HOME/.local/bin/uv")"
say "installing the Vixi AI connector"
"$UV" tool install --force --python ">=3.11" "$SPEC" >/dev/null
BIN="$HOME/.local/bin/vixi-node"
[ -x "$BIN" ] || BIN="$(command -v vixi-node || command -v hermes-node || true)"
[ -n "$BIN" ] && [ -x "$BIN" ] || die "the Vixi AI connector was not found after install"
say "installed $("$BIN" --version 2>/dev/null || echo vixi-node)"
PAIRED=0
"$BIN" status 2>/dev/null | grep -Eq '^ *paired: +yes' && PAIRED=1 || true
RESTART=$PAIRED
STARTED=0
case "$(uname -s)" in
  Darwin)
    OLD="$HOME/Library/LaunchAgents/dev.hermes.node.plist"
    if [ -f "$OLD" ]; then
      launchctl bootout "gui/$(id -u)/dev.hermes.node" 2>/dev/null || true
      rm -f "$OLD"
      RESTART=1
    fi
    PLIST="$HOME/Library/LaunchAgents/dev.vixi.node.plist"
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.vixi.node</string>
  <key>ProgramArguments</key><array><string>$BIN</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/vixi-node.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/vixi-node.log</string>
</dict></plist>
PL
    START="launchctl bootout gui/$(id -u) \\"$PLIST\\" 2>/dev/null; launchctl bootstrap gui/$(id -u) \\"$PLIST\\""
    if [ "$RESTART" = 1 ]; then
      launchctl bootout "gui/$(id -u)/dev.vixi.node" 2>/dev/null || true
      # bootout returns before launchd has finished unloading, so an immediate bootstrap can fail with "Input/output error 5": retry.
      for TRY in 1 2 3; do
        if launchctl bootstrap "gui/$(id -u)" "$PLIST"; then STARTED=1; break; fi
        sleep 1
      done
      [ "$STARTED" = 1 ] || say "could not start the service; start it with: $START"
    fi
    ;;
  *)
    # The connector runs the agent's tools in a sandbox: Landlock (kernel 5.13+, enabled LSM) or bubblewrap that really
    # runs here (unprivileged user namespaces). Without either it refuses to start (hermes_node runner), so say so now.
    # Same tests as hermes_node tools/confine.py: the landlock_create_ruleset ABI query (syscall 444; the LSM list when
    # securityfs is readable) and a bwrap run with the namespaces the runner asks for (--unshare-all, a fresh /proc).
    SANDBOX=""
    if grep -qw landlock /sys/kernel/security/lsm 2>/dev/null; then SANDBOX=landlock
    elif python3 -c 'import ctypes,sys; sys.exit(0 if ctypes.CDLL(None).syscall(444, None, 0, 1) >= 1 else 1)' >/dev/null 2>&1; then SANDBOX=landlock
    elif bwrap --ro-bind / / --dev /dev --proc /proc --unshare-all --share-net --die-with-parent true >/dev/null 2>&1; then SANDBOX=bwrap
    fi
    if [ -z "$SANDBOX" ]; then
      if command -v apt-get >/dev/null 2>&1; then PKG="sudo apt-get install -y bubblewrap"
      elif command -v dnf >/dev/null 2>&1; then PKG="sudo dnf install -y bubblewrap"
      elif command -v pacman >/dev/null 2>&1; then PKG="sudo pacman -S bubblewrap"
      elif command -v zypper >/dev/null 2>&1; then PKG="sudo zypper install bubblewrap"
      else PKG="install bubblewrap with your package manager"; fi
      say "warning: no sandbox on this computer (neither Landlock nor a working bubblewrap), so the connector will not start."
      say "fix it with: $PKG"
      say "(if bubblewrap is installed but fails, unprivileged user namespaces are off; a kernel with Landlock, 5.13+, also works)"
    fi
    if command -v systemctl >/dev/null 2>&1; then
      UNIT_DIR="\${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
      mkdir -p "$UNIT_DIR"
      if [ -f "$UNIT_DIR/hermes-node.service" ]; then
        systemctl --user disable --now hermes-node.service >/dev/null 2>&1 || true
        rm -f "$UNIT_DIR/hermes-node.service"
        RESTART=1
      fi
      printf '[Unit]\\nDescription=Vixi AI computer connector\\nAfter=network-online.target\\n\\n[Service]\\nExecStart=%s run\\nRestart=on-failure\\nRestartSec=5\\nRestartPreventExitStatus=3 2\\n\\n[Install]\\nWantedBy=default.target\\n' "$BIN" > "$UNIT_DIR/vixi-node.service"
      systemctl --user daemon-reload 2>/dev/null || true
      START="systemctl --user enable --now vixi-node"
      if [ "$RESTART" = 1 ]; then
        if systemctl --user enable --now vixi-node 2>/dev/null && systemctl --user restart vixi-node 2>/dev/null; then STARTED=1; else say "could not start the service; start it with: $START"; fi
      fi
    else
      START="$BIN run"
    fi
    ;;
esac
if [ "$STARTED" = 1 ]; then
  say "the connector is running again (and starts at login)"
  # %s + a double-quoted argument: inside the single-quoted format the shell would print "$BIN" and "$API" literally.
  [ "$PAIRED" = 1 ] || printf '\\nNext: %s          # approve the code in the Vixi AI app\\n' "${login}"
elif [ "$PAIRED" = 1 ]; then
  say "already paired; start it with: $START"
else
  printf '\\nNext:\\n  1. %s          # approve the code in the Vixi AI app\\n' "${login}"
  if [ "$(uname -s)" = Darwin ]; then
    printf '  2. %s browser enable safari      # let Vixi use Safari\\n     ' "$BIN"
  else
    printf '  2. '
  fi
  printf '%s workspaces add ~/code      # optional: folders Vixi may use\\n  3. %s\\n' "$BIN" "$START"
fi
`;
}

export function GET(req: Request) {
  const target = process.env["HERMES_NODE_INSTALLER_URL"];
  if (target) {
    return new Response(`#!/bin/sh\nset -eu\ncurl -fsSL "${sh(target)}" | sh\n`, { headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" } });
  }
  const cfg = runtimeConfig();
  const wheel = wheelName();
  const body = wheel
    ? script(sh(cfg.webUrl ?? new URL(req.url).origin), sh(cfg.apiUrl), wheel, cfg.apiUrl.replace(/\/$/, "") === PROD_API)
    : `#!/bin/sh\necho "The Vixi AI computer connector is not available from this site yet."\nexit 1\n`;
  return new Response(body, { headers: { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" } });
}
