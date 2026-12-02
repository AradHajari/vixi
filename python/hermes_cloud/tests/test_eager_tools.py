"""Which tools stay in every request (hermes_plugin/eager.py) vs. load on demand (config_init.DEFERRED_TOOLS), and the
connection guides that point the model at each provider's recipes (docs/qa/2026-10-29/fixes/deferred-tools-eager.md)."""
from __future__ import annotations

import ast
import sys
import types
from pathlib import Path

from hermes_cloud.hermes_plugin import connected, connectors, eager, skills

ROOT = Path(__file__).resolve().parents[3]
CONFIG_INIT = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/config_init.py"
TREE = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills"
# Upstream core tools (toolsets._HERMES_CORE_TOOLS at v0.22.4) the findings name.
UPSTREAM_CORE = {"todo_list"}


def deferred_tools() -> tuple[str, ...]:
    """config_init.DEFERRED_TOOLS, read from the source (the module needs the image's helpers to import)."""
    for node in ast.parse(CONFIG_INIT.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "DEFERRED_TOOLS" for t in node.targets):
            return tuple(ast.literal_eval(node.value))
    raise AssertionError("DEFERRED_TOOLS not found")


def test_eager_and_deferred_never_overlap():
    deferred = set(deferred_tools())
    assert not deferred & set(eager.EAGER_TOOLS)  # a name in `defer` is deferred even when core
    assert "todo_list" not in deferred  # the plan is the turn's first call


def test_every_hot_tool_is_loaded():
    deferred = set(deferred_tools())
    for name in ("todo_list", "document_create", "spreadsheet_create", "browser_handoff", "connected_api",
                 "request_payment", "file_inspect", "share_file", "skill_find"):
        assert name in eager.EAGER_TOOLS or name in UPSTREAM_CORE, name
        assert name not in deferred, name


def test_apply_appends_once(monkeypatch):
    fake = types.ModuleType("toolsets")
    fake._HERMES_CORE_TOOLS = ["terminal", "share_file"]
    monkeypatch.setitem(sys.modules, "toolsets", fake)
    eager.apply()
    eager.apply()
    core = fake._HERMES_CORE_TOOLS
    assert core[:2] == ["terminal", "share_file"]
    assert len(core) == len(set(core)) and set(eager.EAGER_TOOLS) <= set(core)


def test_apply_without_upstream_is_a_no_op(monkeypatch):
    monkeypatch.setitem(sys.modules, "toolsets", None)  # import fails
    eager.apply()


def test_no_keep_eager_left():
    plugin = ROOT / "python/hermes_cloud/hermes_cloud/hermes_plugin"
    assert not [p.name for p in plugin.glob("*.py") if "keep_eager" in p.read_text(encoding="utf-8")]


def test_connected_api_schema_is_small_enough_to_carry():
    assert len(connected.SCHEMA["description"]) <= 800
    conn = connected.SCHEMA["parameters"]["properties"]["connection"]
    assert conn["type"] == "string" and "enum" not in conn and len(connected.PROVIDERS) >= 40


def test_every_provider_has_its_recipe_in_its_leaf():
    tree = skills.Tree(TREE)
    for cid in connected.PROVIDERS:
        path = skills.path_of(connectors.GUIDES[cid], tree)
        assert path, cid
        text = tree.nodes[path]["text"]
        assert f'"{cid}"' in text or f"`{cid}`" in text or f"({cid})" in text or f'connection="{cid}"' in text, (cid, path)


