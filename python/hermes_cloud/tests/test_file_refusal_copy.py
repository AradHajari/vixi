"""Plain wording for the write_file / patch system-path refusal (QA write-file-refusal-wording)."""
from __future__ import annotations

from hermes_cloud.hermes_plugin.file_copy import file_refusal_copy

UPSTREAM = ("Refusing to write to sensitive system path: /etc/x\n"
            "Use the terminal tool with sudo if you need to modify system files.")


def test_system_path_refusal_rewritten(monkeypatch):
    monkeypatch.setenv("HERMES_HOME", "/opt/data")
    for tool in ("write_file", "patch"):
        out = file_refusal_copy(tool, {"path": "/etc/x"}, UPSTREAM)
        assert "outside the folders Vixi can save files in" in out
        assert "/opt/data/workspaces" in out
        for bad in ("terminal tool", "HERMES_", "safe root", "Refusing", "sensitive system"):
            assert bad not in out
        assert "sudo" in out and "Do not use the terminal or sudo" in out  # only inside the prohibition


def test_clean_and_other_tools_untouched():
    assert file_refusal_copy("write_file", {"path": "/opt/data/a"}, '{"bytes_written": 4}') is None
    assert file_refusal_copy("terminal", {}, UPSTREAM) is None
    assert file_refusal_copy("write_file", {"path": "/etc/x"}, None) is None
    clean = file_refusal_copy("write_file", {"path": "/etc/x"}, UPSTREAM)
    assert file_refusal_copy("write_file", {"path": "/etc/x"}, clean) is None  # idempotent
