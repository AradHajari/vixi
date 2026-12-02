"""Hermes plugin ``hermes-cloud`` (copied to ``$HERMES_HOME/plugins/hermes-cloud`` at every boot).

Tools exposed to the model (toolset hermes_cloud):
- ``request_credential(service, fields, reason, scope, site)`` -> ``{status, secret_ref}`` (never values); with ``site``
  it is a website login saved into Saved site logins and filled with browser_vault (site_logins.py)
- ``browser_handoff(message, tab)``: hands the cloud-browser tab to the user (sign-in, 2FA, "leave it open for me");
  the browser outlives the turn (browser_linger.py) and browser_* results flag login walls (browser.py)
- ``hermes_cloud_hold_awake(minutes, reason)`` -> keeps the instance awake (B4 ``pinnedAwakeUntil``)
- ``connected_api(connection, method, path, query, body)`` -> calls a connected account's API (token stays in-process)
- Calendar / Todos / Automations (docs/TIME.md; calendar.py, todos.py, automations.py, time_approvals.py, time_common.py):
  ``calendar_*``, ``todo_view`` / ``todo_add`` / ``todo_update`` / ``todo_complete`` / ``todo_delete`` / ``todo_suggest`` /
  ``todo_plan_day``, ``automation_*``
- Personal agents (docs/AGENTS.md §5; agents.py): ``agent_manage`` (one tool: list, create, update, pause, resume, delete,
  run, remember, activity); work for an agent is ``todo_add`` + ``agent``, a routine ``automation_create`` + ``agent``
- toolset hermes_cloud_nodes (B8 ``node:<id>`` targets): ``nodes_list``, ``node_run``, ``node_read_file``,
  ``node_write_file``, ``node_list_files`` (computers only: browser-only nodes are left out), ``computer_use``
  (only while a node advertises the cap)
- toolset hermes_cloud_browser (browser.py; docs/BROWSER.md): ``user_browser_tabs``, ``_open``, ``_close``,
  ``_activate``, ``_navigate``, ``_snapshot``, ``_text``, ``_click``, ``_type``, ``_press``, ``_select``, ``_scroll``,
  ``_screenshot`` (native image), ``_evaluate``, ``_wait``: the user's own signed-in Chrome / Safari
- toolset hermes_cloud_whatsapp: ``whatsapp_chats``, ``whatsapp_read``, ``whatsapp_find_contact``, ``whatsapp_send``
- toolset hermes_cloud_telegram: ``telegram_chats``, ``telegram_read``, ``telegram_find_contact``, ``telegram_send``
- ``telegram_bot_pair(code)`` (toolset hermes_cloud): pairs the owner with their Telegram bot
- payments (toolset hermes_cloud, payments.py; docs/PAYMENTS.md "Payment routes"): ``request_payment(merchant,
  merchant_domain, purpose, amount, currency, items, network_business_profile + acp_checkout_url | duffel_offer_id
  + duffel_passengers | merchant_account + saved_method)`` (blocks until the user approves a route in their app,
  then pays through exactly that route: card network token to the seller's ACP checkout, Duffel balance order, or
  hands back to the model for the user's merchant account), ``payment_status``, ``complete_payment`` (merchant
  account route), ``cancel_payment`` -> whitelisted summary only (status, amount, route, reference, receipt URL;
  never card data, tokens or processor secrets)
- files (toolset hermes_cloud, files.py; docs/FILES.md): ``file_inspect`` (text + images of any file into the
  model's context), ``file_convert``, ``document_create``, ``spreadsheet_create``, ``archive``, ``share_file``
  (hands a file to the user as a chat card) and the system prompt section ``hermes-cloud.files``
- media finder (toolset hermes_cloud_media, media.py; docs/MEDIA.md; staging only): ``media_search``, ``media_get``,
  ``media_status``, ``media_cancel``, ``media_list``
- education (toolset hermes_cloud_edu, edu.py; docs/education/CONTRACT.md §5): ``study_set_create``, ``study_search``,
  ``make_notes``, ``make_flashcards``, ``make_quiz``, ``study_plan``, ``graph``, ``plot``, ``solve_math``,
  ``export_pdf``, ``class_list``, ``class_insights``, ``assignment_create``, ``grade_submissions``, ``teacher_doc``,
  ``audio_recap``; the system prompt section ``hermes-cloud.edu`` and the Socratic guard (``transform_llm_output``)
- live cards (toolset hermes_cloud, ui.py; schema vixi-ui/1 in packages/protocol/src/genui.ts): ``ui_show(spec)``,
  ``ui_update(card_id, patch | spec, state?, tone?)`` -> ``{card_id, version, spec}``; the prompt section
  ``hermes-cloud.zy-live-cards``, the tap check (ui.pre_llm_call, run by the plugin's one ``pre_llm_call``: stale-version
  note, one-shot consent of a hold-confirmed action, honoured by approvals.pre_tool_call) and the Telegram/WhatsApp text + numbered options
  (messaging.py ``transform_llm_output`` / ``pre_gateway_dispatch``)
- ``skill_find(query, path, k)`` / ``skill_edit(action, path, ...)`` (skills.py): browse, search and edit the capability
  tree; prompt_shape.py puts its branch index into the system prompt in place of upstream's skill list
- ``skill_tool(action=create|update|run, path, ...)`` (skill_tools.py; deferred): code the agent saves as a tool leaf,
  reviewed (static scan + Fast-model review) and run in a sandbox (skill_sandbox.py); docs/SKILLS-REGISTRY.md
- system prompt section ``hermes-cloud.z-connections``: what is connected, the tool and the leaf for each (prompt.py);
  connectors.pre_llm_call (in the same plugin ``pre_llm_call``) continues a task after a Connect card and notes a
  connection change mid-chat
- Shopify Store Ops (toolset hermes_cloud_shopify, shopify.py; docs/SHOPIFY.md): ``shop_context``,
  ``shopify_store_overview``, ``shopify_graphql_query``, ``shopify_graphql_mutation`` (confirm_shop + reason; the owner's
  approval happens in control), ``shopify_bulk_query``, ``version_history``, ``version_show``, ``version_restore``,
  ``coding_agents_status``, ``coding_task_delegate``, ``coding_task_status``, ``coding_task_cancel``; and the prompt
  section ``hermes-cloud.shopify`` (stores, approval mode, coding agent connected). ``connected_api`` refuses shopify.
- Vixi AI for Work (registered whenever the instance user is in an org, and kept in sync while it runs): toolset hermes_cloud_work (work.py: ``company_search``,
  ``company_answer``, ``remember``, ``recall``, ``request_access``, ``create_task_for``, ``report_to_owner``,
  ``propose``), the org policy / shadow / taint hooks (policy.py, risk.py) and prompt section ``hermes-cloud.work``

- workspaces (toolset hermes_cloud, workspaces.py; docs/handoffs/workspaces-contract.md B): ``workspace_view``,
  ``workspace_update``, ``workspace_create``, ``workspace_assign``; the workspace block in the one ``pre_llm_call``, a
  ``post_llm_call`` background writer/router and the prompt section ``hermes-cloud.workspaces``

- swarms (toolset hermes_cloud_swarm, swarm.py; docs/SWARM.md §3): ``board_read``, ``board_post``, ``claim``,
  ``handoff``, ``send_to``, ``wait_for_message``, ``ask_user``, ``sessions_list``, ``session_send``, ``session_watch``,
  ``run_save_workflow``; store swarm_store.py (swarm.db), the gateway channel thread and the root-mail pre_llm_call;
  ``wake_me`` (swarm_wake.py: the root continues later in the same chat; its own pre_llm_call lists pending wake-ups)

Not exposed to the model: ``vault_get(secret_ref)``. Tool code reaches it with
``import hermes_cloud_vault; hermes_cloud_vault.vault_get(ref)`` (alias installed by ``register``).
"""
from __future__ import annotations

import importlib
import json
from typing import Any
import logging
import os
import re
import sys
import time

_LAZY_SUBMODULES = frozenset({
    "ablation", "answer_check", "answer_style", "approvals", "boot_trim", "browser",
    "browser_linger", "client", "code_context", "coding", "connected", "connectors",
    "context_guard", "context_state", "delegation_ext", "eager", "edu", "env_clock",
    "files", "floors", "idle_trim", "interrupts", "messaging", "model_tiers", "org",
    "payments", "plan_recite", "plan_usage", "policy", "privacy_denied", "prompt",
    "prompt_shape", "schedule", "screen", "session_devices", "shopify", "site_logins",
    "skill_preopen", "skills", "swarm", "time_common", "timing", "title_prompt",
    "tool_deadline", "toolset_scope", "ui", "unconnected", "vixi_turn", "warmup",
    "web_fallback", "work", "work_progress", "work_watch", "workspaces",
})


def _sub(name: str) -> Any:
    """Import a sibling plugin module lazily and bind it into package globals."""
    mod = globals().get(name)
    if mod is None:
        mod = importlib.import_module(f".{name}", __name__)
        globals()[name] = mod
    return mod


def _factory_policy() -> Any:
    mod = globals().get("factory_policy")
    if mod is None:
        try:  # standalone plugin copy has factory_policy.py as a direct sibling module
            mod = importlib.import_module(".factory_policy", __name__)
        except ImportError:
            # wheel package layout has factory_policy.py one level up (hermes_cloud.factory_policy)
            from .. import factory_policy as mod
        globals()["factory_policy"] = mod
    return mod


