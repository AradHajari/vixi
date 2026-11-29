"""Server-set approval sensitivity: parity with packages/protocol (approval-sensitivity.vectors.json)."""
import json
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import approvals

ROOT = Path(__file__).resolve().parents[3]
VECTORS = json.loads((ROOT / "packages/protocol/approval-sensitivity.vectors.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("v", VECTORS, ids=[v["name"] for v in VECTORS])
def test_shared_vectors(v):
    r = approvals.sensitivity(v.get("tool", ""), v.get("command", ""), v.get("description", ""), v.get("patternKey", ""))
    assert r["sensitive"] is v["sensitive"]
    assert r.get("kind") == v.get("kind")


def test_directives_carry_sensitivity():
    d = approvals._node_gate("node_run", None, {"command": "rm -rf build", "node": "mac"})
    assert d["action"] == "approve" and d["sensitive"] is True and d["kind"] == "deletion"
    w = approvals._node_gate("whatsapp_send", None, {"to": "Sam", "text": "hi"})
    assert w["action"] == "approve" and w["sensitive"] is False
    p = approvals._node_gate("node_run", None, {"command": "git merge feature", "node": "mac"})
    assert p["sensitive"] is True and p["kind"] == "merge"
