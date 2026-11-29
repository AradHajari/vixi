"""The eager tool schemas we own stay small (they are in every request; tree bench audit T1/T5) and keep their safety
rules. Recipes and examples live in the leaves the schemas name."""
from __future__ import annotations

import json

import pytest

from hermes_cloud import hermes_plugin
from hermes_cloud.hermes_plugin import browser, connected, edu, files, payments, plan_usage, prompt, prompt_shape, skills, time_common, ui, workspaces

BUDGET = {  # chars of json.dumps(schema); PRM-01/PRM-07/PRM-13 CI budget gates
    "ui_show": (ui.SHOW_SCHEMA, 1950),
    "ui_update": (ui.UPDATE_SCHEMA, 850),
    "request_payment": (payments.SCHEMAS["request_payment"], 2200),
    "connected_api": (connected.SCHEMA, 1400),
    "file_inspect": (files.INSPECT_SCHEMA, 950),
    "document_create": (files.DOCUMENT_SCHEMA, 1050),
    "spreadsheet_create": (files.SPREADSHEET_SCHEMA, 1100),
    "share_file": (files.SHARE_SCHEMA, 820),
    "skill_find": (skills.FIND_SCHEMA, 760),
    "node_put_file": (hermes_plugin.NODE_TOOL_SCHEMAS["node_put_file"], 1050),
    "skill_edit": (skills.EDIT_SCHEMA, 1400),
}


STUDY = ("make_quiz", "make_flashcards", "make_notes", "study_plan")


def test_study_tools_eager_schemas_stay_within_budget():
    """The four study tools are eager for every account (eager.EAGER_TOOLS): ~10 KB in the cached tools block,
    measured 2026-11-02 (about 10.4 KB with the one-line "First call for ..." lead of each description). Trim make_quiz's prose before raising this."""
    schemas = {n: s for n, s, _ in edu.TOOLS if n in STUDY}
    assert sorted(schemas) == sorted(STUDY)
    assert sum(len(json.dumps(s, ensure_ascii=False)) for s in schemas.values()) <= 10_500


def test_grade_submissions_eager_schema_stays_within_budget():
    """grade_submissions is eager for every account (eager.EAGER_TOOLS): 4457 chars measured 2026-11-02."""
    schema = next(s for n, s, _ in edu.TOOLS if n == "grade_submissions")
    assert len(json.dumps(schema, ensure_ascii=False)) <= 4700


@pytest.mark.parametrize("name", sorted(BUDGET))
def test_schema_budget(name):
    schema, budget = BUDGET[name]
    assert schema["name"] == name
    assert len(json.dumps(schema, ensure_ascii=False)) <= budget


def test_shop_rank_eager_schema_stays_within_budget():
    """shop_rank is eager for every account (eager.EAGER_TOOLS, docs/SHOPPING.md): 2545 chars measured 2026-11-09."""
    from hermes_cloud.hermes_plugin import shopping
    assert "shop_rank" in eager.EAGER_TOOLS and "shop_rank" not in eager.named_names()
    assert len(json.dumps(shopping.SHOP_RANK_SCHEMA, ensure_ascii=False)) <= 2700


def test_browser_exec_text_budget_and_purpose():
    text = browser.EXEC_HEADER + browser.EXEC_VISION + browser.EXEC_HELPERS
    assert len(text) <= 1450  # PRM-07 compacted (was 1900): ~2,350 in the request (was 3,268). 1500 -> 1750: page rules (w2-web-settle) + filters/blocked-page route (web-rebase C) + finish check (web-access d1); 1750 -> 1900: explicit-dates rule (quality-web)
    assert browser.EXEC_HEADER.startswith("Operate websites in your cloud browser (open, read, click, fill, screenshot).")
    # quality-web: a task's stated dates are used as written (REAL fly-unified: the agent stopped to ask "did you mean 2026?")
    assert "Use the dates the task states, as written" in browser.EXEC_HEADER and "never to confirm a year" in browser.EXEC_HEADER
    assert "Not for computing, files or shell commands: use terminal (or execute_code when asked)." in browser.EXEC_HEADER
    # credentials: never typed with this tool (upstream appends its vault note after "see the vault note below")
    assert "never guess credentials" in browser.EXEC_HELPERS and "vault note below" in browser.EXEC_HELPERS