def __getattr__(name: str) -> Any:
    if name == "factory_policy":
        return _factory_policy()
    if name in _LAZY_SUBMODULES:
        return _sub(name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

REGISTER_FETCH_TIMEOUT_S = 0.75
log = logging.getLogger("hermes_cloud.work")

REQUEST_CREDENTIAL_SCHEMA = {
    "name": "request_credential",
    "description": (
        "Ask the user to securely provide a credential (password, API key, token, login) for a service. "
        "The user enters it in a native secure sheet on their device; the value goes straight to their "
        "encrypted vault and is NEVER shown to you. Returns a secret_ref you pass to tools that need the "
        "credential. Use this instead of ever asking the user to paste a secret into chat. Blocks until the "
        "user answers (fulfilled / declined) or the request times out. For a website, prefer browser_handoff (the "
        "user signs in in the pane) unless they want the login remembered; then set `site`: the login is saved to "
        "their Saved site logins and you sign in with browser_vault fill (no secret_ref)."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "service": {"type": "string", "description": "Service or site the credential is for, e.g. 'uber.com' or 'OpenAI API'."},
            "fields": {
                "type": "array",
                "description": "Values to collect (not needed when `site` is set: a website login is a username and a password).",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string", "description": "Machine name, e.g. 'username', 'password', 'api_key'."},
                        "label": {"type": "string", "description": "Label shown to the user."},
                        "secret": {"type": "boolean", "description": "Mask input (default true)."},
                    },
                    "required": ["name"],
                },
                "minItems": 1,
            },
            "reason": {"type": "string", "description": "One sentence telling the user why it is needed."},
            "scope": {"type": "string", "description": "Optional: what it will be used for, shown to the user."},
            "site": {"type": "string", "description": (
                "Website address of the login page, e.g. https://github.com/login. Set it for any website login: the "
                "login is then saved for that site only and Vixi fills it there.")},
        },
        "required": ["service", "reason"],
    },
}


HOLD_AWAKE_SCHEMA = {
    "name": "hermes_cloud_hold_awake",
    "description": (
        "Keep this cloud Vixi awake for a while even if the user is idle (e.g. while watching an active "
        "ride or a price). The instance otherwise sleeps after 5 h without user activity. Use sparingly; "
        "it costs money. minutes=0 releases the hold."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "minutes": {"type": "number", "minimum": 0, "maximum": 1440},
            "reason": {"type": "string"},
        },
        "required": ["minutes", "reason"],
    },
}


_NODE = {"type": "string", "description": "Which computer: its name (e.g. \"Alex's MacBook\"), node id or device id. "
         "Required when more than one computer is paired; may be omitted when there is only one."}

# computer_use actions as the model names them (the node also accepts other tools' spellings: left_click, type, left_click_drag...)
COMPUTER_ACTIONS = [
    "list_apps", "list_windows", "get_window_state", "screenshot", "menu", "read_text", "read_pixels", "compare_to_reference", "verify",
    "cursor_position", "wait", "click", "double_click", "triple_click", "right_click", "middle_click", "mouse_move", "mouse_down", "mouse_up",
    "drag", "stroke", "scroll", "type_text", "paste_text", "set_value", "key", "hold_key", "undo", "redo", "launch_app", "quit_app",
    "hide_app", "window", "open", "invoke_menu", "clipboard_read", "clipboard_write", "export_image", "record", "batch", "desktops",
    "open_desktop", "close_desktop"]

NODE_TOOL_SCHEMAS = {
    "nodes_list": {
        "name": "nodes_list",
        "description": (
            "List the user's own computers (nodes) paired with this Vixi: name, OS, online/offline, last seen, "
            "the workspace folders Vixi may touch there, and whether Claude Code / Codex are installed. Each computer "
            "reports computer_use.supported (false = no screen control on that OS, files and commands only). Use it "
            "before running anything on a computer, or when the user mentions 'my Mac', 'my PC', 'my laptop'. A website task is not a "
            "reason to use a computer: use user_browser_*."),
        "parameters": {"type": "object", "properties": {}},
    },
    "node_run": {
        "name": "node_run",
        "description": (
            "Run a shell command (sh -c) ON ONE OF THE USER'S OWN COMPUTERS (a paired node), not in the cloud. "
            "Use it for files and developer commands on their computer, NOT for opening, clicking or typing in apps or "
            "reading the screen (that is computer_use: `open -a`, osascript, cliclick, screencapture are refused). The "
            "command runs inside one of that computer's allowed workspace folders (cwd defaults to the first one): the folders "
            "the user shared with Vixi there, which they may call \"the shared folder\", \"my folder\" or \"the workspace\" "
            "(nodes_list shows them). The result's `ran` says which computer and folder it ran in: say that when it matters (files "
            "made or changed), and say so plainly if it is a temporary folder. The app shows the command and its output: do not paste "
            "that output again. "
            "Returns exit_code, stdout, stderr. If the computer is offline nothing runs and the result says so with "
            "options (ask the user to wake it or open Vixi AI on it, or use the cloud workspace): do not silently run it elsewhere. "
            "A command still running after timeout_s (or when the user sends a message, or stops the turn) moves to the "
            "background on their computer and keeps running (up to 1 hour): you get its id now and a message with its exit "
            "code and output when it ends. background=true starts it there at once. Do not run it again; node_process reads "
            "or stops it."),
        "parameters": {
            "type": "object",
            "properties": {
                "node": _NODE,
                "command": {"type": "string", "description": "Shell command to run."},
                "cwd": {"type": "string", "description": "Working directory; must be inside a workspace folder."},
                "timeout_s": {"type": "number", "description": "Seconds to wait before it moves to the background (default 75, max 3600). Use background=true up front for builds/tests/downloads likely >45s."},
                "background": {"type": "boolean", "description": "Start in the background on that computer right away (prefer this for any build, test suite, install, download, or server likely >45s)."},
            },
            "required": ["command"],
        },
    },
    "node_process": {
        "name": "node_process",
        "description": (
            "A command running in the background on the user's computer (node_run gave you its id, nproc_...). status: running or "
            "its result and recent output; wait: until it ends (timeout_s, default 60, max 600); kill: stop it (only when the task "
            "needs it or the user asks). You are told automatically when it ends: do not poll."),
        "parameters": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["status", "wait", "kill"]},
                "id": {"type": "string", "description": "The nproc_... id node_run returned."},
                "timeout_s": {"type": "number", "description": "wait only: seconds (default 60, max 600)."},
            },
            "required": ["action", "id"],
        },
    },
    "node_read_file": {
        "name": "node_read_file",
        "description": ("Read a file on one of the user's computers (inside its allowed workspace folders). A file the user's "
                        "browser downloaded in this chat (user_browser_downloads lists it): path \"~/Downloads/<name>\" on "
                        "the computer that browser runs on, for 30 minutes after it arrived; other Downloads files are refused."),
        "parameters": {
            "type": "object",
            "properties": {
                "node": _NODE,
                "path": {"type": "string", "description": "Absolute path, or relative to the first workspace."},
                "offset": {"type": "integer", "minimum": 0},
                "length": {"type": "integer", "minimum": 1, "maximum": 524288},
            },
            "required": ["path"],
        },
    },
    "node_write_file": {
        "name": "node_write_file",
        "description": "Write (or append to) a TEXT file on one of the user's computers, inside its allowed workspace folders. "
                       "For photos, documents and other binary files use node_put_file.",
        "parameters": {
            "type": "object",
            "properties": {
                "node": _NODE,
                "path": {"type": "string"},
                "content": {"type": "string"},
                "append": {"type": "boolean", "description": "Append instead of overwrite (default false)."},
                "mkdirs": {"type": "boolean", "description": "Create missing parent folders (default false)."},
            },
            "required": ["path", "content"],
        },
    },
    "node_put_file": {
        "name": "node_put_file",
        "description": (
            "Copy a binary/large file or attachment (`hermes-file:<id>` or workspace path) to an allowed folder on "
            "the user's computer (folder keeps filename; full path renames; existing files get ' 2' unless "
            "overwrite:true). Use node_write_file for text you authored."),
        "parameters": {
            "type": "object",
            "properties": {
                "node": _NODE,
                "source": {"type": "string", "description": "hermes-file:<id>, attachment or workspace path."},
                "path": {"type": "string", "description": "Destination folder or file path on the computer."},
                "overwrite": {"type": "boolean", "description": "Replace existing file (default false)."},
                "mkdirs": {"type": "boolean", "description": "Create missing folders (default true)."},
            },
            "required": ["source", "path"],
        },
    },
    "node_list_files": {
        "name": "node_list_files",
        "description": "List files in a folder on one of the user's computers (inside its allowed workspace folders).",
        "parameters": {
            "type": "object",
            "properties": {
                "node": _NODE,
                "path": {"type": "string", "description": "Folder; defaults to the first workspace."},
                "recursive": {"type": "boolean"},
                "max_depth": {"type": "integer", "minimum": 1, "maximum": 10},
            },
        },
    },
    "computer_use": {
        "name": "computer_use",
        "description": (
            "Operate NATIVE desktop apps on the user's computer, only the apps they allowed, in the background: they keep using it. NEVER for a "
            "website (no Chrome, Safari, Edge or Firefox window, no screenshot of the screen): that is user_browser_* (their own browser, or "
            "Vixi's own Chrome window) and, when none is connected, the Connect card / browser_exec. Skill computer/apps has the details.\n"
            "Read the window first: get_window_state {pid, window_id} gives the picture and elements with element_token (list_apps / list_windows "
            "give pid and window_id; screenshot adds region [x1,y1,x2,y2] and scale 0.1-1). Act with tokens from the LATEST picture; x, y only "
            "when no token exists. Args: click family {element_token | x, y, modifiers: \"cmd+shift\", action: show_menu|pick|confirm to press "
            "an element's other action}; mouse_down then mouse_up (the drag happens at mouse_up); drag {from_x, from_y, to_x, to_y | path, "
            "duration_ms}; scroll {direction, amount, x, y}; key {keys: \"cmd+shift+s\" | \"return\" | \"cmd+a delete\", repeat}; hold_key {key, "
            "seconds}; type_text {text}; set_value {element_token, value}; window {op: minimize|zoom|fullscreen|close|restore, or x, y, width, "
            "height}; open {path in an allowed folder | non-web url, bundle_id}; invoke_menu {pid, path} (loose labels work); clipboard_* "
            "(asks every time); record {on}; batch {steps: [{action, args}], on_error?} up to 25. Results include the picture after the action "
            "(look: false for none), `menus`, `new_windows`, `modal` (a sheet: elements marked sheet:true; the node types and clicks in it).\n"
            "DESKTOPS: you work in the BACKGROUND and never take the user's mouse, keyboard or screen. A step that truly needs the app in front "
            "(modifier clicks, open, restore, real hover) gets one short hand-off while the user is idle (result `handoff`), or is refused: "
            "needs_own_desktop / user_busy / other_space. Then open_desktop (your own desktop; on a Mac a VM with their apps and allowed folders "
            "under /Volumes/My Shared Files) and do the WHOLE task there with args.desktop=<id> on every call; close_desktop when done. "
            "window_busy: another helper is in that window.\n"
            "RULES: the picture is the proof: if it did not change, change approach after ONE repeat and follow the error's hint; never retry an "
            "identical failing call; try the next route (token, menu, key, your own desktop) before asking the user. Quit/close/delete/send/pay/"
            "install, the clipboard and protected apps ask unless this Auto chat allowed them. Passwords only where the user allowed it (else "
            "secret_field: the user types it). computer_reconnecting: wait and continue. Never node_run or osascript. One short line before, "
            "result after. Done: quit_app apps YOU launched (not the user's), unless they must see it."),
        "parameters": {
            "type": "object",
            "properties": {
                "node": _NODE,
                "action": {"type": "string", "enum": COMPUTER_ACTIONS, "description": "What to do."},
                "args": {"type": "object", "description": "The action's arguments (pid, window_id, element_token, x, y, text, keys...), plus "
                         "desktop: <id> for one of Vixi's own desktops (default: the user's computer, background only)."},
            },
            "required": ["action"],
        },
    },
}

