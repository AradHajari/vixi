"""Phase 1 round 2, lane r2-agent: S13 bugs on the node (B1 shutdown, B2 attention outcome, B4 recent downloads)."""
from __future__ import annotations

import time

from hermes_node.hnp import Dispatcher
from hermes_node.local_api import LocalApi, LocalApprovals
from hermes_node.tools.computer import Computer

from test_computer import FakeDriver
from test_runtime import NO_CODERS


# ---------------------------------------------------------------- B2: node.attention says whether the app will open the page
async def test_b2_attention_reports_no_app_when_the_app_never_polled(cfg, home, monkeypatch):
    import sys
    monkeypatch.setattr(sys, "platform", "darwin")
    c = Computer(home, driver=FakeDriver())
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c)  # type: ignore[arg-type]
    r = await d.handle({"jsonrpc": "2.0", "id": 1, "method": "node.attention", "params": {}})
    assert r["result"] == {"ok": True, "opens": None, "app_running": None}   # just started: unknown, not "not running"
    c.started_mono = time.monotonic() - 60
    r = await d.handle({"jsonrpc": "2.0", "id": 2, "method": "node.attention", "params": {}})
    assert r["result"] == {"ok": True, "opens": False, "app_running": False}
    assert c.state.attention_at   # still recorded: an app that starts later opens the page then


async def test_b2_attention_reports_the_running_app_after_its_status_poll(cfg, home, monkeypatch):
    import sys
    monkeypatch.setattr(sys, "platform", "darwin")
    c = Computer(home, driver=FakeDriver())
    c.started_mono = time.monotonic() - 60
    a = LocalApprovals()
    api = LocalApi(home, c, a)
    await api.handle({"op": "status", "fresh": False, "attention": True})   # the native Mac app's background poll
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c)  # type: ignore[arg-type]
    r = await d.handle({"jsonrpc": "2.0", "id": 1, "method": "node.attention", "params": {}})
    assert r["result"] == {"ok": True, "opens": True, "app_running": True}
    c.app_seen_at = c.opener_seen_at = time.monotonic() - 120   # the app quit two minutes ago
    r = await d.handle({"jsonrpc": "2.0", "id": 2, "method": "node.attention", "params": {}})
    assert r["result"]["app_running"] is False and r["result"]["opens"] is False


async def test_b2_the_tauri_apps_poll_never_means_the_page_opens(cfg, home, monkeypatch):
    """Verifier: the Tauri desktop app polls `status` every few seconds but never acts on computer.attention."""
    import sys
    monkeypatch.setattr(sys, "platform", "darwin")
    c = Computer(home, driver=FakeDriver())
    c.started_mono = time.monotonic() - 60
    api = LocalApi(home, c, LocalApprovals())
    await api.handle({"op": "status", "fresh": False})        # poller.rs: no `attention`
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c)  # type: ignore[arg-type]
    r = await d.handle({"jsonrpc": "2.0", "id": 1, "method": "node.attention", "params": {}})
    assert r["result"] == {"ok": True, "opens": False, "app_running": True}


# ---------------------------------------------------------------- B4: read the file the browser just downloaded
import os  # noqa: E402

import pytest  # noqa: E402

from hermes_node.tools import ToolError  # noqa: E402
from hermes_node.tools.files import file_read  # noqa: E402
from hermes_node.tools.paths import Workspaces  # noqa: E402


@pytest.fixture
def downloads(tmp_path, monkeypatch):
    home = tmp_path / "userhome"
    d = home / "Downloads"
    d.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    return d


def test_b4_a_fresh_download_reads_by_name_outside_the_workspaces(downloads, tmp_path):
    (downloads / "report.csv").write_text("item,qty\nanvil,3\nrocket,1\n")
    ws = Workspaces([str(tmp_path / "ws")])
    (tmp_path / "ws").mkdir()
    res, more = file_read(ws, {"path": "~/Downloads/report.csv", "download": True}, None)
    assert "anvil,3" in res["content"] and more is False
    res, _ = file_read(ws, {"path": str(downloads / "report.csv"), "download": True}, None)
    assert "rocket,1" in res["content"]
    with pytest.raises(ToolError) as e:                                 # not reported by the browser in this chat
        file_read(ws, {"path": "~/Downloads/report.csv"}, None)
    assert e.value.code == "download_not_seen"


