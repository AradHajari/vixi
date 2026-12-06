"""Item 2 and 3: approvals and weakening settings need a user-presence signature; phone Allow needs the phone's key."""
from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from hermes_node import approver as ap
from hermes_node.approver import Approver
from hermes_node.local_api import LocalApi, LocalApprovals
from hermes_node.tools import ToolError
from hermes_node.tools.computer import Computer

from conftest import DEVICE_ID, FakePhone
from test_computer import FakeDriver, run
from test_remote_approval import FakeRemote, _pending


class SoftSigner:
    """Stands in for the Mac app's Secure Enclave key (CryptoKit): X9.63 public key, DER signatures."""

    def __init__(self):
        self.k = ec.generate_private_key(ec.SECP256R1())
        self.pub = ap._b64u(self.k.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))

    def sign(self, msg: bytes) -> str:
        return ap._b64u(self.k.sign(msg, ec.ECDSA(hashes.SHA256())))


NODE = "node-1"


def enroll(a: Approver, s: SoftSigner, now: float | None = None, **kw):
    ts = int(now or time.time())
    ch = a.new_challenge()
    return a.enroll({"public_key": s.pub, "challenge": ch, "ts": ts, "sig": s.sign(ap.enroll_message(NODE, ch, s.pub, ts)), **kw})


def entry(n=1, summary="click Send"):
    return {"id": n, "request_id": "r" * 32, "nonce": "nonce-abc", "summary": summary}


def sign_allow(s: SoftSigner, e, ts=None):
    ts = int(time.time()) if ts is None else ts
    return {"sig": s.sign(ap.approval_message(e["id"], e["request_id"], e["nonce"], True, e["summary"], ts)), "ts": ts}


def op_proof(a: Approver, s: SoftSigner, op: str, params: dict, ts=None):
    ts = int(time.time()) if ts is None else ts
    ch = a.new_challenge()
    return {"challenge": ch, "ts": ts, "sig": s.sign(ap.op_message(op, params, ch, ts))}


# ---------------------------------------------------------------- approver unit
def test_enrolment_persists_0600_and_requires_proof_of_possession(tmp_path):
    a, s = Approver(tmp_path, NODE), SoftSigner()
    ch = a.new_challenge()
    other = SoftSigner()
    with pytest.raises(ToolError) as ei:   # signed by a different key than the one offered
        a.enroll({"public_key": s.pub, "challenge": ch, "ts": int(time.time()), "sig": other.sign(ap.enroll_message(NODE, ch, s.pub, int(time.time())))})
    assert ei.value.code == "proof_invalid" and not a.enrolled
    st = enroll(a, s)
    assert st["enrolled"] and st["key_id"]
    assert (tmp_path / "approver.json").stat().st_mode & 0o777 == 0o600
    assert Approver(tmp_path, NODE).public_key == s.pub          # survives a restart


def test_enrol_challenge_is_single_use_and_expires(tmp_path):
    now = [1000.0]
    a, s = Approver(tmp_path, NODE, now=lambda: now[0]), SoftSigner()
    ch = a.new_challenge()
    msg = ap.enroll_message(NODE, ch, s.pub, 1000)
    now[0] += 61
    with pytest.raises(ToolError):
        a.enroll({"public_key": s.pub, "challenge": ch, "ts": 1061, "sig": s.sign(ap.enroll_message(NODE, ch, s.pub, 1061))})
    assert not a.enrolled and msg


def test_replacing_the_key_needs_the_old_key(tmp_path):
    a, old, new = Approver(tmp_path, NODE), SoftSigner(), SoftSigner()
    enroll(a, old)
    with pytest.raises(ToolError) as ei:
        enroll(a, new)
    assert ei.value.code == "proof_required" and a.public_key == old.pub
    ts, ch = int(time.time()), a.new_challenge()
    a.enroll({"public_key": new.pub, "challenge": ch, "ts": ts, "sig": new.sign(ap.enroll_message(NODE, ch, new.pub, ts)),
              "old_sig": old.sign(ap.replace_message(NODE, ch, new.pub, ts))})
    assert a.public_key == new.pub