_NODE_ACTIONS = {"node_run": "run", "node_read_file": "read", "node_write_file": "write", "node_put_file": "put", "node_list_files": "list",
                 "computer_use": "computer"}


def computer_use_ready() -> bool:
    client = _sub('client')
    """Show computer_use to the model only while a paired node advertises the `computer_use` cap (cached 15 s)."""
    now = time.monotonic()
    if now - _ready[0] > 15:
        try:
            nodes = client.nodes_list().get("nodes") or []
            _ready[:] = [now, any("computer_use" in (n.get("caps") or []) for n in nodes if isinstance(n, dict) and n.get("online"))]
        except Exception:  # noqa: BLE001 - agent down: hide it rather than advertise a dead tool
            _ready[:] = [now, False]
    return bool(_ready[1])


_ready: list = [-1e9, False]


# Opening, clicking or typing in apps on the user's computer is computer_use's job. A shell command is the wrong tool: it
# cannot see the screen, it skips the per-app permission the user gave, and when computer control is not ready the model used
# it as a silent workaround ("open -a Calculator") instead of telling the person what to switch on.
_GUI_SHELL = re.compile(
    r"(^|[;&|(]\s*|\bsudo\s+)(open\s+(-[a-zA-Z]*[ab]\b|--args|-n\b)|osascript\b|cliclick\b|screencapture\b|"
    r"(killall|pkill)\s+-?\w*\s*(Finder|Dock|System|Safari|Chrome)|say\s)|tell\s+application\s", re.I)


# A website is never driven through screen control on the user's own desktop: the picture is their whole screen (the owner saw it in
# the phone preview). Web work goes through user_browser_* (their browser, or Vixi's own Chrome window); Vixi's own desktop
# (args.desktop) is a separate screen and stays allowed.
_BROWSER_APP = re.compile(r"(chrome|chromium|safari|msedge|microsoft\.edge|edgemac|firefox|brave|vivaldi|opera|thebrowser|arc\b)", re.I)
USE_BROWSER_TOOLS = ("A website is not done with computer_use: it would show the user's whole screen. Use user_browser_* (open, "
                     "snapshot, click, type: their own Chrome or Safari, or Vixi's own Chrome window). If it says no_browser, the user "
                     "already has a Connect button (it includes \"Let Vixi open its own Chrome window\" in the desktop app): say one "
                     "short line and end your turn, or use browser_exec if no login is needed. Do not open a browser app here.")


def _browser_app_launch(args: Any) -> bool:
    if not isinstance(args, dict) or args.get("desktop") or str(args.get("action") or "").lower() not in ("launch_app", "open"):
        return False
    a = args.get("args") if isinstance(args.get("args"), dict) else {}
    if a.get("desktop"):
        return False
    return bool(_BROWSER_APP.search(" ".join(str(a.get(k) or "") for k in ("bundle_id", "app", "name", "path"))))


def _computer_gaps(cs):
    """What a computer that is not ready is missing, from the status it reported (flags and counts only)."""
    cs = cs if isinstance(cs, dict) else {}
    perms = cs.get("permissions") if isinstance(cs.get("permissions"), dict) else {}
    if cs.get("installed") is False:
        return ["the computer-control component (the user opens the Vixi AI app and chooses Set up this Mac)"]
    out = []
    if perms.get("accessibility") is False:
        out.append("Accessibility")
    if perms.get("screen_recording") is False:
        out.append("Screen & System Audio Recording")
    if cs.get("apps") == 0:
        out.append("at least one allowed app (Vixi AI > Settings > Allowed apps)")
    if cs.get("stopped"):
        out.append("computer control turned back on (it was stopped)")
    return out


_PLATFORMS = {"macos": ("Mac", "macOS"), "windows": ("Windows PC", "Windows"), "linux": ("Linux computer", "Linux")}


def _platform(n):
    """macos | windows | linux | other, from the node list's `platform` (older instances: from `os`)."""
    p = n.get("platform")
    if p in ("macos", "windows", "linux", "other"):
        return p
    o = str(n.get("os") or "").lower()
    return "macos" if o.startswith(("mac", "darwin")) else "windows" if o.startswith("win") else "linux" if o.startswith("linux") else "other"


def _control_supported(n):
    """Can this computer ever do screen control? The node list says so; older instances: only Windows and Linux are known to lack a driver."""
    if isinstance(n.get("computer_control_supported"), bool):
        return n["computer_control_supported"]
    return _platform(n) not in ("windows", "linux")


def _system(n):
    return _PLATFORMS.get(_platform(n), ("computer", "this system"))[1]


def _files_only(n):
    """The one sentence for a computer without screen control (same wording as hands.files_only_sentence and the apps)."""
    return f"This {_PLATFORMS.get(_platform(n), ('computer',))[0]} can run files and commands; screen control is not available on {_system(n)} yet."


WORKSPACES_NOTE = ("workspaces is what this computer last reported. The computer checks every path itself, so if the user says they just "
                   "added a folder, call the tool anyway instead of refusing.")


def _computers_only(res):
    """nodes_list shows computers; the user's browsers (Chrome extension, Safari) are the user_browser_* tools."""
    if not isinstance(res, dict) or not isinstance(res.get("nodes"), list):
        return res
    nodes = [n for n in res["nodes"] if isinstance(n, dict)]
    browsers = [n for n in nodes if n.get("browser")]
    shown = []
    for n in nodes:
        if not n.get("computer", True):
            continue
        n = dict(n)
        n["workspaces_note"] = WORKSPACES_NOTE
        if "computer_use" in (n.get("caps") or []) and not n.get("online"):
            n["computer_use"] = {"ready": False, "offline": True,
                                 "instruction": "This computer is offline (asleep, quit or signed out). Do not try node_run or computer_use on it. "
                                                "Tell the user and offer to wait or use another computer."}
        elif "computer_use" in (n.get("caps") or []):
            n["computer_use"] = {"ready": True}
        else:
            if not _control_supported(n):
                n["computer_use"] = {"ready": False, "supported": False, "platform": _platform(n),
                                     "instruction": f"Screen control is not available on {_system(n)} yet and no setup fixes that. "
                                                    f"Say so in one sentence: '{_files_only(n)}' Use node_run / the file tools for files "
                                                    "and commands. Do NOT mention Set up this Mac."}
                shown.append(n)
                continue
            gaps = _computer_gaps(n.get("computer_status"))
            n["computer_use"] = {"ready": False, "missing": gaps or ["computer control is not ready yet"],
                                 "instruction": "Tell the user what is missing and where to switch it on (a running Vixi AI app on that computer opens the page; never say you opened or asked for anything). "
                                                "Do NOT open or operate apps with node_run or any shell command instead."}
        shown.append(n)
    out = {**res, "nodes": shown}
    if browsers:
        out["browsers"] = [{"name": n.get("name"), "kind": (n.get("browser") or {}).get("kind"),
                            "online": n.get("online")} for n in browsers]
        out["note"] = "Browsers are used with the user_browser_* tools, not node_*."
    return out


