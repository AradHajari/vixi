"""What differs on Windows and Linux (cua-driver 0.44 on both, the same tools and result shapes as on macOS).

Everything above the driver (guard, memory, view, actions, session) stays the Mac code: the Windows/Linux driver
(`driver.DirectDriver`) translates at the edge, using the helpers here:

* app ids. macOS: the bundle id. Linux: the XDG desktop-file id the driver reports as `bundle_id` (`org.gnome.TextEditor`).
  Windows: a packaged (Store) app's AUMID (`Microsoft.WindowsNotepad_8wekyb3d8bbwe!App`), else the lowercase exe name
  (`notepad.exe`, from the app's `launch_path`). `canonical_apps` rewrites every `list_apps` row's `bundle_id` to that id, so
  memory/guard/view see one id per app on every OS;
* never allowed (security tools, password managers, UAC / polkit / credential prompts, Vixi itself) and protected apps (terminals,
  file managers, settings: allowable, every action asks), per platform; every list applies on every platform (fails closed);
* keys: the model and the Mac code say `cmd`; here the shortcut modifier is `ctrl`, the logo key `win` / `super`;
* the permission answer is the driver's `health_report` (ax_capability / screen_capture_capability), before it runs the
  environment (a Windows service in session 0, or Linux with no display, can never work);
* the driver binary is searched next to the installed app (Tauri resource `cua-driver/`).

Recorded against the real Linux driver 0.38.0 (Xvfb + AT-SPI, see tests/fixtures/cua_linux_recorded.json); the Windows
shapes come from the driver's own tool descriptions (strings of cua-driver.exe 0.38.0), not from a live run.
"""

from __future__ import annotations

import functools
import os
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any

PINNED_VERSION = (0, 44, 0)     # agent cursor enable/state, z_index, additional_arguments, serve --socket links (0.38: run_steps, health_report)
PINNED_TEXT = ".".join(map(str, PINNED_VERSION))


def current() -> str:
    """darwin | win32 | linux (read at call time, so tests can patch sys.platform)."""
    p = sys.platform
    return "win32" if p == "win32" else "darwin" if p == "darwin" else "linux"


def is_xplat(platform: str | None = None) -> bool:
    return (platform or current()) != "darwin"


# ---------------------------------------------------------------- policy floors
# Never allowed: they can widen Vixi's own access (UAC, polkit, credential prompts, the Vixi app/node/driver), hold every
# password (password managers, keyrings), or turn protection off (Windows Security, Defender, firewall, Group Policy).
NEVER_ALLOW_WINDOWS = {
    "consent.exe", "credentialuibroker.exe", "logonui.exe", "winlogon.exe", "lsass.exe", "useraccountcontrolsettings.exe",
    "securityhealthsystray.exe", "securityhealthhost.exe", "sechealthui.exe", "msmpeng.exe", "mpcmdrun.exe", "windowsdefender.exe",
    "wf.exe", "gpedit.exe", "secpol.exe", "regedit.exe", "regedt32.exe", "bcdedit.exe", "credwiz.exe", "rekeywiz.exe",
    "1password.exe", "bitwarden.exe", "keepass.exe", "keepassxc.exe", "lastpass.exe", "dashlane.exe", "nordpass.exe", "enpass.exe",
    "roboform.exe", "keeper.exe", "proton pass.exe", "protonpass.exe",
    "vixi-ai.exe", "vixi-node.exe", "cua-driver.exe", "cua-driver-uia.exe", "cua-cursor-theme.exe",
}
# Store (packaged) apps by package family prefix (lowercase, the AUMID before `_`).
NEVER_ALLOW_PACKAGES = (
    "microsoft.sechealthui", "microsoft.windows.secureassessmentbrowser", "microsoft.credentialdialoghost", "microsoft.windows.secondarytilenotification",
    "agilebits.1password", "8bitsolutionsllc.bitwardendesktop", "bitwarden.", "keepassxc", "dashlane", "nordpass", "lastpass", "keeper",
    "dev.tavix", "vixi",
)
NEVER_ALLOW_LINUX = {
    "pkexec", "polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "lxpolkit", "mate-polkit", "xfce-polkit",
    "seahorse", "org.gnome.seahorse.application", "kwalletmanager5", "kwalletmanager", "org.kde.kwalletmanager5", "gnome-keyring-daemon",
    "keepassxc", "org.keepassxc.keepassxc", "bitwarden", "com.bitwarden.desktop", "1password", "com.1password.1password", "enpass",
    "lastpass", "proton-pass", "me.proton.pass", "gufw", "firewall-config", "org.fedoraproject.firewallconfig",
    "vixi-ai", "vixi-node", "dev.tavix.desktop", "cua-driver", "cua-cursor-theme",
}
# A name containing one of these is a credential prompt or a key store, whatever its desktop file calls it.
NEVER_ALLOW_LINUX_PARTS = ("polkit", "pinentry", "askpass", "keyring", "kwallet", "passwordmanager", "password-manager", "authentication-agent")

