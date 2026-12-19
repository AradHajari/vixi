"""``computer_use`` over the relay: upstream's backend interface, carried call by call.

Agent side: :class:`VixiComputerBackend` is what the ``vixi_computer`` provider hands upstream's
``computer_use`` tool. While the owner shares their computer it forwards each backend call to the
desktop (:func:`call_remote`); otherwise it falls back to upstream's ``cua`` provider for the
container's own screen (a Bot Desktop), so selecting this provider takes nothing away.

Desktop side: :class:`ComputerExecutor` runs a forwarded call on upstream's own backend (the active
``computer_use`` provider, cua-driver by default, always in ``standard`` mode) or on
:class:`DryRunComputerBackend`, which only records what it was asked to do.

Upstream's tool layer runs on the agent before any call is forwarded: hard blocks, the approval
gate, the app-target guard. The relay adds no second policy and removes none.
"""

from __future__ import annotations

import base64
import dataclasses
import logging
import struct
import threading
import time
import zlib
from typing import Any, Callable, Optional

from tools.computer_use.backend import ActionResult, CaptureResult, ComputerUseBackend, UIElement

from . import protocol

logger = logging.getLogger("vixi.relay")

# Keyword arguments each backend call may carry (the ComputerUseBackend signatures).
ALLOWED_ARGS: dict[str, frozenset[str]] = {
    "capture": frozenset({"mode", "app", "pid", "window_id"}),
    "click": frozenset({"element", "x", "y", "button", "click_count", "modifiers", "delivery_mode", "bring_to_front"}),
    "drag": frozenset({"from_element", "to_element", "from_xy", "to_xy", "button", "modifiers", "delivery_mode",
                       "bring_to_front"}),
    "scroll": frozenset({"direction", "amount", "element", "x", "y", "modifiers", "delivery_mode", "bring_to_front"}),
    "type_text": frozenset({"text", "delivery_mode", "bring_to_front"}),
    "key": frozenset({"keys", "delivery_mode", "bring_to_front"}),
    "list_apps": frozenset(),
    "list_windows": frozenset(),
    "focus_app": frozenset({"app", "raise_window"}),
    "set_value": frozenset({"value", "element"}),
    "wait": frozenset({"seconds"}),
}
assert set(ALLOWED_ARGS) == set(protocol.COMPUTER_OPS)

SHARED_NOTE = "This is the owner's own computer, shared from the Vixi desktop app."


# ---- serialization ----------------------------------------------------------------------------

def encode_result(value: Any) -> dict[str, Any]:
    if isinstance(value, CaptureResult):
        return {"type": "capture", **dataclasses.asdict(value)}
    if isinstance(value, ActionResult):
        data = dataclasses.asdict(value)
        data["capture"] = encode_result(value.capture) if value.capture is not None else None
        return {"type": "action", **data}
    if isinstance(value, list):
        return {"type": "list", "items": [dict(item) for item in value if isinstance(item, dict)]}
    raise TypeError(f"cannot send {type(value).__name__} over the relay")


def _fields(cls: type, data: dict[str, Any]) -> dict[str, Any]:
    names = {f.name for f in dataclasses.fields(cls)}
    return {k: v for k, v in data.items() if k in names}


def decode_capture(data: dict[str, Any]) -> CaptureResult:
    fields = _fields(CaptureResult, data)
    elements = []
    for raw in fields.get("elements") or []:
        if isinstance(raw, dict):
            el = _fields(UIElement, raw)
            bounds = el.get("bounds") or (0, 0, 0, 0)
            el["bounds"] = tuple(int(b) for b in bounds)[:4] if isinstance(bounds, (list, tuple)) else (0, 0, 0, 0)
            elements.append(UIElement(**el))
    fields["elements"] = elements
    return CaptureResult(**fields)


def decode_result(data: Any) -> Any:
    if not isinstance(data, dict):
        raise protocol.ProtocolError("computer result must be an object")
    kind = data.get("type")
    if kind == "capture":
        return decode_capture(data)
    if kind == "action":
        fields = _fields(ActionResult, data)
        cap = fields.get("capture")
        fields["capture"] = decode_capture(cap) if isinstance(cap, dict) else None
        return ActionResult(**fields)
    if kind == "list":
        return [item for item in data.get("items") or [] if isinstance(item, dict)]
    raise protocol.ProtocolError(f"unknown computer result type {kind!r}")