def test_bad_public_keys_are_refused(tmp_path):
    a = Approver(tmp_path, NODE)
    for bad in ("", "AAAA", ap._b64u(b"\x04" + b"\x01" * 64), ap._b64u(b"\x02" + b"\x00" * 32)):
        with pytest.raises(ToolError):
            a.enroll({"public_key": bad, "challenge": a.new_challenge(), "ts": int(time.time()), "sig": "x"})


def test_approval_valid_invalid_replayed_expired(tmp_path):
    now = [time.time()]
    a, s = Approver(tmp_path, NODE, now=lambda: now[0]), SoftSigner()
    enroll(a, s, now=now[0])
    e = entry()
    a.verify_approval(e, sign_allow(s, e, int(now[0])))                         # valid
    r = sign_allow(s, e, int(now[0]))
    a.verify_approval(e, r)
    with pytest.raises(ToolError) as ei:                                         # replayed
        a.verify_approval(e, r)
    assert ei.value.code == "proof_replayed"
    with pytest.raises(ToolError) as ei:                                         # expired / far future
        a.verify_approval(e, sign_allow(s, e, int(now[0]) - 120))
    assert ei.value.code == "proof_expired"
    with pytest.raises(ToolError):
        a.verify_approval(e, sign_allow(s, e, int(now[0]) + 120))
    with pytest.raises(ToolError) as ei:                                         # signed for another request / summary / decision
        a.verify_approval(e, sign_allow(s, entry(2)))
    assert ei.value.code == "signature_invalid"
    with pytest.raises(ToolError):
        a.verify_approval(e, sign_allow(s, entry(summary="something else")))
    deny = {"sig": s.sign(ap.approval_message(1, e["request_id"], e["nonce"], False, e["summary"], int(now[0]))), "ts": int(now[0])}
    with pytest.raises(ToolError):
        a.verify_approval(e, deny)                                               # a signed DENY is not an allow
    with pytest.raises(ToolError) as ei:
        a.verify_approval(e, {"ts": int(now[0])})
    assert ei.value.code == "signature_required"
    with pytest.raises(ToolError):
        a.verify_approval(e, {"sig": SoftSigner().sign(b"x"), "ts": "now"})
    with pytest.raises(ToolError):
        a.verify_approval(e, sign_allow(SoftSigner(), e))                        # some other key


def test_not_enrolled_fails_closed(tmp_path):
    a = Approver(tmp_path, NODE)
    with pytest.raises(ToolError) as ei:
        a.verify_approval(entry(), {"sig": "x", "ts": int(time.time())})
    assert ei.value.code == "approver_not_enrolled"
    with pytest.raises(ToolError):
        a.verify_op("resume", {})
    Approver(tmp_path, NODE, required=False).verify_op("resume", {})             # explicit opt-out in config.json only


def test_op_proof_binds_op_params_and_challenge(tmp_path):
    a, s = Approver(tmp_path, NODE), SoftSigner()
    enroll(a, s)
    a.verify_op("apps.set", {"apps": ["b.x", "a.y"], "proof": op_proof(a, s, "apps.set", {"apps": ["a.y", "b.x"]})})   # order-insensitive
    p = op_proof(a, s, "apps.set", {"apps": ["a.y"]})
    with pytest.raises(ToolError):                                               # same proof, different params
        a.verify_op("apps.set", {"apps": ["a.y", "com.apple.Terminal"], "proof": p})
    p = op_proof(a, s, "resume", {})
    with pytest.raises(ToolError):                                               # proof for resume used for approval.set
        a.verify_op("approval.set", {"on": False, "proof": p})
    p = op_proof(a, s, "resume", {})
    a.verify_op("resume", {"proof": p})
    with pytest.raises(ToolError):                                               # challenge is single use (replay)
        a.verify_op("resume", {"proof": p})
    with pytest.raises(ToolError) as ei:
        a.verify_op("resume", {})
    assert ei.value.code == "proof_required"