COMPUTER_WAIT_S = 90.0      # a Mac that sleeps, restarts or loses its connection is back within this (the node re-registers on its own)
COMPUTER_POLL_S = 6.0


def _error_code(res) -> str:
    err = res.get("error") if isinstance(res, dict) else None
    return str(err.get("code")) if isinstance(err, dict) else ""


def _computer_online(device: str | None = None) -> bool:
    client = _sub('client')
    """Is THAT computer (device id) online? Without an id (an older sidecar's error names none): is any computer online."""
    try:
        nodes = (client.nodes_list() or {}).get("nodes") or []
    except client.AgentUnavailable:
        return False
    nodes = [n for n in nodes if isinstance(n, dict) and n.get("computer", True)]
    if device:
        return any(n.get("online") and str(n.get("id") or "").lower() == device.lower() for n in nodes)
    return any(n.get("online") for n in nodes)


def _error_device(res) -> str | None:
    """The device id a node_offline / node_dropped answer is about (the sidecar attaches the node)."""
    node = res.get("node") if isinstance(res, dict) else None
    dev = node.get("id") if isinstance(node, dict) else None
    return dev if isinstance(dev, str) and dev else None


def _wait_for_computer(res, again, sleep=time.sleep, wait_s: float = COMPUTER_WAIT_S, online=None, device: str | None = None):
    """`node_offline` means nothing ran: the computer dropped its connection (sleep, restart, network). Wait for it to come back and
    run the same call, so the agent resumes instead of giving up. Still offline after the wait: say it is reconnecting, not gone.
    `node_dropped` means the call WAS running when the connection went away: never replay it (it may have half-run), only
    wait for THAT computer (`device`, default: the one the answer names; another computer being online is not "back") and
    tell the model to look at the state before going on."""
    waited = 0.0
    if _error_code(res) == "node_dropped":
        device = device or _error_device(res)
        ok = online or (lambda: _computer_online(device))
        while waited < wait_s and not ok():
            sleep(COMPUTER_POLL_S)
            waited += COMPUTER_POLL_S
        if waited >= wait_s and not ok():
            return {"ok": False, "error": {"code": "computer_reconnecting", "retry_after_s": 10, "message": (
                f"The computer lost its connection while this was running and has not come back in {int(wait_s)} seconds. "
                "It may have done part or all of it. Wait with the wait action, then check the screen before repeating anything; "
                "tell the user only if it is still unreachable after two more tries.")}}
        err = dict(res["error"])
        err["message"] += " The computer is back: take a screenshot (or read the file) to see what state it is in, then continue."
        return {**res, "error": err, "reconnected": True}
    while _error_code(res) == "node_offline" and waited < wait_s:
        sleep(COMPUTER_POLL_S)
        waited += COMPUTER_POLL_S
        res = again()
    if _error_code(res) == "node_offline":
        return {"ok": False, "error": {"code": "computer_reconnecting", "retry_after_s": 10, "message": (
            f"The computer has been unreachable for {int(wait_s)} seconds and is reconnecting. Nothing was run. Wait with the wait "
            "action or try again shortly; tell the user only if it is still unreachable after two more tries.")}}
    return res


NODE_BG_NOTES = {
    "timeout": "This command was still running on the user's computer at its {t}s limit, so it was moved to the background there "
               "instead of being stopped. It keeps running as {job}; you will get a message with its exit code and output when it ends. "
               "Do NOT run it again. Carry on, or end your turn with a one-line status; node_process wait only if you cannot go on without it.",
    "yield": "The user sent a message while this command was running on their computer, so it was moved to the background there "
             "WITHOUT being stopped and keeps running as {job}. You will get a message when it ends. Read the user's message and respond to it.",
    "stop": "The user stopped the turn, so this command on their computer ({job}) is being stopped too. Do not start it "
            "again unless they ask.",
    "background": "Started in the background on the user's computer as {job}. You will get a message with its exit code and output when "
                  "it ends: do not poll. Carry on with other work, or end your turn with a one-line status.",
}


def _yield_requested() -> bool:
    """Send now asked this tool worker to yield (upstream tools.interrupt.request_yield); takes the request."""
    try:
        import threading
        from tools import interrupt
        # A plugin tool may run on a deadline worker (run_bounded_sync) acting for the registered tool-worker tid.
        tids = {threading.current_thread().ident, interrupt.acting_for_tid.get()} - {None}
        return any(interrupt.consume_yield(t) for t in tids)
    except Exception:  # noqa: BLE001
        return False


def _node_chat() -> str:
    """The chat a laptop command's end can be delivered to ('' for a helper, cron or a gateway without p15)."""
    try:
        from tools import vixi_bg
        return vixi_bg.chat_id() if vixi_bg.can_deliver() else ""
    except Exception:  # noqa: BLE001
        return ""


NODE_PROGRESS_EVERY_S = 1.0


class _NodeOutput:
    """The running node_run's new output, on the app's tool row (upstream v0.23 ``tool.progress``): the last line of
    stdout or stderr printed since the previous slice, at most once per NODE_PROGRESS_EVERY_S."""

    def __init__(self, report, clock):
        self.report, self.clock = report, clock
        self.offset: dict = {}
        self.last_at, self.lines, self.pending = None, 0, ""

    def take(self, r: dict) -> None:
        if isinstance(r.get("offset"), dict):
            self.offset = r["offset"]
        out = r.get("output") if isinstance(r.get("output"), dict) else {}
        lines = [ln.strip() for stream in ("stdout", "stderr") for ln in str(out.get(stream) or "").splitlines()]
        lines = [ln for ln in lines if ln]
        if lines:
            self.lines += len(lines)
            self.pending = lines[-1]
        if not self.pending or self.report is None:
            return
        now = self.clock()
        if self.last_at is not None and now - self.last_at < NODE_PROGRESS_EVERY_S:
            return
        self.last_at, msg, self.pending = now, self.pending[:300], ""
        try:
            self.report(self.lines, None, msg)
        except Exception as _exc:  # noqa: BLE001 - a UI sink must never fail the command
            log.debug("plugin: suppressed error: %s", _exc)


def _node_run_job(body: dict, chat: str, sleep=time.sleep, clock=time.monotonic, progress=None) -> dict:
    client = _sub('client')
    """node_run as a job held by the sidecar (node_jobs.py): the step waits in 0.3 s slices and the command moves to the
    background on the user's computer, still running, when timeout_s passes, Send now yields, or the turn is stopped.
    Between slices its new output goes to the running call's progress (``progress``, default the relay's reporter)."""
    from . import background
    from .files_client import _running_call_progress
    try:
        limit = max(1.0, min(float(body.get("timeout_s") or 75), 3600.0))
    except (TypeError, ValueError):
        limit = 75.0
    at_once = bool(body.pop("background", False))
    body.update(job=True, job_wait_s=0.5 if at_once else 1.0)
    res = client.node_action("run", body)
    if not (isinstance(res, dict) and res.get("running") and res.get("job")):
        return res
    job, t0 = str(res["job"]), clock()
    shown = _NodeOutput(progress if progress is not None else _running_call_progress(), clock)
    shown.take(res)
    while True:
        why = "background" if at_once else ("yield" if _yield_requested() else "stop" if _interrupted()
                                             else "timeout" if clock() - t0 >= limit else None)
        if why == "stop":
            # Send now / Stop (owner 2026-11-23): the command ends with the turn, it is not parked in the background.
            background.mark_stopped(job, "vixi")
            client.call("POST", f"/nodes/jobs/{job}/stop", {"by": "vixi"}, timeout=15)
            return {"ok": False, "status": "interrupted", "job": job, "where": "the user's computer",
                    "note": "The user interrupted this turn, so the command was stopped. Answer their new message."}
        if why:
            background.claim_node(job, chat, str(body.get("command") or ""), str(body.get("node") or ""))
            # why: the turn's Stop still ends a job it moved here (node_jobs.stop_chat); the other reasons keep it running
            status, moved = client.call("POST", f"/nodes/jobs/{job}/background", {"chat": chat, "why": why}, timeout=15)
            if status == 200 and isinstance(moved, dict) and not moved.get("ended"):
                return {"ok": True, "status": "moved_to_background", "job": job, "where": "the user's computer",
                        "note": NODE_BG_NOTES[why].format(job=job, t=int(limit))}
            background.unclaim(job)
            if status == 200 and isinstance(moved, dict):
                return moved.get("result") or {"ok": False}
            return {"ok": False, "error": client._err(moved, status)}
        status, r = client.call("POST", f"/nodes/jobs/{job}/wait", {"wait_s": 0.3, "since": shown.offset}, timeout=30)
        if status != 200 or not isinstance(r, dict):
            return {"ok": False, "error": client._err(r, status)}
        if not r.get("running"):
            return r
        shown.take(r)


