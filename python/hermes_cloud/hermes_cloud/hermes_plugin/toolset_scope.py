"""A session that names its toolsets gets those tools and the prompt for them, nothing of the rest of the product.

``hermes chat -t terminal,web`` (and an API session created with ``toolsets: [...]``) is a restriction. Upstream's
gateway honours it for its own toolsets, but ``hermes_cli.tools_config._enabled_plugin_toolsets`` switches every plugin
toolset on unless the platform's *saved* list "knows" it, so a ``-t`` session still carried all of Vixi's tools
(connected_api, connectors, skill_find, node_*, study_*, ui_*, workspace_*, calendar/todo/automation...) and ~70k tokens
of their schemas. With the tools came their prompt: the Connect-button rule, the capability tree, the workspace, live
card and calendar sections. Headless runs saw the model call those tools, get "no computer" / vault errors and conclude
the app it was asked to use was unreachable (bench-general round 1: AutomationBench, tau2).

Three runtime seams, each guarded (if upstream moved a name, that seam is skipped and logged; the product is unchanged):

- :func:`scope_explicit_toolsets`: ``gateway.session_policy._resolve_toolsets`` drops plugin toolsets an explicit,
  narrow pick does not name. A pick with a bundle (``hermes-cli``, ``all``) keeps upstream's behaviour, and so does every
  session without a pick (the Vixi app's chats).
- :func:`session_info_tools`: the session info plugin prompt sections receive (``agent.system_prompt
  ._plugin_session_info``) also carries the tools this session can call (``vixi_tools``: its toolset selection, deferred
  tools included, plus the tools it was built with) and whether any Vixi toolset is on (``vixi_product``).
  :func:`gate_section` renders a section only when a tool it is about is there (``SECTION_TOOLS``).
- :func:`scope_identity`: in a session with no Vixi toolset on, SOUL.md lines that tell the model how to use a Vixi tool
  it does not have (a registered tool name with ``_`` or a call ``name(``) are left out, and a heading left empty goes too.

Sessions with the Vixi toolsets on (every app chat) see byte-identical tools and prompt: the selection is unchanged, every
mapped tool is available, and the SOUL filter does not run.
"""
from __future__ import annotations

import contextvars
import dataclasses
import functools
import logging
import re
from collections.abc import Callable, Iterable, Mapping
from typing import Any

log = logging.getLogger("hermes_cloud.toolset_scope")

PRODUCT_PREFIX = "hermes_cloud"
BROAD = ("all", "*")
TOOLS_KEY = "vixi_tools"
PRODUCT_KEY = "vixi_product"
PRODUCT = "@product"   # SECTION_TOOLS entry: any Vixi toolset on
ALWAYS = "@always"     # SECTION_TOOLS entry: not about a tool (renders in every session)

# Section id -> the tools it is about (any one present renders it); "name*" is a prefix. Unlisted sections need PRODUCT.
SECTION_TOOLS: dict[str, tuple[str, ...]] = {
    "hermes-cloud.z-connections": ("connectors", "connected_api"),
    "hermes-cloud.zy-live-cards": ("ui_show", "ui_update"),
    "hermes-cloud.workspaces": ("workspace_view", "workspace_update", "workspace_create", "workspace_assign"),
    "hermes-cloud.now": ("calendar_*", "todo_*", "automation_*"),
    # The chat's approval mode ("on Auto: never ask for a yes in chat") is about the session, not a Vixi tool. Without it
    # SOUL's "sending as the user ... needs a yes first" stands alone and a -t session stops to ask before every send
    # (AutomationBench round 1: the agent asked "tell me to go ahead" instead of sending; score 0.30 -> 0.16).
    "hermes-cloud.auto-mode": (ALWAYS,),
    "hermes-cloud.plan-usage": (PRODUCT,),
    "hermes-cloud.files": ("file_inspect", "share_file", "document_create", "spreadsheet_create"),
    "hermes-cloud.zz-edu": ("study_*", "make_quiz", "make_flashcards", "make_notes", "study_plan", "grade_submissions"),
    "hermes-cloud.shopify": ("shop_context", "shopify_*"),
    "hermes-cloud.work": ("company_search", "company_answer", "report_to_owner", "propose"),
}


# --------------------------------------------------------------------------- tool selection
def is_narrow(explicit: Any) -> bool:
    """A pick of individual toolsets (no bundle like ``hermes-cli`` / ``hermes-api-server``, no ``all``)."""
    if not isinstance(explicit, (list, tuple)) or not explicit:
        return False
    return not any(str(n) in BROAD or str(n).startswith("hermes-") for n in explicit)