# ---------------------------------------------------------------- over the local socket protocol (LocalApi.handle)
def make_api(tmp_path, enrolled=True):
    a = LocalApprovals()
    c = Computer(tmp_path, driver=FakeDriver(), approval=a.ask)
    c.state.apps = ["com.apple.calculator"]
    approver = Approver(tmp_path, NODE)
    s = SoftSigner()
    if enrolled:
        enroll(approver, s)
    return LocalApi(tmp_path, c, a, approver=approver), a, c, s


def test_allow_needs_a_signature_and_deny_does_not(tmp_path):
    async def go():
        api, a, c, s = make_api(tmp_path)
        a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click Send", "computer", 5))
        e = await _pending(a)
        base = {"op": "approvals.resolve", "approval_id": e["id"], "allow": True, "nonce": e["nonce"]}
        for bad in ({}, {"sig": "AAAA", "ts": int(time.time())}, sign_allow(SoftSigner(), e)):
            with pytest.raises(ToolError):
                await api.handle({**base, **bad})
        assert not t.done()                                                      # still pending after failed attempts
        # a socket client with the token but no key cannot allow, even with the right nonce
        assert (await api.handle({**base, "nonce": "wrong", **sign_allow(s, e)})) == {"resolved": False}
        assert (await api.handle({**base, **sign_allow(s, e)})) == {"resolved": True}
        assert await t is True
        # deny: no signature needed
        t = asyncio.create_task(a.ask("click Send", "computer", 5))
        e2 = await _pending(a)
        assert (await api.handle({"op": "approvals.resolve", "approval_id": e2["id"], "allow": False, "nonce": e2["nonce"]})) == {"resolved": True}
        assert await t is False
    run(go())


def test_a_signature_cannot_be_replayed_onto_a_later_request(tmp_path):
    async def go():
        api, a, c, s = make_api(tmp_path)
        a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click Send", "computer", 5))
        e = await _pending(a)
        proof = sign_allow(s, e)
        req = {"op": "approvals.resolve", "approval_id": e["id"], "allow": True, "nonce": e["nonce"], **proof}
        assert (await api.handle(req))["resolved"] is True
        await t
        t2 = asyncio.create_task(a.ask("click Send", "computer", 5))   # same summary, new request: new id, request_id, nonce
        e2 = await _pending(a)
        with pytest.raises(ToolError):
            await api.handle({**req, "approval_id": e2["id"], "nonce": e2["nonce"]})
        a.deny_all(); await t2
    run(go())


def test_weakening_settings_need_proof_and_strengthening_does_not(tmp_path):
    async def go():
        api, a, c, s = make_api(tmp_path)
        ap_ = api.approver
        for req in ({"op": "approval.set", "on": False}, {"op": "apps.set", "apps": ["com.apple.calculator", "com.apple.Terminal"]},
                    {"op": "resume"}):
            with pytest.raises(ToolError) as ei:
                await api.handle(req)
            assert ei.value.code == "proof_required"
        assert c.state.approval is True and c.state.apps == ["com.apple.calculator"]
        # turning protection ON and removing an app need nothing
        await api.handle({"op": "approval.set", "on": True})
        await api.handle({"op": "apps.set", "apps": []})
        # with proof
        await api.handle({"op": "apps.set", "apps": ["com.apple.notes"], "proof": op_proof(ap_, s, "apps.set", {"apps": ["com.apple.notes"]})})
        assert c.state.apps == ["com.apple.notes"]
        await api.handle({"op": "approval.set", "on": False, "proof": op_proof(ap_, s, "approval.set", {"on": False})})
        assert c.state.approval is False
        await c.emergency_stop()
        await api.handle({"op": "resume", "proof": op_proof(ap_, s, "resume", {})})
        assert c.state.stopped is False
        # stop is always allowed, unsigned
        assert (await api.handle({"op": "stop"}))["stopped"] is True
    run(go())