def _node_process(params: dict) -> dict:
    client = _sub('client')
    from . import background
    job, action = str(params.get("id") or ""), params.get("action")
    if not re.fullmatch(r"nproc_[0-9a-f]{6,32}", job):
        return {"ok": False, "error": {"code": "invalid", "message": "id must be the nproc_... id node_run returned "
                                       "(cloud processes are process_manage's)"}}
    if action == "kill":
        background.mark_stopped(job, "vixi")
        status, r = client.call("POST", f"/nodes/jobs/{job}/stop", {"by": "vixi"}, timeout=15)
    elif action == "wait":
        try:
            left = max(1.0, min(float(params.get("timeout_s") or 60), 600.0))
        except (TypeError, ValueError):
            left = 60.0
        end = time.monotonic() + left
        while True:
            status, r = client.call("POST", f"/nodes/jobs/{job}/wait", {"wait_s": min(10.0, max(0.1, end - time.monotonic()))}, timeout=30)
            if status != 200 or not isinstance(r, dict) or not r.get("running") or time.monotonic() >= end or _interrupted():
                break
        if status == 200 and isinstance(r, dict) and not r.get("running"):
            background.mark_read(job)
    elif action == "status":
        status, r = client.call("GET", f"/nodes/jobs/{job}", None, timeout=15)
        if status == 200 and isinstance(r, dict) and not r.get("running"):
            background.mark_read(job)
    else:
        return {"ok": False, "error": {"code": "invalid", "message": "action is status, wait or kill"}}
    if status != 200 or not isinstance(r, dict):
        return {"ok": False, "error": client._err(r, status)}
    return r


def _node_handler(tool_name):
    def handler(params, **kwargs):
        client = _sub('client')
        session_devices = _sub('session_devices')
        time_common = _sub('time_common')
        approvals = _sub('approvals')
        files = _sub('files')
        screen = _sub('screen')
        factory_policy = _factory_policy()
        try:
            if tool_name == "node_process":
                return json.dumps(_node_process(dict(params or {})))
            if tool_name == "nodes_list":
                res = _computers_only(client.nodes_list())
            elif tool_name == "node_run" and _GUI_SHELL.search(str((params or {}).get("command") or "")):
                res = {"ok": False, "error": {"code": "use_computer_use", "message": (
                    "Opening, clicking or typing in apps on the user's computer is done with computer_use, not the shell. If "
                    "computer_use says the computer is not ready, tell the user what is missing and stop: do not run it another way.")}}
            elif tool_name == "computer_use" and _browser_app_launch(params):
                res = {"ok": False, "error": {"code": "use_browser_tools", "message": USE_BROWSER_TOOLS}}
            else:
                body = dict(params or {})
                refused = session_devices.pick(tool_name, kwargs.get("session_id"), body)  # the chat's default device
                if refused:
                    return json.dumps({"ok": False, "error": {"code": "device_disconnected", "message": refused}})
                body.pop("download", None)                     # S13-B4: only this handler grants a Downloads read
                if tool_name == "node_read_file":
                    from .browser import download_seen, downloads_name  # noqa: PLC0415
                    dl = downloads_name(body.get("path"))
                    if dl and download_seen(kwargs.get("session_id"), dl):
                        body["download"] = True                # the user's browser reported this file in this chat
                body.pop("policy_session", None)
                if tool_name == "node_run" and factory_policy.cli_agent(body.get("command")):   # a shell command that starts a coding agent
                    body["policy_session"] = time_common.attribution(kwargs.get("session_id")).get("vixi_session")  # the root chat's project policy
                body["session_id"] = kwargs.get("session_id")  # set last: the model cannot spoof it. The sidecar ends the run if the computer never returns
                if tool_name == "computer_use":
                    # who the Mac may ask: Manual / Smart chats get the per-app approval, Auto chats are not asked for routine actions
                    args = dict(body.get("args") or {})
                    args.pop("approval_mode", None)           # the model cannot set it; only the chat's real mode goes through
                    args.pop("auto_allow", None)              # nor what Auto may do without asking (Settings → Auto mode)
                    mode = approvals.effective_mode(kwargs.get("session_id"))
                    if mode:
                        args["approval_mode"] = mode
                    if mode == "auto":
                        args["auto_allow"] = approvals.auto_allow_list(kwargs.get("session_id"))
                    body["args"] = args
                if tool_name == "node_put_file":
                    try:
                        src = files.resolve_path(body.get("source"))
                    except ValueError as exc:
                        return json.dumps({"ok": False, "error": {"code": "invalid", "message": str(exc)}})
                    body["source"] = str(src)
                    body["overwrite"] = "replace" if body.get("overwrite") is True else "rename"
                    try:
                        mb = src.stat().st_size / (1 << 20)
                    except OSError:
                        mb = 0.0
                    body["timeout_s"] = max(120.0, 4 * mb)  # a big file must not be cut at the default HTTP timeout
                if tool_name == "node_list_files" and not body.get("path"):
                    body["path"] = "."
                chat = _node_chat() if tool_name == "node_run" else ""
                if chat:
                    res = _node_run_job(body, chat)
                else:
                    body.pop("background", None)
                    res = client.node_action(_NODE_ACTIONS[tool_name], body)
                if tool_name in ("computer_use", "node_put_file"):
                    res = _wait_for_computer(res, lambda: client.node_action(_NODE_ACTIONS[tool_name], body))
                if tool_name == "node_run":
                    res = _with_where(res)
        except client.AgentUnavailable as exc:
            res = {"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}}
        if tool_name == "computer_use":
            return screen.computer_result(res)   # window pictures go to the model as images, not as text
        return json.dumps(res)
    return handler


# Temporary locations: a command that ran there should be named as such (owner PDF p5: "/private/tmp/r2n-ws").
_TEMP_DIR = re.compile(r"^(/private)?/tmp(/|$)|^/private/var/folders/|^/var/folders/|^/var/tmp(/|$)|[\\/]AppData[\\/]Local[\\/]Temp([\\/]|$)",
                       re.IGNORECASE)


def _with_where(res: Any) -> Any:
    """node_run's answer plus ``ran``: the computer and folder the command ran in, in words the model can repeat (S4/S6)."""
    if not isinstance(res, dict) or not isinstance(res.get("result"), dict):
        return res
    cwd = res["result"].get("cwd")
    node = res.get("node") or res.get("node_id")
    if not isinstance(cwd, str) or not cwd or not node:
        return res
    ran = f"on {node}, in {cwd}"
    if _TEMP_DIR.search(cwd):
        ran += " (a temporary folder on that computer, not the user's home or documents: tell the user)"
    return {**res, "ran": ran}


def _interrupted() -> bool:
    """The user stopped the run (upstream's per-thread interrupt bit); False where upstream is not loaded."""
    try:
        from tools.interrupt import is_interrupted
    except Exception:  # noqa: BLE001
        return False
    try:
        return bool(is_interrupted())
    except Exception:  # noqa: BLE001
        return False


def _handle_request_credential(params, **kwargs):
    del kwargs
    client = _sub('client')
    try:
        res = client.request_credential(
            params.get("service", ""), params.get("fields"), params.get("reason", ""), params.get("scope", ""),
            site=params.get("site") or None, should_stop=_interrupted)
    except (ValueError, client.AgentUnavailable) as exc:
        res = {"status": "error", "error": str(exc)}
    return json.dumps(res)


def _handle_hold_awake(params, **kwargs):
    del kwargs
    client = _sub('client')
    try:
        res = client.hold_awake(float(params.get("minutes", 0)), params.get("reason", ""))
    except (ValueError, client.AgentUnavailable) as exc:
        res = {"ok": False, "error": str(exc)}
    return json.dumps(res)


BROWSER_HANDOFF_SCHEMA = {
    "name": "browser_handoff",
    "description": (
        "Hand the cloud-browser tab to the user: they sign in (any login page, 2FA, CAPTCHA, SSO), click around "
        "themselves, or check something before you continue. Use it whenever a page needs the user's own login, or "
        "they ask to have the tab left open. End your turn telling them what to do; when they tap Done you get "
        "'Done with the page.' and continue in the same tab. Do not keep driving a handed-off tab. Say a tab was "
        "left open only if this returned ok. Never use this to avoid work you can do yourself."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "message": {"type": "string", "maxLength": 500, "description": "One sentence: what the user should do here."},
            "tab": {"type": "string", "description": "Tab id (the CDP target id from browser_exec list_tabs). Default: the tab you used last."},
        },
        "required": ["message"],
    },
}


def _handle_browser_handoff(params, **kwargs):
    del kwargs
    client = _sub('client')
    try:
        res = client.browser_handoff(params.get("message", ""), params.get("tab"))
    except client.AgentUnavailable as exc:
        res = {"ok": False, "error": str(exc)}
    return json.dumps(res)


# HERMES_HOME subpaths holding the instance's own sign-ins: the generic file tools must never read them
# (upstream's read guard; the terminal is covered by approvals.deny floors, see approval_config.py).
_PROTECTED_DIRS = (
    ("platforms/whatsapp", "is your linked WhatsApp session and saved chats; use the whatsapp_* tools instead."),
    ("platforms/telegram_account", "is your linked Telegram session; use the telegram_* tools instead."),
    (".hermes-cloud", "holds Vixi AI's private state and coding sign-ins and cannot be read directly."),
    (".codex", "holds your Codex sign-in and cannot be read directly."),
)


def _protect_file_reads() -> bool:
    try:
        from agent import file_safety  # upstream module, present inside the gateway
    except Exception:
        return False
    have = {d[0] for d in file_safety._READ_DENIED_DIRS}
    extra = tuple((sub, f"{msg}", f"is inside a protected Vixi AI folder: it {msg}")
                  for sub, msg in _PROTECTED_DIRS if sub not in have)
    file_safety._READ_DENIED_DIRS = tuple(file_safety._READ_DENIED_DIRS) + extra
    return True