def narrow(enabled: Any, explicit: Any, plugin_keys: Iterable[str] = ()) -> Any:
    """``enabled`` without the plugin toolsets a narrow ``explicit`` pick does not name (same type back)."""
    if not is_narrow(explicit) or not isinstance(enabled, (set, frozenset, list, tuple)):
        return enabled
    named = {str(n) for n in explicit}
    plugins = set(plugin_keys) | {k for k in enabled if str(k).startswith(PRODUCT_PREFIX)}
    drop = {k for k in enabled if k in plugins and k not in named}
    if not drop:
        return enabled
    return type(enabled)(k for k in enabled if k not in drop)


def _plugin_keys() -> set[str]:
    try:
        from hermes_cli.tools_config import _get_plugin_toolset_keys
        return set(_get_plugin_toolset_keys())
    except Exception:  # noqa: BLE001 - our own toolsets are still recognised by prefix
        return set()


def _scoped_resolve(orig: Callable[..., Any]) -> Callable[..., Any]:
    @functools.wraps(orig)
    def resolve(params, *args, **kwargs):
        enabled = orig(params, *args, **kwargs)
        try:
            if isinstance(params, Mapping) and "toolsets" in params and is_narrow(params.get("toolsets")):
                out = narrow(enabled, params.get("toolsets"), _plugin_keys())
                if out is not enabled:
                    log.info("toolset scope: explicit pick %s leaves out %s", sorted(map(str, params["toolsets"])),
                             sorted(set(enabled) - set(out)))
                return out
        except Exception:  # noqa: BLE001 - never refuse a session over this
            log.warning("toolset scope: narrowing failed; upstream selection kept", exc_info=True)
        return enabled
    resolve._vixi_scoped = True  # type: ignore[attr-defined]
    return resolve


def scope_explicit_toolsets(done: list[str]) -> None:
    try:
        from gateway import session_policy as sp
    except Exception as exc:  # noqa: BLE001 - outside the gateway (CLI one-shots resolve -t themselves)
        log.info("toolset scope: gateway not importable (%s)", exc)
        return
    orig = getattr(sp, "_resolve_toolsets", None)
    if not callable(orig):
        log.warning("toolset scope: gateway.session_policy._resolve_toolsets not found; plugin toolsets stay on for -t")
        return
    if not getattr(orig, "_vixi_scoped", False):
        sp._resolve_toolsets = _scoped_resolve(orig)
    done.append("gateway.session_policy._resolve_toolsets")


# --------------------------------------------------------------------------- nothing it asked for is hidden
_NARROW_ASSEMBLY: "contextvars.ContextVar[bool]" = contextvars.ContextVar("vixi_narrow_assembly", default=False)


def narrow_product_free(enabled: Any) -> bool:
    """A narrow pick (see :func:`is_narrow`) with no Vixi toolset in it."""
    return is_narrow(enabled) and not any(str(t).startswith(PRODUCT_PREFIX) for t in enabled)


def _flag_narrow(orig: Callable[..., Any]) -> Callable[..., Any]:
    @functools.wraps(orig)
    def compute(enabled_toolsets=None, *args, **kwargs):
        tok = _NARROW_ASSEMBLY.set(narrow_product_free(enabled_toolsets))
        try:
            return orig(enabled_toolsets, *args, **kwargs)
        finally:
            _NARROW_ASSEMBLY.reset(tok)
    compute._vixi_scoped = True  # type: ignore[attr-defined]
    return compute


def _eager_assembly(orig: Callable[..., Any]) -> Callable[..., Any]:
    @functools.wraps(orig)
    def assemble(tool_defs, *args, **kwargs):
        try:
            cfg = kwargs.get("config")
            if _NARROW_ASSEMBLY.get() and cfg is not None and dataclasses.is_dataclass(cfg):
                # The curated "load on demand" list is for everyday chats that carry every toolset; a session that named
                # its few toolsets gets their tools directly. MCP deferral (p39) and plugin tools keep upstream's rules.
                kwargs["config"] = dataclasses.replace(cfg, defer_tools=frozenset())
        except Exception:  # noqa: BLE001 - upstream's config stays
            log.debug("toolset scope: eager assembly skipped", exc_info=True)
        return orig(tool_defs, *args, **kwargs)
    assemble._vixi_scoped = True  # type: ignore[attr-defined]
    return assemble