def summarize(op: str, args: dict[str, Any]) -> str:
    """One line for the indicator and the audit log. Typed text is never included, only its length."""
    if op == "type_text":
        return f"type {len(str(args.get('text') or ''))} characters"
    if op == "set_value":
        return f"set a value ({len(str(args.get('value') or ''))} characters)"
    if op == "key":
        return f"press {args.get('keys')!s}"
    if op in ("click", "scroll"):
        where = (f" element #{args['element']}" if args.get("element") is not None
                 else f" at ({args.get('x')}, {args.get('y')})" if args.get("x") is not None else "")
        return (f"scroll {args.get('direction')}" if op == "scroll" else
                {2: "double-click", 3: "triple-click"}.get(int(args.get("click_count") or 1), "click")
                + ("" if (args.get("button") or "left") == "left" else f" ({args.get('button')})")) + where
    if op == "drag":
        return "drag"
    if op == "focus_app":
        return f"switch to {args.get('app')!s}"
    if op == "capture":
        return "look at the screen" + (f" ({args.get('app')})" if args.get("app") else "")
    if op in ("list_apps", "list_windows"):
        return "list open " + ("apps" if op == "list_apps" else "windows")
    return op.replace("_", " ")


# ---- agent side -------------------------------------------------------------------------------

class RelayUnavailable(RuntimeError):
    """No owner computer is connected (the owner stopped sharing, or never started)."""


def call_remote(op: str, args: dict[str, Any], timeout: float = 120.0) -> Any:
    """Run one backend call on the owner's computer through the agent's relay hub."""
    from .hub import HUB
    return decode_result(HUB.call_computer(op, args, timeout=timeout))


def _fallback_provider():
    from plugins.computer_use import load_computer_use_provider
    return load_computer_use_provider("cua")


class VixiComputerBackend(ComputerUseBackend):
    """Owner's computer while shared, else upstream's cua backend for this container's own screen."""

    def __init__(self, *, permission_mode: str, remote_ready: Optional[Callable[[], bool]] = None,
                 fallback_factory: Optional[Callable[[str], ComputerUseBackend]] = None,
                 remote_call: Callable[[str, dict[str, Any]], Any] = call_remote) -> None:
        self._permission_mode = permission_mode
        self._remote_ready = remote_ready or _hub_ready
        self._fallback_factory = fallback_factory or _default_fallback
        self._remote_call = remote_call
        self._fallback: Optional[ComputerUseBackend] = None
        self._lock = threading.Lock()
        self._last_app: Optional[str] = None  # read by upstream's app-target guard

    # lifecycle -------------------------------------------------------------
    def start(self) -> None:  # both targets start lazily, on first use
        return None

    def stop(self) -> None:
        with self._lock:
            fallback, self._fallback = self._fallback, None
        if fallback is not None:
            fallback.stop()

    def is_available(self) -> bool:
        return self._remote_ready() or _fallback_available()

    # routing ---------------------------------------------------------------
    def _local(self) -> ComputerUseBackend:
        with self._lock:
            if self._fallback is None:
                backend = self._fallback_factory(self._permission_mode)
                if backend is None:
                    raise RelayUnavailable(
                        "No computer is connected. Ask the owner to share their computer from the Vixi "
                        "desktop app (Settings → Gateways → Vixi Cloud → Your computer).")
                backend.start()
                self._fallback = backend
            return self._fallback

    def _call(self, op: str, **kwargs: Any) -> Any:
        args = {k: v for k, v in kwargs.items() if v is not None}
        if self._remote_ready():
            try:
                result = self._remote_call(op, args)
            except RelayUnavailable as exc:
                return self._unavailable(op, str(exc))
            if isinstance(result, CaptureResult):
                result.note = f"{result.note} {SHARED_NOTE}".strip()
                self._last_app = result.app or self._last_app
            elif isinstance(result, ActionResult) and op == "focus_app" and result.ok:
                self._last_app = str(kwargs.get("app") or self._last_app or "")
            return result
        backend = self._local()
        result = getattr(backend, op)(**kwargs)
        self._last_app = getattr(backend, "_last_app", None) or self._last_app
        return result

    @staticmethod
    def _unavailable(op: str, message: str) -> Any:
        if op == "capture":
            raise RelayUnavailable(message)
        if op in ("list_apps", "list_windows"):
            raise RelayUnavailable(message)
        return ActionResult(ok=False, action=op, message=message, code="computer_not_shared")

    # ComputerUseBackend ----------------------------------------------------
    def capture(self, mode: str = "som", app: Optional[str] = None, pid: Optional[int] = None,
                window_id: Optional[int] = None) -> CaptureResult:
        return self._call("capture", mode=mode, app=app, pid=pid, window_id=window_id)

    def click(self, *, element=None, x=None, y=None, button="left", click_count=1, modifiers=None,
              delivery_mode=None, bring_to_front=False) -> ActionResult:
        return self._call("click", element=element, x=x, y=y, button=button, click_count=click_count,
                          modifiers=modifiers, delivery_mode=delivery_mode, bring_to_front=bring_to_front)

    def drag(self, *, from_element=None, to_element=None, from_xy=None, to_xy=None, button="left",
             modifiers=None, delivery_mode=None, bring_to_front=False) -> ActionResult:
        return self._call("drag", from_element=from_element, to_element=to_element,
                          from_xy=list(from_xy) if from_xy is not None else None,
                          to_xy=list(to_xy) if to_xy is not None else None, button=button, modifiers=modifiers,
                          delivery_mode=delivery_mode, bring_to_front=bring_to_front)

    def scroll(self, *, direction, amount=3, element=None, x=None, y=None, modifiers=None,
               delivery_mode=None, bring_to_front=False) -> ActionResult:
        return self._call("scroll", direction=direction, amount=amount, element=element, x=x, y=y,
                          modifiers=modifiers, delivery_mode=delivery_mode, bring_to_front=bring_to_front)

    def type_text(self, text, *, delivery_mode=None, bring_to_front=False) -> ActionResult:
        return self._call("type_text", text=text, delivery_mode=delivery_mode, bring_to_front=bring_to_front)

    def key(self, keys, *, delivery_mode=None, bring_to_front=False) -> ActionResult:
        return self._call("key", keys=keys, delivery_mode=delivery_mode, bring_to_front=bring_to_front)

    def list_apps(self) -> list[dict[str, Any]]:
        return self._call("list_apps")

    def list_windows(self) -> list[dict[str, Any]]:
        return self._call("list_windows")

    def focus_app(self, app, raise_window=False) -> ActionResult:
        return self._call("focus_app", app=app, raise_window=raise_window)

    def set_value(self, value, element=None) -> ActionResult:
        return self._call("set_value", value=value, element=element)


