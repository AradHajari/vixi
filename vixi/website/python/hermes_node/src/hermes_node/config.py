"""Node configuration (`<home>/config.json`, non-secret) and the workspace allowlist."""

from __future__ import annotations

import json
import os
import platform
import shutil
import socket
import sys
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path

from hermes_node.protect import overlaps, protected_roots
from hermes_node.store import default_home, ensure_home, read_json, write_json_private

# The production control API: `login` uses it when neither --api, a saved api_url nor $VIXI_API_URL says otherwise.
# Keep in step with the prod runtimeConfig apiUrl (infra/dokploy/specs/web.json NEXT_PUBLIC_HERMES_API_URL).
DEFAULT_API = "https://api.tavix.dev"


def default_use_keychain() -> bool:
    """The device key and tokens go to the OS secret store unless HERMES_NODE_KEYCHAIN=0 (tests, headless CI): the
    Keychain on macOS, DPAPI on Windows, libsecret (`secret-tool`, with a session bus) on Linux (secretstore.py)."""
    if os.environ.get("HERMES_NODE_KEYCHAIN") == "0":
        return False
    system = platform.system()
    if system == "Darwin":
        return shutil.which("security") is not None
    if system == "Windows":
        return True
    return system == "Linux" and shutil.which("secret-tool") is not None and bool(os.environ.get("DBUS_SESSION_BUS_ADDRESS"))


PROTECTED_FOLDER_MSG = (
    "That folder holds Vixi's own settings, so Vixi can't work in it. Choose a different folder, "
    "for example Documents or a project folder inside your Home folder."
)


BROAD_FOLDER_MSG = (
    "That folder is too broad to give Vixi: it holds everything in your Windows account (or on your desktop). "
    "Choose a project folder instead, for example one inside Documents."
)


def broad_windows_folder(real: str, *, windows: bool | None = None, profile: str | None = None) -> str | None:
    """Windows: "refuse" for the profile root (%USERPROFILE%), any folder that holds it (C:\\Users: every account),
    a drive root (D:\\ too: only the system drive is caught by the filesystem-root check) and the Desktop (also
    OneDrive's); "warn" for Documents; None otherwise. The agent would get the whole account, and the box grant
    (appcontainer.grant) would re-label all of it. Other systems: None."""
    import ntpath
    if not (sys.platform == "win32" if windows is None else windows):
        return None
    profile = profile if profile is not None else (os.environ.get("USERPROFILE") or os.path.expanduser("~"))
    if not profile:
        return None

    def norm(x: str) -> str:
        return ntpath.normcase(ntpath.normpath(x)).rstrip("\\")
    r, home = norm(real), norm(profile)
    under = lambda *parts: {norm(ntpath.join(home, *parts)), norm(ntpath.join(home, "OneDrive", *parts))}   # noqa: E731
    drive, rest = ntpath.splitdrive(r)
    if r == home or home.startswith(r + "\\") or (drive and rest in ("", "\\")) or r in under("Desktop"):
        return "refuse"
    if r in under("Documents"):
        return "warn"
    return None


@dataclass
class Policy:
    # Ask on the node's own TTY before every `terminal` call (HNP approval.local). Off by default.
    require_local_approval: bool = False
    approval_timeout_s: int = 60
    terminal_default_timeout_s: int = 600
    terminal_max_timeout_s: int = 3600
    # The Mac app's hardware-backed approver (approver.py): Allow, "approval off", new allowed apps and resume need its
    # signature. Only editable by hand in config.json (nothing the agent can reach writes it).
    require_signed_approvals: bool = True
    # "strict": shell commands run inside an OS sandbox limited to the allowed folders (tools/confine.py). "off" is a
    # hand-edit escape hatch for developer machines. Like require_signed_approvals it is never reloaded while running.
    terminal_confinement: str = "strict"


