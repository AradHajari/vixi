"""The names the approval patches rely on are listed in upstream_check.REQUIRED (the image build asserts them)."""
import re
from pathlib import Path

from hermes_cloud.hermes_plugin import upstream_check

PLUGIN = Path(upstream_check.__file__).parent


def test_required_names_cover_what_the_patches_use():
    src = (PLUGIN / "approvals.py").read_text() + (PLUGIN / "floors.py").read_text()
    used = set(re.findall(r"\b(_run_approval_gate|_yolo_active|_get_approval_mode|_user_deny_block_result|_await_gateway_decision|_persist_choice)\b", src))
    listed = {n for names in upstream_check.REQUIRED.values() for n in names}
    assert used <= listed, used - listed


def test_missing_reports_absent_upstream():
    # tools.approval is not importable outside the gateway image: every module is reported, nothing raises
    out = upstream_check.missing()
    assert all(isinstance(x, str) for x in out)