# Env vars the model must never find in the terminal / code sandbox (the gateway itself still needs them): the
# per-user model-proxy key (a live, spendable credential; TST-agent-003) and the loopback API server key.
_SANDBOX_HIDDEN_ENV = ("HERMES_MODEL_KEY", "API_SERVER_KEY")


def _vixi_floor_copy() -> bool:
    floors = _sub('floors')
    """Vixi's own floors read as fixed safety rules, not as the user's config.yaml deny rules (floors.py)."""
    try:
        return floors.install()
    except Exception:  # noqa: BLE001
        return False


# The coding toolchain env (images/hermes-user/rootfs/usr/local/bin/vixi-devtools-env.sh) that upstream's execute_code scrub
# would drop: npm / pnpm / pip / uv prefixes in the user's volume and the zig-backed compilers (docs/CODING.md).
_TOOLCHAIN_ENV_PREFIXES = ("NPM_CONFIG_", "PNPM_HOME", "COREPACK_", "PIP_", "PYTHONUSERBASE", "UV_", "ZIG_",
                           "GH_CONFIG_DIR", "CC", "CXX", "AR")


def _toolchain_env_for_code() -> bool:
    try:
        import tools.code_execution_env as cee
    except Exception:  # noqa: BLE001
        return False
    cur = getattr(cee, "_SAFE_ENV_PREFIXES", None)
    if not isinstance(cur, tuple):
        return False
    cee._SAFE_ENV_PREFIXES = cur + tuple(p for p in _TOOLCHAIN_ENV_PREFIXES if p not in cur)
    return True


def _scrub_tool_env() -> bool:
    """Add our secrets to upstream's list of env vars stripped from tool subprocesses (like _protect_file_reads)."""
    done = False
    for modname in ("tools.environments.local", "tools.environments.base"):
        try:
            mod = __import__(modname, fromlist=["x"])
        except Exception as _exc:
            log.debug("plugin: suppressed error: %s", _exc)
            continue
        cur = getattr(mod, "_HERMES_PROVIDER_ENV_BLOCKLIST", None)
        if isinstance(cur, (set, frozenset)):
            new = type(cur)(set(cur) | set(_SANDBOX_HIDDEN_ENV))
            mod._HERMES_PROVIDER_ENV_BLOCKLIST = new
            done = True
    return done


# Names upstream must read from the process environment whatever profile a task serves. Upstream's default gateway
# multiplexes profiles whenever the volume holds more than one, and a multiplexing gateway reads secrets only from each
# profile's .env, never from os.environ (so one profile cannot see another's). The model key is the instance's own
# credential, not a profile's: without this it was invisible there, the agent sent `no-key-required`, and every message
# failed with "LiteLLM Virtual Key expected" on exactly the accounts that had a second profile.
_INSTANCE_GLOBAL_SECRETS = ("HERMES_MODEL_KEY",)


def _trust_instance_secrets() -> bool:
    try:
        from agent import secret_scope as ss
    except Exception:
        return False
    cur = getattr(ss, "_GLOBAL_ENV_EXACT", None)
    if not isinstance(cur, (set, frozenset)):
        return False
    ss._GLOBAL_ENV_EXACT = type(cur)(set(cur) | set(_INSTANCE_GLOBAL_SECRETS))
    return True


def _log_secret_scope(tag: str) -> None:
    """Log (lengths and booleans only) what upstream's secret lookup returns for the model key INSIDE the gateway.

    The key can be in the process environment and still be refused by upstream's profile scoping, which then sends the
    placeholder `no-key-required` ("LiteLLM Virtual Key expected"). The plugin runs in the gateway, so it can ask.
    """
    import logging
    log = logging.getLogger("hermes_cloud.secrets")
    try:
        from agent import secret_scope as ss
        import hermes_constants as hc
        key = ss.get_secret_str("HERMES_MODEL_KEY", "")
        env_len = len(os.environ.get("HERMES_MODEL_KEY", ""))
        # Quiet when the key resolves; loud only when the environment has it and upstream still does not return it.
        level = logging.WARNING if env_len and not key else logging.INFO
        log.log(level, "secret scope check (%s): get_secret_str=%d chars | env=%d chars | multiplex=%s | serves_routed_profile=%s | "
                "home_override=%s | process_home=%s | routing_home=%s", tag, len(key or ""), env_len,
                ss.is_multiplex_active(), ss.serves_routed_profile(), getattr(hc, "get_hermes_home_override", lambda: None)(),
                hc.get_process_hermes_home(), hc.get_routing_process_hermes_home())
    except Exception as exc:  # noqa: BLE001 - diagnostics only
        log.warning("secret scope check (%s) failed: %s: %s", tag, type(exc).__name__, exc)  # unreadable: say so


def _pre_llm_call(session_id=None, turn_id=None, user_message=None, **kw):
    ablation = _sub('ablation')
    coding = _sub('coding')
    ui = _sub('ui')
    connectors = _sub('connectors')
    skill_preopen = _sub('skill_preopen')
    swarm = _sub('swarm')
    time_common = _sub('time_common')
    session_devices = _sub('session_devices')
    workspaces = _sub('workspaces')
    plan_usage = _sub('plan_usage')
    interrupts = _sub('interrupts')
    code_context = _sub('code_context')
    """The plugin's one ``pre_llm_call`` (upstream need not merge several): ui's tap check, then connectors' Connect card
    continuation and connection-change note, then the capability-tree leaf the request needs (skill_preopen.py), the
    swarm root mail, the current time (time_common.py, when the prompt's is stale), the chat's devices and its workspace
    block (each only when it is not already in the context), and the low-allowance note (plan_usage.py); their contexts
    are joined with a blank line."""
    parts = []
    fns = (coding.pre_llm_call, ui.pre_llm_call, connectors.pre_llm_call, skill_preopen.pre_llm_call, swarm.pre_llm_call,
           time_common.pre_llm_call, session_devices.pre_llm_call, workspaces.pre_llm_call, plan_usage.pre_llm_call,
           interrupts.pre_llm_call, code_context.pre_llm_call)
    off = ablation.active()   # benchmark ablations: no capability-tree pre-open (no-skills), no swarm root mail (no-swarm)
    if off:
        fns = tuple(f for f in fns if not ((f is skill_preopen.pre_llm_call and ablation.NO_SKILLS in off)
                                           or (f is swarm.pre_llm_call and ablation.NO_SWARM in off)))
    for fn in fns:
        try:
            out = fn(session_id=session_id, turn_id=turn_id, user_message=user_message, **kw)
        except Exception:  # noqa: BLE001 - never break the gateway
            out = None
        if isinstance(out, dict) and out.get("context"):
            parts.append(str(out["context"]))
    return {"context": "\n\n".join(parts)} if parts else None


def _transform_chain(fns):
    """One ``transform_tool_result`` for the whole plugin. Upstream keeps only the FIRST string a transform hook returns
    (model_tools._apply_transform_tool_result_hook), so two of ours on one result dropped one of them: a background
    notice already taken off its queue was lost when the browser mask answered first, and a context note (plan
    footer, read guard) could never ride a result another hook touched. Here each one gets the result as the previous
    ones left it, in registration order (the security ones first, the context notes last). None: nobody changed it."""
    def transform_tool_result(**kw):
        result, changed = kw.get("result"), False
        for fn in fns:
            try:
                out = fn(**{**kw, "result": result})
            except Exception:  # noqa: BLE001 - one hook never breaks the others (upstream isolates them too)
                log.debug("transform_tool_result %s failed", getattr(fn, "__name__", fn), exc_info=True)
                continue
            if isinstance(out, str):
                result, changed = out, True
        return result if changed else None
    transform_tool_result.chain = fns
    return transform_tool_result


class _PluginCtx:
    """``ctx`` as the plugin's modules see it: everything is upstream's, except that their ``transform_tool_result``
    hooks are collected into one chain (``_transform_chain``) that ``register`` installs last."""

    def __init__(self, ctx):
        self._ctx = ctx
        self.transforms = []
        self.finished = False

    def register_hook(self, name, fn, *args, **kwargs):
        if name == "transform_tool_result" and not args and not kwargs:
            self.transforms.append(fn)
            return None
        return self._ctx.register_hook(name, fn, *args, **kwargs)

    def __getattr__(self, name):
        if name == "register_system_prompt_section":
            # Every Vixi section renders only in a session that has a tool it is about (toolset_scope.gate_section): a
            # ``-t terminal,web`` session gets no Connect-button, live-card, workspace or calendar text. An upstream
            # without sections raises AttributeError here, as before.
            register = getattr(self._ctx, name)
            ablation = _sub('ablation')
            toolset_scope = _sub('toolset_scope')
            if ablation.is_on(ablation.UPSTREAM_PROMPT):   # benchmark ablation: upstream's prompt only, no Vixi section
                return lambda *args, **kwargs: None

            def register_system_prompt_section(id, content, *args, **kwargs):
                return register(id, toolset_scope.gate_section(id, content), *args, **kwargs)
            return register_system_prompt_section
        return getattr(self._ctx, name)


