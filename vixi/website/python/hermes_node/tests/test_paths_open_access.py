"""Full access to this computer (policy.terminal_confinement "off"): file tools reach any path, still not the node's own folder or credential folders."""
import pytest

from hermes_node.tools.paths import Workspaces
from hermes_node.tools import ToolError


def test_strict_refuses_outside(tmp_path):
    inside, outside = tmp_path / "in", tmp_path / "out"
    inside.mkdir(); outside.mkdir()
    ws = Workspaces([str(inside)])
    with pytest.raises(ToolError):
        ws.resolve(str(outside / "f.txt"))


def test_open_access_reaches_outside_but_not_secrets_or_node_home(tmp_path):
    inside, outside, home = tmp_path / "in", tmp_path / "out", tmp_path / "nodehome"
    for d in (inside, outside, home, outside / ".ssh"):
        d.mkdir()
    ws = Workspaces([str(inside)], [str(home)], open_access=True)
    assert ws.resolve(str(outside / "f.txt")).endswith("f.txt")
    assert ws.resolve_dir(str(outside)).endswith("out")
    with pytest.raises(ToolError):
        ws.resolve(str(home / "config.json"))
    with pytest.raises(ToolError):
        ws.resolve(str(outside / ".ssh" / "id_ed25519"))


def test_open_access_with_no_folders_still_works(tmp_path):
    ws = Workspaces([], open_access=True)
    assert ws.resolve(str(tmp_path / "x"))
