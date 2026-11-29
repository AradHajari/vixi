"""Choose the model per chat (hermes_cloud/model_choice.py): Smart / Fast / Default through upstream's session model lock,
plan-gated, persisted, re-checked after a plan change; the sidecar's GET/PUT route. The real gateway round trip is in
tests/upstream/test_model_choice_upstream.py."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.model_choice import PROVIDER, ChoiceError, ModelChoices

PAID = {"smart": "gemini-4-carbon", "fast": "gemini-3.8-flash"}
FREE = {"fast": "gemini-3.8-flash"}


class Gw:
    def __init__(self):
        self.calls: list[tuple[str, str, dict]] = []
        self.status = 200

    async def __call__(self, method, path, body):
        self.calls.append((method, path, body))
        return self.status, ({"object": "hermes.session.model_lock"} if self.status == 200 else {"error": {"code": "x"}})


def make(tmp_path, tiers=PAID, default="gemini-4-carbon"):
    plan = {"tiers": dict(tiers), "default": default}
    gw = Gw()
    mc = ModelChoices(gateway=gw, tiers=lambda: plan["tiers"], default_model=lambda: plan["default"],
                      state_file=tmp_path / "model_choices.json")
    return mc, gw, plan


async def test_pick_locks_the_chat_and_default_resets_it(tmp_path):
    mc, gw, _ = make(tmp_path)
    st = mc.state("s1")
    assert st == {"tiers": [{"id": "smart", "available": True}, {"id": "fast", "available": True}],
                  "default": None, "choice": None, "effective": None,
                  "levels": {"smart": "high", "fast": "low"}, "defaultLevel": "medium"}
    st = await mc.set("s1", "fast")
    assert st["choice"] == "fast" and st["effective"] == "fast"
    assert gw.calls[-1] == ("POST", "/api/sessions/s1/model",
                            {"model": "gemini-3.8-flash", "provider": PROVIDER, "require_model_lock": True})
    # Persisted: another device (a fresh sidecar state read) sees the same pick.
    again = ModelChoices(gateway=gw, tiers=lambda: PAID, default_model=lambda: "gemini-4-carbon",
                         state_file=tmp_path / "model_choices.json")
    assert again.state("s1")["choice"] == "fast" and again.state("other")["choice"] is None
    # An explicit pick sticks even when it equals the default.
    assert (await mc.set("s1", "smart"))["choice"] == "smart"
    st = await mc.set("s1", None)
    assert st["choice"] is None and st["effective"] is None
    assert gw.calls[-1] == ("POST", "/api/sessions/s1/model", {"reset": True})
    n = len(gw.calls)
    await mc.set("s1", None)        # already on the default: nothing to clear
    assert len(gw.calls) == n
    assert json.loads((tmp_path / "model_choices.json").read_text()) == {}


async def test_plan_gate_and_errors(tmp_path):
    mc, gw, _ = make(tmp_path, tiers=FREE, default="gemini-3.8-flash")
    st = mc.state("s1")
    assert st["tiers"] == [{"id": "smart", "available": False}, {"id": "fast", "available": True}]
    assert st["default"] is None
    with pytest.raises(ChoiceError) as e:
        await mc.set("s1", "smart")
    assert e.value.status == 403 and e.value.code == "upgrade_required" and not gw.calls
    with pytest.raises(ChoiceError) as e:
        await mc.set("s1", "gemini-3.8-flash")   # model ids are not options
    assert e.value.status == 400
    gw.status = 500
    with pytest.raises(ChoiceError) as e:
        await mc.set("s1", "fast")
    assert e.value.status == 502 and mc.state("s1")["choice"] is None   # not recorded when the gateway refused
    gw.status = 404
    with pytest.raises(ChoiceError) as e:
        await mc.set("gone", "fast")
    assert e.value.status == 404


async def test_a_paid_option_right_after_an_upgrade_rereads_settings_before_refusing(tmp_path):
    """The cached settings still hold the free plan for up to a minute after an upgrade: one refresh, then the pick
    works; a free user's repeated tries read control at most once per 10 s."""
    plan = {"tiers": dict(FREE), "default": "gemini-3.8-flash"}
    reads = []

    async def refresh():
        reads.append(1)
        plan["tiers"] = dict(PAID) if plan.get("upgraded") else plan["tiers"]

    gw = Gw()
    mc = ModelChoices(gateway=gw, tiers=lambda: plan["tiers"], default_model=lambda: plan["default"],
                      state_file=tmp_path / "model_choices.json", refresh=refresh)
    for _ in range(3):   # still free: refused, one control read for all three
        with pytest.raises(ChoiceError) as e:
            await mc.set("s1", "smart")
        assert e.value.code == "upgrade_required"
    assert len(reads) == 1 and not gw.calls
    plan["upgraded"] = True
    mc._refreshed = 0.0   # 10 s later
    st = await mc.set("s1", "smart")
    assert st["choice"] == "smart" and len(reads) == 2 and gw.calls


