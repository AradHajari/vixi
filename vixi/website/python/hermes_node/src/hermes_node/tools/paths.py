"""Workspace confinement. Every path a tool touches must resolve (symlinks included) inside an allowed workspace."""

from __future__ import annotations

import os
from typing import Sequence

from hermes_node import CLI
from hermes_node.protect import inside as _p_inside, overlaps
from hermes_node.tools import ToolError


def _inside(real: str, root: str) -> bool:
    return real == root or real.startswith(root.rstrip(os.sep) + os.sep)


NO_WORKSPACES_MSG = (
    "no folders are allowed on this computer yet. On that computer, open Vixi AI, go to This computer and choose "
    f"Add a folder under 'Folders Vixi may use' (on a computer without the app: run `{CLI} workspaces add <path>`)"
)

_SHELL_STARTUP = {
    ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zshenv", ".zprofile", ".zlogin", ".zlogout",
    ".kshrc", ".cshrc", ".tcshrc", ".login", ".xprofile", ".xsessionrc",
}
# Folders (lower case, as consecutive path components) whose files the system runs by itself at login / on a schedule.
_AUTORUN_DIRS = (
    ("library", "launchagents"), ("library", "launchdaemons"), (".config", "systemd", "user"), (".config", "autostart"),
    (".config", "fish"), ("start menu", "programs", "startup"),
)


def write_refusal(real: str) -> str | None:
    """Why the file tools may not WRITE this (already resolved) path even inside an allowed folder, else None.

    These are files that run code by themselves later, outside the conversation: git hooks and git config (a hook or
    `core.fsmonitor` / `core.sshCommand` runs on the user's next git command), shell startup files in the home folder,
    login items. Compared in lower case (macOS and Windows file systems ignore case). The terminal tool is a separate
    surface with its own sandbox and approval policy; this closes the silent, no-command path.
    """
    parts = [p.lower() for p in real.replace("\\", "/").split("/") if p]
    if not parts:
        return None
    for i, p in enumerate(parts[:-1]):
        if p == ".git" or p.endswith(".git"):
            rest = parts[i + 1:]
            if "hooks" in rest[:-1] or rest[-1] == "hooks":
                return "git hooks run by themselves on the next git command"
            if rest[-1] in ("config", "config.worktree"):
                return "a repository's git config can make git run programs"
    for d in _AUTORUN_DIRS:
        if any(tuple(parts[i:i + len(d)]) == d for i in range(len(parts) - len(d))):
            return "files in that folder are started by the system by themselves"
    home = [p.lower() for p in os.path.realpath(os.path.expanduser("~")).replace("\\", "/").split("/") if p]
    if parts[:-1] == home and parts[-1] in _SHELL_STARTUP:
        return "shell startup files run in every new terminal"
    if parts[:-1] == home + [".ssh"] and parts[-1] in ("authorized_keys", "rc", "config", "environment"):
        return "that file controls who and what can log in to this computer"
    return None


# Credential folders no file tool reads or writes inside a workspace (a workspace may be the user's home folder).
SECRET_DIRS = frozenset((".ssh", ".gnupg", ".aws"))


def secret_dir_refusal(real: str) -> str | None:
    parts = [p.lower() for p in real.replace("\\", "/").split("/") if p]
    return next((p for p in parts if p in SECRET_DIRS), None)


def deny_sensitive_write(real: str, shown: object) -> None:
    why = write_refusal(real)
    if why:
        raise ToolError("protected_path", f"{shown!r} was not written: {why}. Vixi's file tools never write there; the user can make this change themselves")


class Workspaces:
    def __init__(self, roots: Sequence[str], protected: Sequence[str] = (), open_access: bool = False):
        """`protected`: real paths no tool may touch (the node home). A workspace that is, contains or sits inside one
        is dropped here even if an edited config.json lists it.
        `open_access`: the person turned on "Full access to this computer" (policy.terminal_confinement "off"): file tools may
        reach any path they can, not only the allowed folders. The node's own folder and credential folders stay refused."""
        self.open_access = open_access
        self.protected = [os.path.realpath(p) for p in protected]
        self.roots = [r for r in (os.path.realpath(r) for r in roots) if not overlaps(r, self.protected)]

    def resolve(self, path: str | None, base: str | None = None) -> str:
        """Resolve `path` (relative to `base`, default the first workspace) to a real path inside a workspace.

        Rejects NUL bytes, `..` escapes, absolute paths outside every workspace, and symlinks (anywhere in
        the chain, including the final component) that point outside.
        """
        if not self.roots and not self.open_access:
            raise ToolError("no_workspaces", NO_WORKSPACES_MSG)
        if path is None or path == "":
            path = "."
        if not isinstance(path, str) or "\x00" in path:
            raise ToolError("invalid_path", "path must be a string without NUL bytes")
        base_real = self.resolve_dir(base) if base else self._first()
        raw = os.path.expanduser(path) if path.startswith("~") else path
        joined = raw if os.path.isabs(raw) else os.path.join(base_real, raw)
        real = os.path.realpath(joined)
        self._deny_protected(real, path)
        if self.open_access:
            self._deny_secret(real, path)
            return real
        for root in self.roots:
            if _inside(real, os.path.realpath(root)):
                self._deny_secret(real, path)
                return real
        raise ToolError("path_outside_workspace", f"{path!r} is outside the allowed workspaces")

    def _first(self) -> str:
        return self.roots[0] if self.roots else os.path.expanduser("~")

    def resolve_dir(self, path: str | None) -> str:
        if not self.roots and not self.open_access:
            raise ToolError("no_workspaces", NO_WORKSPACES_MSG)
        if not path:
            return self._first()
        if not isinstance(path, str) or "\x00" in path:
            raise ToolError("invalid_path", "cwd must be a string without NUL bytes")
        p = os.path.expanduser(path)
        real = os.path.realpath(p if os.path.isabs(p) else os.path.join(self._first(), p))
        self._deny_protected(real, path)
        if not self.open_access and not any(_inside(real, os.path.realpath(r)) for r in self.roots):
            raise ToolError("path_outside_workspace", f"cwd {path!r} is outside the allowed workspaces")
        self._deny_secret(real, path)
        if not os.path.isdir(real):
            raise ToolError("not_found", f"cwd {path!r} is not a directory")
        return real

    def _deny_protected(self, real: str, shown: object) -> None:
        if any(_p_inside(real, p) for p in self.protected):
            raise ToolError("path_outside_workspace", f"{shown!r} is the node's own folder, which tools can never reach")

    def _deny_secret(self, real: str, shown: object) -> None:
        """Credential folders inside an allowed workspace (checked after the workspace test, so a path outside every
        workspace keeps its own error)."""
        d = secret_dir_refusal(real)
        if d:
            raise ToolError("protected_path", f"{shown!r} is inside {d}, which holds credentials and is never available to tools "
                                              "(from lane desktop-android 21d8ef737)")

    def check_inside(self, real: str) -> None:
        self._deny_protected(os.path.realpath(real), real)
        if not self.open_access and not any(_inside(os.path.realpath(real), os.path.realpath(r)) for r in self.roots):
            raise ToolError("path_outside_workspace", "path is outside the allowed workspaces")
        self._deny_secret(os.path.realpath(real), real)