def test_guides_are_paths(monkeypatch):
    monkeypatch.setattr(skills, "live", lambda: types.SimpleNamespace(tree=lambda: skills.Tree(TREE)))
    rows = [{"id": "google", "name": "Google", "state": "connected", "configured": True},
            {"id": "slack", "name": "Slack", "state": "connected", "configured": True, "setupGuide": "connectors-slack"}]
    out = connectors.listing(fetch=lambda: rows, fetch_browsers=lambda: [{"name": "Chrome", "online": True, "browser": {"kind": "chrome"}}])
    by_id = {r["id"]: r["setup_guide"] for r in out["connected"]}
    assert by_id == {"browser:chrome": "browser/my-browser", "google": "accounts/google", "slack": "accounts/slack"}
    assert connectors.guide_text("accounts/google") is not None and connectors.guide_text("accounts-google") is not None
    assert all(skills.path_of(g, skills.Tree(TREE)) for g in connectors.GUIDES.values())


def test_named_tools_tier_is_small_static_and_deferred():
    # R3-C2: deferred tools that make things, named in the tool_search description; never an eager tool, never a
    # name the image does not ship, ~200 tokens at most (cached in the tools block, the same for every user).
    names = eager.named_names()
    assert len(names) == len(set(names)) and not set(names) & set(eager.EAGER_TOOLS)
    assert len(names) == 57  # +marketplace_search (dec02), +todo_suggest, agent_manage (docs/AGENTS.md §5). PRM-04: +skill_edit, complete_payment, payment_status, cancel_payment, workspace_assign (weather/shop_rank/file_changes/file_links stay eager per QA e2e)
    for n, d in eager.NAMED_TOOLS:
        assert 3 <= len(d.split()) <= 9, (n, d)
    text = eager.named_listing()
    # perf/cost 2026-11-15: study, grading, time and swarm-board entry points joined (~1.4 KB here vs ~40 KB of schema)
    # +media (F8 M2, 2026-11-20): unnamed, the agent never used the media finder (local e2e 4/6 checks vs 12/12)
    # 1450 -> 1550 (2026-11-20, integration): +media_search/media_get (F8 M2) and +shop_check (F1 deal finder, on the deals
    # line); 1527 measured. Keep the bound tight: the next addition must justify itself here.
    assert text == eager.named_listing() and len(text) <= 1800
    assert text.startswith("\n\nThese run when called by name, no search: make_quiz, ")


def test_apply_named_sets_the_bridge_text(monkeypatch):
    fake = types.ModuleType("tools.tool_search")
    fake.VIXI_NAMED_TOOLS = ""
    pkg = types.ModuleType("tools")
    pkg.tool_search = fake
    monkeypatch.setitem(sys.modules, "tools", pkg)
    monkeypatch.setitem(sys.modules, "tools.tool_search", fake)
    eager.apply_named()
    assert fake.VIXI_NAMED_TOOLS == eager.named_listing()
    del fake.VIXI_NAMED_TOOLS  # an upstream without p07: nothing is set
    eager.apply_named()
    assert not hasattr(fake, "VIXI_NAMED_TOOLS")