# Protected: allowable, but every action in them asks (they run commands, open any other app, or change the system).
PROTECTED_WINDOWS = {
    "cmd.exe", "powershell.exe", "pwsh.exe", "windowsterminal.exe", "wt.exe", "conhost.exe", "openconsole.exe", "wsl.exe", "bash.exe",
    "explorer.exe", "taskmgr.exe", "mmc.exe", "control.exe", "systemsettings.exe", "msconfig.exe", "services.exe", "eventvwr.exe",
    "compmgmt.exe", "devmgmt.exe", "diskmgmt.exe", "perfmon.exe", "resmon.exe", "mstsc.exe", "quickassist.exe", "msiexec.exe",
    "microsoft.windowsterminal_8wekyb3d8bbwe!app", "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel",
    "microsoft.windowsstore_8wekyb3d8bbwe!app", "microsoft.powershell_8wekyb3d8bbwe!pwsh",
}
PROTECTED_LINUX = {
    "org.gnome.terminal", "gnome-terminal", "org.gnome.console", "kgx", "org.kde.konsole", "konsole", "xterm", "uxterm", "xfce4-terminal",
    "org.xfce.terminal", "tilix", "com.gexperts.tilix", "terminator", "alacritty", "kitty", "wezterm", "org.wezfurlong.wezterm", "foot",
    "org.gnome.nautilus", "nautilus", "org.kde.dolphin", "dolphin", "thunar", "org.xfce.thunar", "nemo", "pcmanfm",
    "org.gnome.settings", "gnome-control-center", "systemsettings", "org.kde.systemsettings", "xfce4-settings-manager",
    "org.gnome.systemmonitor", "gnome-system-monitor", "org.kde.plasma-systemmonitor", "synaptic", "org.gnome.software",
    "gnome-software", "org.kde.discover", "software-properties-gtk", "gnome-disks", "org.gnome.diskutility", "gparted",
}


def normalize_app_id(app_id: Any, platform: str | None = None) -> str:
    """Compare form of an app id: lowercase; a Windows path is cut to its exe name; a `.desktop` suffix is dropped."""
    s = str(app_id or "").strip().strip('"').lower()
    if "\\" in s or "/" in s:
        if not s.startswith("shell:appsfolder"):
            s = re.split(r"[\\/]", s)[-1]
        else:
            s = s.split("\\")[-1].split("/")[-1]
    if s.endswith(".desktop"):
        s = s[: -len(".desktop")]
    return s


def never_allowed_xplat(app_id: Any) -> bool:
    """On any platform: is this a Windows or Linux id that can never be allowed? (The Mac list lives in driver.py.)"""
    low = normalize_app_id(app_id)
    if not low:
        return False
    raw = str(app_id).strip().lower()
    if {low, raw} & (NEVER_ALLOW_WINDOWS | NEVER_ALLOW_LINUX):
        return True
    if "!" in low and low.split("_", 1)[0].startswith(NEVER_ALLOW_PACKAGES):
        return True
    stem = low[:-4] if low.endswith(".exe") else low
    return any(p in stem for p in NEVER_ALLOW_LINUX_PARTS) or stem.split(".")[-1] in {"seahorse", "kwalletmanager5", "keepassxc"}


