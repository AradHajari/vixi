"""Shared test setup: the test process plays the Hermes gateway on the agent socket (real deployments identify
the gateway by its s6-supervise parent, see hermes_cloud.localapi.classify_peer)."""
import sys

import pytest

from hermes_cloud import localapi


@pytest.fixture(autouse=True)
def _delegation_state_per_test():
    """delegation_ext keeps module-level registries (members, root cache, approval maps) and a store handle that
    ``set_store(None)`` parks for a minute. A test that touched them must not change what a later test sees (in one
    process, e.g. the serial suite or an xdist worker, a test_delegation_ext teardown made swarm_feed's lineage
    resolver return nothing)."""
    dx = sys.modules.get("hermes_cloud.hermes_plugin.delegation_ext")
    saved = (dx._store, dx._store_at, dx._emitter) if dx is not None else None
    yield
    dx = sys.modules.get("hermes_cloud.hermes_plugin.delegation_ext")
    if dx is None:
        return
    dx.reset()
    if saved is None:   # first loaded by this test: back to the import-time defaults
        saved = (dx._UNSET, 0.0, None)
    dx._store, dx._store_at, dx._emitter = saved


@pytest.fixture(autouse=True)
def _gateway_read_guard_allows(monkeypatch):
    """The gateway has ``agent.file_safety`` (upstream's read denylist); the file tools ask it before reading a path
    (hermes_plugin/files.py ``_read_block``, fail-closed when it is missing). A test that did not install one (it is not
    about the denylist) sees a guard that allows everything; the ones that are install their own in ``sys.modules``
    (test_files.py ``_fake_file_safety``; ``None`` there = the guard is missing) and get the real check."""
    from hermes_cloud.hermes_plugin import files as pf
    real = pf._read_block
    monkeypatch.setattr(pf, "_read_block", lambda src: real(src) if "agent.file_safety" in sys.modules else None)


@pytest.fixture(autouse=True)
def _socket_caller_is_gateway(monkeypatch, request):
    if "untrusted_socket" in request.keywords:
        return
    # (macOS has no SO_PEERCRED, so pid/uid may be None here; production is Linux.)
    monkeypatch.setattr(localapi, "classify_peer", lambda pid, uid, **kw: localapi.Peer(pid, uid, "gateway"))


@pytest.fixture(autouse=True)
def _toolkit_cli_as_files_service(monkeypatch):
    """The unit tests ship a fake ``hermes-files`` script (env HERMES_FILES_BIN). In production the toolkit is the
    per-worker service behind files_client; here the same argv runs the fake locally with the same one-object result
    (the service protocol itself is tested in test_files_client.py)."""
    import json as _json
    import os
    import subprocess

    from hermes_cloud.hermes_plugin import files_client

    def fake_run(argv, *, timeout=300, url=None):
        exe = os.environ.get("HERMES_FILES_BIN", "")
        if not exe or not os.path.isfile(exe):
            return {"ok": False, "error": {"code": "unavailable", "message": "The file service is not reachable: no toolkit"}}
        try:
            p = subprocess.run([exe, *argv], capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": {"code": "timeout", "message": f"Timed out after {int(timeout)} s."}}
        for line in reversed((p.stdout or "").strip().splitlines()):
            if line.strip().startswith("{"):
                return _json.loads(line)
        return {"ok": False, "error": {"code": "failed", "message": (p.stderr or p.stdout)[-300:]}}

    monkeypatch.setattr(files_client, "run", fake_run)
