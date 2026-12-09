"""Vixi copy rules for the Python backend: the renderer's rule set (vixi/brand/copy-rules.json), ported.

Applied only to text upstream wrote for people to read: the bundled locale catalogs (gateway replies,
CLI and TUI copy), the agent's prompt prose, core tool descriptions, print/prompt helpers, platform
cards. Never to identifiers, paths, env vars, config keys, wire values or log-parsing strings, and
never to text a user, a model or a third party (MCP servers, plugins) wrote.

Upstream modules opt in from one marked line each (vixi/UPSTREAM-EDITS.md), through these helpers:

- ``rebrand_catalog``: a flat locale catalog (``agent.i18n``)
- ``rebrand_names``: module prose constants, and functions whose return value is prose
- ``rebrand_call_args``: functions whose string arguments are prose (``print_info(text)``)
- ``rebrand_fields``: prose attributes of a record (a platform registry entry)
- ``rebrand_schema``: a core tool's JSON schema descriptions
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping
from functools import cache, lru_cache, wraps
from pathlib import Path
from typing import Any, TypeVar

RULES_FILE = Path(__file__).resolve().parents[1] / "brand" / "copy-rules.json"

PRODUCT = "Vixi"
MAKER = "Vixi AI"
DOCS_URL = "https://tavix.dev/docs"
# The desktop app registers only this URL scheme (apps/desktop/electron/main.ts HERMES_PROTOCOL).
DESKTOP_SCHEME = "vixi"

# JavaScript's \w and \b are ASCII; re.ASCII makes Python agree with the renderer.
_FLAGS = re.ASCII
# Fast path: text with none of these is never changed (lowercase "hermes" for command examples and the log tag;
# "Nous" for the maker line, the dashboard's Nous theme name and a provider named in a log line).
_QUICK = re.compile("Hermes|Nous|nousresearch|hermes")
# One row of a box drawn with "│" borders (setup banners): a shorter name must not pull the border in.
_BOX_ROW = re.compile(r"^(\s*│)(.*?)(\s*│\s*)$")
# Keyword arguments of print/prompt helpers that carry prose (never ``default=``: that is a value).
_PROSE_KWARGS = frozenset({"text", "question", "description", "title"})

F = TypeVar("F", bound=Callable[..., Any])


@lru_cache(maxsize=1)
def _rule_set() -> dict[str, Any]:
    return json.loads(RULES_FILE.read_text(encoding="utf-8"))


# The groups Python copy applies, and the ones log text adds (vixi/backend/logs.py): the ``[hermes]`` line
# tag, and a bare "Nous" (the provider) said as "Nous Portal".
PYTHON_SCOPES = ("all", "python")
LOG_SCOPES = ("all", "python", "logs")


@cache
def _rules(scopes: tuple[str, ...] = PYTHON_SCOPES) -> tuple[tuple[re.Pattern[str], str], ...]:
    """The groups in ``scopes``, in file order: by default ``all`` and ``python`` (the ``renderer`` groups reword
    Nous's account copy in the app; the Python side still names Nous Portal as a third-party provider)."""
    pairs = [rule for group in _rule_set()["groups"] if group["scope"] in scopes for rule in group["rules"]]
    return tuple((re.compile(pattern, _FLAGS), replacement) for pattern, replacement in pairs)


@lru_cache(maxsize=1)
def catalog_official() -> tuple[frozenset[str], frozenset[str]]:
    """(sources, maintainers) that mark a catalog entry as the product's own (copy-rules.json ``catalog_official``)."""
    spec = _rule_set()["catalog_official"]
    return frozenset(spec["sources"]), frozenset(spec["maintainers"])


@lru_cache(maxsize=1)
def _kept_literals() -> frozenset[str]:
    return frozenset(_rule_set()["kept_literals"]["values"])


def rebrand_text(text: str, *, scopes: tuple[str, ...] = PYTHON_SCOPES) -> str:
    """Apply the brand rules to one piece of user-visible text (a whole kept literal stays as it is).
    ``scopes`` picks the rule groups: the dashboard's data layer (vixi/backend/dashboard_copy.py) and log text
    (vixi/backend/logs.py, ``LOG_SCOPES``) add their own."""
    if not isinstance(text, str) or not _QUICK.search(text) or text in _kept_literals():
        return text
    original = text
    for pattern, replacement in _rules(scopes):
        # Replacements are literals: no backreference syntax on either side of the shared rules.
        text = pattern.sub(lambda _m, r=replacement: r, text)
    if "\n" not in original and len(text) < len(original) and _BOX_ROW.match(original):
        left, body, right = _BOX_ROW.match(text).groups()  # type: ignore[union-attr]
        text = left + body + " " * (len(original) - len(text)) + right
    elif "hermes" in original and len(text) < len(original):
        text = _realign_command_rows(original, text)
    return text


# A help-table row: a command example, then a gap of 2+ spaces, then its description.
_COMMAND_ROW_GAP = re.compile(r"(?<=\S)( {2,})(?=\S)")


def _realign_command_rows(original: str, text: str) -> str:
    """Keep the description column of example tables (``hermes chat   Start…``) where it was: each line
    that got shorter when ``hermes`` became ``vixi`` gets the difference back in its first wide gap."""
    old_lines, new_lines = original.split("\n"), text.split("\n")
    if len(old_lines) != len(new_lines):
        return text
    out = []
    for old, new in zip(old_lines, new_lines, strict=True):
        short = len(old) - len(new)
        # The gap after the command, not one before it (`Pause it:     vixi curator pause` keeps its label column).
        if 0 < short and new.count("vixi") > old.count("vixi") and (
                gap := _COMMAND_ROW_GAP.search(new, new.find("vixi"))):
            new = new[:gap.end()] + " " * short + new[gap.end():]
        out.append(new)
    return "\n".join(out)


# The CLI parser's prog ("hermes", "hermes gateway") where argparse prints it: the usage line and an error's prefix.
_USAGE_PROG = re.compile(r"^usage: hermes(?= |$)")
_ERROR_PROG = re.compile(r"^hermes(?=: )", re.MULTILINE)


def rebrand_argparse(text: str) -> str:
    """Brand what the CLI's argparse prints (a help page, a usage block, an error): :func:`rebrand_text`, plus
    the prog where argparse puts it. ``usage: hermes`` becomes ``usage: vixi`` with its wrapped lines moved left
    by the difference (argparse indents them under the prog), and ``hermes: error: …`` says ``vixi:``."""
    if not isinstance(text, str) or "hermes" not in text:
        return rebrand_text(text)
    lines, out, in_usage = text.split("\n"), [], False
    for line in lines:
        if _USAGE_PROG.match(line):
            line, in_usage = _USAGE_PROG.sub("usage: vixi", line), True
        elif in_usage and line.startswith("  ") and line.strip():
            line = line[2:]
        else:
            in_usage = False
        out.append(line)
    return rebrand_text(_ERROR_PROG.sub("vixi", "\n".join(out)))


# "Hermes Agent" / "Hermes Desktop" / "Hermes desktop": phrases that can only mean the product.
_PRODUCT_PHRASES = (
    (re.compile(r"\bHermes (?:Agent|Desktop)\b"), PRODUCT),
    (re.compile(r"\bHermes desktop\b"), f"{PRODUCT} desktop"),
)


def rebrand_product_phrases(text: str) -> str:
    """Rename only the product phrases in text that may also carry other data (a tool error can quote a
    file name or an exception: "Hermes.md" stays). Use :func:`rebrand_text` for text upstream wrote whole."""
    if not isinstance(text, str) or "Hermes" not in text:
        return text
    for pattern, replacement in _PRODUCT_PHRASES:
        text = pattern.sub(replacement, text)
    return text


@lru_cache(maxsize=1)
def _dropped_catalog_keys() -> frozenset[str]:
    return frozenset(_rule_set()["catalog_dropped_keys"]["values"])


def rebrand_catalog(catalog: Mapping[str, str]) -> dict[str, str]:
    """A flat ``{dotted.key: text}`` locale catalog with every value rebranded (keys are identifiers).

    Keys listed in ``catalog_dropped_keys`` (the terminal UI's translated Hermes taglines) are left out,
    so the terminal UI shows its own branded English for them."""
    dropped = _dropped_catalog_keys()
    from vixi.backend.diagnostics import catalog_overrides  # the gateway's /debug hints without `--nous`

    return catalog_overrides({key: rebrand_text(value) for key, value in catalog.items() if key not in dropped})


def rebrand_value(value: Any) -> Any:
    """Rebrand a prose constant: a string, or a dict/tuple/list of them (dict keys are kept)."""
    if isinstance(value, str):
        return rebrand_text(value)
    if isinstance(value, dict):
        return {key: rebrand_value(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return type(value)(rebrand_value(item) for item in value)
    return value


def rebrand_schema(schema: Any) -> Any:
    """Rebrand every ``description`` of a JSON schema (a tool's) IN PLACE and return it.

    In place, because a tool module may keep and later edit its schema dict. Names, enums and defaults
    are never touched.
    """
    if isinstance(schema, dict):
        for key, value in schema.items():
            if key == "description" and isinstance(value, str):
                branded = rebrand_text(value)
                if branded != value:
                    schema[key] = branded
            else:
                rebrand_schema(value)
    elif isinstance(schema, list):
        for item in schema:
            rebrand_schema(item)
    return schema


def rebrand_schema_rewriters(table: Mapping[str, Callable[..., Any]]) -> dict[str, Callable[..., Any]]:
    """Wrap a ``{tool name: rewriter}`` table (``tools.schemas``) so each rewritten core tool definition
    comes out with branded descriptions (:func:`rebrand_schema`); a dropped tool (``None``) stays dropped."""

    def wrap(fn: Callable[..., Any]) -> Callable[..., Any]:
        @wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            return rebrand_schema(fn(*args, **kwargs))

        return wrapper

    return {name: wrap(fn) for name, fn in table.items()}


def rebranded(fn: F) -> F:
    """Wrap an upstream function that returns prose (a string, or a list of them): its output is branded."""

    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        return rebrand_value(fn(*args, **kwargs))

    return wrapper  # type: ignore[return-value]


def rebranding_args(fn: F) -> F:
    """Wrap an upstream function that is handed prose (``print_info(text)``): positional strings and the
    prose keywords are branded before the call; other keywords (``default=``) are values, kept."""

    @wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        prose = {k: rebrand_text(v) for k, v in kwargs.items() if k in _PROSE_KWARGS and isinstance(v, str)}
        return fn(*(rebrand_text(a) if isinstance(a, str) else a for a in args), **{**kwargs, **prose})

    return wrapper  # type: ignore[return-value]


def _require(namespace: dict[str, Any], name: str) -> Any:
    if name not in namespace:
        raise KeyError(f"vixi brand: {name!r} not found (upstream renamed it; update the vixi call site)")
    return namespace[name]


def rebrand_names(namespace: dict[str, Any], names: tuple[str, ...]) -> None:
    """Rebrand named prose constants, and wrap named prose-returning functions, of an upstream module.

    Called once at the end of the module (``rebrand_names(globals(), (...))``), so every importer sees
    the branded values. A missing name raises: upstream renamed it, and the brand must not lapse quietly.
    """
    for name in names:
        value = _require(namespace, name)
        namespace[name] = rebranded(value) if callable(value) else rebrand_value(value)


def rebrand_call_args(namespace: dict[str, Any], names: tuple[str, ...]) -> None:
    """Wrap named upstream functions that are handed prose (see :func:`rebranding_args`): print and
    prompt helpers, command-table builders. A missing name raises, as in :func:`rebrand_names`."""
    for name in names:
        namespace[name] = rebranding_args(_require(namespace, name))


def rebrand_phrases_in_output(namespace: dict[str, Any], names: tuple[str, ...]) -> None:
    """Wrap named upstream functions whose string result mixes product copy with data (a tool error that
    quotes a command or a path): only the product phrases are renamed (:func:`rebrand_product_phrases`)."""
    for name in names:
        fn = _require(namespace, name)

        @wraps(fn)
        def wrapper(*args: Any, _fn: Callable[..., Any] = fn, **kwargs: Any) -> Any:
            return rebrand_product_phrases(_fn(*args, **kwargs))

        namespace[name] = wrapper


def rebrand_fields(obj: Any, names: tuple[str, ...]) -> None:
    """Rebrand the named prose attributes of a mutable record in place (a platform registry entry)."""
    for name in names:
        value = getattr(obj, name)
        branded = rebrand_value(value)
        if branded != value:
            setattr(obj, name, branded)