def test_qa_reachability_tools_are_callable_without_a_search():
    # QA-19 (remind me -> cronjob_manage) is named in the tool_search description, which the model sees in every request;
    # QA-8 (stop sharing -> file_links) and UX-EDU-3 (first quiz/flashcards/notes/plan) are eager, schema in view
    # (recheck 2026-11-02 rc-platform 13.2: named only, the model searched or opened a leaf first); nothing is behind
    # skill_find/tool_search.
    # perf/cost 2026-11-15: reminders -> automation_create (cronjob_manage is a legacy shim), and the study / grading tools
    # are named (no schema in every request); file_links stays eager.
    text = eager.named_listing()
    assert "automation_create, automation_list: reminders" in text
    for name in ("make_quiz", "make_flashcards", "make_notes", "study_plan", "grade_submissions"):
        assert name in eager.named_names() and name not in eager.EAGER_TOOLS, name
        assert name not in deferred_tools(), name
    assert "file_links" in eager.EAGER_TOOLS and "file_links" not in eager.named_names()
    soul = (ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/SOUL.md").read_text(encoding="utf-8")
    assert "file_links" in soul and "cannot be undone" in soul and "need no leaf or search" in soul
    share = skills.Tree(TREE).nodes["files/share"]["text"]
    assert "file_links" in share and "stop" in share


def test_soul_sends_the_make_tools_straight_to_the_call():
    # the rule "open a leaf before first using its tools" made the model skill_find before make_notes/make_flashcards, and
    # in ~1 of 4 plain "quiz me on X" asks (live check 2026-11-02): the exception now sits next to the rule, in SOUL.md and
    # in the tree intro that heads the leaf index, and in each make tool's own description
    from hermes_cloud.hermes_plugin import prompt_shape
    soul = (ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/SOUL.md").read_text(encoding="utf-8")
    assert prompt_shape.MAKE_TOOLS_NO_LEAF in soul and prompt_shape.MAKE_TOOLS_NO_LEAF in prompt_shape.TREE_INTRO
    assert soul.index("`skill_find(query=...)` only when none fits") < soul.index(prompt_shape.MAKE_TOOLS_NO_LEAF) < soul.index("A leaf names its tools")
    from hermes_cloud.hermes_plugin import edu
    for name, schema, _ in edu.TOOLS:
        if name in ("make_quiz", "make_flashcards", "make_notes", "study_plan", "grade_submissions"):
            assert schema["description"].startswith("First call for ") and "no skill_find or search before it" in schema["description"][:140], name


def test_study_tools_leaf_searches_only_given_material_and_pre_opens_for_notes_and_flashcards():
    # a plain topic ("make study notes on X") must not start with study_search; the leaf is pre-opened for the asks that
    # tie it with cram, so the model does not spend a skill_find on it
    from hermes_cloud.hermes_plugin import skill_preopen
    tree = skills.Tree(TREE)
    text = tree.nodes["education/student/study-tools"]["text"]
    assert "only when they point at material they gave" in text and "straight to `make_*`, even if they have sets" in text
    for ask in ("make study notes on the French revolution", "make me flashcards on the Cold War",
                "summarise the causes of WWI as notes", "make me a study plan for learning chemistry over 2 weeks"):
        assert skill_preopen.decide(tree, ask, dense=False) == "education/student/study-tools", ask
    assert skill_preopen.decide(tree, "quiz me on the French revolution, 5 questions", dense=False) == "education/student/cram"


def test_cram_leaf_makes_the_plan_a_card_not_chat_text():
    # "plan my revision for a maths exam in 10 days" pre-opens cram; it used to say "ask for the exam date and topics" and the
    # model wrote the plan as chat text with no tool call (live check 2026-11-02)
    text = skills.Tree(TREE).nodes["education/student/cram"]["text"]
    assert "call `study_plan {exam_at, minutes_per_day}` at once" in text and "never as chat text" in text
    assert "Ask for the exam date" not in text


def test_grading_is_eager_and_the_app_hint_sends_student_work_to_it():
    # recheck 2026-11-02 (rc-platform UX-EDU-6): a Free teacher's "grade these worksheets" was graded in chat / a spreadsheet and the
    # model said "I don't have a batch feature": grade_submissions was deferred, unnamed, and no always-on text mentioned it
    # (the pre-open leaf misses a long prompt: near tie with education/student/explain)
    import ast
    assert "grade_submissions" in eager.named_names() and "grade_submissions" not in deferred_tools()   # named since perf/cost
    src = (ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/config_init.py").read_text()
    hint = next(ast.literal_eval(n.value) for n in ast.parse(src).body
                if isinstance(n, ast.Assign) and any(getattr(t, "id", None) == "API_SERVER_HINT" for t in n.targets))
    assert "grade_submissions at once, on every plan" in hint and "never grade it in the chat or a spreadsheet" in hint
    assert "no batch feature" in hint


def test_vision_analyze_is_never_deferred():
    # An agent given an image file must be able to look at it without a tool_search first (bench P1-image-input-path).
    assert "vision_analyze" not in set(deferred_tools())
