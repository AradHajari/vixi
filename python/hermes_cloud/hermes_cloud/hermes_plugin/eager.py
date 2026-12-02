"""The plugin tools that stay in every request instead of behind tool_search (docs/qa/2026-10-29/fixes/deferred-tools-eager.md).

Upstream defers every plugin tool unless its name is in ``toolsets._HERMES_CORE_TOOLS``, and a name in
``tools.tool_search.defer`` is deferred even when it is core, so ``config_init.DEFERRED_TOOLS`` must never name one of
these (tests/test_eager_tools.py). A deferred tool the model calls by name anyway still runs: the image routes it through
the ``tool_call`` bridge (images/hermes-user/patches/p05_deferred_direct_call.py). Stdlib only.

``NAMED_TOOLS`` is a third tier between the two (docs/qa/2026-10-29/tree/rounds/round-3.md, R3-C2): deferred tools that
make something text cannot (a playable card, an image, a file, a reminder), each named with a few words at the end of
the tool_search description (patch p07: ``tools.tool_search.VIXI_NAMED_TOOLS``). The list is static, so it sits in the
cached tools block and is the same for every user; upstream's full catalog listing stays off (config_init.py). The model
routes to tools it can see named: naming chart_create only in SOUL.md's prose did not work.
"""
from __future__ import annotations

from collections.abc import Iterable

EAGER_TOOLS: tuple[str, ...] = (
    # files: attachments in, documents out, every file the user gets
    "file_inspect", "share_file", "node_put_file", "document_create", "spreadsheet_create",
    # the capability tree
    "skill_find",
    # accounts the user connected; the browser hand-off card
    "connected_api", "browser_handoff",
    # live cards: showing or updating one never needs a tool_search first
    "ui_show", "ui_update",
    # payments: entry point stays eager; status/complete/cancel are named and called by name after request_payment
    "request_payment",
    # Work: every task needs these (a missing report ends a workflow step as no_report); hot-registered with the org
    "report_to_owner", "company_answer",
    # swarms (docs/SWARM.md §4): multi-device and 3+ page parallel work
    "delegate_task",
    # coding (docs/CODING.md): map a big file before reading ranges; undo last change ("undo that" misses when deferred)
    "code_outline", "file_changes",
    # coding agents on the user's computer: deferred, the model announced "handing it to Claude Code now" without the call (prod 2026-12-02)
    "code_delegate",
    # undo of share_file(public): "stop sharing my links" in a new chat carries no tool word
    "file_links",
    # shopping (docs/SHOPPING.md): "which should I buy?" ranked in prose when deferred (staging eval 2026-11-09)
    "shop_rank",
    # weather (F5): fetched wttr.in via web tools when deferred (e2e 2026-11-19)
    "weather",
)


# (tool names, a few words); grouped to keep the static tool_search tail compact.
NAMED_TOOLS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("make_quiz", "make_flashcards", "make_notes", "study_plan"), "study cards: quiz, flashcards, notes, plan"),
    (("grade_submissions", "study_set_create"), "grade student work; create study set"),
    (("graph", "plot", "chart_create"), "chat graph, graph image, chart image"),
    (("file_convert", "office_edit"), "convert files; edit Office files in place"),
    (("execute_code", "github_git"), "run Python; clone or push GitHub"),
    (("automation_create", "automation_list"), "reminders, recurring or conditional tasks"),
    (("calendar_events", "calendar_find_time", "calendar_create_event"), "read or manage user's calendars"),
    (("todo_add", "todo_view", "todo_suggest"), "read, add or suggest user's to-dos"),
    (("agent_manage",), "user's always-on personal agents"),
    (("board_read", "board_post", "claim", "handoff", "send_to"), "helpers' shared board and mail"),
    (("sessions_list", "session_send", "session_watch", "session_search"), "other chats and past chat search"),
    (("workspace_create", "workspace_update", "workspace_view", "workspace_assign"), "ongoing workspaces (course or project)"),
    (("wake_me", "run_save_workflow"), "resume chat later; save workflow"),
    (("nodes_list",), "user's paired computers (files, apps, shell)"),
    (("user_browser_open", "user_browser_tabs", "user_browser_scroll", "user_browser_downloads"),
     "user's own browser tabs and logins"),
    (("connectors", "telegram_bot_pair"), "connect app accounts; pair Telegram bot"),
    (("maps",), "places, directions, drive times"),
    (("repo_map", "file_digest", "code_run"), "repo map, file digest, follow a coding agent run"),
    (("marketplace_search", "deals", "shop_check"), "used listings near user; deal tracker; check shop links/prices"),
    (("media_search", "media_get"), "find or play media legally"),
    (("skill_edit",), "create, edit or delete skills"),
    (("payment_status", "complete_payment", "cancel_payment"), "check, finish or cancel payment"),
)
NAMED_HEADER = "\n\nThese run when called by name, no search: "

def named_names(named: Iterable[tuple[tuple[str, ...], str]] = NAMED_TOOLS) -> list[str]:
    return [n for names, _ in named for n in names]


def named_listing(named: Iterable[tuple[tuple[str, ...], str]] = NAMED_TOOLS) -> str:
    return NAMED_HEADER + "; ".join(f"{', '.join(names)}: {d}" for names, d in named) + "."


