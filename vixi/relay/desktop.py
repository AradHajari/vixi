"""The desktop backend's side of "Let my cloud agent use this computer": start, stop, status.

The desktop app's local backend (never a cloud agent) owns one :class:`RelayClient` at a time. The
renderer starts it after the owner picks what to share, shows its status in a bar that stays on top of
the app with a Stop button, and polls ``status`` while sharing. That poll is also a dead-man switch:
when nothing has asked for the status for :data:`INDICATOR_TIMEOUT` seconds (the window is gone, the
renderer crashed), sharing stops, so the agent never keeps using a computer whose indicator nobody
can see.

Which Chrome is shared, in order: an address the owner passed explicitly; upstream's configured CDP
endpoint (``/browser connect``, ``BROWSER_CDP_URL``, ``browser.cdp_url``); upstream's real-profile
browser (a copy of the owner's signed-in profile, ``browser.use_real_profile``, Capabilities → Tools →
Browser → Use My Real Browser Profile). Without one, sharing the browser is refused with that hint.
"""

from __future__ import annotations

import contextvars
import os
import threading
import time
from typing import Any, Callable, Optional

from .audit import AuditLog
from .client import RelayClient, cdp_root
from .computer import ComputerExecutor

INDICATOR_TIMEOUT = 120.0

NO_CHROME_HINT = (
    "Vixi could not find a Chrome to share. Turn on Capabilities → Tools → Browser → Use My Real Browser "
    "Profile (Vixi then uses a copy of your signed-in Chrome profile), or start Chrome with a debugging port "
    "and connect it, then try again.")


class RelayError(Exception):
    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


def in_cloud_agent() -> bool:
    """A Vixi Cloud agent container (it has an owner); sharing starts from the owner's desktop only."""
    return bool((os.environ.get("VIXI_OWNER_SUB") or "").strip())


def local_chrome(explicit: str = "") -> str:
    """The CDP address of the Chrome to share on this computer (see the module doc)."""
    if explicit.strip():
        return explicit.strip()
    from browser.session_cdp import get_cdp_override_raw
    configured = get_cdp_override_raw()
    if configured:
        return configured
    from browser.session_real_profile import real_profile_cdp
    url, error = real_profile_cdp()
    if url:
        return url
    raise RelayError(error or NO_CHROME_HINT, "no_chrome")


def _computer_available() -> bool:
    from plugins.computer_use import load_computer_use_provider
    provider = load_computer_use_provider("cua")
    return bool(provider and provider.is_available())


class DesktopRelay:
    def __init__(self, *, audit: Optional[AuditLog] = None, clock: Callable[[], float] = time.monotonic) -> None:
        self._client: Optional[RelayClient] = None
        self._last_seen = 0.0
        self._clock = clock
        self._lock = threading.Lock()
        self._audit = audit

    def _alive(self) -> bool:
        return self._clock() - self._last_seen < INDICATOR_TIMEOUT

    def start(self, *, agent_url: str, token: Callable[[], str], browser: bool, computer: bool,
              dry_run: bool = False, cdp_url: str = "", agent_running: Optional[Callable[[], bool]] = None,
              device: str = "", indicator: bool = True) -> dict[str, Any]:
        """Start a new sharing session (stopping any current one). Raises :class:`RelayError`."""
        if in_cloud_agent():
            raise RelayError("Sharing starts from the Vixi desktop app on your computer.", "not_here")
        if not (browser or computer):
            raise RelayError("Choose your Chrome, your computer, or both.", "nothing_shared")
        if not agent_url:
            raise RelayError("You have no Vixi Cloud agent yet.", "no_agent")
        cdp_source = None
        if browser:
            chrome = local_chrome(cdp_url)  # fail now, with the hint, rather than on the agent's first page
            cdp_root(chrome)
            context = contextvars.copy_context()  # keep this profile's scope for later re-resolution

            def cdp_source() -> str:
                try:
                    return context.run(local_chrome, cdp_url)
                except RuntimeError:  # the context is already entered on this thread
                    return local_chrome(cdp_url)
        if computer and not dry_run and not _computer_available():
            raise RelayError("Computer use is not available on this computer: cua-driver is not installed. "
                             "Run `vixi computer-use install`, or share only your Chrome.", "no_driver")
        mode = "dry_run" if dry_run else "live"
        self.stop("replaced")
        with self._lock:
            self._last_seen = self._clock()
            client = RelayClient(
                agent_url=agent_url, token=token, share_browser=browser, share_computer=computer,
                cdp_source=cdp_source, computer_mode=mode,
                computer=ComputerExecutor(mode) if computer else None, device=device,
                audit=self._audit or AuditLog(side="desktop"), agent_running=agent_running,
                alive=self._alive if indicator else None)
            self._client = client
        client.start()
        return client.status()

    def stop(self, reason: str = "stopped_by_owner") -> dict[str, Any]:
        with self._lock:
            client = self._client
        if client is None:
            return {"state": "off"}
        client.stop(reason)
        return client.status()

    def status(self) -> dict[str, Any]:
        """The current session's status; reading it keeps the session alive (the indicator is up)."""
        with self._lock:
            self._last_seen = self._clock()
            client = self._client
        # A finished session stays readable (its error, why it stopped) until the next one starts.
        return {"state": "off"} if client is None else client.status()


RELAY = DesktopRelay()
