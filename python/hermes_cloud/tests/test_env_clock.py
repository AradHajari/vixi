"""env_clock: the host date line carries the environment-clock rule, and VIXI_HOST_DATE=omit drops the host date."""
from hermes_cloud.hermes_plugin import env_clock, time_common

LINE = "Conversation started: Saturday, November 21, 2026 (UTC)\nModel: m\nPlatform: cli"
TWO = ("Conversation started: Friday, November 20, 2026 (UTC)\nToday's date (as of the last context rebuild): Saturday, "
       "November 21, 2026 — trust this.\nModel: m")


def test_rule_follows_date_lines():
    out = env_clock.shape(LINE, omit=False)
    assert out.split("\n")[:2] == [LINE.split("\n")[0], env_clock.RULE]
    assert out.endswith("Model: m\nPlatform: cli")
    assert env_clock.shape(out, omit=False) == out   # idempotent
    assert env_clock.shape(TWO, omit=False).split("\n")[2] == env_clock.RULE


def test_omit_drops_only_date_lines():
    assert env_clock.shape(LINE, omit=True) == "Model: m\nPlatform: cli"
    assert env_clock.shape(TWO, omit=True) == "Model: m"


def test_unknown_shape_untouched():
    assert env_clock.shape("Model: m", omit=True) == "Model: m"
    assert env_clock.shape("", omit=False) == ""


def test_env_switch(monkeypatch):
    monkeypatch.setenv(env_clock.ENV, "omit")
    assert env_clock.host_date_omitted()
    assert env_clock.shape(LINE) == "Model: m\nPlatform: cli"
    assert time_common.render_now(fetch=lambda *a, **k: None) == ""
    monkeypatch.delenv(env_clock.ENV)
    assert not env_clock.host_date_omitted()
    assert env_clock.shape(LINE) == LINE   # default: real users' prompt is unchanged
    monkeypatch.setenv(env_clock.ENV, "rule")
    assert env_clock.RULE in env_clock.shape(LINE)


def test_wrap_marks_and_keeps_output_on_error():
    w = env_clock._wrap(lambda agent: LINE)
    assert w._vixi_env_clock
    assert w(object()) == LINE or env_clock.host_date_omitted()


# ---- toolset_scope.eager_explicit_tools (same variant R4-2)
import dataclasses  # noqa: E402

from hermes_cloud.hermes_plugin import toolset_scope as tsc  # noqa: E402


@dataclasses.dataclass(frozen=True)
class _Cfg:
    defer_tools: frozenset | None = None


def _seams():
    seen = {}

    def assemble(tool_defs, *, config=None):
        seen["defer"] = config.defer_tools
        return tool_defs

    asm = tsc._eager_assembly(assemble)

    def compute(enabled_toolsets=None, *a, **k):
        return asm([], config=_Cfg(defer_tools=frozenset({"vision_analyze"})))
    return tsc._flag_narrow(compute), seen


def test_narrow_session_gets_curated_tools_directly():
    comp, seen = _seams()
    comp(["terminal", "vision", "web"])
    assert seen["defer"] == frozenset()


def test_product_and_bundle_sessions_keep_curated_deferral():
    for enabled in (None, ["hermes-cli"], ["terminal", "hermes_cloud"], ["all"]):
        comp, seen = _seams()
        comp(enabled)
        assert seen["defer"] == frozenset({"vision_analyze"}), enabled