def protected_xplat(app_id: Any) -> bool:
    ids = {normalize_app_id(app_id), str(app_id or "").strip().lower()}
    return bool(ids & (PROTECTED_WINDOWS | PROTECTED_LINUX))


# ---------------------------------------------------------------- app id shapes
EXE_ID = re.compile(r"[a-z0-9][a-z0-9 ._()+\-]{0,120}\.exe")
AUMID = re.compile(r"[A-Za-z0-9][A-Za-z0-9.\-]{0,120}_[a-z0-9]{1,20}![A-Za-z0-9][A-Za-z0-9.\-_]{0,120}")
DESKTOP_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9.\-_+]{0,200}")


def valid_app_id(app_id: Any, platform: str | None = None) -> bool:
    """A well-formed Windows / Linux app id (the never-allow lists are checked by the caller)."""
    if not isinstance(app_id, str):
        return False
    p = platform or current()
    if p == "win32":
        return bool(AUMID.fullmatch(app_id) or EXE_ID.fullmatch(app_id))
    return bool(DESKTOP_ID.fullmatch(app_id)) and any(c.isalpha() for c in app_id)


def exe_of(launch_path: Any) -> str | None:
    """`"C:\\Program Files\\Foo\\foo.exe" --x` -> `foo.exe` (None for a packaged app's shell:appsFolder path)."""
    s = str(launch_path or "").strip()
    if not s or s.lower().startswith("shell:"):
        return None
    m = re.match(r'\s*"([^"]+)"', s) or re.match(r"\s*(\S+\.exe)\b", s, re.I) or re.match(r"\s*(\S+)", s)
    name = normalize_app_id(m.group(1)) if m else ""
    return name if name.endswith(".exe") else None


def app_id(row: dict[str, Any], platform: str | None = None) -> str | None:
    """The one id the node uses for a `list_apps` row (None: a background process that is not an app)."""
    p = platform or current()
    bid = row.get("bundle_id") if isinstance(row.get("bundle_id"), str) and row.get("bundle_id") else None
    if p != "win32":
        return normalize_app_id(bid) if bid and p == "linux" and bid.endswith(".desktop") else bid
    lp = str(row.get("launch_path") or "")
    aumid = bid if bid and "!" in bid else None
    if not aumid and lp.lower().startswith("shell:appsfolder"):
        aumid = re.split(r"[\\/]", lp)[-1] or None
    exe = exe_of(lp) or (normalize_app_id(bid) if bid and bid.lower().endswith(".exe") else None)
    name = str(row.get("name") or "")
    if not exe and not bid and not lp and row.get("running") and re.fullmatch(r"[\w .-]+\.exe", name, re.I):
        exe = name.lower()      # driver 0.72: a running exe it cannot match to a shortcut (Edge started with flags) has only its image name
    if exe and never_allowed_xplat(exe):
        return exe                          # the exe decides whatever the package calls itself
    return aumid or exe


