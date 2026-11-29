"""Skill locks (upstream `hermes curator lock`) and open chats picking up prompt edits (upstream `hermes sessions
refresh-prompts`): skill_edit honours the lock record, the knows API locks/unlocks through upstream_ops, open chats
get a note, and prompt_sources asks for one refresh when SOUL.md, the skills index or the time zone changed.
The same flows against real upstream code: tests/upstream/test_skill_lock_real.py."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import skills
from hermes_cloud.permissions import PermissionSync
from hermes_cloud.prompt_sources import PromptSources
from test_knowledge import _skill, call, kn  # noqa: F401 - fixture
from test_vixi_memory import load_plugin


def _lock_record(root: Path, *names: str) -> None:
    (root / skills.USAGE_FILE).write_text(json.dumps({n: {"locked": True, "pinned": False} for n in names}), encoding="utf-8")


@pytest.fixture()
def live(tmp_path, monkeypatch):
    root = tmp_path / "skills"
    _skill(root / "personal/weekly-report", "personal-weekly-report", "Write the weekly report", "Three bullets.")
    _skill(root / "personal/meal-plan", "personal-meal-plan", "Plan meals", "A table.")
    lv = skills.Live(root)
    monkeypatch.setattr(skills, "_LIVE", lv)
    return lv


def edit(**kw) -> dict:
    return json.loads(skills.handle_edit(kw))


# --------------------------------------------------------------------------- skill_edit (the agent's own tool)
def test_skill_edit_refuses_a_locked_leaf_and_says_so(live):
    _lock_record(live.root, "weekly-report")
    for kw in ({"action": "update", "body": "x"}, {"action": "patch", "old_text": "Three", "new_text": "Five"},
               {"action": "delete"}, {"action": "move", "to_path": "work/weekly-report"},
               {"action": "split", "children": [{"name": "a", "description": "a"}, {"name": "b", "description": "b"}]},
               {"action": "describe", "description": "new"}):
        res = edit(path="personal/weekly-report", **kw)
        assert res["ok"] is False and res["error"]["code"] == "locked", (kw, res)
        assert "The user locked the skill personal/weekly-report" in res["error"]["message"]
        assert "What Vixi knows" in res["error"]["message"] and "Hermes" not in res["error"]["message"]
    assert "Three bullets." in (live.root / "personal/weekly-report/SKILL.md").read_text()
    # by name too, and a branch holding the locked leaf cannot be moved away with it
    assert edit(action="update", path="personal-weekly-report", body="x")["error"]["code"] == "locked"
    assert edit(action="move", path="personal", to_path="home")["error"]["code"] == "locked"
    # the rest of the tree stays editable: a sibling, the branch's own line, a new leaf
    assert edit(action="update", path="personal/meal-plan", body="A list.")["ok"]
    assert edit(action="describe", path="personal", description="The user's own routines")["ok"]
    assert edit(action="create", path="personal/groceries", description="Make the grocery list", body="Steps.")["ok"]


def test_unlocked_again_edits_and_open_leaf_says_locked(live):
    _lock_record(live.root, "weekly-report")
    out = skills.find(path="personal/weekly-report", tree=live.tree())
    assert skills.LOCKED_LINE in out["text"]
    assert skills.LOCKED_LINE not in skills.find(path="personal/meal-plan", tree=live.tree())["text"]
    (live.root / skills.USAGE_FILE).write_text(json.dumps({"weekly-report": {"locked": False}}), encoding="utf-8")
    assert edit(action="update", path="personal/weekly-report", body="Five bullets.")["ok"]


def test_lock_record_unreadable_reads_as_no_locks(live):
    (live.root / skills.USAGE_FILE).write_text("{not json", encoding="utf-8")
    assert skills.locked_names(live.root) == frozenset()
    assert edit(action="update", path="personal/weekly-report", body="x")["ok"]


# --------------------------------------------------------------------------- the knows API (sidecar)
class FakeUpstream:
    """upstream_ops.py: writes the same record upstream's skill_usage.set_locked / forget write."""

    def __init__(self, root: Path, fail: bool = False) -> None:
        self.root, self.fail, self.calls = root, fail, []

    def __call__(self, args: list[str]) -> tuple[int, str]:
        self.calls.append(list(args))
        if self.fail:
            return 1, "boom"
        verb, name = args
        f = self.root / skills.USAGE_FILE
        data = json.loads(f.read_text()) if f.is_file() else {}
        if verb == "forget":
            data.pop(name, None)
        else:
            data.setdefault(name, {})["locked"] = verb == "lock"
        f.write_text(json.dumps(data))
        return 0, json.dumps({"ok": True, "name": name})


