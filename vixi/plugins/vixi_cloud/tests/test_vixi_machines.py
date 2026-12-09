"""Paired computers (``machines.py``): what is live, what was seen, and what a listing never shows."""

from __future__ import annotations

import json
import stat
from pathlib import Path

from vixi.plugins.vixi_cloud.machines import MAX_KEPT, PairedComputers

LAPTOP = {"device_id": "laptop0001", "mode": "ask", "os": "macos", "os_version": "macOS 15.2", "arch": "arm64",
          "hostname": "owners-laptop", "username": "owner", "home": "/Users/owner", "shell": "bash",
          "shell_available": True, "cwd": "/Users/owner", "temp_dir": "/tmp", "computer_use": True,
          "app_version": "1.0.0"}


class Clock:
    def __init__(self) -> None:
        self.now = 1_800_000_000.0

    def __call__(self) -> float:
        return self.now


def make(tmp_path: Path, live: list) -> tuple[PairedComputers, Clock]:
    clock = Clock()
    return PairedComputers(path_fn=lambda: tmp_path / "vixi" / "paired-computers.json",
                           live_fn=lambda: list(live), clock=clock), clock


def test_a_declared_computer_is_online_then_offline_with_its_last_seen(tmp_path):
    live = [LAPTOP]
    computers, clock = make(tmp_path, live)
    [row] = computers.listing()
    assert row["online"] is True and row["name"] == "owners-laptop" and row["execution"] == "ask"
    assert row["computer_use"] is True and row["os_version"] == "macOS 15.2"
    # Only what the owner needs to recognise the computer: no home, user name or working directory.
    assert not {"home", "username", "cwd", "temp_dir", "shell"} & set(row)
    seen = row["last_seen"]
    live.clear()
    clock.now += 3600
    [row] = computers.listing()
    assert row["online"] is False and row["last_seen"] == seen


def test_the_list_survives_a_restart_and_the_file_is_private(tmp_path):
    computers, _ = make(tmp_path, [LAPTOP])
    computers.listing()
    path = tmp_path / "vixi" / "paired-computers.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert json.loads(path.read_text())["computers"][0]["device_id"] == "laptop0001"
    restarted, _ = make(tmp_path, [])
    [row] = restarted.listing()
    assert row["device_id"] == "laptop0001" and row["online"] is False


def test_turning_execution_off_keeps_the_facts_it_had(tmp_path):
    live = [LAPTOP]
    computers, _ = make(tmp_path, live)
    computers.listing()
    live[:] = [{"device_id": "laptop0001", "mode": "off"}]  # Off declares only the id
    [row] = computers.listing()
    assert row["online"] is True and row["execution"] == "off" and row["name"] == "owners-laptop"


def test_one_computer_on_two_windows_is_one_row_and_its_facts_win(tmp_path):
    computers, _ = make(tmp_path, [{"device_id": "laptop0001", "mode": "off"}, LAPTOP])
    [row] = computers.listing()
    assert row["execution"] == "ask"


def test_online_first_then_most_recent_and_the_oldest_are_dropped(tmp_path):
    live: list = []
    computers, clock = make(tmp_path, live)
    for n in range(MAX_KEPT + 2):
        live[:] = [{**LAPTOP, "device_id": f"computer{n:04d}", "hostname": f"pc-{n}"}]
        clock.now += 120
        computers.refresh()
    live[:] = [{**LAPTOP, "device_id": "computer0005", "hostname": "pc-5"}]
    rows = computers.listing()
    assert len(rows) == MAX_KEPT
    assert rows[0]["name"] == "pc-5" and rows[0]["online"] is True
    assert [r["name"] for r in rows[1:3]] == [f"pc-{MAX_KEPT + 1}", f"pc-{MAX_KEPT}"]
    assert "pc-0" not in {r["name"] for r in rows}


def test_forget_removes_an_offline_computer(tmp_path):
    live = [LAPTOP]
    computers, _ = make(tmp_path, live)
    computers.listing()
    live.clear()
    assert computers.forget("laptop0001") is True
    assert computers.listing() == []
    assert computers.forget("laptop0001") is False


def test_outside_a_gateway_nothing_is_live():
    from vixi.plugins.vixi_cloud.machines import live_declarations
    assert live_declarations() == []
