"""Vixi brand for what CLI commands print: one text-stream chokepoint, the CLI's counterpart of the TUI's build-time layer.

Upstream's CLI prints most of its prose with plain ``print`` (``Run `hermes update` to install it.``, the doctor's
box, update and auth hints). The named-function hooks (``rebrand_call_args`` on ``print_info`` and friends,
``rebrand_names`` on prose constants) only reach the helpers they name, so every other ``print`` said Hermes.
:func:`brand_cli_stdio` wraps ``sys.stdout`` and ``sys.stderr`` of a CLI process when ``hermes_cli.main.main`` sets
up its stdio (``hermes_cli.stdio.configure_windows_stdio``, wrapped at that module's end by
:func:`branding_stdio_setup`; vixi/UPSTREAM-EDITS.md), so each write goes through the Python copy
rules (:func:`vixi.backend.brand.rebrand_text`): the product name, and ``hermes <subcommand>`` command examples
become ``vixi``. Paths, env var names and identifiers (``~/.hermes``, ``HERMES_HOME``, ``hermes_cli``) never match.

Only commands whose output is upstream's own copy are wrapped. Left alone, because what they print is text a user,
a model or a third party wrote, or a wire format (vixi/backend/brand.py: never brand those):

- bare ``vixi`` and ``chat`` (the agent's replies; ``vixi --version`` is branded), an unknown first word (a
  plugin's command or a chat prompt), and processes that are not the ``hermes_cli.main`` CLI (``python -m
  gateway.run``, the legacy REPL entry);
- the protocol servers and long-running UIs in :data:`UNBRANDED_COMMANDS` (``acp``, ``serve``, ``mcp serve``, ...);
- commands that print stored data: sessions, logs, memory, config values, cron jobs, kanban cards, skills,
  plugins, the clipboard, shell completion scripts;
- any ``--json`` run (machine output the desktop app parses).

A write that fails to brand is written as it was: the stream must never break a command (``hermes update``
swaps the tree it runs from). Upstream's tests run without it (tests/conftest.py sets :data:`ENABLED` False,
and :data:`ENABLED_ENV` to ``0`` for the processes they start).
"""

from __future__ import annotations

import os
import sys
from collections.abc import Callable, Iterable, Sequence
from functools import wraps
from typing import Any, ParamSpec, TypeVar

_P = ParamSpec("_P")
_R = TypeVar("_R")

from vixi.backend.brand import rebrand_text

ENABLED = True
ENABLED_ENV = "VIXI_CLI_BRAND"

# First word of the command line → output is someone else's text or a wire format.
UNBRANDED_COMMANDS = frozenset({
    "chat", "acp", "serve", "dashboard", "proxy", "lsp", "console",  # agent replies, protocols, servers
    "sessions", "logs", "memory", "journey", "learning", "memory-graph", "config", "cron", "kanban",
    "skills", "bundles", "plugins", "clipboard", "completion", "dump", "send", "vault",
})
# (command, subcommand) pairs left alone inside an otherwise branded command.
UNBRANDED_SUBCOMMANDS = frozenset({("mcp", "serve")})


def enabled() -> bool:
    return ENABLED and os.environ.get(ENABLED_ENV, "1") != "0"


def should_brand(command_words: Sequence[str], argv: Sequence[str], builtin: Iterable[str]) -> bool:
    """True when this command line prints upstream copy only (see the module docstring).

    ``command_words`` are the positional words of ``argv`` (``hermes_cli._parser.command_argv``); ``builtin`` the
    CLI's own top-level commands (an unknown first word is a plugin's command or a chat prompt)."""
    if "--json" in argv:
        return False
    if not command_words:  # bare `vixi [flags]` is chat (or `-z`'s reply), except `--version`
        return any(arg in ("--version", "-V") for arg in argv)
    first = command_words[0]
    if first not in builtin or first in UNBRANDED_COMMANDS:
        return False
    return tuple(command_words[:2]) not in UNBRANDED_SUBCOMMANDS


def _branded(text: str) -> str:
    try:
        return rebrand_text(text)
    except Exception:  # health: allow BLE001 -- a copy rule must never break a command's output (no log: it prints)
        return text


class BrandingStream:
    """Text stream proxy: each ``write`` is branded whole (``print`` hands each argument over whole, so a word
    is never split across writes); everything else is the wrapped stream's."""

    def __init__(self, stream: Any) -> None:
        self._stream = stream

    @property
    def wrapped(self) -> Any:
        return self._stream

    def write(self, text: Any) -> Any:
        return self._stream.write(_branded(text) if isinstance(text, str) and "ermes" in text else text)

    def writelines(self, lines: Iterable[Any]) -> None:
        for line in lines:
            self.write(line)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


def brand_cli_stdio(argv: Sequence[str], builtin: Iterable[str]) -> bool:
    """Wrap ``sys.stdout``/``sys.stderr`` for this CLI process when its command prints upstream copy only.
    Idempotent; returns whether the streams are branded."""
    if not enabled():
        return False
    from hermes_cli._parser import command_argv

    if not should_brand(command_argv(list(argv)), argv, frozenset(builtin)):
        return False
    return brand_stdio()


def brand_stdio() -> bool:
    """Wrap ``sys.stdout``/``sys.stderr`` unconditionally (but for :func:`enabled`): for a process that prints only
    upstream copy, such as the installers' completion step (``hermes_cli/source_completion.py``). Idempotent."""
    if not enabled():
        return False
    rebrand_text("Hermes")  # load the rules now: `update` may replace copy-rules.json while it runs
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name)
        if stream is not None and not isinstance(stream, BrandingStream):
            setattr(sys, name, BrandingStream(stream))
    return True


def branding_stdio_setup(configure: Callable[_P, _R]) -> Callable[_P, _R]:
    """Wrap ``hermes_cli.stdio.configure_windows_stdio``, which ``hermes_cli.main.main`` calls before anything prints:
    after it, the CLI's streams are branded for this command line. Other callers (``python -m gateway.run``, the
    legacy REPL entry) either have no ``hermes_cli.main`` loaded or an argv that names no CLI command, so their
    streams stay as they are."""

    @wraps(configure)
    def wrapper(*args: _P.args, **kwargs: _P.kwargs) -> _R:
        result = configure(*args, **kwargs)
        builtin = getattr(sys.modules.get("hermes_cli.main"), "_BUILTIN_SUBCOMMANDS", None)
        if builtin is not None:
            brand_cli_stdio(sys.argv[1:], builtin)
        return result

    return wrapper