def test_knows_lock_unlock_move_delete(kn):  # noqa: F811
    root = kn.live.root
    kn.upstream = up = FakeUpstream(root)
    pokes = []
    kn.on_prompt_change = lambda: pokes.append(1)
    _skill(root / "self/weekly-report", "self-weekly-report", "Write the weekly report the way the user likes", "Three bullets.")
    st, r = call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/weekly-report", "locked": True})
    assert st == 200 and r["leaf"]["locked"] is True and up.calls == [["lock", "weekly-report"]]
    tree = call(kn, "GET", "/hermes-cloud/skills/tree")[1]["tree"]
    leaf = next(n for n in tree if n["path"] == "self")["children"][0]
    assert leaf["locked"] is True
    assert all(c["locked"] is False for c in next(n for n in tree if n["path"] == "craft")["children"])
    # locking again changes nothing; shipped leaves cannot be locked; locked needs a boolean
    assert call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/weekly-report", "locked": True})[0] == 200
    assert len(up.calls) == 1
    st, r = call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "craft/verify", "locked": True})
    assert st == 400 and r["error"]["code"] == "read_only"
    assert call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/weekly-report"})[0] == 400
    # the user's own edits are not gated by their lock
    assert call(kn, "PATCH", "/hermes-cloud/skills/leaf", {"path": "self/weekly-report", "body": "Five bullets."})[0] == 200
    # a move renames the directory: the lock follows the leaf
    assert call(kn, "POST", "/hermes-cloud/skills/move", {"path": "self/weekly-report", "to_path": "self/report"})[0] == 200
    assert up.calls[-2:] == [["lock", "report"], ["unlock", "weekly-report"]]
    assert call(kn, "GET", "/hermes-cloud/skills/leaf?path=self/report")[1]["leaf"]["locked"] is True
    # an open chat is told, once, in the edits note
    prov = load_plugin().VixiMemoryProvider()
    prov._home, prov._started, prov._tree = kn.home, 0.0, kn.tree
    note = prov.prefetch("ok")
    assert "Locked the skill self/weekly-report" in note and "you can't change it" in note
    # unlock, then delete drops the record
    st, r = call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/report", "locked": False})
    assert st == 200 and r["leaf"]["locked"] is False
    call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/report", "locked": True})
    assert call(kn, "DELETE", "/hermes-cloud/skills/leaf?path=self/report")[0] == 200
    assert up.calls[-1] == ["forget", "report"]
    assert "report" not in json.loads((root / skills.USAGE_FILE).read_text())
    ops = [e["op"] for e in kn.store.edits_since(kn.home, 0)]
    assert ops.count("skill_lock") == 2 and ops.count("skill_unlock") == 1
    assert len(pokes) == len(ops)  # every skill change pokes the prompt-refresh check


def test_knows_unlock_a_reverted_leaf_and_upstream_failure(kn):  # noqa: F811
    root = kn.live.root
    kn.upstream = FakeUpstream(root)
    (root / "craft/verify/SKILL.md").write_text((root / "craft/verify/SKILL.md").read_text() + "Also screenshot.\n")
    assert call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "craft/verify", "locked": True})[1]["leaf"]["locked"]
    assert call(kn, "POST", "/hermes-cloud/skills/revert", {"path": "craft/verify"})[1]["leaf"]["learned"] is False
    leaf = call(kn, "GET", "/hermes-cloud/skills/leaf?path=craft/verify")[1]["leaf"]
    assert leaf["locked"] is True  # kept: the user lifts it
    assert call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "craft/verify", "locked": False})[1]["leaf"]["locked"] is False
    _skill(root / "self/x", "self-x", "A learned leaf", "Body.")
    kn.upstream = FakeUpstream(root, fail=True)
    st, r = call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/x", "locked": True})
    assert st == 503 and r["error"]["code"] == "unavailable"
    kn.upstream = None
    assert call(kn, "POST", "/hermes-cloud/skills/lock", {"path": "self/x", "locked": True})[0] == 503


