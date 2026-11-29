"""The capability tree (skills.py, docs/skills-tree-spec.md): the shipped tree lints clean, browse/search/open work,
the finder meets its quality and speed bar on the eval set, and skill_edit changes are seen by the next lookup."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import skills, textsearch

ROOT = Path(__file__).resolve().parents[3]
TREE = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills"
EVAL = ROOT / "images/hermes-user/tests/skill_find_eval.py"
SOUL = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/SOUL.md"


@pytest.fixture(scope="module")
def tree():
    return skills.Tree(TREE)


def test_shipped_tree_lints_clean():
    assert skills.lint(TREE) == []


def test_tree_shape(tree):
    tops = {n["path"] for n in tree.top()}
    assert {"computer", "browser", "files", "payments", "accounts", "messaging", "schedule", "shopify", "education",
            "craft", "self"} <= tops
    assert len(tree.leaves) >= 60
    for lp in tree.leaves:
        n = tree.nodes[lp]
        assert len(n["text"]) <= skills.LEAF_BODY_MAX, lp
        assert n["description"] and len(n["description"]) <= skills.DESC_MAX, lp


def test_index_is_small_and_names_every_branch(tree):
    text = skills.render_index(tree)
    assert len(text) <= skills.INDEX_MAX_CHARS == 3500 and not text.endswith("…")   # the spec's budget, untruncated
    for n in tree.top():
        assert f"- {n['path']}:" in text


def test_index_lists_leaf_paths_and_no_tool_names(tree):
    """One hop to a leaf: every leaf is listed under its branch by relative path (nested ones keep their sub-path), and
    no tool names (most are deferred; a name in the prompt invites a direct call that fails)."""
    text = skills.render_index(tree)
    assert "  leaves: " in text and "student/study-tools" in text and "google · microsoft" in text
    for lp in tree.leaves:
        branch, rel = lp.split("/", 1)
        line = next(l for l in text.splitlines()[text.splitlines().index(next(x for x in text.splitlines()
                                                                                 if x.startswith(f"- {branch}:"))) + 1:]
                    if l.startswith("  leaves: "))
        assert rel in line.removeprefix("  leaves: ").split(" · "), lp
    for name in ("connected_api", "request_payment", "computer_use", "cronjob_manage", "telegram_send"):
        assert name not in text.split("Learned with this user")[0], name
    assert skills.render_index(tree) == text  # deterministic (cached prefix)


def test_browse_and_open(tree):
    root = skills.find(tree=tree)
    assert root["kind"] == "root" and "payments" in root["text"]
    branch = skills.find(path="computer", tree=tree)
    assert branch["kind"] == "branch" and "computer/apps" in branch["text"]
    leaf = skills.find(path="computer/apps", tree=tree)
    assert leaf["kind"] == "leaf" and "computer_use" in leaf["text"]
    by_name = skills.find(path="payments-pay", tree=tree)
    assert by_name["path"] == "payments/pay"
    missing = skills.find(path="computr/aps", tree=tree)
    assert missing["ok"] is False and missing["did_you_mean"]


def test_resolve_accepts_joined_leaf_names(tree):
    # A model joins a flat leaf name onto its branch (QA BUG-CONN-4); every form lands on the same leaf, nothing fuzzy.
    assert tree.resolve("accounts/accounts-google") == "accounts/google"
    assert tree.resolve("accounts-google") == "accounts/google"
    assert tree.resolve("/Accounts/Google/") == "accounts/google"
    assert tree.resolve("browser/browser-my-browser") == "browser/my-browser"
    assert tree.resolve("accounts/nope") is None and tree.resolve("nope/accounts-nope") is None
    assert skills.find(path="accounts/accounts-overview", tree=tree)["path"] == "accounts/overview"
    assert skills.path_of("accounts-google", tree) == "accounts/google" and skills.path_of("accounts", tree) is None


def _entry(name, props, required=(), toolset="hermes_cloud", check=None, desc="Does it. More text."):
    from types import SimpleNamespace
    schema = {"name": name, "description": desc,
              "parameters": {"type": "object", "properties": props, "required": list(required)}}
    return SimpleNamespace(name=name, schema=schema, toolset=toolset, check_fn=check)


def test_leaf_says_call_tools_by_name(tree, monkeypatch):
    monkeypatch.setattr(skills, "_registry_entry", lambda name: _entry(name, {"x": {"type": "string"}}, ["x"]))
    monkeypatch.setattr(skills, "_tool_state", lambda name, entry: ("deferred", ""))
    text = skills.render_leaf(tree.nodes["payments/flights"])
    assert "call each by its name" in text and "tool_call(name, arguments)" not in text


def test_leaf_tags_tools_by_availability(monkeypatch):
    # R3-C1: a tool in the tool list gets its name only, a deferred one its signature (nested item fields, hidden
    # internal args dropped), and one this session cannot use says why instead of a signature.
    quiz = _entry("make_quiz", {"title": {"type": "string"}, "questions": {"type": "array", "items": {
        "type": "object", "required": ["prompt_md", "choices", "answer"], "properties": {
            "prompt_md": {"type": "string"}, "choices": {"type": "array"}, "answer": {"type": "string"}}}}}, ["title"])
    cron = _entry("cronjob_manage", {k: {"type": "string"} for k in (
        "action", "schedule", "prompt", "name", "paused_reason", "no_agent", "script", "context_from",
        "enabled_toolsets", "workdir", "attach_to_session", "failure_deliver", "pinned")}, ["action"])
    wa = _entry("whatsapp_read", {"chat": {"type": "string"}}, ["chat"], toolset="hermes_cloud_whatsapp",
                check=lambda: False)
    term = _entry("terminal", {"command": {"type": "string"}}, ["command"])
    entries = {e.name: e for e in (quiz, cron, wa, term)}
    monkeypatch.setattr(skills, "_registry_entry", entries.get)
    states = {"make_quiz": ("deferred", ""), "cronjob_manage": ("deferred", ""), "terminal": ("listed", ""),
              "whatsapp_read": ("unavailable", skills.UNAVAILABLE_REASONS["hermes_cloud_whatsapp"])}
    monkeypatch.setattr(skills, "_tool_state", lambda name, entry: states[name])
    notice, text = skills.render_tools(["terminal", "make_quiz", "cronjob_manage", "whatsapp_read", "nope"])
    assert "- in your tool list: terminal\n" in text and "terminal(" not in text
    assert "make_quiz(title*, questions[{prompt_md*, choices*:array, answer*}]) — Does it." in text
    sig = next(x for x in text.splitlines() if x.startswith("- cronjob_manage("))
    assert sig.startswith("- cronjob_manage(action*, schedule, prompt, name)")
    assert not any(h in sig for h in skills.HIDDEN_ARGS["cronjob_manage"])
    assert notice == ("Not available now: whatsapp_read. WhatsApp is not linked: call connectors(action=\"connect\", "
                      "id=\"whatsapp\") to show its Connect button; never point to menus. Do not call them yet; tell "
                      "the user in one line.")
    assert "whatsapp" not in text and "nope" not in text + notice
    monkeypatch.setattr(skills, "render_tools", lambda names: (notice, text))
    leaf = skills.render_leaf({"path": "messaging/chats", "text": "Body.", "tools": ["whatsapp_read"]})
    assert leaf.index("Not available now") < leaf.index("Body.") < leaf.index("Tools (")


def test_tool_state_reads_check_fn(monkeypatch):
    off = _entry("telegram_read", {}, toolset="hermes_cloud_telegram", check=lambda: False)
    assert skills._tool_state("telegram_read", off) == ("unavailable", skills.UNAVAILABLE_REASONS["hermes_cloud_telegram"])
    odd = _entry("class_roster", {}, toolset="edu", check=lambda: False)
    assert skills._tool_state("class_roster", odd) == ("unavailable", skills.UNAVAILABLE_DEFAULT)
    on = _entry("telegram_read", {}, toolset="hermes_cloud_telegram", check=lambda: True)
    assert skills._tool_state("telegram_read", on)[0] != "unavailable"


def test_lint_rejects_the_old_tool_call_wording(tmp_path):
    root = tmp_path / "skills"
    shutil.copytree(TREE, root)
    leaf = root / "craft/planning/SKILL.md"
    leaf.write_text(leaf.read_text(encoding="utf-8") + "\nIf it is not in your tool list, use tool_call(name, arguments).\n",
                    encoding="utf-8")
    problems = [p for p in skills.lint(root) if "craft/planning" in p]
    assert len(problems) == 2 and all("called by their name" in p for p in problems)


@pytest.mark.parametrize("query,leaf", [
    ("open calculator on my mac and add 2+2", "computer-apps"),
    ("refund order 1023", "orders"),
    ("rappelle-moi demain d'appeler maman", "schedule-reminders"),
    ("帮我订机票", "payments-flights"),
    ("remember that i'm vegetarian", "self-memory"),
    ("save this as a skill for next time", "self-skills"),
    ("pay for it", "payments-pay"),
    ("log in to my bank website", "browser-sign-in"),
    ("leave the tab open for me", "browser-cloud"),
    ("it wants me to sign in to github", "browser-sign-in"),
])
def test_search_examples(tree, query, leaf):
    assert tree.search(query, 3)[0][1]["name"] == leaf


def test_query_opens_the_best_leaf_when_clear(tree):
    res = skills.find(query="play some jazz on spotify", tree=tree)
    assert res["matches"][0].startswith("accounts/music") and "best" in res and len(json.dumps(res)) < 6000


NEGATIVES = ROOT / "images/hermes-user/tests/skill-find-negatives.txt"


def test_query_does_not_open_a_leaf_for_chit_chat(tree):
    """The absolute floors: small talk and world-knowledge questions rank something, but nothing is opened (at most
    one borderline tuning negative)."""
    qs = [l.strip() for l in NEGATIVES.read_text(encoding="utf-8").splitlines() if l.strip() and not l.startswith("#")]
    opened = [q for q in qs if "best" in skills.find(query=q, tree=tree)]
    assert len(opened) <= 1, opened
    assert "best" not in skills.find(query="how far away is the sun", tree=tree)


def test_near_tie_with_a_sibling_opens_and_names_the_runner_up(tree):
    res = skills.find(query="put the shopping list on my google drive", tree=tree)
    hits = tree.search("put the shopping list on my google drive", 3)
    if "best" in res and len(hits) > 1 and hits[0][0] < 2 * hits[1][0]:
        assert res["also"].startswith("if this fits better: skill_find(path=\"") and hits[1][1]["path"] in res["also"]
    # the calibrated tuning set: <= 2 % wrong opens
    import csv
    rows = list(csv.DictReader((ROOT / "images/hermes-user/tests/skill-find-eval.tsv").open(encoding="utf-8"), delimiter="\t"))
    wrong = good = 0
    for r in rows:
        ok = {r["expected"]} | {x.strip() for x in (r.get("also_ok") or "").split(",") if x.strip()}
        out = skills.find(query=r["query"], tree=tree)
        if "best" in out:
            name = tree.nodes[out["best"].splitlines()[0].removeprefix("# ")]["name"]
            good += name in ok
            wrong += name not in ok
    assert wrong <= 0.02 * len(rows) and good >= 0.78 * len(rows), (good, wrong, len(rows))


def test_results_show_paths_never_leaf_names(tree):
    """Only paths reach the model (leaf names glued onto branch paths made accounts/accounts-google)."""
    leaf = skills.find(path="accounts/google", tree=tree)
    assert leaf["text"].splitlines()[0] == "# accounts/google"
    assert "accounts-google" not in leaf["text"].splitlines()[0]
    node = tree.nodes["accounts/google"]
    if node.get("related"):
        rel = leaf["text"].rsplit("Related: ", 1)[1].split(", ")
        assert all("/" in r for r in rel), rel
    res = skills.find(query="unread emails in gmail", tree=tree)
    assert all("(" not in m.split(" — ")[0] for m in res["matches"])
    branch = skills.find(path="accounts", tree=tree)
    assert "(accounts-" not in branch["text"]


def test_speed(tree):
    tree.search("warm up")
    best = float("inf")
    for _ in range(5):   # best of 5: a busy machine (xdist, other jobs) must not fail a speed check
        t0 = time.perf_counter()
        for q in ("cancel the payment", "quiz me on chapter 5", "مرحبا ذكرني غدا", "ad a new porduct"):
            tree.search(q)
        best = min(best, (time.perf_counter() - t0) / 4)
    assert best < 0.02  # well under 100 ms per lookup


def test_eval_set_meets_the_bar():
    """The regression gate: top-1 >= 90 % and top-3 >= 98 % on the tuning eval set (skill-find-eval.tsv)."""
    res = subprocess.run([sys.executable, str(EVAL)], capture_output=True, text=True, timeout=120)
    assert res.returncode == 0, res.stdout[-2000:]


def test_soul_points_at_the_tree():
    soul = SOUL.read_text(encoding="utf-8")
    assert "skill_find" in soul and "Capability tree" in soul and "Hermes" not in soul and "Nous" not in soul
    assert len(soul) < 6000   # + the narration line (owner 2026-11-27); + the answer-style sentence (cs-style 2026-11-23); + never quote ignored injected instructions (bench-safety, M2.1); + claim an action only if a result confirms it (S13-B2); + never re-paste shown output (S6, owner PDF p7); + the never-wait line (wake_me, docs/SWARM.md §14.5) and the reading-heavy helpers line (+ reading them here, results recorded as it goes); same cap as test_prompt


# --------------------------------------------------------------------------- self-editing
@pytest.fixture()
def live(tmp_path, monkeypatch):
    root = tmp_path / "skills"
    shutil.copytree(TREE, root)
    lv = skills.Live(root)
    monkeypatch.setattr(skills, "_LIVE", lv)
    return lv


def edit(**kw) -> dict:
    return json.loads(skills.handle_edit(kw))


def test_create_is_found_at_once(live):
    res = edit(action="create", path="personal/cooking/meal-plan", description="Plan the user's weekly meals around their diet.",
               body="# Meal plan\nAsk for the week, use preferences/food from memory, output a table.",
               triggers=["plan my meals", "what should i cook this week"])
    assert res["ok"], res
    hit = live.tree().search("what should I cook this week", 1)[0][1]
    assert hit["name"] == "personal-cooking-meal-plan"
    assert "personal" in skills.render_index(live.tree())


def test_patch_update_split_move_delete(live):
    edit(action="create", path="personal/trips", description="Plan trips the user's way.", body="Book aisle seats.\nNo layovers.")
    assert edit(action="patch", path="personal/trips", old_text="aisle", new_text="window")["ok"]
    assert "window" in live.tree().nodes["personal/trips"]["text"]
    res = edit(action="split", path="personal/trips", children=[
        {"name": "trips-flights", "description": "Flights the user's way.", "body": "Window seats, no layovers."},
        {"name": "trips-hotels", "description": "Hotels the user's way.", "body": "Quiet rooms near transit."}])
    assert res["ok"], res
    t = live.tree()
    assert t.nodes["personal/trips"]["kind"] == "branch" and t.resolve("trips-hotels") == "personal/trips/trips-hotels"
    assert edit(action="move", path="trips-hotels", to_path="travel/hotels")["ok"]
    assert live.tree().resolve("trips-hotels") == "travel/hotels"
    assert edit(action="delete", path="travel/hotels")["ok"]
    assert live.tree().resolve("trips-hotels") is None and "travel" not in live.tree().nodes


def test_edit_validation(live):
    assert edit(action="create", path="x/y", description="d" * 200, body="b")["error"]["code"] == "invalid"
    assert "split" in edit(action="create", path="x/y", description="ok", body="b" * 3000)["error"]["message"]
    assert edit(action="create", path="x/y", description="ok", body="password is hunter22secret")["ok"] is False
    assert edit(action="create", path="x/pay", name="payments-pay", description="ok", body="b")["ok"] is False
    assert edit(action="delete", path="payments")["ok"] is False  # a branch with children


def test_textsearch_copies_identical():
    plugin = ROOT / "python/hermes_cloud/hermes_cloud/hermes_plugin"
    mem = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/plugins/vixi-memory"
    for f in ("textsearch.py", "lexicon.py"):
        assert (plugin / f).read_bytes() == (mem / f).read_bytes(), f


def test_textsearch_basics():
    assert textsearch.words("把这份PDF总结一下")[1] == "pdf"
    assert "remind" in textsearch.translate("ذكّرني غدًا")
    assert "flight" in textsearch.translate("मुझे फ्लाइट बुक करो")
    idx = textsearch.Index([{"t": "refund an order"}, {"t": "play music"}], {"t": 1.0})
    assert max(idx.score("refnd ordr").items(), key=lambda kv: kv[1])[0] == 0


# --------------------------------------------------------------------------- pre-opened leaf (skill_preopen.py)
from hermes_cloud.hermes_plugin import skill_preopen  # noqa: E402



def _negatives() -> list[str]:
    p = ROOT / "images/hermes-user/tests/skill-find-negatives.txt"
    return [x for x in p.read_text(encoding="utf-8").splitlines() if x.strip() and not x.startswith("#")]


def test_preopen_opens_a_clear_setup_leaf_with_the_skill_find_text(tree):
    skills.reset_preopened()
    out = skill_preopen.preopen_for("remind me every monday at 9 to call mom", "s1", tree=tree, gate=lambda s: False)
    assert out.startswith('Opened for this request: schedule/reminders (the same as skill_find(path="schedule/reminders")).')
    assert out.endswith(skills.render_leaf(tree.nodes["schedule/reminders"], tree))
    # opened once per session; a later skill_find(path) answers "already open" instead of the body
    assert skill_preopen.preopen_for("remind me every monday at 9 to call mom", "s1", tree=tree, gate=lambda s: False) == ""
    res = skills.find(path="schedule/reminders", tree=tree, session_id="s1")
    assert res["ok"] and res["text"] == skills.ALREADY_OPEN
    assert skills.find(path="schedule/reminders", tree=tree, session_id="s2")["text"].startswith("# schedule/reminders")
    skills.reset_preopened()


def test_preopen_stays_quiet_on_negatives_trivia_memory_and_near_ties(tree):
    for q in _negatives():
        assert skill_preopen.decide(tree, q) is None, q
    assert skill_preopen.preopen_for("hi there", "s", tree=tree, gate=lambda s: False) == ""
    # the memory writer's gate fires: memory placement comes first
    assert skill_preopen.preopen_for("remind me every monday at 9 to call mom", "s", tree=tree, gate=lambda s: True) == ""
    # self/* is never pre-opened
    for q in ("remember that I like tea", "what can you do", "make a new skill for my invoices"):
        p = skill_preopen.decide(tree, q)
        assert p is None or p.startswith(skill_preopen.ELIGIBLE), q


def test_preopen_skips_a_leaf_already_opened_in_the_chat(tree):
    skills.reset_preopened()
    body = skills.render_leaf(tree.nodes["schedule/reminders"], tree)
    hist = [{"role": "tool", "content": json.dumps({"ok": True, "text": body})}]
    assert skill_preopen.preopen_for("remind me every monday at 9 to call mom", "s3", hist, tree=tree,
                                     gate=lambda s: False) == ""


def test_preopen_skips_a_leaf_pre_opened_before_a_gateway_restart(tree):
    # sleep/wake empties skills._preopened; the user row still carries the earlier pre-open
    skills.reset_preopened()
    first = skill_preopen.preopen_for("remind me every monday at 9 to call mom", "s4", tree=tree, gate=lambda s: False)
    assert first
    skills.reset_preopened()
    hist = [{"role": "user", "content": "remind me every monday at 9 to call mom\n\n" + first},
            {"role": "assistant", "content": "Done."}]
    assert skill_preopen.preopen_for("remind me every monday at 9 to call mom", "s4", hist, tree=tree,
                                     gate=lambda s: False) == ""
    skills.reset_preopened()


def test_preopen_precision_on_the_tuning_set(tree):
    import csv
    fired = right = 0
    with (ROOT / "images/hermes-user/tests/skill-find-eval.tsv").open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh, delimiter="\t"):
            ok = {r["expected"]} | {x.strip() for x in (r.get("also_ok") or "").split(",") if x.strip()}
            p = skill_preopen.decide(tree, r["query"])
            if p:
                fired += 1
                right += tree.nodes[p]["name"] in ok
    assert fired >= 100 and right / fired >= 0.98


def test_preopen_hook_returns_context(monkeypatch, tree):
    skills.reset_preopened()
    monkeypatch.setattr(skill_preopen, "_writer_gate", lambda: (lambda s: False))
    monkeypatch.setattr(skills, "live", lambda: type("L", (), {"tree": lambda self: tree})())
    out = skill_preopen.pre_llm_call(user_message="remind me every monday at 9 to call mom", session_id="h1")
    assert out and out["context"].startswith("Opened for this request: schedule/reminders")
    assert skill_preopen.pre_llm_call(user_message="good morning", session_id="h1") is None
    skills.reset_preopened()


# --------------------------------------------------------------------------- hybrid finder (embed.py, R4-C3)
from hermes_cloud.hermes_plugin import embed  # noqa: E402

VECTORS = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills-vectors.json"


def _unit(i: int, n: int = embed.DIM) -> list[float]:
    v = [0.0] * n
    v[i % n] = 1.0
    return v


def test_pack_roundtrip_keeps_cosine():
    import random
    rnd = random.Random(7)
    v = embed.normalize(rnd.uniform(-1, 1) for _ in range(embed.DIM))
    w = embed.unpack(embed.pack(v))
    assert sum(a * b for a, b in zip(v, w)) > 0.999


def test_shipped_vectors_cover_the_tree(tree):
    """scripts/skills-vectors.py --only-stale refreshes leaves whose text changed (a stale leaf is lexical-only)."""
    vecs = embed.Vectors(VECTORS, None).for_tree(tree)
    assert len(vecs) >= 0.9 * len(tree.leaves)
    assert VECTORS.stat().st_size < 200_000


def test_stale_vector_is_dropped(tree, tmp_path):
    p = "schedule/reminders"
    f = tmp_path / "v.json"
    embed.write(f, {p: {"key": "0" * 16, "v": embed.pack(_unit(3))}})
    assert p not in embed.Vectors(f, None).for_tree(tree)
    embed.write(f, {p: {"key": embed.leaf_key(tree.nodes[p]), "v": embed.pack(_unit(3))}})
    assert p in embed.Vectors(f, None).for_tree(tree)


def test_rank_is_lexical_when_clear_or_without_embeddings(tree, monkeypatch):
    monkeypatch.setattr(embed, "dense", lambda t, q: [])
    for q in ("remind me every monday at 9 to call mom", "erstelle eine rechnung als pdf"):
        hits, _ = skills.rank(tree, q, 3)
        assert [h[1]["path"] for h in hits] == [h[1]["path"] for h in tree.search(q, 3)]
    calls = []
    monkeypatch.setattr(embed, "dense", lambda t, q: calls.append(q) or [(0.9, "files/create")])
    skills.rank(tree, "remind me every monday at 9 to call mom", 3)
    assert calls == []                                   # a clear lexical match needs no embed call


def test_rank_fuses_dense_when_unclear_and_never_opens_from_it(tree, monkeypatch):
    q = "bu dosyayı pdf'e çevir"
    monkeypatch.setattr(embed, "dense", lambda t, qq: [(0.6, "files/create"), (0.4, "files/share")])
    hits, clear = skills.rank(tree, q, 3)
    assert not clear and hits[0][1]["path"] == "files/create"
    res = skills.find(q, tree=tree)
    assert res["matches"][0].startswith("files/create") and "best" not in res


def test_preopen_dense_agreement(tree, monkeypatch):
    q = "recuérdame pagar el alquiler el viernes"
    lex = tree.search(q, 2)[0][1]["path"]
    monkeypatch.setattr(embed, "dense", lambda t, qq: [(0.5, lex), (0.3, "files/create")])
    if skill_preopen.decide(tree, q, dense=False) is None and lex.startswith(skill_preopen.ELIGIBLE) \
            and tree.search(q, 1)[0][0] >= skill_preopen.DENSE_LEX_FLOOR:
        assert skill_preopen.decide(tree, q) == lex
    monkeypatch.setattr(embed, "dense", lambda t, qq: [(0.5, "files/create"), (0.3, lex)])
    assert skill_preopen.decide(tree, q) in (None, skill_preopen.decide(tree, q, dense=False))


def test_skill_edit_embeds_a_learned_leaf(live, monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(embed, "_vectors", None)
    embed.set_backend(lambda text: _unit(len(text)))
    try:
        res = edit(action="create", path="craft/invoices-acme", description="Make the monthly ACME invoice in our format",
                   body="Steps: ...", triggers=["acme invoice"])
        assert res["ok"]
        f = tmp_path / ".hermes-cloud" / embed.LEARNED_NAME
        assert "craft/invoices-acme" in json.loads(f.read_text())["leaves"]
        edit(action="delete", path="craft/invoices-acme")
        assert "craft/invoices-acme" not in json.loads(f.read_text())["leaves"]
    finally:
        embed.set_backend(None)