def _hub_ready() -> bool:
    from .hub import HUB
    return HUB.computer_ready()


def _fallback_available() -> bool:
    try:
        provider = _fallback_provider()
        return bool(provider and provider.is_available())
    except (ImportError, LookupError, OSError):  # as upstream's own provider check (tools/computer_use/tool.py)
        logger.debug("vixi relay: no local computer-use fallback", exc_info=True)
        return False


def _default_fallback(permission_mode: str) -> Optional[ComputerUseBackend]:
    provider = _fallback_provider()
    if provider is None or not provider.is_available():
        return None
    return provider.create_backend(permission_mode=permission_mode)


# ---- desktop side -----------------------------------------------------------------------------

def _solid_png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    row = b"\x00" + bytes(rgb) * width
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b""))


class DryRunComputerBackend(ComputerUseBackend):
    """Reads nothing and changes nothing on this computer: answers with a fixed placeholder screen
    and records each action it was asked for (``actions``)."""

    WIDTH, HEIGHT = 1280, 800
    APP = "Vixi dry run"

    def __init__(self) -> None:
        self.actions: list[dict[str, Any]] = []
        self._png = base64.b64encode(_solid_png(64, 40, (37, 40, 54))).decode("ascii")

    def start(self) -> None:
        return None

    def stop(self) -> None:
        return None

    def is_available(self) -> bool:
        return True

    def _record(self, op: str, args: dict[str, Any]) -> ActionResult:
        self.actions.append({"op": op, "args": args, "at": time.time()})
        return ActionResult(ok=True, action=op, message=f"Dry run: would {summarize(op, args)}. Nothing was changed.",
                            effect="unverifiable", meta={"dry_run": True})

    def capture(self, mode="som", app=None, pid=None, window_id=None) -> CaptureResult:
        self.actions.append({"op": "capture", "args": {"mode": mode, "app": app}, "at": time.time()})
        elements = [
            UIElement(index=1, role="AXButton", label="Dry run button", bounds=(100, 100, 120, 32), app=self.APP),
            UIElement(index=2, role="AXTextField", label="Dry run text field", bounds=(100, 160, 320, 28), app=self.APP),
        ]
        return CaptureResult(mode=mode, width=self.WIDTH, height=self.HEIGHT,
                             png_b64=None if mode == "ax" else self._png,
                             elements=[] if mode == "vision" else elements, app=self.APP,
                             window_title="Dry run screen", image_mime_type=None if mode == "ax" else "image/png",
                             note="Dry run: nothing on this computer was read or changed.")

    def click(self, **kw) -> ActionResult:
        return self._record("click", kw)

    def drag(self, **kw) -> ActionResult:
        return self._record("drag", kw)

    def scroll(self, **kw) -> ActionResult:
        return self._record("scroll", kw)

    def type_text(self, text, **kw) -> ActionResult:
        return self._record("type_text", {"text": text, **kw})

    def key(self, keys, **kw) -> ActionResult:
        return self._record("key", {"keys": keys, **kw})

    def list_apps(self) -> list[dict[str, Any]]:
        return [{"name": self.APP, "bundle_id": "dev.tavix.vixi.dryrun", "pid": 0, "windows": 1}]

    def list_windows(self) -> list[dict[str, Any]]:
        return [{"app": self.APP, "title": "Dry run screen", "pid": 0, "window_id": 1}]

    def focus_app(self, app, raise_window=False) -> ActionResult:
        return self._record("focus_app", {"app": app, "raise_window": raise_window})

    def set_value(self, value, element=None) -> ActionResult:
        return self._record("set_value", {"value": value, "element": element})


