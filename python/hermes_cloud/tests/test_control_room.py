"""Control room, instance side: node approvals relay (node <-> instance <-> phone) and the remote stop.
Contract: docs/handoffs/control-room-server-todo.md (2a, 2b, 4); route shapes = packages/mock-api/src/computers.ts."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from hermes_cloud.hands import HandsRouter

DEV = "dev_mac1"
RID = "a1b2c3d4e5f60718"
NONCE = "nonce0123456789abcdef"
PROOF = {"sig": "S" * 86, "ts": 1_760_000_000, "nonce": NONCE, "signer": "dev_phone1"}
COMPUTER = {"installed": True, "permissions": {"accessibility": True, "screen_recording": True}, "apps": 3,
            "approval": True, "stopped": False, "ready": True}


class Rig:
    def __init__(self, sockets: int = 1) -> None:
        self.sent: list[dict] = []
        self.events: list[tuple[str, dict]] = []
        self.sockets = sockets
        self.now = 1_760_000_000.0
        self.node_answer: dict | None = {"resolved": True}  # what the node says to approval.resolve
        self.stop_answer: dict | None = {"stopped": True, "computer": {**COMPUTER, "stopped": True, "ready": False}}
        self.hands = HandsRouter(self.send, clock=lambda: self.now, emit=self.emit)

    async def emit(self, kind, body):
        self.events.append((kind, body))
        return self.sockets

    async def send(self, frame):
        self.sent.append(frame)
        body = frame["frame"]
        if "id" in body and body.get("method") in ("approval.resolve", "node.stop"):
            if body["method"] == "approval.resolve":
                reply = {"result": self.node_answer} if self.node_answer is not None else {"error": {"code": -32601, "message": "method not found"}}
            else:
                reply = {"result": self.stop_answer} if self.stop_answer is not None else {"error": {"code": -32601, "message": "method not found"}}
            asyncio.get_running_loop().call_soon(lambda: asyncio.ensure_future(
                self.hands.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "id": body["id"], **reply}})))

    async def device(self, method, params, mid=None):
        before = len(self.sent)
        body = {"jsonrpc": "2.0", "method": method, "params": params, **({"id": mid} if mid else {})}
        await self.hands.handle({"from": DEV, "frame": body})
        return self.sent[before:]

    async def register(self, caps=("terminal", "file.read", "approval.remote", "control.remote"), computer=COMPUTER):
        await self.device("node.register", {"node_id": "n1", "name": "Alex's Mac", "os": "macos", "caps": list(caps), "computer": computer}, "r1")

    async def ask(self, rid=RID, **kw):
        p = {"request_id": rid, "node_id": "n1", "name": "Alex's Mac", "kind": "computer", "summary": "Click Send in Mail",
             "expires_at": self.now + 60, "timeout_s": 60, "nonce": NONCE, **kw}
        out = await self.device("approval.request", p, "q1")
        return out[0]["frame"] if out else None


async def test_register_keeps_only_known_computer_status():
    r = Rig()
    await r.register(computer={**COMPUTER, "apps": 3, "secret_app_titles": ["Bank"]})
    n = r.hands.list()[0]
    assert n["computer_status"] == COMPUTER
    await r.register(computer={"installed": "yes"})
    assert r.hands.list()[0]["computer_status"] is None


async def test_request_stores_nudges_and_lists_for_the_phone():
    r = Rig(sockets=2)
    await r.register()
    reply = await r.ask()
    assert reply["result"] == {"delivered": 2}
    assert r.events == [("node_approval", {"pending": 1})]
    [a] = r.hands.pending_approvals()
    assert a == {"id": RID, "nodeId": DEV, "nodeName": "Alex's Mac", "kind": "computer", "summary": "Click Send in Mail", "expiresAt": int((r.now + 60) * 1000), "nonce": NONCE}


async def test_old_node_without_the_cap_gets_method_not_found():
    r = Rig()
    await r.register(caps=("terminal",))
    assert (await r.ask())["error"]["code"] == -32601
    assert r.hands.pending_approvals() == []


async def test_validation_cap_and_expiry():
    r = Rig()
    await r.register()
    assert (await r.ask(rid="short"))["error"]["code"] == -32602
    assert (await r.ask(summary="x" * 301))["error"]["code"] == -32602
    assert (await r.ask(expires_at=r.now - 5))["error"]["code"] == -32602
    await r.ask(expires_at=r.now + 10_000)  # clamped to 120 s
    assert r.hands.pending_approvals()[0]["expiresAt"] == int((r.now + 120) * 1000)
    for i in range(25):
        await r.ask(rid=f"{i:016d}")
    assert len(r.hands.pending_approvals()) == 20
    r.now += 121
    assert r.hands.pending_approvals() == []


async def test_phone_answer_is_relayed_and_first_answer_wins():
    r = Rig()
    await r.register()
    await r.ask()
    await r.hands.resolve_approval(RID, True, {**PROOF, "junk": "dropped"})
    relayed = [f["frame"] for f in r.sent if f["frame"].get("method") == "approval.resolve"]
    assert relayed[0]["params"] == {"request_id": RID, "allow": True, **PROOF}   # signature fields relayed untouched, nothing else added
    assert r.hands.pending_approvals() == []
    with pytest.raises(Exception) as e:
        await r.hands.resolve_approval(RID, True, PROOF)
    assert e.value.code == "approval_unknown"


async def test_mac_answered_first_gives_409_and_cancel_drops_it():
    r = Rig()
    await r.register()
    await r.ask()
    r.node_answer = {"resolved": False}
    with pytest.raises(Exception) as e:
        await r.hands.resolve_approval(RID, True, PROOF)
    assert e.value.code == "approval_not_pending"
    await r.ask(rid="b" * 16)
    await r.device("approval.cancel", {"request_id": "b" * 16, "outcome": "local"})
    assert r.hands.pending_approvals() == []
    assert r.events[-1] == ("node_approval", {"pending": 0})


async def test_cancel_from_another_device_is_ignored():
    r = Rig()
    await r.register()
    await r.ask()
    await r.hands.handle({"from": "dev_other", "frame": {"jsonrpc": "2.0", "method": "approval.cancel", "params": {"request_id": RID}}})
    assert len(r.hands.pending_approvals()) == 1


async def test_stop_updates_status_and_denies_pending():
    r = Rig()
    await r.register()
    await r.ask()
    assert await r.hands.stop_node(DEV) == {"stopped": True}
    n = r.hands.list()[0]
    assert n["computer_status"]["stopped"] is True and n["computer_status"]["ready"] is False
    assert r.hands.pending_approvals() == []


async def test_stop_errors():
    r = Rig()
    with pytest.raises(Exception) as e:
        await r.hands.stop_node(DEV)
    assert e.value.code == "node_unknown"
    await r.register()
    r.stop_answer = None
    with pytest.raises(Exception) as e:
        await r.hands.stop_node(DEV)
    assert e.value.code == "not_supported"
    r.now += 500  # heartbeats stopped
    with pytest.raises(Exception) as e:
        await r.hands.stop_node(DEV)
    assert e.value.code == "node_offline"


# ---- the REST routes (handle_tunnel_local), not the model-reachable unix socket
@pytest.fixture
async def agent(tmp_path):
    a = Agent(Settings(hermes_home=tmp_path, socket_path=tmp_path / "s", report_interval=60), proc=tmp_path / "noproc")
    rig = Rig()
    a.hands = rig.hands
    yield a, rig
    await a.http.aclose()


async def call(a, method, path, payload=None, headers=None):
    st, _, body = await a.handle_tunnel_local(method, path, headers or {"x-hermes-device": "dev_phone"}, json.dumps(payload).encode() if payload is not None else b"")
    return st, json.loads(body)


async def test_routes(agent):
    a, rig = agent
    await rig.register()
    await rig.ask()
    st, body = await call(a, "GET", "/hermes-cloud/node-approvals")
    assert st == 200 and body["approvals"][0]["id"] == RID
    assert (await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": "yes"}))[0] == 400
    assert (await call(a, "POST", "/hermes-cloud/node-approvals/" + "z" * 16, {"allow": True}))[0] == 404
    assert (await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": False})) == (200, {"resolved": True})
    assert (await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": False}))[0] == 404
    await rig.ask()
    rig.node_answer = {"resolved": False}
    st, body = await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": True, **PROOF})
    assert st == 409 and body["error"]["code"] == "approval_not_pending"
    assert (await call(a, "POST", f"/hermes-cloud/nodes/{DEV}/stop")) == (200, {"stopped": True})
    assert (await call(a, "POST", "/hermes-cloud/nodes/nope/stop"))[0] == 404
    rig.now += 500
    st, body = await call(a, "POST", f"/hermes-cloud/nodes/{DEV}/stop")
    assert st == 409 and body["error"]["code"] == "node_offline"
    assert (await call(a, "GET", "/hermes-cloud/nodes"))[1]["nodes"][0]["computer_status"] is not None


async def test_not_reachable_from_the_model_socket(agent):
    a, rig = agent
    await rig.register()
    await rig.ask()
    for path, method in (("/hermes-cloud/node-approvals", "GET"), (f"/hermes-cloud/node-approvals/{RID}", "POST"), (f"/hermes-cloud/nodes/{DEV}/stop", "POST")):
        st, _ = await a.handle_socket(method, path, b'{"allow":true}')
        assert st in (403, 404)
    assert len(rig.hands.pending_approvals()) == 1


# ---------------------------------------------------------------- phone signature (security review M5): relay untouched, fail closed
async def test_allow_without_the_phone_signature_is_refused_and_never_reaches_the_node():
    r = Rig()
    await r.register()
    await r.ask()
    for bad in (None, {}, {**PROOF, "sig": ""}, {**PROOF, "ts": "now"}, {**PROOF, "nonce": "short"}, {k: v for k, v in PROOF.items() if k != "signer"}):
        with pytest.raises(Exception) as e:
            await r.hands.resolve_approval(RID, True, bad)
        assert e.value.code == "signature_required"
    assert not [f for f in r.sent if f["frame"].get("method") == "approval.resolve"]
    assert len(r.hands.pending_approvals()) == 1                       # still open for a correct answer or the Mac
    await r.hands.resolve_approval(RID, False)                          # a Decline needs no proof and is relayed as is
    assert [f["frame"]["params"] for f in r.sent if f["frame"].get("method") == "approval.resolve"] == [{"request_id": RID, "allow": False}]


async def test_node_without_nonce_support_can_never_be_allowed_from_the_phone():
    r = Rig()
    await r.register()
    await r.ask(nonce=None)
    assert "nonce" not in r.hands.pending_approvals()[0]
    with pytest.raises(Exception) as e:
        await r.hands.resolve_approval(RID, True, PROOF)
    assert e.value.code == "computer_update_required"
    assert not [f for f in r.sent if f["frame"].get("method") == "approval.resolve"]
    await r.hands.resolve_approval(RID, False)                          # deny still works


async def test_node_rejecting_the_signature_keeps_the_request_open():
    r = Rig()
    await r.register()
    await r.ask()
    for reason in ("signature_invalid", "signature_stale", "unknown_signer", "signature_replayed"):
        r.node_answer = {"resolved": False, "reason": reason}
        with pytest.raises(Exception) as e:
            await r.hands.resolve_approval(RID, True, PROOF)
        assert e.value.code == "signature_rejected"
        assert len(r.hands.pending_approvals()) == 1
    r.node_answer = {"resolved": True}
    await r.hands.resolve_approval(RID, True, PROOF)
    assert r.hands.pending_approvals() == []


async def test_routes_map_signature_errors(agent):
    a, rig = agent
    await rig.register()
    await rig.ask()
    st, body = await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": True})
    assert st == 400 and body["error"]["code"] == "signature_required"
    rig.node_answer = {"resolved": False, "reason": "signature_invalid"}
    st, body = await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": True, **PROOF})
    assert st == 403 and body["error"]["code"] == "signature_rejected"
    rig.node_answer = {"resolved": True}
    assert (await call(a, "POST", f"/hermes-cloud/node-approvals/{RID}", {"allow": True, **PROOF})) == (200, {"resolved": True})
    assert [f["frame"]["params"] for f in rig.sent if f["frame"].get("method") == "approval.resolve"][-1] == {"request_id": RID, "allow": True, **PROOF}


async def test_a_resolve_that_times_out_keeps_the_request_for_everyone(monkeypatch):
    """One phone's 10 s timeout must not remove the card on every device: only a definite answer does."""
    from hermes_cloud import hands as hands_mod
    monkeypatch.setattr(hands_mod, "RESOLVE_TIMEOUT_S", 0.05)
    r = Rig()
    await r.register()
    await r.ask()
    answer, r.node_answer = r.node_answer, None
    real_send = r.send

    async def silent(frame):                                  # the computer does not answer approval.resolve
        r.sent.append(frame)
    r.hands._send = silent
    with pytest.raises(Exception) as e:
        await r.hands.resolve_approval(RID, False)
    assert e.value.code == "approval_unanswered" and len(r.hands.pending_approvals()) == 1
    r.hands._send, r.node_answer = real_send, answer
    monkeypatch.setattr(hands_mod, "RESOLVE_TIMEOUT_S", 10.0)  # a loaded machine may take > 50 ms to answer
    await r.hands.resolve_approval(RID, False)                # the next try goes through
    assert r.hands.pending_approvals() == []


async def test_approval_is_attributed_by_call_id_not_by_the_newest_call():
    r = Rig()
    await r.register(caps=("terminal", "computer_use", "computer_parallel", "approval.remote"))
    tasks = [asyncio.create_task(r.hands.invoke(DEV, "computer.click", {"x": 1}, session_id=s)) for s in ("chat-a", "chat-b")]
    for _ in range(50):
        await asyncio.sleep(0)
    by_session = {c.session_id: cid for cid, c in r.hands.calls.items()}
    assert set(by_session) == {"chat-a", "chat-b"}
    await r.ask(call_id=by_session["chat-a"], session_id="chat-a", agent_id="chat-a")
    assert r.hands.pending_approvals()[0]["sessionId"] == "chat-a"        # the newest call is chat-b's
    await r.ask(rid="b" * 16, agent_id="chat-b")
    assert r.hands.pending_approvals()[1]["sessionId"] == "chat-b"
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