def canonical_apps(res: Any, allowed: set[str], platform: str | None = None) -> tuple[Any, dict[str, str]]:
    """A `list_apps` answer with every row's `bundle_id` set to the node's id (the driver's own kept as `driver_bundle_id`), rows that
    are no app (no id) left without one, and ONE app per pid: the Linux driver folds a `.desktop` entry onto every process whose
    launcher basename matches (Mousepad and "Text Editor Settings" both claim Mousepad's pid), so an allowed id wins, then the entry
    whose launcher has no arguments. Also returns {id: launch_path} for launch_app."""
    if not isinstance(res, dict) or not isinstance(res.get("apps"), list):
        return res, {}
    rows: list[dict[str, Any]] = []
    launch: dict[str, str] = {}
    p = platform or current()
    by_prog: dict[str, str] = {}
    if p == "linux":           # an allowed app's program name -> its id, for running rows the driver could not name (see below)
        for a in allowed:
            exe = desktop_exec(a)
            if exe:
                by_prog.setdefault(Path(exe).name.lower(), a)
    by_path: dict[str, str] = {}
    if p == "linux":           # an allowed app's exact program -> its id (beats the driver's basename match)
        for a in allowed:
            exe = desktop_exec(a)
            if exe and not exe.startswith("/snap/"):
                by_path.setdefault(os.path.realpath(exe), a)
    for r in res["apps"]:
        if not isinstance(r, dict):
            continue
        aid = app_id(r, platform)
        if by_path and r.get("running") and r.get("pid"):
            # the driver folds a .desktop entry onto every process whose program has the same BASENAME (a snap Firefox entry onto a
            # Firefox from mozilla.org): the process's own program decides when it is exactly an allowed app's
            exact = by_path.get(_proc_program(r["pid"]) or "")
            if exact:
                aid = exact
        if aid is None and by_prog and r.get("running") and r.get("pid"):
            # the driver names a running process by the .desktop files it can see (XDG_DATA_DIRS); a snap's entries live in
            # /var/lib/snapd/desktop, missing from a thin environment. The process name of an allowed app's program still says which.
            aid = by_prog.get(str(r.get("name") or "").lower())
        row = {**r, "driver_bundle_id": r.get("bundle_id"), "bundle_id": aid}
        if aid and isinstance(r.get("launch_path"), str) and r["launch_path"]:
            launch.setdefault(aid.lower(), r["launch_path"])
        rows.append(row)
    by_pid: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if row.get("bundle_id") and row.get("pid") and row.get("running") is not False:
            by_pid.setdefault(str(row["pid"]), []).append(row)
    for group in by_pid.values():
        if len(group) < 2:
            continue
        def rank(r: dict[str, Any]) -> tuple[int, int, int]:
            lp = str(r.get("launch_path") or "")
            return (0 if str(r["bundle_id"]).lower() in allowed else 1, 1 if " " in lp.strip() else 0, len(lp))
        keep = min(group, key=rank)
        for r in group:
            if r is not keep:           # an installed entry, not the running one
                r.update({"pid": 0, "running": False, "windows": []})
    return {**res, "apps": rows}, launch


