"""Agent socket: only the gateway (direct child of s6-supervise gateway-default), root or the agent itself is trusted."""
import os
from pathlib import Path

import pytest

from hermes_cloud import localapi


def fake_proc(tmp_path: Path, procs: dict[int, tuple[int, list[str]]]) -> Path:
    for pid, (ppid, argv) in procs.items():
        d = tmp_path / str(pid)
        d.mkdir()
        (d / "status").write_text(f"Name:\tx\nPPid:\t{ppid}\n")
        (d / "cmdline").write_bytes(b"\0".join(a.encode() for a in argv) + b"\0")
    return tmp_path


@pytest.mark.untrusted_socket
def test_classify_peer(tmp_path):
    proc = fake_proc(tmp_path, {
        10: (1, ["s6-supervise", "gateway-default"]),
        11: (10, ["/opt/hermes/.venv/bin/python", "-m", "gateway"]),   # the gateway
        12: (11, ["/bin/bash", "-c", "curl --unix-socket ..."]),        # a terminal command
        13: (12, ["python3", "x.py"]),                                  # deeper
        20: (1, ["s6-supervise", "dashboard"]),
        21: (20, ["python", "dashboard"]),
    })
    assert localapi.classify_peer(11, 10000, proc=proc).kind == "gateway"
    assert localapi.classify_peer(12, 10000, proc=proc).kind == "untrusted"
    assert localapi.classify_peer(13, 10000, proc=proc).kind == "untrusted"
    assert localapi.classify_peer(21, 10000, proc=proc).kind == "untrusted"
    assert localapi.classify_peer(999, 10000, proc=proc).kind == "untrusted"
    assert localapi.classify_peer(12, 0, proc=proc).kind == "root"
    assert localapi.classify_peer(os.getpid(), 10000, proc=proc).kind == "self"
    assert localapi.classify_peer(None, None, proc=proc).kind == "unknown"
    assert not localapi.Peer(1, 1, "unknown").trusted


@pytest.mark.untrusted_socket
async def test_untrusted_caller_gets_403_except_health():
    import shutil, tempfile
    tmp_path = Path(tempfile.mkdtemp(prefix="hcp", dir="/tmp"))
    seen = []

    async def handler(method, target, body, peer=None):
        seen.append(peer.kind)
        if peer is not None and not peer.trusted and target not in ("/health", "/activity"):
            return 403, {"error": {"code": "forbidden"}}
        return 200, {"ok": True}

    api = localapi.LocalAPI(tmp_path / "a.sock", handler, classify=lambda pid, uid: localapi.Peer(pid, uid, "untrusted"))
    await api.start()
    try:
        import asyncio, json
        async def call(path):
            r, w = await asyncio.open_unix_connection(str(tmp_path / "a.sock"))
            w.write(f"GET {path} HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n".encode())
            await w.drain()
            data = await r.read()
            w.close()
            return int(data.split(b" ", 2)[1])
        assert await call("/vault/connection:github") == 403
        assert await call("/health") == 200
    finally:
        await api.stop()
    assert seen == ["untrusted", "untrusted"]
    shutil.rmtree(tmp_path, ignore_errors=True)




@pytest.mark.parametrize("name,ok", [("gateway", True), ("gateway-default", True), ("hermes-cloud-agent", False)])
def test_gateway_is_recognised_under_both_s6_layouts(tmp_path, name, ok):
    # slim image: s6 service `gateway`; previous image: slot `gateway-default`; any other supervised service is not the gateway
    proc = fake_proc(tmp_path, {10: (1, ["s6-supervise", name]), 11: (10, ["/opt/hermes/.venv/bin/python", "-m", "gateway"])})
    assert localapi.is_gateway_process(11, proc=proc) is ok


@pytest.mark.untrusted_socket
@pytest.mark.parametrize("boxed", [False, True], ids=["landlock", "bwrap"])
def test_linux_computer_runner_trusts_its_own_gateway(tmp_path, monkeypatch, boxed):
    """QA r3 #71: on a Linux computer the sidecar refused its own gateway ('untrusted pid'). The gateway is the node's
    child (Landlock) or sits under the node's bubblewrap box (outer bwrap + its pid-namespace init); the model's
    terminal under that gateway stays untrusted."""
    node = os.getppid()
    gw_parent = node
    procs: dict[int, tuple[int, list[str]]] = {}
    if boxed:
        procs[500] = (node, ["bwrap", "--unshare-all"])      # outer bwrap, started by the node
        procs[501] = (500, ["bwrap", "--unshare-all"])       # its pid-namespace init
        gw_parent = 501
    procs[600] = (gw_parent, ["python", "hermes", "gateway", "run"])
    procs[601] = (600, ["/bin/bash", "-c", "curl --unix-socket ..."])  # the model's terminal
    procs[602] = (601, ["bwrap", "--"])                               # even a bwrap it starts itself
    procs[603] = (602, ["python3", "x.py"])
    # a command the terminal double-forked: re-parented to the box's pid-namespace init (bwrap), or to the node's
    # reaper under Landlock (never the node: it is no subreaper), so it starts after the gateway under the same parent
    procs[700] = (gw_parent if boxed else 1, ["python3", "orphan.py"])
    proc = fake_proc(tmp_path, procs)
    for pid, (_pp, argv) in procs.items():
        (proc / str(pid) / "exe").symlink_to(f"/usr/bin/{argv[0]}" if argv[0] == "bwrap" else "/usr/bin/python3")
        (proc / str(pid) / "stat").write_text(f"{pid} ({argv[0][:15]}) S {_pp} " + " ".join(["0"] * 17) + f" {pid * 10} 0 0\n")
    with open(proc / "600" / "status", "a") as f:
        f.write("NSpid:\t600\t2\n" if boxed else "NSpid:\t600\n")
    monkeypatch.setattr(localapi.sys, "platform", "linux")
    monkeypatch.setenv("HERMES_RUNNER_GEN", "3")
    assert localapi.classify_peer(600, 1000, proc=proc).kind == "gateway"
    for pid in (601, 602, 603, 700):
        assert localapi.classify_peer(pid, 1000, proc=proc).kind == "untrusted"
    # the gateway's marker carries its own os.getpid(): the namespace pid inside the box, the host pid otherwise
    assert localapi.desktop_gateway_pid(2 if boxed else 600, proc=proc) == 600
    assert localapi.desktop_gateway_pid(601, proc=proc) is None
    monkeypatch.delenv("HERMES_RUNNER_GEN")   # the cloud container: only the s6 gateway counts
    assert localapi.classify_peer(600, 1000, proc=proc).kind == "untrusted"