def eager_explicit_tools(done: list[str]) -> None:
    """In a narrow, Vixi-free session the product's curated deferral list (vision_analyze, execute_code, ...) does not
    apply: ``model_tools._compute_tool_definitions`` flags the selection, ``tools.tool_search.assemble_tool_defs`` then
    sees an empty curated list. Every other session assembles exactly as before."""
    try:
        import model_tools as mt
        from tools import tool_search as ts
    except Exception:  # noqa: BLE001 - outside the agent process
        return
    comp, asm = getattr(mt, "_compute_tool_definitions", None), getattr(ts, "assemble_tool_defs", None)
    if not callable(comp) or not callable(asm):
        log.warning("toolset scope: tool assembly seams not found; curated deferral stays in -t sessions")
        return
    if not getattr(comp, "_vixi_scoped", False):
        mt._compute_tool_definitions = _flag_narrow(comp)
    if not getattr(asm, "_vixi_scoped", False):
        ts.assemble_tool_defs = _eager_assembly(asm)
    done.append("model_tools._compute_tool_definitions+tools.tool_search.assemble_tool_defs")


# --------------------------------------------------------------------------- what a session can call
def available_tools(agent: Any) -> set[str] | None:
    """Tools this session can call: its toolset selection (deferred ones included) plus the tools it was built with.
    None when unknown (then nothing is gated)."""
    names = {str(n) for n in (getattr(agent, "valid_tool_names", None) or ())}
    enabled = getattr(agent, "enabled_toolsets", None)
    if enabled is None:
        return None   # no selection: every toolset
    try:
        from model_tools import _select_tool_names
        names |= set(_select_tool_names(list(enabled), getattr(agent, "disabled_toolsets", None), True))
    except Exception:  # noqa: BLE001
        return None
    return names


def product_on(agent: Any) -> bool | None:
    enabled = getattr(agent, "enabled_toolsets", None)
    if enabled is None:
        return None
    return any(str(t).startswith(PRODUCT_PREFIX) or str(t) in BROAD or str(t).startswith("hermes-") for t in enabled)


def _with_tools(orig: Callable[..., dict]) -> Callable[..., dict]:
    @functools.wraps(orig)
    def session_info(agent, *args, **kwargs):
        info = orig(agent, *args, **kwargs)
        try:
            names, on = available_tools(agent), product_on(agent)
            if names is not None and on is not None and isinstance(info, dict):
                info[TOOLS_KEY] = ",".join(sorted(names))
                info[PRODUCT_KEY] = "1" if on else "0"
        except Exception:  # noqa: BLE001 - sections then render as before
            log.debug("toolset scope: session tools unknown", exc_info=True)
        return info
    session_info._vixi_tools = True  # type: ignore[attr-defined]
    return session_info


def session_info_tools(done: list[str]) -> None:
    try:
        from agent import system_prompt as sp
    except Exception:  # noqa: BLE001
        return
    orig = getattr(sp, "_plugin_session_info", None)
    if not callable(orig):
        log.warning("toolset scope: agent.system_prompt._plugin_session_info not found; sections not gated")
        return
    if not getattr(orig, "_vixi_tools", False):
        sp._plugin_session_info = _with_tools(orig)
    done.append("agent.system_prompt._plugin_session_info")


def needs_met(need: Iterable[str], names: set[str], product: bool) -> bool:
    for n in need:
        if n == ALWAYS:
            return True
        if n == PRODUCT:
            if product:
                return True
        elif n.endswith("*"):
            if any(t.startswith(n[:-1]) for t in names):
                return True
        elif n in names:
            return True
    return False


def section_allowed(section_id: str, info: Mapping[str, Any] | None) -> bool:
    """False only when the session info says which tools there are and none the section is about is among them."""
    if not isinstance(info, Mapping) or TOOLS_KEY not in info:
        return True
    names = {t for t in str(info.get(TOOLS_KEY) or "").split(",") if t}
    product = str(info.get(PRODUCT_KEY) or "") == "1"
    return needs_met(SECTION_TOOLS.get(section_id, (PRODUCT,)), names, product)


_PREFIX_MENTION = re.compile(r"\b([a-z][a-z0-9]*_[a-z0-9_]*)\*")
_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def drop_absent_mentions(text: str, names: set[str]) -> str:
    """Sentences naming a tool family (``user_browser_*``) the session has none of are left out."""
    def ok(sentence: str) -> bool:
        return all(any(t.startswith(p) for t in names) for p in _PREFIX_MENTION.findall(sentence))
    return "\n".join(" ".join(x for x in _SENTENCE.split(line) if ok(x)) for line in text.split("\n")).strip()