def test_b4_a_repeat_download_reads_the_newest_saved_copy(downloads, tmp_path):
    """P9: three downloads of report.csv are saved as report.csv, report (1).csv, report (2).csv; the browser reports
    "report.csv" each time. The read gets the newest copy (the one just downloaded), never an older one."""
    for i, n in enumerate(("report.csv", "report (1).csv", "report (2).csv")):
        f = downloads / n
        f.write_text(f"copy{i}")
        os.utime(f, (time.time() - 30 + i * 10,) * 2)
    (downloads / "report (3).csv.crdownload").write_text("partial")
    (downloads / "statement.pdf").write_text("bank")                    # newer, but not the file asked for
    res, _ = file_read(Workspaces([]), {"path": "~/Downloads/report.csv", "download": True}, None)
    assert res["content"] == "copy2"
    (downloads / "archive.tar.gz").write_text("a0")
    os.utime(downloads / "archive.tar.gz", (time.time() - 20,) * 2)
    (downloads / "archive (1).tar.gz").write_text("a1")
    assert file_read(Workspaces([]), {"path": "~/Downloads/archive.tar.gz", "download": True}, None)[0]["content"] == "a1"


def test_b4_there_is_no_newest_file_read_and_only_desktops_advertise_it(downloads, monkeypatch):
    (downloads / "statement.pdf").write_text("bank")
    with pytest.raises(ToolError):
        file_read(Workspaces([]), {"path": "downloads:latest", "download": True}, None)  # removed: it picked up files Vixi never downloaded
    from hermes_node import hnp
    assert "file.read_downloads" not in hnp.BASE_CAPS
    monkeypatch.setattr(_sys, "platform", "linux")
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    assert hnp.desktop_downloads() is False                            # a headless Linux service
    monkeypatch.setattr(_sys, "platform", "darwin")
    assert hnp.desktop_downloads() is True


def test_b4_old_downloads_other_folders_and_symlinks_stay_closed(downloads, tmp_path):
    ws = Workspaces([str(tmp_path)])
    old = downloads / "taxes.pdf"
    old.write_text("secret")
    os.utime(old, (1_000_000, 1_000_000))
    with pytest.raises(ToolError) as e:
        file_read(Workspaces([str(tmp_path / "nowhere")]), {"path": "~/Downloads/taxes.pdf", "download": True}, None)
    assert e.value.code == "download_too_old"
    (downloads / "sub").mkdir()
    (downloads / "sub" / "x.txt").write_text("x")
    with pytest.raises(ToolError) as e:
        file_read(Workspaces([str(tmp_path / "nowhere")]), {"path": "~/Downloads/sub/x.txt", "download": True}, None)
    assert e.value.code == "path_outside_workspace"                    # only files directly in Downloads
    secret = tmp_path / "userhome" / ".ssh_key"
    secret.write_text("k")
    (downloads / "link.txt").symlink_to(secret)
    with pytest.raises(ToolError) as e:
        file_read(Workspaces([str(tmp_path / "nowhere")]), {"path": "~/Downloads/link.txt", "download": True}, None)
    assert e.value.code == "path_outside_workspace"
    with pytest.raises(ToolError) as e:
        file_read(Workspaces([str(tmp_path / "nowhere")]), {"path": "~/Documents/a.txt"}, None)
    assert e.value.code == "path_outside_workspace"


# ---------------------------------------------------------------- B1: the node quits within its budget, children included
import signal as _signal  # noqa: E402
import subprocess  # noqa: E402
import sys as _sys  # noqa: E402
import threading  # noqa: E402

from hermes_node.cli import Shutdown, _kill_group  # noqa: E402

_STUBBORN = "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(120)"


class _Kids:
    def __init__(self, procs):
        self.procs = procs
        self.stopped_with = None

    def stop(self, limit_s=None):
        self.stopped_with = limit_s

    def child_groups(self):
        return [p.pid for p in self.procs if p.poll() is None]


@pytest.mark.skipif(_sys.platform == "win32", reason="POSIX process groups")
def test_b1_watchdog_kills_stubborn_children_and_exits_within_budget():
    kids = [subprocess.Popen([_sys.executable, "-c", _STUBBORN], start_new_session=True) for _ in range(2)]
    helpers = _Kids([subprocess.Popen([_sys.executable, "-c", _STUBBORN], start_new_session=True)])
    runner = _Kids(kids)
    exited = threading.Event()
    stopped = []
    sd = Shutdown(lambda: stopped.append(1), lambda: runner, lambda: helpers, budget_s=1.0,
                  exit_fn=lambda code: exited.set(), kill_fn=_kill_group)
    t0 = time.monotonic()
    sd.signal()                                        # SIGTERM: graceful stop asked, nothing settles
    assert stopped == [1] and runner.stopped_with == 5.0
    assert exited.wait(5)
    took = time.monotonic() - t0
    for p in kids + helpers.procs:
        p.wait(5)
        assert p.returncode == -_signal.SIGKILL       # the stubborn ones are gone, not orphaned
    assert 0.9 <= took < 3