def test_browser_exec_shaping_replaces_upstream_globals(monkeypatch):
    import sys
    import types
    mod = types.ModuleType("tools.browser_use_cli")
    mod._HEADER_BASE, mod._HEADER_VISION, mod._HELPERS_DIGEST = "a", "b", "c"
    monkeypatch.setitem(sys.modules, "tools.browser_use_cli", mod)
    assert browser.shape_browser_exec() == ["_HEADER_BASE", "_HEADER_VISION", "_HELPERS_DIGEST"]
    assert mod._HEADER_BASE == browser.EXEC_HEADER and mod._HELPERS_DIGEST == browser.EXEC_HELPERS


def test_payment_rules_stay_in_the_schema():
    d = payments.SCHEMAS["request_payment"]["description"]
    for needle in ("approve", "approval mode", "never invent a route", "ask how to pay", "ONE request per purchase",
                   "full total", "never split", "cancel_payment", "complete_payment", "card numbers", "other payment details"):
        assert needle in d, needle
    props = payments.SCHEMAS["request_payment"]["parameters"]["properties"]
    assert payments.SCHEMAS["request_payment"]["parameters"]["required"] == ["merchant", "purpose", "amount", "currency"]
    assert {"network_business_profile", "acp_checkout_url", "duffel_offer_id", "duffel_passengers", "merchant_account",
            "saved_method"} <= set(props)


def test_connected_api_keeps_its_rules():
    d = connected.SCHEMA["description"]
    for needle in ("clear yes", "Auto", "request_payment", "duffel_offer_id", "read-only", "skill_find",
                   "never see the token", "not_connected"):
        assert needle in d, needle
    conn_prop = connected.SCHEMA["parameters"]["properties"]["connection"]
    assert conn_prop["type"] == "string" and "enum" not in conn_prop and len(connected.PROVIDERS) >= 40


def test_moved_recipes_are_in_their_leaves():
    tree = skills.Tree(skills.shipped_root())
    pay = tree.nodes["payments/pay"]["text"]
    for needle in ("network_business_profile", "acp_checkout_url", "merchant_account", "never invent", "ask the user how"):
        assert needle in pay, needle
    cloud = tree.nodes["browser/cloud"]["text"]
    for needle in ("JSON or CSV file in the workspace", "agent_helpers.py", "session", "timeout_s"):
        assert needle in cloud, needle
    read = tree.nodes["files/read"]["text"]
    assert "OCR" in read and "SQLite" in read
    flights = tree.nodes["payments/flights"]["text"]
    assert "born_on" in flights and "phone_number" in flights
    for p in ("payments/pay", "browser/cloud", "files/read"):
        assert len(tree.nodes[p]["text"]) <= skills.LEAF_BODY_MAX, p


# ---- R4-C4: upstream's terminal and search_files, shortened in place (eager.diet)
from hermes_cloud.hermes_plugin import eager  # noqa: E402

UPSTREAM_TERMINAL = {
    "name": "terminal", "description": "Execute shell commands ... long prose ...",
    "parameters": {"type": "object", "required": ["command"], "properties": {
        "command": {"type": "string", "description": "The shell command to execute"},
        "background": {"type": "boolean", "description": "x", "default": False},
        "timeout": {"type": "integer", "minimum": 1,
                    "description": "Max seconds (default 180, foreground max 600). Finishing early returns at once."},
        "workdir": {"type": "string", "description": "x"},
        "pty": {"type": "boolean", "description": "x", "default": False},
        "notify": {"description": "x", "anyOf": [{"type": "boolean"}, {"type": "array", "items": {"type": "string"}}]},
        "heartbeat": {"type": "integer", "minimum": 0, "default": 0, "description": "x"},
        "persist_on_release": {"type": "boolean", "default": False, "description": "x"},
        "future_arg": {"type": "string", "description": "an argument upstream adds later keeps its text"}}}}


def test_diet_keeps_arguments_and_safety_rules(monkeypatch):
    import copy
    import sys
    import types
    term = copy.deepcopy(UPSTREAM_TERMINAL)
    monkeypatch.setitem(sys.modules, "tools.terminal_tool", types.SimpleNamespace(TERMINAL_SCHEMA=term))
    monkeypatch.setitem(sys.modules, "tools.file_tools", types.SimpleNamespace(SEARCH_FILES_SCHEMA={"name": "other"}))
    monkeypatch.setitem(sys.modules, "tools.registry", types.SimpleNamespace(registry=None))
    assert eager.diet() == ["terminal"]   # an unknown shape (and no registry) is left alone
    before, after = UPSTREAM_TERMINAL["parameters"], term["parameters"]
    assert set(after["properties"]) == set(before["properties"]) and after["required"] == ["command"]
    for k, spec in before["properties"].items():   # only descriptions change: types, enums, defaults stay
        assert {x: v for x, v in spec.items() if x != "description"} == \
            {x: v for x, v in after["properties"][k].items() if x != "description"}
    assert "foreground max 600" in after["properties"]["timeout"]["description"]
    assert after["properties"]["future_arg"]["description"] == "an argument upstream adds later keeps its text"
    text = term["description"]
    for rule in ("Never background a sleep or polling loop", "process_manage", "read_file, search_files, patch and write_file",
                 "never pipe through head/tail"):
        assert rule in text, rule
    assert "explicitly wants the job to outlive the conversation" in after["properties"]["persist_on_release"]["description"]