async def test_plan_change_rechecks_picks(tmp_path):
    mc, gw, plan = make(tmp_path)
    await mc.set("a", "smart")
    await mc.set("b", "fast")
    plan["tiers"], plan["default"] = dict(FREE), "gemini-3.8-flash"   # downgrade: Smart is gone
    gw.calls.clear()
    assert await mc.reconcile() == 1
    assert gw.calls == [("POST", "/api/sessions/a/model", {"reset": True})]
    assert mc.state("a")["choice"] is None and mc.state("b")["choice"] == "fast"
    plan["tiers"] = {"smart": "gemini-4-carbon", "fast": "gemini-3.8-flash-2"}   # the Fast model moved on
    gw.calls.clear()
    assert await mc.reconcile() == 1
    assert gw.calls[0][2]["model"] == "gemini-3.8-flash-2"
    assert await mc.reconcile() == 0
    mc.forget("b")
    assert mc.state("b")["choice"] is None


async def test_sidecar_route(tmp_path):
    from types import SimpleNamespace
    from hermes_cloud.agent import Agent
    mc, gw, _ = make(tmp_path)
    me = SimpleNamespace(models=mc, on_user_activity=lambda: None)
    status, _, raw = await Agent.session_model(me, "GET", "s1", b"")
    assert status == 200 and json.loads(raw)["effective"] is None
    status, _, raw = await Agent.session_model(me, "PUT", "s1", b'{"tier": "fast"}')
    assert status == 200 and json.loads(raw)["choice"] == "fast"
    assert b"claude" not in raw   # model ids never leave the instance
    status, _, raw = await Agent.session_model(me, "PUT", "s1", b'{"model": "x"}')
    assert status == 400
    status, _, raw = await Agent.session_model(me, "PUT", "s1", b'{"tier": null}')
    assert status == 200 and json.loads(raw)["choice"] is None


async def test_default_fast_best_are_medium_low_high_thinking(tmp_path):
    """Owner 2026-11-27: Default = the plan's model at medium thinking, Fast = low, Best = high, on every plan."""
    mc, _, _ = make(tmp_path, tiers={"smart": "gemini-4-neon-high", "fast": "gemini-4-neon-low"}, default="gemini-4-neon-medium")
    st = mc.state("s1")
    assert st["default"] is None and st["effective"] is None and st["choice"] is None
    assert st["levels"] == {"smart": "high", "fast": "low"} and st["defaultLevel"] == "medium"
    assert mc.effort("s1") == "medium"
    await mc.set("s1", "fast")
    assert mc.effort("s1") == "low" and mc.state("s1")["effective"] == "fast"
    await mc.set("s1", "best")                     # the app's label is accepted as the tier id
    assert mc.effort("s1") == "high" and mc.state("s1")["choice"] == "smart"
    await mc.set("s1", "default")
    assert mc.effort("s1") == "medium" and mc.state("s1")["choice"] is None
    # a plan whose default model IS its Fast model still keeps Default (medium) apart from Fast (low)
    mc2, _, _ = make(tmp_path / "flash", tiers={"fast": "gemini-3.8-flash"}, default="gemini-3.8-flash")
    assert mc2.state(None)["effective"] is None and mc2.effort("s2") == "medium"
    await mc2.set("s2", "fast")
    assert mc2.effort("s2") == "low"