def gate_section(section_id: str, content: Any) -> Any:
    """``content`` (a string, or upstream's ``callable(session_info)``) rendered only when :func:`section_allowed`.
    An always-on section in a session without the Vixi toolsets loses the sentences about tools it lacks."""
    def render(info: Mapping[str, Any]) -> Any:
        if not section_allowed(section_id, info):
            return ""
        out = content(info) if callable(content) else content
        if (isinstance(out, str) and isinstance(info, Mapping) and TOOLS_KEY in info
                and str(info.get(PRODUCT_KEY) or "") != "1" and ALWAYS in SECTION_TOOLS.get(section_id, ())):
            out = drop_absent_mentions(out, {t for t in str(info.get(TOOLS_KEY) or "").split(",") if t})
        return out
    render._vixi_section = section_id  # type: ignore[attr-defined]
    return render


# --------------------------------------------------------------------------- SOUL.md in a session without Vixi's tools
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(\(|\s+[a-z_]+=)?")


def tool_mentions(line: str, registered: set[str]) -> set[str]:
    """Registered tool names the line uses as a tool: a name with ``_``, a call ``name(`` or ``name arg=...``. A plain
    word that happens to be a tool name ("graph", "memory") is prose."""
    out = set()
    for m in _IDENT.finditer(line):
        word = m.group(0)[: m.end(0) - m.start(0) - len(m.group(1) or "")]
        if word in registered and ("_" in word or m.group(1)):
            out.add(word)
    return out


def filter_soul(text: str, available: set[str], registered: set[str]) -> str:
    """SOUL.md without the lines whose every named tool is unavailable; headings left with no body go too."""
    kept: list[str] = []
    for line in text.split("\n"):
        named = tool_mentions(line, registered)
        if named and not (named & available):
            continue
        kept.append(line)
    out: list[str] = []
    for i, line in enumerate(kept):   # a heading followed only by blank lines up to the next heading / the end
        if line.startswith("#"):
            rest = kept[i + 1:]
            nxt = next((j for j, x in enumerate(rest) if x.startswith("#")), len(rest))
            if not any(x.strip() for x in rest[:nxt]):
                continue
        out.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def _ablation_tools() -> frozenset[str]:
    try:
        from . import ablation
        return ablation.dropped_tools()
    except Exception:  # noqa: BLE001
        return frozenset()


def drop_tool_lines(text: str, gone: Iterable[str]) -> str:
    """SOUL.md without any line that uses one of the ``gone`` tools as a tool (benchmark ablations); empty headings go too."""
    names = set(gone)
    kept = [line for line in text.split("\n") if not tool_mentions(line, names)]
    return filter_soul("\n".join(kept), set(), set())


def _registered() -> set[str]:
    try:
        from tools.registry import registry
        for attr in ("get_all_tool_names", "all_tool_names", "tool_names"):
            fn = getattr(registry, attr, None)
            if callable(fn):
                return {str(n) for n in fn()}
        tools = getattr(registry, "_tools", None) or getattr(registry, "tools", None)
        return {str(n) for n in tools} if tools else set()
    except Exception:  # noqa: BLE001
        return set()


def _scoped_identity(orig: Callable[..., tuple]) -> Callable[..., tuple]:
    @functools.wraps(orig)
    def identity_parts(agent, *args, **kwargs):
        parts, soul = orig(agent, *args, **kwargs)
        try:
            if soul and parts and isinstance(parts[0], str) and product_on(agent) is False:
                names, reg = available_tools(agent), _registered()
                if names is not None and reg:
                    parts = [filter_soul(parts[0], names, reg), *parts[1:]]
            gone = _ablation_tools()
            if soul and parts and isinstance(parts[0], str) and gone:
                # Benchmark ablation (docs/benchmarks/ABLATIONS.md): SOUL.md lines that teach a removed tool go too.
                parts = [drop_tool_lines(parts[0], gone), *parts[1:]]
        except Exception:  # noqa: BLE001 - SOUL.md stays whole
            log.debug("toolset scope: SOUL filter skipped", exc_info=True)
        return parts, soul
    identity_parts._vixi_scoped = True  # type: ignore[attr-defined]
    return identity_parts


def scope_identity(done: list[str]) -> None:
    try:
        from agent import system_prompt as sp
    except Exception:  # noqa: BLE001
        return
    orig = getattr(sp, "_identity_parts", None)
    if not callable(orig):
        log.warning("toolset scope: agent.system_prompt._identity_parts not found; SOUL.md left whole")
        return
    if not getattr(orig, "_vixi_scoped", False):
        sp._identity_parts = _scoped_identity(orig)
    done.append("agent.system_prompt._identity_parts")


def apply() -> list[str]:
    done: list[str] = []
    for seam in (scope_explicit_toolsets, session_info_tools, scope_identity, eager_explicit_tools):
        try:
            seam(done)
        except Exception:  # noqa: BLE001
            log.warning("toolset scope: %s not applied", seam.__name__, exc_info=True)
    if done:
        log.info("toolset scope applied: %s", ", ".join(done))
    return done
