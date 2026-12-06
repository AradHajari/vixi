"""Control-plane client: node pairing and device-signed token refresh (docs/API.md)."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import ipaddress
import re
import socket
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

import os

import httpx

from hermes_node import CLI, __version__
from hermes_node.keys import DeviceKey, refresh_signing_string
from hermes_node.lockfile import REFRESH_LOCK, FileLock
from hermes_node.secretstore import load_tokens, save_tokens

log = logging.getLogger("hermes_node.control")

REFRESH_MARGIN_S = 90
MIN_REFRESH_GAP_S = 30.0     # unforced refresh attempts are at least this far apart (a wrong clock must not cause a refresh storm)
REFRESH_LOCK_WAIT_S = 30.0   # how long to wait for another process of this device that is refreshing right now


class ControlError(Exception):
    def __init__(self, status: int, code: str, message: str, server_time: float | None = None):
        super().__init__(f"{status} {code}: {message}")
        self.status, self.code, self.message, self.server_time = status, code, message, server_time


# 401s from /v1/auth/refresh that say nothing about the device: this computer's clock is off (after sleep, before NTP catches up) or
# another process of this device refreshed first. Retry with backoff; never treat them as a revocation (that disconnected Macs).
TRANSIENT_AUTH = ("clock skew too large", "refresh token already rotated")


def transient_auth(e: ControlError) -> bool:
    return e.status in (401, 403) and str(e.message or "").strip().lower() in TRANSIENT_AUTH


def _server_time(r: httpx.Response) -> float | None:
    try:
        from email.utils import parsedate_to_datetime
        d = r.headers.get("date")
        return parsedate_to_datetime(d).timestamp() if d else None
    except Exception:
        return None


class Revoked(Exception):
    """The device was revoked (or its refresh token is no longer valid): stop and re-pair."""


class PairingExpired(Exception):
    pass


class PairingDenied(PairingExpired):
    """The person said "Not now" on their other device: the code no longer works (poll `reason: "denied"`)."""


class PairingCancelled(Exception):
    """This computer gave up waiting (Ctrl-C, or the app's Cancel ended the login): the code was withdrawn."""


ACCOUNT_FILE = "account.json"


def jwt_exp(token: str) -> float | None:
    try:
        payload = token.split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        return float(data["exp"])
    except Exception:
        return None


class InsecureUrl(ValueError):
    """An API / edge address that would send this computer's tokens and tool traffic in clear text."""


def _resolves_to_loopback_only(host: str) -> bool:
    """A `*.localhost` name (RFC 6761: reserved for this computer; the local dev stack serves api.vixi.localhost,
    edge.s3.localhost, ...) whose every address is loopback. Any other name, a lookup failure or one non-loopback
    address is False, so a resolver that sends such a name off this computer never gets tokens in clear text."""
    if not host.endswith(".localhost") or host.strip(".") == "localhost":
        return False
    try:
        infos = socket.getaddrinfo(host, None)
    except (OSError, UnicodeError):
        return False
    addrs = {info[4][0].split("%", 1)[0] for info in infos}
    try:
        return bool(addrs) and all(ipaddress.ip_address(a).is_loopback for a in addrs)
    except ValueError:
        return False


_PRIVATE_NETS = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7", "fe80::/10"))


def is_private_address(host: str) -> bool:
    """A private network ADDRESS (RFC 1918, fc00::/7, fe80::/10). Never a name: any DNS server can make a name look local."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return any(ip.version == n.version and ip in n for n in _PRIVATE_NETS)


_trusted_private: set[str] = set()


def trust_private_hosts(hosts: list[str]) -> None:
    """The private addresses of the self-hosted server chosen at login (config `lan_hosts`): the only hosts off this computer
    that may be plain http. Anything that is not a private address is ignored."""
    _trusted_private.clear()
    _trusted_private.update(h for h in hosts if isinstance(h, str) and is_private_address(h))


def require_secure_url(url: str, what: str = "address") -> str:
    """`url` unchanged when it is https:// / wss://, or http:// / ws:// to this computer itself (localhost, loopback IPs, or a
    `*.localhost` name that resolves only to loopback: development) or to a private network address the person
    chose at login (trust_private_hosts); else InsecureUrl."""
    u = urlsplit(url)
    scheme, host = u.scheme.lower(), (u.hostname or "").lower()
    if scheme in ("https", "wss") and host:
        return url
    loopback = host == "localhost" or host == "::1" or re.fullmatch(r"127(\.\d{1,3}){3}", host) is not None
    if scheme in ("http", "ws") and (loopback or (host in _trusted_private and is_private_address(host)) or _resolves_to_loopback_only(host)):
        return url
    raise InsecureUrl(f"the {what} {url!r} is not allowed: it must start with https:// (plain http:// only for localhost or *.localhost)")


def user_agent() -> str:
    """Leads with who runs this helper, so an approve screen can say "Vixi AI app" or "Vixi command line" (control keeps
    only the first word: routes/account.ts coarseAgent). The desktop app sets VIXI_APP_VERSION for the helper it runs."""
    who = "vixi-app" if os.environ.get("VIXI_APP_VERSION", "").strip() else "vixi-cli"
    return f"{who}/{__version__} hermes-node/{__version__}"


class Control:
    def __init__(self, api_url: str, transport: httpx.AsyncBaseTransport | None = None, timeout: float = 20.0):
        if transport is None:  # a real connection (tests pass their own transport)
            require_secure_url(api_url, "API address")
        self.api_url = api_url.rstrip("/")
        self._http = httpx.AsyncClient(
            base_url=self.api_url, transport=transport, timeout=timeout,
            headers={"user-agent": user_agent()},
        )
        self.last_server_time: float | None = None   # the Date header of the last POST answer (the server's clock)

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _post(self, path: str, body: dict[str, Any]) -> Any:
        r = await self._http.post(path, json=body)
        self.last_server_time = _server_time(r)
        return self._result(r)

    @staticmethod
    def _result(r: httpx.Response) -> Any:
        if r.status_code >= 400:
            try:
                err = r.json().get("error", {})
            except Exception:
                err = {}
            raise ControlError(r.status_code, err.get("code", "http_error"), err.get("message", r.reason_phrase), _server_time(r))
        return r.json() if r.content else None

    async def config(self) -> dict[str, Any]:
        return self._result(await self._http.get("/v1/config"))

    async def pair_start(self, name: str, os: str, public_key: str) -> dict[str, Any]:
        return await self._post("/v1/nodes/pair/start", {"name": name[:80], "os": os[:40], "publicKey": public_key})

    async def pair_poll(self, pairing_id: str) -> dict[str, Any]:
        return await self._post("/v1/nodes/pair/poll", {"pairingId": pairing_id})

    async def pair_cancel(self, pairing_id: str) -> None:
        """Withdraw a code nobody approved yet, so it stops working at once. Best effort: an older server (404) or no network
        only leaves the code to expire by itself."""
        try:
            await asyncio.wait_for(self._post("/v1/nodes/pair/cancel", {"pairingId": pairing_id}), timeout=3.0)
        except (Exception, asyncio.CancelledError):  # noqa: BLE001
            pass

    async def refresh(self, key: DeviceKey, device_id: str, refresh_token: str, now: Callable[[], float] = time.time) -> dict[str, Any]:
        ts = int(now())
        try:
            return await self._post("/v1/auth/refresh", {"deviceId": device_id, "refreshToken": refresh_token, "ts": ts,
                                                         "sig": key.sign(refresh_signing_string(device_id, ts))})
        except ControlError as e:
            # This computer's clock is off: sign once more with the server's own time (from its Date header). The signature still
            # needs the device key, so this only corrects the clock.
            if not (transient_auth(e) and "skew" in e.message.lower() and e.server_time):
                raise
            ts = int(e.server_time)
            return await self._post("/v1/auth/refresh", {"deviceId": device_id, "refreshToken": refresh_token, "ts": ts,
                                                         "sig": key.sign(refresh_signing_string(device_id, ts))})

    async def payment_keys(self, access_token: str) -> list[dict[str, Any]]:
        """The user's devices that registered a biometric payment key: [{deviceId, publicKey, platform, name}] (public keys only)."""
        r = self._result(await self._http.get("/v1/devices/payment-keys", headers={"authorization": f"Bearer {access_token}"}))
        rows = (r or {}).get("keys")
        return rows if isinstance(rows, list) else []

    async def logout(self, access_token: str) -> None:
        r = await self._http.post("/v1/auth/logout", headers={"authorization": f"Bearer {access_token}"})
        if r.status_code not in (200, 204, 401):
            self._result(r)


