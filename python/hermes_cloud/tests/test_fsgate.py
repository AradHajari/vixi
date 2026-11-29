"""FileGate watch setup (round 2b deep-audit-2): a watched file whose directory does not exist yet must not drop the gate to
its fast poll for good."""
import asyncio

from hermes_cloud.hermes_plugin import fsgate


class _FakeWatcher:
    """Records watched directories; like inotify_add_watch, fails for a directory that does not exist."""

    def __init__(self):
        self.dirs: list[str] = []
        self.waits: list[frozenset[str]] = []

    def watch(self, directory: str) -> bool:
        import os
        if not os.path.isdir(directory):
            return False
        if directory not in self.dirs:
            self.dirs.append(directory)
        return True

    def last_event(self, keys):
        return float("-inf")

    async def wait_async(self, keys, timeout, also=None):
        self.waits.append(keys)


def test_missing_directory_keeps_the_idle_wait_and_is_watched_once_created(tmp_path, monkeypatch):
    w = _FakeWatcher()
    monkeypatch.setattr(fsgate, "watcher", lambda: w)
    home = tmp_path / "home"
    home.mkdir()
    gate = fsgate.FileGate(home / "state.db", home / "cron" / "jobs.json", dirs=(home / ".hermes-cloud",), max_quiet_s=30.0,
                           hot_s=0.0, clock=lambda: 1000.0)

    asyncio.run(gate.sleep(5.0))
    assert w.waits, "a missing cron/ must not fall back to the 5 s poll"
    assert str(home) in w.dirs and str(home / "cron") in w.waits[-1]  # creating cron/ wakes the waiter

    (home / "cron").mkdir()
    asyncio.run(gate.sleep(5.0))
    assert str(home / "cron") in w.dirs  # watched directly once it exists
    assert str(home / "cron" / "jobs.json") in w.waits[-1]
    assert not gate._partial


def test_a_failed_watch_is_retried_instead_of_cached(tmp_path, monkeypatch):
    w = _FakeWatcher()
    fail = {"on": True}
    real = w.watch
    w.watch = lambda d: False if fail["on"] else real(d)
    monkeypatch.setattr(fsgate, "watcher", lambda: w)
    gate = fsgate.FileGate(tmp_path / "state.db", max_quiet_s=30.0, hot_s=0.0, clock=lambda: 1000.0)
    slept = []

    async def fake_sleep(s):
        slept.append(s)
    monkeypatch.setattr(fsgate.asyncio, "sleep", fake_sleep)
    asyncio.run(gate.sleep(5.0))
    assert slept == [5.0] and not w.waits   # watch limit hit: fast poll for now
    fail["on"] = False
    asyncio.run(gate.sleep(5.0))
    assert w.waits                          # ... and the idle wait once the watch succeeds