def test_b1_a_clean_stop_cancels_the_watchdog_and_a_second_signal_forces():
    exits = []
    sd = Shutdown(lambda: None, lambda: None, lambda: None, budget_s=0.5, exit_fn=exits.append, kill_fn=lambda pg: None)
    sd.signal()
    sd.done()
    time.sleep(0.8)
    assert exits == []                                 # finished in time: no forced exit
    sd2 = Shutdown(lambda: None, lambda: None, lambda: None, budget_s=30, exit_fn=exits.append, kill_fn=lambda pg: None)
    sd2.signal()
    sd2.signal()                                       # a second SIGTERM / Ctrl+C: now
    assert exits == [0]
    assert sd2.left(90) <= 29 and Shutdown(lambda: None, lambda: None, lambda: None).left(90) == 90


@pytest.mark.skipif(_sys.platform == "win32", reason="POSIX process groups")
async def test_b1_a_child_being_stopped_stays_visible_and_is_killed_when_the_stop_is_cut_short(tmp_path, monkeypatch):
    """Verifier repro: the sidecar was popped from runner.procs before its wait; when the node's wait_for cancelled the
    runner mid-wait, the SIGKILL fallback was skipped and the watchdog could no longer see it (orphaned, ppid 1)."""
    import asyncio

    from test_runner import _runner
    r = _runner(tmp_path, monkeypatch)
    r.env = {"API_SERVER_PORT": "1"}                   # nothing listens: _busy answers at once
    gw = subprocess.Popen([_sys.executable, "-c", _STUBBORN], start_new_session=True)
    sc = subprocess.Popen([_sys.executable, "-c", _STUBBORN], start_new_session=True)
    r.procs = {"gateway": gw, "sidecar": sc}
    await asyncio.sleep(0.8)                           # both have installed SIG_IGN
    r.stop(limit_s=1.0)
    task = asyncio.create_task(r._shutdown_children(release=False, why="quit"))
    t0 = time.monotonic()
    while gw.poll() is None and time.monotonic() - t0 < 5:   # the gateway gets its 1 s, then SIGKILL
        await asyncio.sleep(0.05)
    await asyncio.sleep(0.2)                           # now inside the sidecar's wait
    assert gw.returncode == -_signal.SIGKILL
    assert r.child_groups() == [sc.pid]                # the watchdog still sees the child being stopped
    task.cancel()                                      # cli._run's wait_for ran out of budget
    with pytest.raises(asyncio.CancelledError):
        await task
    sc.wait(5)
    assert sc.returncode == -_signal.SIGKILL           # killed, not orphaned


async def test_b1_quitting_caps_the_busy_probe(tmp_path, monkeypatch):
    from test_runner import _runner
    r = _runner(tmp_path, monkeypatch)
    seen = []
    r._busy = lambda timeout=5.0: seen.append(timeout) or False   # type: ignore[assignment]
    r.procs = {"x": subprocess.Popen([_sys.executable, "-c", "pass"])}
    r.procs["x"].wait()
    r.stop(limit_s=3.0)
    await r._shutdown_children(release=False, why="quit")
    assert seen == [1.0]                               # a hung gateway cannot eat 5 s of the 14 s budget


@pytest.mark.skipif(_sys.platform == "win32", reason="POSIX process groups")
def test_b1_the_detached_reaper_kills_the_groups_once_the_node_is_gone():
    """launchd's bootout SIGKILLs the node after its exit timeout (5 s measured without ExitTimeOut): nothing in the node
    runs after that, so the reaper started at the first signal must end the children's groups by itself."""
    from hermes_node.cli import _REAPER_SH
    node = subprocess.Popen([_sys.executable, "-c", "import time; time.sleep(60)"])       # stands in for the node
    kid = subprocess.Popen([_sys.executable, "-c", _STUBBORN], start_new_session=True)
    time.sleep(0.6)
    reaper = subprocess.Popen(["/bin/sh", "-c", _REAPER_SH, "r", str(node.pid), "100", str(kid.pid)], start_new_session=True)
    time.sleep(0.5)
    assert kid.poll() is None                          # the node is alive: nothing is killed
    node.kill(); node.wait()                           # launchd's SIGKILL
    t0 = time.monotonic()
    kid.wait(5)
    assert kid.returncode == -_signal.SIGKILL and time.monotonic() - t0 < 1.5
    reaper.wait(5)


def test_b1_the_first_signal_starts_the_reaper_with_the_child_groups():
    seen = []
    runner = _Kids([])
    runner.child_groups = lambda: [111, 222]           # type: ignore[method-assign]
    sd = Shutdown(lambda: None, lambda: runner, lambda: None, budget_s=30, exit_fn=lambda c: None,
                  kill_fn=lambda pg: None, reaper_fn=lambda groups, budget: seen.append((groups, budget)))
    sd.signal()
    sd.done()
    assert seen == [([111, 222], 30)]