@dataclass
class Config:
    api_url: str | None = None
    edge_url: str | None = None
    # Private addresses of a self-hosted server chosen at login: the only ones that may be plain http (control.trust_private_hosts).
    lan_hosts: list[str] = field(default_factory=list)
    name: str = field(default_factory=lambda: socket.gethostname().split(".")[0] or "computer")
    node_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    workspaces: list[str] = field(default_factory=list)
    # Folders the person switched off in the Mac app: kept so the switch can be turned back on, but not in `workspaces`, so no tool can touch them.
    paused_workspaces: list[str] = field(default_factory=list)
    use_keychain: bool = field(default_factory=lambda: default_use_keychain())
    policy: Policy = field(default_factory=Policy)
    # Browsers this node lets Hermes control (docs/BROWSER.md). Opt-in: `vixi-node browser enable safari`.
    browsers: list[str] = field(default_factory=list)
    # The app's live screens pane may show this computer's screen while the user watches (docs/SCREEN-VIEW.md, `screen.frame`).
    live_view: bool = True
    # Run the user's agent on this computer while it is online (runner.py, docs/perf/on-device-offload.md). The desktop
    # app's Settings switch; the cloud runs it otherwise.
    local_runner: bool = True
    runner_preferred: bool = False     # Settings: prefer this computer to run Vixi when several are on (placement rank 1)

    home: Path = field(default_factory=default_home, repr=False, compare=False)
    # (mtime_ns, size) of config.json as last loaded or saved by this object; `refresh()` compares against it.
    _stamp: tuple[int, int] | None = field(default=None, init=False, repr=False, compare=False)

    # ------------------------------------------------------------ persistence
    @staticmethod
    def _file_stamp(home: Path) -> tuple[int, int] | None:
        try:
            st = os.stat(home / "config.json")
        except OSError:
            return None
        return (st.st_mtime_ns, st.st_size)

    @classmethod
    def load(cls, home: Path | None = None) -> "Config":
        home = home or default_home()
        stamp = cls._file_stamp(home)
        raw = read_json(home / "config.json", {}) or {}
        pol = Policy(**{k: v for k, v in (raw.pop("policy", {}) or {}).items() if k in Policy.__dataclass_fields__})
        known = {k: v for k, v in raw.items() if k in cls.__dataclass_fields__ and k not in ("home", "policy", "_stamp")}
        cfg = cls(**known, policy=pol, home=home)
        cfg._stamp = stamp
        return cfg

    def save(self) -> None:
        ensure_home(self.home)
        data = asdict(self)
        data.pop("home", None)
        data.pop("_stamp", None)
        write_json_private(self.home / "config.json", data)
        self._stamp = self._file_stamp(self.home)

    # Settings a running node may pick up when config.json changes (the CLI or desktop app edits the file while the node
    # runs). Identity, URLs, key storage and the signed-approval setting are deliberately not here: they need a restart.
    _LIVE_POLICY = ("require_local_approval", "approval_timeout_s", "terminal_default_timeout_s", "terminal_max_timeout_s")

    def refresh(self) -> bool:
        """Re-read the live settings if config.json changed since this object last loaded or saved it. True when a live
        setting (folders, browsers, live_view or policy) actually changed.
        An unreadable or half-written file, or a deleted one, keeps the current values."""
        stamp = self._file_stamp(self.home)
        if stamp is None or stamp == self._stamp:
            return False
        try:
            raw = json.loads((self.home / "config.json").read_text())
        except (OSError, ValueError):
            return False
        if not isinstance(raw, dict):
            return False
        changed = False
        for name in ("workspaces", "paused_workspaces", "browsers"):
            v = raw.get(name)
            if isinstance(v, list) and all(isinstance(x, str) for x in v) and v != getattr(self, name):
                setattr(self, name, list(v))
                changed = True
        if isinstance(raw.get("live_view"), bool) and raw["live_view"] != self.live_view:
            self.live_view = raw["live_view"]
            changed = True
        pol = raw.get("policy")
        if isinstance(pol, dict):
            for name in self._LIVE_POLICY:
                if name in pol and type(pol[name]) is type(getattr(self.policy, name)):
                    if pol[name] != getattr(self.policy, name):
                        setattr(self.policy, name, pol[name])
                        changed = True
        self._stamp = stamp
        return changed

    # ------------------------------------------------------------ workspaces
    def add_workspace(self, path: str) -> str:
        real = os.path.realpath(os.path.expanduser(path))
        if not os.path.isdir(real):
            raise ValueError(f"not a directory: {path}")
        if real == os.path.realpath(os.sep):
            raise ValueError("refusing to allow the filesystem root as a workspace")
        if overlaps(real, protected_roots(self.home)):
            raise ValueError(PROTECTED_FOLDER_MSG)
        if broad_windows_folder(real) == "refuse":
            raise ValueError(BROAD_FOLDER_MSG)
        if real in self.paused_workspaces:
            self.paused_workspaces.remove(real)
        if real not in self.workspaces:
            self.workspaces.append(real)
        return real

    def set_workspace_enabled(self, path: str, on: bool) -> bool:
        """Switch one allowed folder on or off without forgetting it. False when the folder is not known."""
        src, dst = (self.paused_workspaces, self.workspaces) if on else (self.workspaces, self.paused_workspaces)
        if path in dst:
            return True
        if path not in src:
            return False
        src.remove(path)
        dst.append(path)
        return True

    def remove_workspace(self, path: str) -> bool:
        real = os.path.realpath(os.path.expanduser(path))
        for cand in (real, path):
            if cand in self.workspaces:
                self.workspaces.remove(cand)
                return True
        return False


SUPPORTED_BROWSERS = ("safari", "vixi-chrome")  # vixi-chrome: tools/chrome_cdp.py (no extension)


def safari_enabled(cfg: "Config") -> bool:
    return "safari" in cfg.browsers and platform.system() == "Darwin"


def os_name() -> str:
    """macos | windows | linux (the cross-device Origin `os`)."""
    from hermes_node.osutil import os_kind
    return os_kind()


def os_description() -> str:
    if platform.system() == "Darwin":
        return f"macos {platform.mac_ver()[0]} {platform.machine()}"
    return f"{platform.system().lower()} {platform.release()} {platform.machine()}"