async def pair(
    control: Control, key: DeviceKey, name: str, os: str,
    on_code: Callable[[dict[str, Any]], None], interval_s: float = 2.0,
    sleep: Callable[[float], Any] = asyncio.sleep,
) -> dict[str, Any]:
    """Start pairing, show the code via `on_code`, poll until approved. Returns {deviceId, accessToken, refreshToken,
    approvedBy} (approvedBy: the account that approved, its email already masked by the server; None from older servers).
    Cancelled while waiting (Ctrl-C, SIGTERM from the app's Cancel): the code is withdrawn, then PairingCancelled."""
    start = await control.pair_start(name, os, key.public_key)
    on_code(start)
    deadline = time.monotonic() + float(start.get("expiresIn", 600)) + 5
    try:
        while time.monotonic() < deadline:
            await sleep(interval_s)
            try:
                p = await control.pair_poll(start["pairingId"])
            except ControlError as e:
                if e.status == 429:
                    await sleep(interval_s * 3)
                    continue
                raise
            except httpx.TransportError:
                continue
            if p["state"] == "approved":
                if not p.get("accessToken"):
                    raise ControlError(409, "conflict", "pairing was approved but its tokens were already delivered; run login again")
                by = p.get("approvedBy")
                return {"deviceId": p["deviceId"], "accessToken": p["accessToken"], "refreshToken": p["refreshToken"],
                        "approvedBy": by if isinstance(by, dict) and isinstance(by.get("email"), str) else None}
            if p["state"] == "expired":
                if p.get("reason") == "denied":
                    raise PairingDenied(f"The code was declined on your other device. Run `{CLI} login` to get a new one.")
                if p.get("reason") == "cancelled":
                    raise PairingCancelled("The code was cancelled.")
                raise PairingExpired(f"the pairing code expired; run `{CLI} login` again")
    except (asyncio.CancelledError, KeyboardInterrupt):
        task = asyncio.current_task()
        while task is not None and task.cancelling():
            task.uncancel()     # the withdraw below must be able to finish (and to time out) normally
        await control.pair_cancel(start["pairingId"])
        raise PairingCancelled("Pairing was cancelled; the code no longer works.") from None
    raise PairingExpired(f"the pairing code expired; run `{CLI} login` again")