def _context_hooks(ctx) -> None:
    context_state = _sub('context_state')
    skills = _sub('skills')
    context_guard = _sub('context_guard')
    plan_recite = _sub('plan_recite')
    work_progress = _sub('work_progress')
    web_fallback = _sub('web_fallback')
    privacy_denied = _sub('privacy_denied')
    unconnected = _sub('unconnected')
    """Turn context that must stay right in long chats (docs/handoffs/context/DESIGN.md, TC-3/TC-4): compaction
    generations (context_state), pre-opened leaves forgotten when a compaction summarizes them away, the main chat's
    read budget (context_guard), the plan recited on continuations (its own pre_llm_call: its block is the last one
    under the message) and as a mid-turn footer (last in the transform chain). Patches reach live_state through the ``hermes_cloud_context_state`` alias."""
    sys.modules.setdefault("hermes_cloud_context_state", context_state)
    context_state.on_compaction(lambda sid: skills.forget_preopened(sid))
    for hook, fn in (("post_compaction", context_state.on_post_compaction), ("pre_llm_call", context_guard.pre_llm_call),
                     ("pre_llm_call", plan_recite.pre_llm_call),
                     ("post_compaction", work_progress.on_post_compaction),
                     ("transform_tool_result", web_fallback.transform_tool_result),    # S10: a blocked page names the browser routes
                     ("transform_tool_result", privacy_denied.transform_tool_result),  # macOS privacy denial: one instruction, no retry loop
                     ("transform_tool_result", unconnected.transform_tool_result),     # headless: a not-connected service names the next route
                     ("transform_tool_result", unconnected.policy_search_hint),        # headless: a policy is a document in the apps, not an endpoint
                     ("transform_tool_result", context_guard.transform_tool_result),   # TC-1: the main chat's read budget
                     ("transform_tool_result", work_progress.transform_tool_result),   # reading jobs: sources / own files
                     ("transform_tool_result", plan_recite.transform_tool_result)):
        try:
            ctx.register_hook(hook, fn)
        except Exception as _exc:  # noqa: BLE001 - an upstream without the hook: the rest still works
            log.debug("plugin: suppressed error: %s", _exc)


def _finish_hooks(ctx) -> None:
    """The context hooks, then the one transform chain (once; before the warm-up, which must start last)."""
    if getattr(ctx, "finished", True):
        return
    ctx.finished = True
    _context_hooks(ctx)
    if ctx.transforms:
        try:
            ctx._ctx.register_hook("transform_tool_result", _transform_chain(list(ctx.transforms)))
        except Exception:  # noqa: BLE001
            log.warning("transform_tool_result chain not registered", exc_info=True)


def register(ctx):
    ctx = _PluginCtx(ctx)
    try:
        _register(ctx)
    finally:
        _finish_hooks(ctx)   # normally already done inside _register; here when it raised before that point