def test_unenrolled_node_refuses_to_weaken_or_allow_and_status_says_so(tmp_path):
    async def go():
        api, a, c, s = make_api(tmp_path, enrolled=False)
        st = await api.handle({"op": "status"})
        assert st["approver"] == {"enrolled": False, "required": True, "key_id": None}
        with pytest.raises(ToolError) as ei:
            await api.handle({"op": "approval.set", "on": False})
        assert ei.value.code == "approver_not_enrolled"
        a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("x", "computer", 5))
        e = await _pending(a)
        with pytest.raises(ToolError) as ei:
            await api.handle({"op": "approvals.resolve", "approval_id": e["id"], "allow": True, "nonce": e["nonce"]})
        assert ei.value.code == "approver_not_enrolled"
        a.deny_all(); assert await t is False
    run(go())


def test_enrol_over_the_protocol_then_status(tmp_path):
    async def go():
        api, a, c, s = make_api(tmp_path, enrolled=False)
        ch = (await api.handle({"op": "approver.challenge"}))["challenge"]
        ts = int(time.time())
        st = await api.handle({"op": "approver.enroll", "public_key": s.pub, "challenge": ch, "ts": ts, "sig": s.sign(ap.enroll_message(NODE, ch, s.pub, ts))})
        assert st["enrolled"] is True
        assert (await api.handle({"op": "status"}))["approver"]["key_id"] == st["key_id"]
    run(go())


def test_error_replies_carry_a_code(tmp_path):
    import tempfile

    async def go():
        short = Path(tempfile.mkdtemp(prefix="hn"))
        api, a, c, s = make_api(short)
        await api.start()
        try:
            r, w = await asyncio.open_unix_connection(str(api.path))
            w.write((json.dumps({"op": "resume", "id": 7, "token": api.token}) + "\n").encode())
            out = json.loads(await r.readline())
            assert out["ok"] is False and out["code"] == "proof_required" and out["id"] == 7
            w.close()
        finally:
            await api.close()
    run(go())


# ---------------------------------------------------------------- structured approval details (Mac sheet fields)
def test_detail_fields_match_the_summary(tmp_path):
    c = Computer(tmp_path, driver=FakeDriver(), approval=None)
    c.state.apps = ["com.apple.calculator"]
    c.mem.targets[("pid", "42")] = ("com.apple.calculator", "Calculator")
    line, d = c._summary_detail("click", {"pid": 42, "element_index": 3})
    assert d["bundle_id"] == "com.apple.calculator" and d["app"] == "Calculator" and "Calculator" in line
    line, d = c._summary_detail("type_text", {"pid": 42, "text": "abc\ndef"})
    assert d["text_length"] == 7 and d["text_preview"] in line
    big = "x" * 500
    line, d = c._summary_detail("type_text", {"pid": 42, "text": big})
    assert d["text_length"] == 500 and d["text_preview"] in line and len(d["text_preview"]) <= 201


def test_detail_reaches_the_pending_entry(tmp_path):
    from hermes_node.tools.computer import APPROVAL_DETAIL

    async def go():
        a = LocalApprovals(); a.last_poll = time.monotonic()
        tok = APPROVAL_DETAIL.set({"app": "Calculator", "bundle_id": "com.apple.calculator", "text_length": 3, "text_preview": "abc",
                                    "evil": "x", "role": 5})
        t = asyncio.create_task(a.ask("type", "computer", 5))
        APPROVAL_DETAIL.reset(tok)
        e = await _pending(a)
        assert e["app"] == "Calculator" and e["text_length"] == 3 and "evil" not in e and "role" not in e
        a.deny_all(); await t
    run(go())


