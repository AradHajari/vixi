"""A clock that is off (after sleep) or a refresh race must never be taken for a revoked device (that disconnected Macs)."""

from __future__ import annotations

import time

import httpx
import pytest

from conftest import DEVICE_ID, make_jwt
from hermes_node.control import Control, ControlError, Revoked, TokenManager
from hermes_node.keys import DeviceKey


def _tm(home, fake_control, now):
    key = DeviceKey(bytes(range(32)))
    fake_control.public_key = key.public_key
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() - 1), fake_control.refresh_token)
    return TokenManager(home, Control("http://control", transport=fake_control.transport()), key, now=now)


async def test_clock_off_by_ten_minutes_refreshes_with_server_time(home, fake_control):
    tm = _tm(home, fake_control, now=lambda: time.time() - 600)
    await tm.refresh(force=True)
    assert len(fake_control.refresh_calls) == 2           # skewed attempt, then signed with the server's Date
    assert abs(fake_control.refresh_calls[1]["ts"] - time.time()) < 5


async def test_transient_401_is_not_revoked(home, fake_control):
    tm = _tm(home, fake_control, now=time.time)

    def rotated(req: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"code": "unauthorized", "message": "Refresh token already rotated"}})
    tm.control = Control("http://control", transport=httpx.MockTransport(rotated))
    with pytest.raises(ControlError):
        await tm.refresh(force=True)


async def test_real_revocation_still_revokes(home, fake_control):
    tm = _tm(home, fake_control, now=time.time)
    fake_control.revoked = True
    with pytest.raises(Revoked):
        await tm.refresh(force=True)


# ---- two processes on one home, a wrong clock, no network
def _pair(home, fake_control, now=time.time, ttl=900):
    key = DeviceKey(bytes(range(32)))
    fake_control.public_key = key.public_key
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + ttl), fake_control.refresh_token)
    return lambda: TokenManager(home, Control("http://control", transport=fake_control.transport()), key, now=now)


async def test_second_process_uses_the_tokens_the_first_one_saved(home, fake_control):
    make = _pair(home, fake_control, ttl=30)                 # both hold the same, expiring pair
    node, chat = make(), make()
    await node.access_token()                                # the node refreshes: the refresh token rotates
    assert len(fake_control.refresh_calls) == 1
    stale = chat.tokens.refresh_token
    assert stale != node.tokens.refresh_token
    assert await chat.access_token() == node.tokens.access_token     # no second refresh with the stale token (that revoked the device)
    assert len(fake_control.refresh_calls) == 1 and chat.tokens.refresh_token == node.tokens.refresh_token
    await chat.refresh(force=True)                           # a 401 with the adopted pair: now it really refreshes, with the current token
    assert len(fake_control.refresh_calls) == 2 and fake_control.refresh_calls[1]["refreshToken"] == node.tokens.refresh_token


async def test_new_tokens_are_on_disk_before_they_are_used(home, fake_control):
    import json
    tm = _pair(home, fake_control, ttl=30)()
    seen = []
    tm.on_change = lambda access: seen.append(json.loads((home / "tokens.json").read_text())["accessToken"] == access)
    await tm.access_token()
    assert seen == [True]


async def test_refresh_waits_for_the_lock_of_another_process(home, fake_control):
    import asyncio
    from hermes_node.lockfile import REFRESH_LOCK, FileLock
    tm = _pair(home, fake_control, ttl=30)()
    other = FileLock(home / REFRESH_LOCK)
    assert other.try_acquire()
    t = asyncio.ensure_future(tm.access_token())
    await asyncio.sleep(0.3)
    assert not t.done() and not fake_control.refresh_calls   # waiting for the other process
    other.release()
    await asyncio.wait_for(t, 5)
    assert len(fake_control.refresh_calls) == 1


async def test_clock_far_ahead_refreshes_once_not_every_call(home, fake_control):
    ahead = lambda: time.time() + 3600                       # noqa: E731 - every token looks expired to this clock
    tm = _pair(home, fake_control, now=ahead)()
    tm.control = Control("http://control", transport=_no_skew_check(fake_control))
    assert tm.seconds_left() < 0
    await tm.access_token()
    assert len(fake_control.refresh_calls) == 1
    assert 800 < tm.seconds_left() <= 900                    # from the answer's expiresIn, not from this computer's clock
    for _ in range(5):
        await tm.access_token()
    assert len(fake_control.refresh_calls) == 1


def _no_skew_check(fake_control):
    """The fake's handler with the request `ts` forgiven (the skew retry is tested above; here only expiry matters)."""
    import json

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/v1/auth/refresh":
            body = json.loads(req.content)
            body["ts"] = int(time.time())
            from hermes_node.keys import refresh_signing_string
            key = DeviceKey(bytes(range(32)))
            body["sig"] = key.sign(refresh_signing_string(body["deviceId"], body["ts"]))
            req = httpx.Request(req.method, req.url, json=body)
        return fake_control.handler(req)
    return httpx.MockTransport(handler)


async def test_unforced_refresh_attempts_are_rate_limited(home, fake_control):
    tm = _pair(home, fake_control, ttl=30)()
    calls = []

    def failing(req: httpx.Request) -> httpx.Response:
        calls.append(req.url.path)
        return httpx.Response(503, json={"error": {"code": "unavailable", "message": "try later"}})
    tm.control = Control("http://control", transport=httpx.MockTransport(failing))
    with pytest.raises(ControlError):
        await tm.access_token()
    for _ in range(5):
        assert await tm.access_token()                       # inside the 30 s gap: the token in hand, no new attempt
    assert len(calls) == 1
    with pytest.raises(ControlError):
        await tm.refresh(force=True)                         # a 401 from the server forces one
    assert len(calls) == 2


async def test_no_network_is_a_control_error_never_a_crash_or_revocation(home, fake_control):
    tm = _pair(home, fake_control, ttl=30)()
    fake_control.down = True
    with pytest.raises(ControlError) as e:
        await tm.refresh(force=True)
    assert e.value.status == 0 and e.value.code == "unreachable"
    assert tm.tokens is not None

    def portal(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>Sign in to the hotel Wi-Fi</html>")
    tm.control = Control("http://control", transport=httpx.MockTransport(portal))
    with pytest.raises(ControlError) as e:
        await tm.refresh(force=True)
    assert e.value.code == "bad_response"