def _live_backend() -> ComputerUseBackend:
    from plugins.computer_use import load_computer_use_provider
    provider = load_computer_use_provider("cua")
    if provider is None or not provider.is_available():
        raise RuntimeError("Computer use is not available on this computer (cua-driver is missing). "
                           "Install it with `vixi computer-use install`.")
    # Always standard: the agent's own approval decides each action; a remote --yolo never turns
    # this computer's driver into its unrestricted mode.
    return provider.create_backend(permission_mode="standard")


class ComputerExecutor:
    """Runs forwarded calls on one backend for the life of a sharing session (started on first use)."""

    def __init__(self, mode: str = "live", factory: Optional[Callable[[], ComputerUseBackend]] = None) -> None:
        if mode not in ("live", "dry_run"):
            raise ValueError("computer mode must be 'live' or 'dry_run'")
        self.mode = mode
        self._factory = factory or (DryRunComputerBackend if mode == "dry_run" else _live_backend)
        self._backend: Optional[ComputerUseBackend] = None
        self._lock = threading.Lock()  # guards _backend; never held across an action
        self._run_lock = threading.Lock()
        self._closed = False

    @property
    def backend(self) -> Optional[ComputerUseBackend]:
        return self._backend

    def run(self, op: str, args: Any) -> dict[str, Any]:
        if op not in ALLOWED_ARGS:
            raise ValueError(f"unknown computer call {op!r}")
        args = args if isinstance(args, dict) else {}
        unknown = set(args) - ALLOWED_ARGS[op]
        if unknown:
            raise ValueError(f"unexpected arguments for {op}: {', '.join(sorted(unknown))}")
        kwargs = dict(args)
        for key in ("from_xy", "to_xy"):
            if isinstance(kwargs.get(key), list):
                kwargs[key] = tuple(kwargs[key])
        with self._run_lock:  # one action at a time, in order
            with self._lock:
                if self._closed:
                    raise RuntimeError("Sharing has stopped.")
                if self._backend is None:
                    backend = self._factory()
                    backend.start()
                    self._backend = backend
                backend = self._backend
            if self._closed:  # stopped while the backend was starting
                self.close()
                raise RuntimeError("Sharing has stopped.")
            return encode_result(getattr(backend, op)(**kwargs))

    def close(self) -> None:
        """Stop at once: no further call starts, and the backend is shut down on its own thread so the kill
        switch never waits behind an action in flight (that action's result is dropped by the relay)."""
        self._closed = True
        backend, self._backend = self._backend, None  # no lock: never wait on a backend that is starting
        if backend is not None:
            def stop() -> None:
                try:
                    backend.stop()
                except Exception:
                    logger.exception("vixi relay: the computer-use backend did not stop cleanly")
            threading.Thread(target=stop, name="vixi-relay-computer-stop", daemon=True).start()