def test_diet_budgets():
    term = len(eager.TERMINAL_DESCRIPTION) + sum(len(v) for v in eager.TERMINAL_PARAMS.values())
    search = len(eager.SEARCH_FILES_DESCRIPTION) + sum(len(v) for v in eager.SEARCH_FILES_PARAMS.values())
    # terminal +250 for the background rules (BACKGROUND.md: background + notify, timeout moves to background, no polling)
    assert term <= 1350 and search <= 600     # in the request: terminal ~2,000 (was 2,707), search_files ~1,340 (was 2,295)
    assert "instead of grep/rg/find/ls in terminal" in eager.SEARCH_FILES_DESCRIPTION
    assert len(eager.named_listing()) <= 1800  # 1600 -> 1700 for workspace_* / wake_me (prompt diet sf-eff 2026-11-23: ~1k tokens of schema out of every request); 1550 -> 1600 for repo_map/file_digest (named, no longer eager: -800 chars of schema per chat; audit 2026-11-23); the tool_search tail (R3-C2): 700 -> 800 for maps / shop_rank / deals (docs/SHOPPING.md), +file_changes (docs/CODING.md), 1450 -> 1550 for media_search/media_get (F8 M2) + shop_check (F1), 1527 measured; shorter wording raised failed calls
    for n in eager.named_names():
        assert n in eager.named_listing()


# ---- PRM-13: Total-prompt, eager-schema, disjointness, and plugin-section budget gates ----

def test_eager_and_named_tools_are_disjoint():
    """PRM-04 / PRM-13: no tool may be both eager (full schema) and in NAMED_TOOLS (tool_search tail)."""
    overlap = set(eager.EAGER_TOOLS) & set(eager.named_names())
    assert overlap == set(), f"Duplicate tools in EAGER_TOOLS and NAMED_TOOLS: {sorted(overlap)}"


def test_total_owned_eager_schemas_budget():
    """PRM-13: cumulative serialized size of Vixi-owned eager tool schemas stays under CI budget."""
    owned = [
        ui.SHOW_SCHEMA,
        ui.UPDATE_SCHEMA,
        payments.SCHEMAS["request_payment"],
        connected.SCHEMA,
        files.INSPECT_SCHEMA,
        files.DOCUMENT_SCHEMA,
        files.SPREADSHEET_SCHEMA,
        files.SHARE_SCHEMA,
        skills.FIND_SCHEMA,
        hermes_plugin.NODE_TOOL_SCHEMAS["node_put_file"],
        hermes_plugin.BROWSER_HANDOFF_SCHEMA,
    ]
    total = sum(len(json.dumps(s, ensure_ascii=False)) for s in owned)
    b_exec = len(browser.EXEC_HEADER + browser.EXEC_VISION + browser.EXEC_HELPERS)
    assert total + b_exec <= 14_300, f"Owned eager schemas + browser_exec = {total + b_exec} > 13800"