# ---------------------------------------------------------------- phone signature
def test_phone_allow_requires_a_valid_biometric_key_signature():
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = time.monotonic()
        phone = FakePhone().wire(a)
        t = asyncio.create_task(a.ask("click Send", "computer", 5))
        e = await _pending(a)
        rid = e["request_id"]
        bad = [
            {"request_id": rid},                                                          # unsigned (old phone / compromised instance)
            {**phone.answer(e), "sig": phone.answer(e, allow=False)["sig"]},               # signature for DENY presented as allow
            phone.answer(e, ts=int(time.time()) - 500),                                   # expired
            phone.answer(e, nonce="forged-nonce-value-xx"),                               # wrong nonce
            phone.answer(e, node_device_id="another-node"),                               # signed for a different node
            {**phone.answer(e), "signer": "unknown-device"},                              # signer not in control's list
            FakePhone(seed=bytes(range(7, 39))).answer(e),                                # right id, wrong key
            {**phone.answer(e), "ts": True},
        ]
        for proof in bad:
            r = await a.resolve_remote_signed(rid, proof)
            assert r["resolved"] is False, proof
        assert not t.done() and a.pending                                                 # nothing was honoured
        good = phone.answer(e)
        assert (await a.resolve_remote_signed(rid, good)) == {"resolved": True}
        assert await t is True
        assert (await a.resolve_remote_signed(rid, good))["resolved"] is False            # replay: request is gone
    run(go())


def test_phone_signature_cannot_be_replayed_on_another_request():
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = time.monotonic()
        phone = FakePhone().wire(a)
        t1 = asyncio.create_task(a.ask("click Send", "computer", 5))
        e1 = await _pending(a)
        proof = phone.answer(e1)
        await a.resolve_remote_signed(e1["request_id"], proof)
        await t1
        t2 = asyncio.create_task(a.ask("click Send", "computer", 5))
        e2 = await _pending(a)
        r = await a.resolve_remote_signed(e2["request_id"], {**proof, "request_id": e2["request_id"]})
        assert r["resolved"] is False
        a.deny_all(); await t2
    run(go())


def test_phone_allow_fails_closed_without_keys_or_when_control_is_down():
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("x", "computer", 5))
        e = await _pending(a)
        phone = FakePhone()
        assert (await a.resolve_remote_signed(e["request_id"], phone.answer(e)))["reason"] == "signature_unsupported"   # nothing wired
        from hermes_node.phone_keys import PhoneKeys

        async def boom():
            raise RuntimeError("control down")

        a.phone_keys, a.device_id = PhoneKeys(boom), (lambda: DEVICE_ID)
        assert (await a.resolve_remote_signed(e["request_id"], phone.answer(e)))["reason"] == "unknown_signer"
        # a phone DENY needs no signature
        assert a.resolve_remote(e["request_id"], False) is True and await t is False
    run(go())


def test_phone_keys_cache_and_rate_limit_refetch():
    from hermes_node.phone_keys import PhoneKeys

    async def go():
        calls = []
        t = [0.0]

        async def fetch():
            calls.append(1)
            return [{"deviceId": "p1", "publicKey": "K1"}]

        pk = PhoneKeys(fetch, now=lambda: t[0])
        assert await pk.key_for("p1") == "K1" and await pk.key_for("p1") == "K1"
        assert len(calls) == 1
        assert await pk.key_for("nope") is None and await pk.key_for("nope") is None   # rate limited: one refetch per 10 s
        assert len(calls) == 1
        t[0] = 11.0
        assert await pk.key_for("nope") is None and len(calls) == 2
    run(go())


async def test_hnp_allow_without_signature_is_not_honoured(cfg, paired, home):
    from hermes_node.hnp import Dispatcher
    from test_runtime import NO_CODERS
    a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = time.monotonic()
    FakePhone().wire(a)
    c = Computer(home, driver=FakeDriver(), approval=a.ask); c.state.apps = ["com.apple.calculator"]
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c, approvals=a)  # type: ignore[arg-type]
    call = asyncio.create_task(c.invoke("click", {"element_index": 1}))
    e = await _pending(a)
    r = await d.handle({"jsonrpc": "2.0", "id": 1, "method": "approval.resolve", "params": {"request_id": e["request_id"], "allow": True}})
    assert r["result"]["resolved"] is False and not call.done()
    r = await d.handle({"jsonrpc": "2.0", "id": 2, "method": "approval.resolve", "params": {"request_id": e["request_id"], "allow": False}})
    assert r["result"] == {"resolved": True}
    with pytest.raises(Exception):
        await call