def _register(ctx):
    from . import (
        ablation, answer_check, answer_style, approvals, browser, browser_linger,
        client, code_context, coding, connected, connectors, delegation_ext, eager, edu,
        env_clock, files, interrupts, messaging, model_tiers, org, payments,
        plan_usage, policy, prompt, prompt_shape, schedule, session_devices, shopify,
        site_logins, skills, swarm, timing, title_prompt, tool_deadline, toolset_scope, ui,
        vixi_turn, warmup, work, work_progress, work_watch, workspaces,
    )
    try:  # desktop gateway: stop with the node that started it (HERMES_PARENT_FD, parent_watch.py)
        if warmup.is_any_gateway_process():
            from . import parent_watch
            parent_watch.start()
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    _trust_instance_secrets()
    _log_secret_scope("at plugin load")
    try:
        import threading
        t = threading.Timer(35.0, _log_secret_scope, args=("35 s after plugin load",))
        t.daemon = True
        t.start()
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    _protect_file_reads()
    _vixi_floor_copy()
    _scrub_tool_env()
    _toolchain_env_for_code()
    try:  # turn timing: the first model call of each API turn (timing.py)
        ctx.register_hook("pre_llm_call", timing.pre_llm_call)
    except Exception as _exc:
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # one `vixi-turn` log line per turn (vixi_turn.py); registered first so its turn clock starts before the other pre_llm_call hooks
        vixi_turn.register(ctx)
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # the user's interrupt stops side effects: guard on pre_tool_call (first), turn-end events for other modules (interrupts.py)
        interrupts.register(ctx)
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    from . import context_events; context_events.register(ctx)  # context.compacted on the chat's stream (never raises)
    from . import meter_hooks; meter_hooks.register(ctx)  # exact usage per model call -> context.usage on the stream (meter_hooks.py)
    try:  # plain wording if an upstream system-path refusal still reaches the model (p05_vixi_copy.py is the main fix)
        from . import file_copy
        ctx.register_hook("transform_tool_result", file_copy.file_refusal_copy)
    except Exception as _exc:
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # who approved: "approved by the user" is wrong when the Smart judge / Auto did (approvals.transform_tool_result)
        ctx.register_hook("transform_tool_result", approvals.transform_tool_result)
    except Exception as _exc:
        log.debug("plugin: suppressed error: %s", _exc)
    # Swarms (delegation_ext.py, docs/SWARM.md §4): plug into image patch p08; device binding + per-run spend gate run before
    # the approval gate so its card names the bound device.
    delegation_ext.register(ctx)
    # Model per helper (model_tiers.py, docs/SWARM.md §4): the `vixi` delegation backend adds delegate_task's `tier`.
    model_tiers.register(ctx)
    # Auto chat titles in the person's voice (title_prompt.py, QA-111).
    title_prompt.install()
    try:  # live state pinned next to the plan at each compaction (image patch p32, agent/vixi_context.py; contract: context_state.py)
        from agent import vixi_context
        from . import context_state
        vixi_context.bind("live_state", context_state.pinned_state)
        # a compaction waits one model call while sources read since the last write are unrecorded (CTX-13)
        vixi_context.bind("unrecorded_reads", work_progress.unrecorded_reads)
    except Exception as _exc:  # noqa: BLE001 - outside the patched image
        log.debug("plugin: suppressed error: %s", _exc)
    # Per-chat approval mode (approvals.py): the gate, Smart's delete-floor release, and the mode-change turn note.
    for hook, fn in (("pre_tool_call", approvals.pre_tool_call), ("post_tool_call", approvals.post_tool_call),
                     ("pre_llm_call", approvals.pre_llm_call)):
        try:
            ctx.register_hook(hook, fn)
        except Exception as _exc:
            log.debug("plugin: suppressed error: %s", _exc)
    try:  # session devices: node tools default to the chat's device; a computer the user disconnected is refused
        ctx.register_hook("pre_tool_call", session_devices.pre_tool_call)
    except Exception as _exc:
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # Facebook only in the user's own browser, never fetched from the cloud (shopping.pre_tool_call)
        from . import shopping as _shopping; ctx.register_hook("pre_tool_call", _shopping.pre_tool_call)  # noqa: E702
    except Exception as _exc:
        log.debug("plugin: suppressed error: %s", _exc)
    # Vixi AI for Work org policy, shadow proposals and taint (no-ops unless the user is in an org; policy.py).
    for hook, fn in (("pre_tool_call", policy.pre_tool_call), ("post_tool_call", policy.post_tool_call)):
        try:
            ctx.register_hook(hook, fn)
        except Exception as _exc:
            log.debug("plugin: suppressed error: %s", _exc)
    # Scheduled jobs: Vixi delivery + tool-less plain reminders, and no upstream delivery jargon (schedule.py).
    schedule.register(ctx)
    try:  # one pre_llm_call for the plugin: live-card tap check, Connect card continuation, pre-opened leaf
        ctx.register_hook("pre_llm_call", _pre_llm_call)
    except Exception as _exc:  # noqa: BLE001 - older gateways: the prompt rules still apply
        log.debug("plugin: suppressed error: %s", _exc)
    sys.modules.setdefault("hermes_cloud_vault", client)
    ctx.register_tool(name="request_credential", toolset="hermes_cloud", schema=REQUEST_CREDENTIAL_SCHEMA,
                      handler=_handle_request_credential)
    tool_deadline.extend(ctx, "request_credential", client.credential_timeout() + 60)   # it waits up to 10 min for a person
    ctx.register_tool(name="hermes_cloud_hold_awake", toolset="hermes_cloud", schema=HOLD_AWAKE_SCHEMA,
                      handler=_handle_hold_awake)
    ctx.register_tool(name="browser_handoff", toolset="hermes_cloud", schema=BROWSER_HANDOFF_SCHEMA,
                      handler=_handle_browser_handoff)
    ctx.register_tool(name="connected_api", toolset="hermes_cloud", schema=connected.SCHEMA, handler=connected.handle)
    # computer_use is ALWAYS registered. It used to be hidden behind a start-up availability check, but the instance builds its
    # tool list when it starts, so a computer paired (or switched on) afterwards stayed invisible to the model until the instance
    # was restarted (native retest: Linux node paired after wake -> "the computer-control tool isn't in my toolset").
    # With no ready computer the handler answers {error: no_computer_use} (tests/test_hands.py).
    for name, schema in NODE_TOOL_SCHEMAS.items():
        ctx.register_tool(name=name, toolset="hermes_cloud_nodes", schema=schema, handler=_node_handler(name))
    browser.register(ctx)
    messaging.register(ctx)
    payments.register(ctx)
    files.register(ctx)
    try:  # media finder: find + download movies, music, books (media.py, docs/MEDIA.md); staging instances only
        from . import media; media.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("media tools not registered", exc_info=True)
    if not ablation.is_on(ablation.NO_SKILLS):   # benchmark ablation: no skill_find / skill_edit / skill_tool
        skills.register(ctx)  # skill_find + skill_edit over the capability tree (skills.py)
    try:  # skill_tool: code the agent saves as a reviewed, sandboxed tool (skill_tools.py, docs/SKILLS-REGISTRY.md)
        if not ablation.is_on(ablation.NO_SKILLS):
            from . import skill_tools; skill_tools.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("skill_tool not registered", exc_info=True)
    try:  # the cloud browser outlives the turn so the user can take over (browser_linger.py)
        if browser_linger.install():
            ctx.register_hook("pre_llm_call", browser_linger.turn_started)   # a new turn owns its browser again
    except Exception as _exc:  # noqa: BLE001 - upstream's per-turn cleanup stays
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # browser_vault save_login through the secure sheet + Saved site logins (site_logins.py)
        site_logins.register(ctx)
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    connectors.register(ctx)  # connectors(list|status|connect|request|setup_guide) (connectors.py)
    edu.register(ctx)
    ui.register(ctx)  # live cards: ui_show / ui_update, prompt section (ui.py); its tap check runs in _pre_llm_call
    shopify.register(ctx)
    try:  # shopping: maps, shop_rank, deals (shopping.py, docs/SHOPPING.md)
        from . import shopping; shopping.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("shopping tools not registered", exc_info=True)
    try:  # everyday maps (directions + map cards; replaces shopping's maps entry; maps.py, docs/INTEGRATIONS.md)
        from . import maps; maps.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("maps tool not registered", exc_info=True)
    try:  # weather (weather.py, docs/INTEGRATIONS.md); separate so a maps failure never drops it
        from . import weather; weather.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("weather tool not registered", exc_info=True)
    try:  # device positions from "Use my location" are one-time: never written to memory (location_guard.py)
        from . import location_guard; ctx.register_hook("pre_tool_call", location_guard.pre_tool_call)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("location guard not registered", exc_info=True)
    try:  # runs, boards, mailboxes, chat-to-chat (swarm.py, docs/SWARM.md §3); never blocks the other tools
        if not ablation.is_on(ablation.NO_SWARM):   # benchmark ablation: no board / mailbox / cross-chat swarm tools
            swarm.register(ctx)
    except Exception:  # noqa: BLE001
        log.warning("swarm tools not registered", exc_info=True)
    try:  # wake_me: the root chat continues later, at a time or on an event (swarm_wake.py, docs/SWARM.md §14.5)
        if not ablation.is_on(ablation.NO_SWARM):
            from . import swarm_wake; swarm_wake.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("wake_me not registered", exc_info=True)
    try:  # coding: file change history + undo, code_outline, the verify nudge (coding.py, docs/CODING.md)
        coding.register(ctx)
        code_context.register(ctx)
        from . import github_git; github_git.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("coding tools not registered", exc_info=True)
    try:  # research answer check: one check turn before an answer that rests on search snippets (answer_check.py, opt-in, default off)
        answer_check.register(ctx)
    except Exception:  # noqa: BLE001
        log.warning("answer_check not registered", exc_info=True)
    try:  # answer style check: one restructure turn for a wall-of-text answer (answer_style.py, opt-in, default off)
        answer_style.register(ctx)
    except Exception:  # noqa: BLE001
        log.warning("answer_style not registered", exc_info=True)
    try:  # background processes: completion / watch notices to the chat, Stop from the app (background.py, patch p15)
        from . import background; background.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("background notices not registered", exc_info=True)
    eager.apply()  # the everyday tools stay in every request (eager.py); the rest load on demand
    eager.apply_named()  # deferred tools that make things, named in the tool_search description (eager.py)
    eager.diet()  # shorter terminal / search_files schemas, same arguments and safety rules (eager.py, R4-C4)
    work_progress.schema_note()  # read_file: one or two documents per call, results recorded as it goes (work_progress.py)
    # recall.py: memory lookups point at this chat and session_search; session_search + memory_tree are the always-visible
    # core recall pair (never deferred), and RECALL_RULE (check both stores before answering or abstaining about the
    # user's past) rides on both tools' texts (R4-H1).
    from . import recall; recall.register(ctx)  # noqa: E702
    try:  # Calendar / Todos / Automations tools, their approval gate, the Now section + per-turn "Now:" line; cronjob_manage hidden (docs/TIME.md, time_common.py)
        from . import time_common; time_common.register_all(ctx)  # noqa: E702
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # Workspaces: tools, the post_llm_call notes writer / router, the one-line prompt section (workspaces.py)
        workspaces.register(ctx)
    except Exception:  # noqa: BLE001
        log.warning("workspace tools not registered", exc_info=True)
    try:  # Software factory: code_delegate with the per-project agent allow-list (factory.py)
        from . import factory; factory.register(ctx)  # noqa: E702
    except Exception:  # noqa: BLE001
        log.warning("code_delegate not registered", exc_info=True)
    try:  # -t / API toolset picks leave out Vixi's toolsets and their prompt (toolset_scope.py)
        toolset_scope.apply()
    except Exception as _exc:  # noqa: BLE001 - upstream's selection and prompt stay
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # the host date line is a default; the environment's own clock wins; VIXI_HOST_DATE=omit drops it (env_clock.py)
        env_clock.apply()
    except Exception as _exc:  # noqa: BLE001 - upstream's date line stays
        log.debug("plugin: suppressed error: %s", _exc)
    try:
        if not ablation.is_on(ablation.UPSTREAM_PROMPT):   # benchmark ablation: upstream's help text and skills block stay
            prompt_shape.apply()  # upstream's Hermes help text and skill list -> the capability-tree index (prompt_shape.py)
    except Exception as _exc:  # noqa: BLE001 - the prompt stays upstream's
        log.debug("plugin: suppressed error: %s", _exc)
    try:
        # Bounded: register() runs under upstream's 5 s load deadline, and org.context() otherwise waits up to 4 s on the
        # sidecar. The result is cached, so a slow answer here only means the work tools wait for the next boot.
        org_ctx = org.context(lambda: org.fetch_context(timeout=REGISTER_FETCH_TIMEOUT_S))
    except Exception:  # noqa: BLE001
        org_ctx = None
    in_org = work.register(ctx, org_ctx or {})
    log.info("work tools: in_org=%s (%d tools)", in_org, len(work.registered()))
    try:  # org changes while the gateway runs (create/join/leave, a first read that failed): reconcile the tools
        work_watch.start()
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    # Live per-user facts only (prompt.py); the how-to text is in the capability tree.
    register_section = getattr(ctx, "register_system_prompt_section", None)
    if callable(register_section):
        register_section(prompt.SECTION_ID, prompt.section(), position="after_memory", max_chars=prompt.MAX_CHARS + 100)
        try:  # Auto chats: what runs without asking (empty outside Auto)
            register_section(prompt.AUTO_SECTION_ID, prompt.auto_section(), position="after_memory",
                             max_chars=prompt.AUTO_SECTION_MAX_CHARS)
        except Exception as _exc:  # noqa: BLE001
            log.debug("plugin: suppressed error: %s", _exc)
        try:  # the plan, its daily AI allowance and the rules (one allowance for the whole chat, teams included)
            register_section(plan_usage.SECTION_ID, plan_usage.section(), position="after_memory",
                             max_chars=plan_usage.MAX_CHARS + 100)
        except Exception as _exc:  # noqa: BLE001
            log.debug("plugin: suppressed error: %s", _exc)
        try:  # Shopify stores + approval mode + coding agent (tiny; empty unless a store is connected)
            register_section(prompt.SHOPIFY_SECTION_ID, prompt.shopify_section(), position="after_memory",
                             max_chars=prompt.SHOPIFY_MAX_CHARS + 100)
        except Exception as _exc:  # noqa: BLE001
            log.debug("plugin: suppressed error: %s", _exc)
        try:  # org name, role, Spaces (+ job, owner, stage for AI teammates) and the citation rules; "" outside an org
            register_section(prompt.WORK_SECTION_ID, prompt.work_section(), position="after_memory",
                             max_chars=prompt.WORK_MAX_CHARS + 100)
        except Exception as _exc:  # noqa: BLE001
            log.debug("plugin: suppressed error: %s", _exc)
        try:  # the sections' inputs, fetched in parallel now instead of cold one after another in the first turn
            prompt.warm_inputs(shopify=True, work=in_org)
        except Exception as _exc:  # noqa: BLE001
            log.debug("plugin: suppressed error: %s", _exc)
    _finish_hooks(ctx)
    # Last, never first: the warm-up imports run_agent/model_tools (seconds of import locks and GIL on the instance's
    # 2-CPU share). Started at the top of register() it starved this very load past the load deadline
    # (plugins.load_timeout_seconds, then 5 s; config_init now manages 120 s) and the plugin lost every tool. It also
    # waits for the discovery sweep, then writes what this gateway registered (warmup.check_plugin) so the sidecar
    # notices an abandoned load (QA r3 #50) instead of node_run and delegation vanishing silently.
    try:  # boot work Vixi does not need: the dashboard mount and the bundled-skills sync (boot_trim.py)
        if warmup.is_gateway_process():
            from . import boot_trim
            boot_trim.apply()
            boot_trim.openai_probe()
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # idle CPU: upstream timers that poll for things that announce themselves (idle_trim.py)
        if warmup.is_gateway_process():
            from . import idle_trim
            idle_trim.apply()
    except Exception as _exc:  # noqa: BLE001
        log.debug("plugin: suppressed error: %s", _exc)
    try:  # wake latency: warm what the first API turn builds, then tell the sidecar (warmup.py)
        warmup.start_gateway_warmup()
    except Exception as _exc:  # noqa: BLE001 - the turn then initializes lazily, as upstream does
        log.debug("plugin: suppressed error: %s", _exc)