# --------------------------------------------------------------------------- open chats pick up prompt edits
def _home(tmp_path: Path) -> Path:
    home = tmp_path / "home"
    _skill(home / "skills/craft/verify", "craft-verify", "Check before saying done", "Verify.")
    (home / "SOUL.md").write_text("You are Vixi.\n", encoding="utf-8")
    (home / "config.yaml").write_text("model:\n  default: x\ntimezone: America/Toronto\n", encoding="utf-8")
    return home


class FakeRun:
    def __init__(self, code: int = 0) -> None:
        self.code, self.calls = code, []

    async def __call__(self, cmd, stdin, timeout):
        self.calls.append(cmd)
        return self.code, json.dumps({"ok": self.code == 0, "epoch": len(self.calls), "sessions": 2})


async def test_prompt_sources_refresh_once_per_change(tmp_path):
    home = _home(tmp_path)
    run = FakeRun()
    ps = PromptSources(home, run, ["py", "upstream_ops.py"])
    assert await ps.check("start") is True          # first sight: chats were built from unknown sources
    assert run.calls == [["py", "upstream_ops.py", "refresh-prompts"]]
    assert await ps.check("start") is False         # nothing changed: no refresh, no cache miss
    (home / "SOUL.md").write_text("You are Vixi, updated.\n", encoding="utf-8")
    assert await ps.check("start") is True
    (home / "config.yaml").write_text("model:\n  default: x\ntimezone: Europe/Paris\n", encoding="utf-8")
    assert await ps.check("time zone") is True
    # a leaf body edit does not change the index in the prompt; a new leaf (or a rename) does
    (home / "skills/craft/verify/SKILL.md").write_text(
        (home / "skills/craft/verify/SKILL.md").read_text() + "More.\n", encoding="utf-8")
    assert await ps.check("knows edit") is False
    _skill(home / "skills/craft/review", "craft-review", "Review a draft", "Read it twice.")
    assert await ps.check("knows edit") is True
    assert len(run.calls) == 4
    state = json.loads((home / ".hermes-cloud/prompt-sources.json").read_text())
    assert state["epoch"] == 4 and set(state["sources"]) == {"soul", "plugin", "skills", "tz"}


async def test_prompt_sources_failed_refresh_is_retried(tmp_path):
    home = _home(tmp_path)
    run = FakeRun(code=1)
    ps = PromptSources(home, run, ["py", "upstream_ops.py"])
    assert await ps.check("start") is False
    run.code = 0
    assert await ps.check("start") is True and len(run.calls) == 2


async def test_prompt_sources_poke_is_debounced(tmp_path):
    home = _home(tmp_path)
    run = FakeRun()
    ps = PromptSources(home, run, ["py", "upstream_ops.py"], debounce=0.05)
    ps.bind(asyncio.get_running_loop())
    for _ in range(5):
        await asyncio.to_thread(ps.poke, "knows edit")   # from the knows API's worker thread
    await asyncio.sleep(0.3)
    assert len(run.calls) == 1


async def test_time_zone_change_checks_prompt_sources():
    ran, checked = [], []

    async def fetch():
        return 200, {"approvalMode": "manual", "timeZone": "Europe/Paris"}

    async def run(cmd, stdin, timeout):
        ran.append(cmd)
        return 0, "ok"

    async def on_tz():
        checked.append(1)

    s = PermissionSync(fetch=fetch, run=run, config_cmd=["py", "approval_config.py"], tz_cmd=["py", "tz_config.py"],
                       on_time_zone=on_tz)
    await s.sync_once()
    await s.sync_once()
    assert checked == [1] and [c for c in ran if "tz_config.py" in c] == [["py", "tz_config.py", "--timezone", "Europe/Paris"]]
