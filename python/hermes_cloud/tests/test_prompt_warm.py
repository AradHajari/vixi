"""The plugin warms the prompt sections' inputs in parallel and never lets a failure out (QA 2026-10-29 UX-CHAT-4)."""
import threading
import time

from hermes_cloud.hermes_plugin import prompt


def test_warm_inputs_runs_every_fetch_in_parallel_and_swallows_errors():
    started, seen = threading.Barrier(3, timeout=2), []

    def ok(name):
        def fn():
            started.wait()          # all three must be running at once, or the barrier times out
            seen.append(name)
        return fn

    def boom():
        started.wait()
        raise RuntimeError("socket gone")

    threads = prompt.warm_inputs(fetchers={"connections": ok("c"), "browsers": ok("b"), "shopify": boom}, join_s=2)
    assert all(not t.is_alive() for t in threads)
    assert sorted(seen) == ["b", "c"]


def test_warm_inputs_does_not_block_the_caller():
    gate = threading.Event()
    t0 = time.monotonic()
    threads = prompt.warm_inputs(fetchers={"slow": gate.wait})
    assert time.monotonic() - t0 < 0.5 and threads[0].is_alive() and threads[0].daemon
    gate.set()
