"""`screen.frame`: one picture of this computer's whole screen for the live view in the app (docs/SCREEN-VIEW.md).

Only the instance's live screens pane calls it (never the model: the sidecar maps no agent tool to it). The user watches their own
screen, so the full display is fine here, unlike `computer.*` where the agent only sees allowed apps.

Capture order:
1. the cua-driver (it holds Screen Recording on macOS and works on Windows / Linux): `get_desktop_state` +
   `get_cursor_position` (+ `get_agent_cursor_state`). The computer-use session's running driver is reused; when none runs and
   the driver is installed and not stopped (no allowed app is needed: the manifest admits none, desktop capture targets no app), a *view driver* is started with the same bounded
   manifest (the pattern `Computer.installed_apps` uses) and stopped again `VIEW_IDLE_S` after the last frame unless the agent's
   session took it over. A frame never opens a session or a permission prompt. The manifest must list these tools
   (constants.MANIFEST_TOOLS); a driver started from an older manifest refuses them and the fallback below is used until it restarts.
2. fallback: macOS `screencapture -x -C -t jpg`, Windows / Linux Pillow `ImageGrab`.
Downscaled to `max_w` (sips on macOS like view.py, Pillow elsewhere); the cursor is scaled into frame pixels.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import io
import logging
import os
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from hermes_node.tools import ToolError

log = logging.getLogger("hermes_node.screen")

MAX_W_DEFAULT, MAX_W_MIN, MAX_W_MAX = 1280, 160, 2560
QUALITY_DEFAULT, QUALITY_MIN, QUALITY_MAX = 60, 20, 90
FRAME_MAX_B64 = 850_000          # the edge drops device frames over 1 MiB (same budget as computer pictures)
AGENTS_MAX = 8
DRIVER_TIMEOUT_S = 6.0
VIEW_IDLE_S = 45.0               # a view driver nobody asked a frame of for this long is stopped
CAPTURE_TIMEOUT_S = 10.0
FRAME_CACHE_S = 0.3              # viewers asking within this long of a capture share its frame
VIEWING_ACTIVE_S = 10.0          # a frame served this recently: the screen is being watched (status `screen_viewing`, tray)
IMAGE_KEYS = ("screenshot_png_b64", "screenshot_jpeg_b64", "screenshot", "image", "image_base64", "png_b64", "jpeg_b64")


def _int(v: Any, default: int, lo: int, hi: int) -> int:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return default
    return max(lo, min(int(v), hi))


def image_size(raw: bytes) -> tuple[int, int] | None:
    """(width, height) of a PNG or JPEG from its header (stdlib only)."""
    if raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) >= 24:
        w, h = struct.unpack(">II", raw[16:24])
        return int(w), int(h)
    if raw[:2] != b"\xff\xd8":
        return None
    i, n = 2, len(raw)
    while i + 9 < n:
        if raw[i] != 0xFF:
            i += 1
            continue
        marker = raw[i + 1]
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        seg = struct.unpack(">H", raw[i + 2:i + 4])[0]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            h, w = struct.unpack(">HH", raw[i + 5:i + 9])
            return int(w), int(h)
        i += 2 + seg
    return None


def _xy(v: Any) -> tuple[float, float] | None:
    """A point from a driver answer: {x, y} at the top, or under position / cursor_position / cursor / location."""
    if not isinstance(v, dict):
        return None
    for d in (v, *(v.get(k) for k in ("position", "cursor_position", "cursor", "location", "point"))):
        if isinstance(d, dict) and all(isinstance(d.get(k), (int, float)) and not isinstance(d.get(k), bool) for k in ("x", "y")):
            return float(d["x"]), float(d["y"])
    return None


def _refused(res: Any) -> bool:
    return not isinstance(res, dict) or isinstance(res.get("refusal"), dict) or res.get("status") == "refused"


def _num(d: dict[str, Any], *keys: str) -> float | None:
    for k in keys:
        v = d.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
            return float(v)
    return None


def _jpeg(raw: bytes, max_w: int, quality: int) -> bytes | None:
    """Any PNG/JPEG -> JPEG at most max_w wide."""
    size = image_size(raw)
    w, h = size if size else (max_w, max_w)
    long_edge = max(w, h)
    target = long_edge if w <= max_w else max(1, round(max_w * long_edge / w))
    if sys.platform == "darwin" and os.path.exists("/usr/bin/sips"):
        with tempfile.TemporaryDirectory(prefix="vixi-live-") as d:
            src, dst = Path(d) / "in", Path(d) / "out.jpg"
            src.write_bytes(raw)
            try:
                r = subprocess.run(["/usr/bin/sips", "-s", "format", "jpeg", "-s", "formatOptions", str(quality),
                                    "--resampleHeightWidthMax", str(target), str(src), "--out", str(dst)],
                                   capture_output=True, timeout=CAPTURE_TIMEOUT_S)
            except (OSError, subprocess.TimeoutExpired):
                return None
            return dst.read_bytes() if r.returncode == 0 and dst.exists() else None
    try:
        from PIL import Image  # type: ignore[import-not-found]
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        im.thumbnail((target, target))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality)
        return buf.getvalue()
    except Exception:  # noqa: BLE001 - no Pillow or an unreadable picture
        return None


def _os_capture() -> bytes | None:
    """The fallback full-screen picture (PNG/JPEG bytes), None when this process cannot take one."""
    if sys.platform == "darwin":
        with tempfile.TemporaryDirectory(prefix="vixi-live-") as d:
            out = Path(d) / "screen.jpg"
            try:
                r = subprocess.run(["/usr/sbin/screencapture", "-x", "-C", "-t", "jpg", str(out)],
                                   capture_output=True, timeout=CAPTURE_TIMEOUT_S)
            except (OSError, subprocess.TimeoutExpired):
                return None
            return out.read_bytes() if r.returncode == 0 and out.exists() and out.stat().st_size > 0 else None
    try:
        from PIL import ImageGrab  # type: ignore[import-not-found]
        im = ImageGrab.grab(all_screens=False)
        buf = io.BytesIO()
        im.convert("RGB").save(buf, "JPEG", quality=90)
        return buf.getvalue()
    except Exception:  # noqa: BLE001 - no Pillow, no display
        return None


class ScreenView:
    """Serves `screen.frame`. `computer` is the node's Computer (its running driver session is reused when there is one)."""

    def __init__(self, computer: Any = None, *, os_capture=_os_capture, encode=_jpeg, clock=time.time,
                 platform: str | None = None) -> None:
        self.computer = computer
        self.os_capture = os_capture
        self.encode = encode
        self.clock = clock
        self.platform = platform
        self._agent_cursor_ok = True      # an older driver without get_agent_cursor_state: asked once
        self._view_started = False        # this view started the driver (and stops it when idle)
        self._last_frame = 0.0
        self._idle_task: asyncio.Task | None = None
        self._flights: dict[tuple[int, int], asyncio.Future[dict[str, Any]]] = {}     # (max_w, quality) -> the capture under way
        self._cached: dict[tuple[int, int], tuple[float, dict[str, Any]]] = {}
        self._capture_lock = asyncio.Lock()   # one capture at a time, whatever the sizes asked
        # Who watches (local status `screen_viewing`, the desktop tray's "Being viewed from ..."). Only times and a name:
        # frames themselves are never written anywhere (temp files of a capture live in a TemporaryDirectory, gone at once).
        self._view_since: float | None = None
        self._view_last: float | None = None
        self._viewer: str | None = None
        self._view_watch: asyncio.Task | None = None

    def available(self) -> str | None:
        """Why this process can never show the screen (None: it can)."""
        from hermes_node.tools.computer import xplat
        return xplat.environment_problem(self.platform)

    async def frame(self, args: dict[str, Any]) -> dict[str, Any]:
        problem = self.available()
        if problem:
            raise ToolError("environment_problem", problem)
        max_w = _int(args.get("max_w"), MAX_W_DEFAULT, MAX_W_MIN, MAX_W_MAX)
        quality = _int(args.get("quality"), QUALITY_DEFAULT, QUALITY_MIN, QUALITY_MAX)
        # Several viewers (phone, web, desktop) poll at once: they share one capture and, for a moment, its frame.
        key = (max_w, quality)
        hit = self._cached.get(key)
        if hit is not None and time.monotonic() - hit[0] < FRAME_CACHE_S:
            self._viewed(args)
            return hit[1]
        flight = self._flights.get(key)
        if flight is None:
            flight = self._flights[key] = asyncio.ensure_future(self._capture(max_w, quality))
            flight.add_done_callback(lambda f: self._landed(key, f))
        out = await asyncio.shield(flight)
        self._viewed(args)
        return out

    def _viewed(self, args: dict[str, Any]) -> None:
        """A frame went out: note who watches (the caller's optional `viewer` name, else "Vixi"; the instance does not say
        which of the person's devices the pane is open on) and log the start of a viewing (never frame data)."""
        v = args.get("viewer")
        viewer = v.strip()[:64] if isinstance(v, str) and v.strip() else "Vixi"
        now = self.clock()
        if self._view_since is None or self._view_last is None or now - self._view_last >= VIEWING_ACTIVE_S:
            self._view_since = now
            log.info("live view: screen is being viewed (from %s)", viewer)
        self._view_last, self._viewer = now, viewer
        if self._view_watch is None or self._view_watch.done():
            with contextlib.suppress(RuntimeError):
                self._view_watch = asyncio.ensure_future(self._watch_view_end())

    async def _watch_view_end(self) -> None:
        while self._view_last is not None:
            await asyncio.sleep(min(1.0, max(0.25, VIEWING_ACTIVE_S - (self.clock() - self._view_last))))
            if self._view_last is not None and self.clock() - self._view_last >= VIEWING_ACTIVE_S:
                log.info("live view: screen viewing stopped (from %s, %.0f s)", self._viewer,
                         self._view_last - (self._view_since or self._view_last))
                self._view_since = None
                return

    def viewing(self) -> dict[str, Any]:
        """Local status `screen_viewing`: {active, viewer, since, last_frame_at} (epoch seconds; None when never viewed)."""
        last = self._view_last
        active = last is not None and self._view_since is not None and self.clock() - last < VIEWING_ACTIVE_S
        return {"active": active, "viewer": self._viewer if last is not None else None,
                "since": self._view_since if active else None, "last_frame_at": last}

    def _landed(self, key: tuple[int, int], flight: asyncio.Future[dict[str, Any]]) -> None:
        if self._flights.get(key) is flight:
            del self._flights[key]
        if flight.cancelled() or flight.exception() is not None:
            return
        self._cached = {key: (time.monotonic(), flight.result())}    # only the newest frame is kept

    async def _capture(self, max_w: int, quality: int) -> dict[str, Any]:
        async with self._capture_lock:
            return await self._capture_one(max_w, quality)

    async def _capture_one(self, max_w: int, quality: int) -> dict[str, Any]:
        shot = await self._driver_shot(max_w)
        if shot is None:
            raw = await asyncio.to_thread(self.os_capture)
            if not raw:
                raise ToolError("capture_failed", "the screen could not be captured (Screen Recording permission or no display)")
            size = image_size(raw) or (0, 0)
            shot = {"raw": raw, "screen_w": float(size[0]), "screen_h": float(size[1]), "cursor": None, "agent_cursor": None}
        jpg = await asyncio.to_thread(self.encode, shot["raw"], max_w, quality)
        q = quality
        while jpg and len(jpg) * 4 / 3 > FRAME_MAX_B64 and q > QUALITY_MIN:
            q = max(QUALITY_MIN, q - 15)
            jpg = await asyncio.to_thread(self.encode, shot["raw"], max_w, q)
        if not jpg or len(jpg) * 4 / 3 > FRAME_MAX_B64:
            raise ToolError("capture_failed", "the screen picture could not be encoded small enough")
        w, h = image_size(jpg) or (max_w, max_w)
        sw, sh = shot["screen_w"] or float(w), shot["screen_h"] or float(h)

        def scale(p: tuple[float, float] | None) -> dict[str, float] | None:
            if p is None or not (0 <= p[0] <= sw and 0 <= p[1] <= sh):
                return None
            return {"x": round(p[0] * w / sw, 1), "y": round(p[1] * h / sh, 1)}

        agents = []
        for a in await self._agents():
            pos = scale((a["x"], a["y"])) if a["x"] is not None and a["y"] is not None else None
            if pos is not None:
                agents.append({"label": a["label"], "verb": a["verb"], "app": a["app"], "busy": a["busy"], **pos})
        return {"w": w, "h": h, "screen_w": round(sw), "screen_h": round(sh), "data": base64.b64encode(jpg).decode("ascii"),
                "cursor": scale(shot["cursor"]), "agent_cursor": None if agents else scale(shot["agent_cursor"]),
                "agents": agents[:AGENTS_MAX], "at": int(self.clock() * 1000)}

    async def _agents(self) -> list[dict[str, Any]]:
        """Every agent hand on THIS screen (desktop "host") from Computer.now(), when the node has it (several agents at once,
        each with its own driver cursor "Vixi", "Vixi 2"…). Hidden cursors (target window not in front) are left out, as the
        driver hides its overlay then. Older nodes without now(): [] and the single get_agent_cursor_state cursor is used."""
        now = getattr(self.computer, "now", None) if self.computer is not None else None
        if now is None:
            return []
        try:
            out = now()
            if asyncio.iscoroutine(out):
                out = await out
        except Exception:  # noqa: BLE001 - activity is decoration: never fail a frame for it
            return []
        rows = out.get("agents") if isinstance(out, dict) else out
        res = []
        for a in rows if isinstance(rows, list) else []:
            if not isinstance(a, dict) or a.get("desktop", "host") != "host" or a.get("cursor_visible") is False:
                continue
            x, y = a.get("x"), a.get("y")
            ok = all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (x, y))
            res.append({"label": str(a.get("session") or "Vixi")[:24], "verb": str(a.get("verb") or "")[:32] or None,
                        "app": str(a.get("app") or "")[:96] or None, "busy": bool(a.get("busy")),
                        "x": float(x) if ok else None, "y": float(y) if ok else None})
        return res

    async def _view_driver(self) -> tuple[Any, str | None] | None:
        """The driver to capture with: the agent session's running one, else a view driver (started here when computer use is
        set up), else None (fallback capture)."""
        c = self.computer
        if c is None:
            return None
        live = c.live_driver() if hasattr(c, "live_driver") else None
        if live:
            return live
        d, state = getattr(c, "driver", None), getattr(c, "state", None)
        if d is None or state is None or state.stopped or not hasattr(d, "running"):
            return None
        if not d.running():
            lock = getattr(c, "_lock", None)
            try:
                async with (lock if lock is not None else contextlib.nullcontext()):
                    if not d.running():
                        from hermes_node.store import write_private
                        from hermes_node.tools.computer.driver import manifest_text
                        mp = Path(c.home) / "computer" / "manifest.yaml"
                        write_private(mp, manifest_text(state.apps))
                        await d.start(mp)
                        self._view_started = True
            except Exception as e:  # noqa: BLE001 - no driver for the view: fallback capture
                log.info("live view: could not start the driver: %s", type(e).__name__)
                return None
        if self._view_started and (self._idle_task is None or self._idle_task.done()):
            self._idle_task = asyncio.ensure_future(self._stop_when_idle())
        return d, None

    async def _stop_when_idle(self) -> None:
        c = self.computer
        while True:
            await asyncio.sleep(max(1.0, VIEW_IDLE_S - (self.clock() - self._last_frame)))
            if self.clock() - self._last_frame < VIEW_IDLE_S:
                continue
            if not self._view_started:
                return
            self._view_started = False
            if getattr(c.state, "session", None):   # the agent's computer session runs on this driver now: it owns it
                return
            lock = getattr(c, "_lock", None)
            try:
                async with (lock if lock is not None else contextlib.nullcontext()):
                    if not getattr(c.state, "session", None) and c.driver.running():
                        await c.driver.stop()
            except Exception as e:  # noqa: BLE001
                log.info("live view: could not stop the view driver: %s", type(e).__name__)
            return

    async def _driver_shot(self, max_w: int) -> dict[str, Any] | None:
        self._last_frame = self.clock()
        live = await self._view_driver()
        if not live:
            return None
        d, session = live
        try:
            # No `session`: the driver's implicit session, so a downscaled desktop capture never changes how the agent's own
            # session maps desktop coordinates (get_desktop_state remembers its last capture per session).
            st = await d.call("get_desktop_state", {"max_image_dimension": max(max_w, 1)}, DRIVER_TIMEOUT_S)
        except Exception as e:  # noqa: BLE001 - a busy or restarting driver: use the fallback for this frame
            log.debug("live view: driver capture failed: %s", type(e).__name__)
            return None
        if _refused(st):
            return None
        b64 = next((st[k] for k in IMAGE_KEYS if isinstance(st.get(k), str) and len(st[k]) > 100), None)
        if b64 is None:
            return None
        try:
            raw = base64.b64decode(b64, validate=True)
        except ValueError:
            return None
        size = image_size(raw) or (0, 0)
        sw = _num(st, "screen_width", "width") or float(size[0])
        sh = _num(st, "screen_height", "height") or float(size[1])
        cursor = agent = None
        try:
            cursor = _xy(await d.call("get_cursor_position", {}, DRIVER_TIMEOUT_S))
        except Exception:  # noqa: BLE001
            cursor = None
        if self._agent_cursor_ok and session:
            try:
                ac = await d.call("get_agent_cursor_state", {"session": session}, DRIVER_TIMEOUT_S)
                if _refused(ac) and "unknown" in str((ac or {}).get("refusal", {}).get("message", "")).lower():
                    self._agent_cursor_ok = False
                elif isinstance(ac, dict) and ac.get("visible") is not False and ac.get("cursor_visible") is not False:
                    agent = _xy(ac)
            except Exception:  # noqa: BLE001
                agent = None
        return {"raw": raw, "screen_w": sw, "screen_h": sh, "cursor": cursor, "agent_cursor": agent}