@dataclass
class Tokens:
    device_id: str
    access_token: str
    refresh_token: str

    @property
    def access_exp(self) -> float | None:
        return jwt_exp(self.access_token)

    def __repr__(self) -> str:
        return f"Tokens(device_id={self.device_id!r}, access=<redacted>, refresh=<redacted>)"


class TokenManager:
    """Holds the device tokens and refreshes them before expiry.

    Stored in the macOS Keychain on macOS (an old `<home>/tokens.json` is migrated once and securely deleted); a 0600
    `<home>/tokens.json` is the fallback everywhere else or when the Keychain is unavailable (`secretstore.py`).

    Several processes share one home (`vixi-node run`, `vixi-node chat`) and the refresh token rotates on every use, so a
    refresh takes `<home>/refresh.lock`, reads the store again inside it (another process may just have refreshed: its tokens
    are used instead of refreshing again) and writes the new tokens to the store before this process starts using them.

    Expiry does not trust this computer's clock: the refresh answer says how long the token lasts (`expiresIn`, else the
    server's Date header), which gives the offset between the two clocks.
    """

    def __init__(self, home: Path, control: Control, key: DeviceKey, now: Callable[[], float] = time.time, use_keychain: bool | None = None):
        self.path = home / "tokens.json"
        self.use_keychain = use_keychain
        self.control, self.key, self.now = control, key, now
        self._lock = asyncio.Lock()
        self._xlock = FileLock(home / REFRESH_LOCK)
        self._offset = 0.0                        # server clock minus this computer's clock (seconds), once known
        self._last_attempt: float | None = None   # monotonic time of the last refresh attempt
        self.min_gap_s = MIN_REFRESH_GAP_S
        self.lock_wait_s = REFRESH_LOCK_WAIT_S
        # Called with the new access token whenever it changes (the runtime re-authenticates its open socket with it).
        self.on_change: Callable[[str], None] | None = None
        raw = load_tokens(home, use_keychain)
        self.tokens: Tokens | None = (
            Tokens(raw["deviceId"], raw["accessToken"], raw["refreshToken"]) if raw else None
        )

    @staticmethod
    def save_new(home: Path, device_id: str, access_token: str, refresh_token: str, use_keychain: bool | None = None) -> None:
        save_tokens(home, {"deviceId": device_id, "accessToken": access_token, "refreshToken": refresh_token}, use_keychain)

    @property
    def device_id(self) -> str | None:
        return self.tokens.device_id if self.tokens else None

    def seconds_left(self) -> float:
        exp = self.tokens.access_exp if self.tokens else None
        return (exp - (self.now() + self._offset)) if exp else 0.0

    async def access_token(self) -> str:
        if not self.tokens:
            raise Revoked(f"not paired; run `{CLI} login` first")
        if self.seconds_left() <= REFRESH_MARGIN_S:
            await self.refresh()
        return self.tokens.access_token

    def _swap(self, new: Tokens) -> None:
        changed = self.tokens is None or new.access_token != self.tokens.access_token
        self.tokens = new
        if changed and self.on_change is not None:
            try:
                self.on_change(new.access_token)
            except Exception:  # noqa: BLE001 - a listener must never break a refresh
                log.exception("token listener failed")

    def _load_stored(self) -> Tokens | None:
        try:
            raw = load_tokens(self.path.parent, self.use_keychain)
            return Tokens(raw["deviceId"], raw["accessToken"], raw["refreshToken"]) if raw else None
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _adopt(self, stored: Tokens | None) -> bool:
        """Pick up tokens another process of this device saved since we loaded ours. True when ours were replaced."""
        assert self.tokens
        if stored is None or (stored.refresh_token == self.tokens.refresh_token and stored.access_token == self.tokens.access_token):
            return False
        mine, theirs = self.tokens.access_exp, stored.access_exp
        if mine is not None and theirs is not None and theirs < mine:
            return False      # the store is behind us (a save failed earlier): ours is the newer pair
        self._swap(stored)
        return True

    def _learn_clock(self, access_token: str, expires_in: Any, server_time: float | None) -> None:
        exp, now = jwt_exp(access_token), self.now()
        if exp and isinstance(expires_in, (int, float)) and not isinstance(expires_in, bool) and expires_in > 0:
            offset = exp - float(expires_in) - now       # the server issued it just now: its clock reads exp - expiresIn
        elif server_time:
            offset = server_time - now
        else:
            return
        self._offset = offset if abs(offset) >= 5 else 0.0

    async def refresh(self, force: bool = False) -> None:
        """Refresh when the token is about to expire (or `force`: the server just answered 401 with it).

        Raises Revoked (the device is gone: stop) or ControlError (anything else, including control being unreachable
        as status 0: retry later). Unforced calls closer than `min_gap_s` to the last attempt do nothing."""
        async with self._lock:
            if not self.tokens:
                raise Revoked("not paired")
            if not force:
                if self.seconds_left() > REFRESH_MARGIN_S:
                    return  # someone else refreshed while we waited
                if self._last_attempt is not None and time.monotonic() - self._last_attempt < self.min_gap_s:
                    return  # tried a moment ago: the caller goes on with the token it has (a 401 forces the next attempt)
            self._last_attempt = time.monotonic()
            try:
                # Not had in time (a hung process holds it) or no lock file possible: go on without it rather than never refresh.
                locked = await asyncio.to_thread(self._xlock.acquire, self.lock_wait_s)
            except OSError:
                locked = False
            try:
                if self._adopt(await asyncio.to_thread(self._load_stored)) and self.seconds_left() > (0 if force else REFRESH_MARGIN_S):
                    return  # another process of this device refreshed first: use what it saved
                try:
                    r = await self.control.refresh(self.key, self.tokens.device_id, self.tokens.refresh_token, now=self.now)
                    new = Tokens(r["device"]["id"], r["accessToken"], r["refreshToken"])
                except ControlError as e:
                    if e.server_time:
                        self._offset = e.server_time - self.now() if abs(e.server_time - self.now()) >= 5 else 0.0
                    if transient_auth(e):
                        raise  # the clock, or a refresh race the lock did not cover (an older app): the caller retries
                    if e.status in (401, 403):
                        raise Revoked(e.message) from e
                    raise
                except httpx.HTTPError as e:
                    # No network, DNS, TLS, a timeout: never a reason to stop the node.
                    raise ControlError(0, "unreachable", f"Vixi could not be reached ({type(e).__name__})") from e
                except (ValueError, KeyError, TypeError) as e:
                    # A captive portal or proxy answered instead of control.
                    raise ControlError(502, "bad_response", "the token refresh answer was not understood") from e
                self._learn_clock(new.access_token, r.get("expiresIn"), self.control.last_server_time)
                try:
                    # The store first: if this process dies now, the next one finds the rotated refresh token there.
                    await asyncio.to_thread(self.save_new, self.path.parent, new.device_id, new.access_token, new.refresh_token,
                                            self.use_keychain)
                except Exception as e:  # noqa: BLE001 - the new pair still works for this process; losing it would revoke the device
                    log.error("could not save the refreshed tokens (%s); keeping them in memory", type(e).__name__)
                self._swap(new)
            finally:
                if locked:
                    self._xlock.release()