def _xdg_app_dirs() -> list[Path]:
    data_home = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    dirs = [data_home] + [Path(d) for d in (os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share").split(":") if d]
    return [d / "applications" for d in dirs] + [Path("/var/lib/snapd/desktop/applications"), Path("/var/lib/flatpak/exports/share/applications")]


def _proc_program(pid: Any) -> str | None:
    """The real path of the program a Linux process runs (argv[0] as started, else its executable). None when unreadable."""
    try:
        argv0 = Path(f"/proc/{int(pid)}/cmdline").read_bytes().split(b"\0")[0].decode(errors="replace")
    except (OSError, ValueError, TypeError):
        return None
    if argv0.startswith("/"):
        return os.path.realpath(argv0)
    try:
        return os.path.realpath(os.readlink(f"/proc/{int(pid)}/exe"))
    except (OSError, ValueError, TypeError):
        return None


def desktop_file(app_id: str) -> Path | None:
    """The `.desktop` file of a desktop-file id (the first one in XDG order, as the desktop itself picks); the id's case is not
    trusted (the node keeps allowed ids lowercased in places). Cached for a minute: list_apps asks often, installs are rare."""
    return _desktop_file(app_id, int(time.monotonic() // 60))


@functools.lru_cache(maxsize=512)
def _desktop_file(app_id: str, _minute: int) -> Path | None:
    rel = app_id.replace("-", "/")
    want = f"{app_id}.desktop".lower()
    for d in _xdg_app_dirs():
        for f in (d / f"{app_id}.desktop", d / f"{rel}.desktop"):
            if f.is_file():
                return f
        try:
            hit = next((f for f in d.iterdir() if f.name.lower() == want), None)
        except OSError:
            hit = None
        if hit is not None and hit.is_file():
            return hit
    return None


def desktop_exec(app_id: str) -> str | None:
    """The absolute program a desktop-file id starts (`Exec=` of `<id>.desktop`, its first word resolved on PATH, field codes
    ignored). Linux driver 0.44 in bounded mode launches only programs its manifest names as `executable` (never by desktop id),
    so the node names the allowed app's program, and launches it by that same absolute path. None: no such entry here."""
    f = desktop_file(app_id)
    if f is None:
        return None
    try:
        text = f.read_text(errors="replace")
    except OSError:
        return None
    section = ""
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("["):
            section = line
        elif section == "[Desktop Entry]" and line.startswith("Exec="):
            words = [w for w in re.findall(r'"[^"]*"|\S+', line[5:]) if not re.fullmatch(r"%[a-zA-Z]", w)]
            if words and words[0].strip('"') == "env":           # Exec=env FOO=1 prog …
                words = [w for w in words[1:] if "=" not in w] or words
            prog = words[0].strip('"') if words else ""
            return (prog if prog.startswith("/") else shutil.which(prog)) or None
    return None


def launch_args(app: str, launch_paths: dict[str, str], platform: str | None = None) -> dict[str, Any]:
    """`launch_app {bundle_id}` (the node's contract) -> what this platform's driver takes. Windows: an AUMID goes as `aumid` (the
    real packaged pid comes back, not the stub's), an exe as the launch_path list_apps gave for it, else as `name`. Linux: the
    launch_path list_apps gave, else `name` (the driver matches it against desktop-file ids and display names)."""
    p = platform or current()
    lp = launch_paths.get(app.lower())
    if p == "win32" and "!" in app:
        return {"aumid": app}
    if lp and p == "linux":           # the absolute program (what the manifest names), with the launcher's own arguments kept
        exe = desktop_exec(app)
        words = lp.split()
        if exe and words and (words[0] == exe or Path(words[0]).name == Path(exe).name):
            return {"launch_path": " ".join([exe, *words[1:]])}
        return {"launch_path": exe} if exe else {"launch_path": lp}
    if lp:
        return {"launch_path": lp}
    if p == "win32":
        return {"name": app[:-4] if app.lower().endswith(".exe") else app}
    exe = desktop_exec(app) if p == "linux" else None
    return {"launch_path": exe} if exe else {"name": app}


# ---------------------------------------------------------------- keys
KEYS_WINDOWS = {"cmd": "ctrl", "command": "ctrl", "control": "ctrl", "option": "alt", "opt": "alt", "super": "win", "meta": "win",
                "windows": "win", "return": "enter", "esc": "escape", "pgup": "pageup", "pgdn": "pagedown"}
KEYS_LINUX = {"cmd": "ctrl", "command": "ctrl", "control": "ctrl", "option": "alt", "opt": "alt", "win": "super", "windows": "super",
              "meta": "super", "return": "enter", "esc": "escape", "pgup": "pageup", "pgdn": "pagedown"}


def key_name(k: Any, platform: str | None = None) -> Any:
    if not isinstance(k, str):
        return k
    table = KEYS_WINDOWS if (platform or current()) == "win32" else KEYS_LINUX
    return table.get(k.strip().lower(), k)


def translate_args(tool: str, args: dict[str, Any], launch_paths: dict[str, str], platform: str | None = None) -> dict[str, Any]:
    """The node's (Mac-shaped) arguments -> this platform's driver arguments."""
    out = dict(args)
    if isinstance(out.get("keys"), list):
        out["keys"] = [key_name(k, platform) for k in out["keys"]]
    if isinstance(out.get("modifiers"), list):
        out["modifiers"] = [key_name(k, platform) for k in out["modifiers"]]
    if tool == "press_key" and isinstance(out.get("key"), str):
        out["key"] = key_name(out["key"], platform)
    if tool == "launch_app" and isinstance(out.get("bundle_id"), str):
        app = out.pop("bundle_id")
        out.update(launch_args(app, launch_paths, platform))
        urls = [u for u in out.get("urls") or [] if isinstance(u, str) and u and not u.startswith("-") and not any(c.isspace() for c in u)]
        if (platform or current()) == "linux" and urls and isinstance(out.get("launch_path"), str):
            # Linux driver 0.44 opens `urls` with xdg-open (the DEFAULT app, not this one): hand them to this app's program instead
            out["launch_path"] = " ".join([out["launch_path"], *urls])
            out.pop("urls", None)
    if tool == "run_steps" and isinstance(out.get("steps"), list):
        out["steps"] = [{**s, "args": translate_args(str(s.get("tool")), s["args"], launch_paths, platform)}
                        if isinstance(s, dict) and isinstance(s.get("args"), dict) else s for s in out["steps"]]
    return out


# ---------------------------------------------------------------- permissions / environment
def windows_session_id() -> int | None:
    """The Windows session of this process (0 = a service: no desktop). None off Windows."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        sid = ctypes.c_ulong()
        if ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid)):  # type: ignore[attr-defined]
            return int(sid.value)
    except (OSError, AttributeError):
        pass
    return None


def linux_session(env: dict[str, str] | None = None) -> str:
    """x11 | wayland | none, from the session environment."""
    e = os.environ if env is None else env
    t = (e.get("XDG_SESSION_TYPE") or "").lower()
    if t == "wayland" or (e.get("WAYLAND_DISPLAY") and not e.get("DISPLAY")):
        return "wayland"
    if e.get("DISPLAY"):
        return "x11"
    return "wayland" if e.get("WAYLAND_DISPLAY") else "none"


def environment_problem(platform: str | None = None) -> str | None:
    """Why the driver can never work in this process (None: it may)."""
    p = platform or current()
    if p == "win32" and windows_session_id() == 0:
        return ("Vixi AI runs as a Windows service (session 0), which has no desktop. Start Vixi AI from your own sign-in "
                "(the Vixi AI app does this) to use screen control.")
    if p == "linux" and linux_session() == "none":
        return "no graphical session: start Vixi AI from your desktop session (DISPLAY and WAYLAND_DISPLAY are unset)."
    return None


def read_health(rep: Any) -> dict[str, Any]:
    """`health_report` -> {accessibility, screen_recording, version, hint}. A check counts when it passed; a report that names no such
    check falls back to `overall` (not "failed")."""
    rep = rep if isinstance(rep, dict) else {}
    checks = {str(c.get("name")): str(c.get("status")) for c in rep.get("checks") or [] if isinstance(c, dict) and c.get("name")}
    msgs = {str(c.get("name")): str(c.get("message") or "") for c in rep.get("checks") or [] if isinstance(c, dict) and c.get("name")}
    usable = str(rep.get("overall") or "") not in ("failed", "fail", "error", "")

    def group(*names: str) -> tuple[bool, str]:
        hit = [(n, st) for n, st in checks.items() if any(k in n.lower() for k in names) and st not in ("skip", "skipped")]
        if not hit:
            return usable, ""
        bad = [n for n, st in hit if st not in ("pass", "ok")]
        return (not bad), "; ".join(msgs.get(n, n) for n in bad)

    ax, ax_why = group("ax_capability", "uia", "atspi", "at_spi", "accessib")
    cap, cap_why = group("screen_capture", "capture")
    version = str((rep.get("build") or {}).get("version") or rep.get("driver_version") or "")
    return {"accessibility": ax, "screen_recording": cap, "version": version, "hint": ax_why or cap_why, "platform": rep.get("platform")}


def version_ok(v: str) -> bool:
    got = tuple(int(x) for x in re.findall(r"\d+", v)[:3])
    return not got or got >= PINNED_VERSION


def driver_env(manifest_path: Path | None, platform: str | None = None, base: dict[str, str] | None = None) -> dict[str, str]:
    """Bare `cua-driver mcp` owns its runtime on Windows/Linux and takes its authorization from the environment (it refuses
    `--permission-mode`): bounded, the node's reviewed manifest. No telemetry, no update checks from the node's driver."""
    env = dict(os.environ if base is None else base)       # base: a desktop's own complete environment (Vixi's X display)
    p = platform or current()
    mode = (os.environ.get("HERMES_NODE_CUA_PERMISSION_MODE") or "bounded").lower()
    if manifest_path is not None and mode == "bounded":
        env.update({"CUA_DRIVER_PERMISSION_MODE": "bounded", "CUA_DRIVER_CAPABILITY_MANIFEST_FILE": str(manifest_path),
                    "CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED": "1"})
    elif mode == "unrestricted":       # field fallback only: the node still enforces the allowed apps, approvals and never-allow lists
        env.update({"CUA_DRIVER_PERMISSION_MODE": "unrestricted", "CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS": "1"})
    env.update({"CUA_DRIVER_RS_TELEMETRY_ENABLED": "0", "CUA_DRIVER_RS_UPDATE_CHECK": "0"})
    if p == "linux" and linux_session(env) == "wayland":
        env["CUA_DRIVER_RS_ENABLE_WAYLAND"] = "1"
    return env


def resolve_exe(name: str) -> list[str]:
    """Full paths of a Windows exe name (App Paths registry, then PATH), normalized as the driver's manifest wants them. Off
    Windows, or when nothing is found: []. The driver's own manifest check is a second wall; the node's allow-list is the first."""
    if sys.platform != "win32":
        return []
    out: list[str] = []
    try:
        import winreg  # type: ignore[import-not-found]
        for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):  # type: ignore[attr-defined]
            try:
                with winreg.OpenKey(root, rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}") as k:  # type: ignore[attr-defined]
                    v, _ = winreg.QueryValueEx(k, "")  # type: ignore[attr-defined]
                    if isinstance(v, str) and v.strip('"'):
                        out.append(v.strip('"'))
            except OSError:
                pass
    except ImportError:
        pass
    found = shutil.which(name)
    if found:
        out.append(found)
    return [str(Path(p).resolve()) for p in dict.fromkeys(out) if Path(p).is_file()]


# ---------------------------------------------------------------- where the driver is
def driver_candidates(home: Path | None, platform: str | None = None) -> list[Path]:
    """The bundled driver: the Tauri resource folder `cua-driver/` next to the app (Windows: beside vixi-ai.exe, the node is
    node\\python.exe; Linux deb/AppImage: <prefix>/lib/<app>/cua-driver/), else the node home, else a user install."""
    p = platform or current()
    exe = "cua-driver.exe" if p == "win32" else "cua-driver"
    out: list[Path] = []
    if os.environ.get("HERMES_NODE_CUA_DRIVER"):
        out.append(Path(os.environ["HERMES_NODE_CUA_DRIVER"]).expanduser())
    if home:
        out.append(home / "computer" / "cua-driver" / exe)
    here = Path(sys.executable).resolve().parent
    if p == "win32":
        out += [here.parent / "cua-driver" / exe, here / "cua-driver" / exe]
        if os.environ.get("LOCALAPPDATA"):
            out += [Path(os.environ["LOCALAPPDATA"]) / "Vixi AI" / "cua-driver" / exe,
                    Path(os.environ["LOCALAPPDATA"]) / "Programs" / "trycua" / "cua-driver-rs" / "bin" / exe]
    else:
        out += [here.parent / "lib" / name / "cua-driver" / exe for name in ("Vixi AI", "vixi-ai", "Vixi")]
        out += [here / "cua-driver" / exe, Path("/opt/vixi-ai/cua-driver") / exe, Path.home() / ".local/share/vixi-ai/cua-driver" / exe]
        found = shutil.which("cua-driver")
        if found:
            out.append(Path(found))
    return out