# ---------------------------------------------------------------- cross-language vector (the Swift test verifies the same bytes)
VECTOR_PUB = "BEccPnWMSQQoW7p-UxGO0PUkresHV9Jb0vjnsNdt-nFM3VIPesqKi5F6zDf1HejwybvjrYWDgucC3CWhLQn3qFg"
VECTOR_APPROVAL_SIG = "MEQCIGtwo0kTNudBNDOBDBVHp8eT3vs4iqLJMvLYbKd_psbxAiBRgjaegwd9XzZU-G2rYADtUhatv9IoG4rn7d0UTgKwAg"
VECTOR_OP_SIG = "MEUCIQCJv-c7-9gV2Tg_5a_2RW4RaNywqmLfiYXqsYaBF7mcBgIgIM111K7gVgZhczp0WL9irCUV6n8JugXETULCQJkSo1s"
VECTOR_ENROLL_SIG = "MEYCIQDmFDyJm1KDTGjf1wGWKUvCYOSvu567-wcAynXUEx4EEQIhAIY3qWJxcqi7uw7_lSvt79j2lkI19TRQbwgXu41lWfUb"


def test_vectors_shared_with_the_swift_app():
    m = ap.approval_message(7, "req00000000000000000000000000001", "nonce-abc", True, "click Send", 1760000000)
    assert m.startswith(b"tavix-approval-v1\n7\nreq0000") and ap.verify_p256(VECTOR_PUB, m, VECTOR_APPROVAL_SIG)
    o = ap.op_message("apps.set", {"apps": ["b.x", "a.y"]}, "chal123", 1760000001)
    assert ap.verify_p256(VECTOR_PUB, o, VECTOR_OP_SIG)
    e = ap.enroll_message("node-1", "chal123", VECTOR_PUB, 1760000002)
    assert ap.verify_p256(VECTOR_PUB, e, VECTOR_ENROLL_SIG)


def test_control_token_file_name_matches_the_mac_app():
    from hermes_node.local_api import TOKEN_FILE
    assert TOKEN_FILE == "control.token"      # apps/macos TavixPaths.nodeToken (SafetyTests pins the Swift side)


def test_detail_field_names_match_the_mac_app():
    from hermes_node.local_api import DETAIL_TYPES
    assert set(DETAIL_TYPES) == {"app", "bundle_id", "role", "label", "text_length", "text_preview", "grant"}   # PendingApproval in LocalAPIClient.swift


def test_phone_message_matches_the_typescript_client():
    from hermes_node.phone_keys import phone_message
    # packages/client computers.test.ts pins the same string from nodeApprovalProofString
    assert phone_message("r" * 32, "11111111-2222-4333-8444-555555555555", True, 1760000000, "n" * 22) == \
        "node-approval:v1:" + "r" * 32 + ":11111111-2222-4333-8444-555555555555:allow:1760000000:" + "n" * 22


async def test_control_client_fetches_phone_keys_with_the_nodes_own_token():
    import httpx
    from hermes_node.cli import _phone_keys
    from hermes_node.control import Control

    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["auth"], seen["path"] = req.headers.get("authorization"), req.url.path
        return httpx.Response(200, json={"keys": [{"deviceId": "p1", "publicKey": "K", "platform": "ios", "name": "iPhone"}]})

    class Tokens:
        async def access_token(self):
            return "node-access-token"

    c = Control("http://control", transport=httpx.MockTransport(handler))
    rows = await _phone_keys(c, Tokens())  # type: ignore[arg-type]
    assert rows[0]["deviceId"] == "p1" and seen == {"auth": "Bearer node-access-token", "path": "/v1/devices/payment-keys"}
    bad = Control("http://control", transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"keys": "nope"})))
    assert await bad.payment_keys("t") == []
    await c.aclose(); await bad.aclose()