def apply_named(named: Iterable[tuple[tuple[str, ...], str]] = NAMED_TOOLS) -> None:
    """Sets the named list into upstream's tool_search description (patch p07). Without the patch nothing changes."""
    try:
        from tools import tool_search
        if hasattr(tool_search, "VIXI_NAMED_TOOLS"):
            tool_search.VIXI_NAMED_TOOLS = named_listing(named)
    except Exception:  # noqa: BLE001 - outside the gateway, or an upstream without p07
        pass


def apply(names: Iterable[str] = EAGER_TOOLS) -> None:
    """Adds ``names`` to upstream's core list once (idempotent). Upstream still filters the list by registration and
    check_fn, so a tool that is not available this session does not appear."""
    try:
        import toolsets
        core = toolsets._HERMES_CORE_TOOLS  # noqa: SLF001 - upstream has no public hook for plugin tools
        core.extend(n for n in dict.fromkeys(names) if n not in core)
    except Exception:  # noqa: BLE001 - worst case a tool stays deferred, and a direct call is routed through tool_call
        pass


# --------------------------------------------------------------------------- R4-C4: core schema diet
# Upstream's terminal and search_files are the two largest schemas in every request (~5k chars together) and carry
# generic prose (macOS TCC notes, local-backend details). Shorter descriptions, same argument names, types, enums,
# defaults and required lists; the rules that keep a turn safe stay (never background a sleep or polling loop,
# process_manage for jobs, outliving the chat only when the user asks, file tools instead of shell text tools).
TERMINAL_DESCRIPTION = (
    "Run shell commands (backend: your environment section); the working directory, files and exported variables "
    "persist between calls. Use read_file, search_files, patch and write_file instead of cat/grep/find/sed/echo. Long "
    "output is saved to a file; never pipe through head/tail. Trust the result's \"cwd\". Long work (install, build, "
    "tests, download, data job: over ~1 min) runs with background=true, notify=true while you go on with the rest of the "
    "task: its exit arrives as a message (also mid-turn). Never background a sleep or polling loop, nor sleep or poll "
    "to watch a job; process_manage wait (pattern= stops at a line) only when blocked on its result.")
TERMINAL_PARAMS = {
    "command": "Shell command.",
    "background": "Keep running after this call; returns a session_id.",
    "timeout": ("Max seconds (default 180, foreground max {fg}). Still running then: moved to the background, not "
                "killed; you get its session_id and a message when it exits (do not re-run)."),
    "workdir": "Absolute working directory, this command only.",
    "pty": "With background: pseudo-terminal for interactive CLIs (process_manage write/submit).",
    "notify": ("With background: true = message on exit (anything that ends); ['text'] = message when a line contains "
               "it (a server's ready line)."),
    "heartbeat": "With background: notify every N s (min 60) with new output; 0 = off.",
    "persist_on_release": "With background: survive session end. Only when the user explicitly wants the job to outlive the conversation.",
}
SEARCH_FILES_DESCRIPTION = (
    "Search inside files (target='content', regex) or find files by name (target='files', glob like '*.py'); use it "
    "instead of grep/rg/find/ls in terminal. E.g. search_files(pattern='TODO', file_glob='*.py').")
SEARCH_FILES_PARAMS = {
    "pattern": "Regex (content) or glob (files).",
    "target": "'content' or 'files'.",
    "path": "Where to search (default: current directory).",
    "file_glob": "Content: only files matching this glob.",
    "limit": "Max results (default 50).",
    "offset": "Skip N results (paging).",
    "order": "Files: 'discovery' (fast) or 'modified' (newest first, slower).",
    "output_mode": "Content: matching lines, 'files_only' or 'count'.",
    "context": "Content: lines around each match.",
}


def _diet_one(name: str, description: str, params: dict[str, str], module: str = "", attr: str = "") -> bool:
    """Edit the schema dict in place: upstream's module-level schema (the registry keeps a reference to it, and the
    plugin may load before upstream imports the tool), else the registry entry's."""
    schema = None
    if module:
        try:
            import importlib
            schema = getattr(importlib.import_module(module), attr, None)
        except Exception:  # noqa: BLE001 - outside the gateway, or upstream moved it
            schema = None
    if not isinstance(schema, dict) or schema.get("name") != name:
        try:
            from tools.registry import registry
            schema = getattr(registry.get_entry(name), "schema", None)
        except Exception:  # noqa: BLE001
            return False
    props = ((schema or {}).get("parameters") or {}).get("properties") if isinstance(schema, dict) else None
    if not isinstance(props, dict):
        return False
    schema["description"] = description
    for key, text in params.items():
        spec = props.get(key)
        if isinstance(spec, dict) and isinstance(spec.get("description"), str):
            if "{fg}" in text:
                import re
                m = re.search(r"foreground max (\d+)", spec["description"])
                if not m:
                    continue                    # upstream changed the limit's wording: keep its text
                text = text.format(fg=m.group(1))
            spec["description"] = text
    return True


def diet() -> list[str]:
    """Shorter terminal and search_files schemas, in place in upstream's registry (static per image, so the cached
    prefix stays one variant). Returns the tools changed; an unknown upstream shape leaves that tool untouched."""
    done = []
    for name, desc, params, mod, attr in (
            ("terminal", TERMINAL_DESCRIPTION, TERMINAL_PARAMS, "tools.terminal_tool", "TERMINAL_SCHEMA"),
            ("search_files", SEARCH_FILES_DESCRIPTION, SEARCH_FILES_PARAMS, "tools.file_tools", "SEARCH_FILES_SCHEMA")):
        if _diet_one(name, desc, params, mod, attr):
            done.append(name)
    return done