def test_prompt_surfaces_ci_budget():
    """PRM-01 / PRM-03 / PRM-06 / PRM-09 / PRM-13: core prompt surfaces stay within strict char budgets."""
    from pathlib import Path
    import ast, importlib.util, sys, types

    root = Path(__file__).resolve().parents[3]
    soul = (root / "images/hermes-user/rootfs/opt/hermes-cloud/SOUL.md").read_text(encoding="utf-8")
    assert len(soul) <= 4700, f"SOUL.md grew to {len(soul)}c"
    assert len(prompt_shape.TREE_INTRO) <= 450, f"TREE_INTRO grew to {len(prompt_shape.TREE_INTRO)}c"
    assert len(ui.SECTION) <= 450, f"zy-live-cards grew to {len(ui.SECTION)}c"

    idx = skills.render_index(skills.Tree(skills.shipped_root()))
    assert len(idx) <= 3000 and not idx.endswith("…"), f"skills index = {len(idx)}c"

    csrc = (root / "images/hermes-user/rootfs/opt/hermes-cloud/config_init.py").read_text(encoding="utf-8")
    api_hint = next(
        ast.literal_eval(n.value) for n in ast.parse(csrc).body
        if isinstance(n, ast.Assign) and any(getattr(t, "id", None) == "API_SERVER_HINT" for t in n.targets)
    )
    assert len(api_hint) <= 550, f"API_SERVER_HINT grew to {len(api_hint)}c"

    # vixi-memory PROMPT_HEADER & TOOL_SCHEMA
    mp = root / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory/__init__.py"
    saved_agent = sys.modules.get("agent")
    saved_amp = sys.modules.get("agent.memory_provider")
    try:
        amp = types.ModuleType("agent.memory_provider")
        amp.MemoryProvider = object
        amp.is_trivial_prompt = lambda s: False
        ag = types.ModuleType("agent")
        ag.memory_provider = amp
        sys.modules["agent"] = ag
        sys.modules["agent.memory_provider"] = amp
        spec = importlib.util.spec_from_file_location("_vixi_memory_budget", mp, submodule_search_locations=[str(mp.parent)])
        vm = importlib.util.module_from_spec(spec)
        sys.modules["_vixi_memory_budget"] = vm
        try:
            spec.loader.exec_module(vm)
        finally:
            sys.modules.pop("_vixi_memory_budget", None)
    finally:
        if saved_agent is None:
            sys.modules.pop("agent", None)
        else:
            sys.modules["agent"] = saved_agent
        if saved_amp is None:
            sys.modules.pop("agent.memory_provider", None)
        else:
            sys.modules["agent.memory_provider"] = saved_amp
    assert len(vm.PROMPT_HEADER) <= 1350, f"vixi-memory PROMPT_HEADER = {len(vm.PROMPT_HEADER)}c"
    assert len(json.dumps(vm.TOOL_SCHEMA, ensure_ascii=False)) <= 1950, "vixi-memory TOOL_SCHEMA over budget"


def test_plugin_sections_worst_case_under_6500_chars():
    """PRM-05 / PRM-13: worst-case cumulative plugin sections stay strictly < 6,500c (upstream drop cliff is 8,000c)."""
    conns = [
        {"id": "google", "name": "Google", "account": "user@example.com", "state": "needs_attention", "readOnly": True, "askScopes": ["tasks_edit"]},
        {"id": "google_classroom", "name": "Google Classroom", "account": "user@example.com", "state": "connected"},
        {"id": "slack", "name": "Slack", "account": "User Slack", "state": "connected"},
        {"id": "spotify", "name": "Spotify", "state": "connected"},
        {"id": "github", "name": "GitHub", "state": "connected"},
        {"id": "whatsapp", "name": "WhatsApp", "account": "+15142092663", "state": "needs_attention"},
        {"id": "computers", "name": "Computers", "account": "Mac-742.lan", "state": "connected"},
    ]
    browsers = [
        {"id": "b1", "name": "Chrome on Mac 6", "online": True, "browser": {"kind": "chrome"}},
        *[{"id": f"b{i}", "name": f"Chrome on Mac {i}", "online": False, "browser": {"kind": "chrome"}} for i in range(2, 8)],
    ]
    sec_conn = prompt.render(conns, browsers)
    assert "(+6 offline)" in sec_conn  # PRM-05: offline browsers collapsed when an online browser exists
    sec_auto = prompt.render_auto({"mode": "auto", "autoAllow": ["shell", "files", "browser", "messages", "accounts", "passwords"]})
    sec_now = (
        "Time when these instructions were written: Sat 28 Nov 2026, 08:41 America/Toronto (UTC-05:00).\n"
        "Next events: none in the next 3 days.\nTodos today: 0 open.\n" + time_common.NOW_RULE
    )
    sec_plan = plan_usage.render({"plan": "pro", "policy": "Plan: Vixi AI Pro. It has no daily AI allowance: chats, research teams, automations and images are not capped per day."})
    sec_ws = workspaces.SECTION_TEXT
    sec_ui = ui.SECTION
    sec_work = prompt.WORK_RULES
    sec_shopify = "x" * prompt.SHOPIFY_MAX_CHARS  # worst-case Shopify section at its hard cap

    total = sum(len(s) for s in (sec_auto, sec_now, sec_plan, sec_ws, sec_conn, sec_ui, sec_work, sec_shopify))
    assert total < 6500, f"Worst-case cumulative plugin sections = {total}c >= 6500c (8000c drop cliff!)"
