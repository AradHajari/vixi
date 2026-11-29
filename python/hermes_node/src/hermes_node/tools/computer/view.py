"""What the agent sees: result slimming, pictures that fit a device frame, compact element lists, one-line descriptions."""

from __future__ import annotations

import base64
import re
import hashlib
import json
import os
import subprocess
import tempfile
import unicodedata
from pathlib import Path
from typing import Any

from hermes_node.tools.computer.constants import (IMAGE_KEEP_PNG_B64, IMAGE_KEYS, IMAGE_MAX_B64, LONG_VALUE_CAP, MAX_AFTER_ELEMENTS,
                                                  VALUE_CAP)
from hermes_node.tools.computer.guard import mentions_secret, sheet_tokens as sheet_tokens_of, web_tokens

ROUTING_KEYS = {"delivery", "effect", "route"}


def slim_action_result(res: Any) -> Any:
    """A successful click/type answers with routing diagnostics ({"delivery": {...}, "effect": "unverifiable", "route": ...}): nothing
    the model can act on. Say "ok" instead, plus what the driver could say about the effect: "confirmed", or "unverifiable" (the new
    picture is the proof); a "suspected_noop" is reported as a failure with the way on. Anything else the driver returned stays."""
    if not isinstance(res, dict) or not res or res.get("refusal") or res.get("effect") == "refused" or "code" in res:
        return res
    if not (set(res) & ROUTING_KEYS):
        return res
    rest = {k: v for k, v in res.items() if k not in ROUTING_KEYS and k != "evidence"}
    effect = res.get("effect")
    if effect == "suspected_noop":
        return {"ok": False, "code": "no_effect", "hint": "the input was delivered but nothing changed. Do not repeat it: use the "
                "element_token instead of x, y, delivery_mode foreground, or another route (menu, keyboard)", **rest}
    return {"ok": True, **({"confirmed": True} if effect == "confirmed" else {"effect": "unverifiable"} if effect == "unverifiable" else {}),
            **rest}


def refused_as(res: dict[str, Any], code: str) -> bool:
    """The driver refused the call (with this refusal code, or any when `code` is empty)."""
    r = res.get("refusal")
    if not r and res.get("status") != "refused" and res.get("effect") != "refused":
        return False
    if res.get("effect") == "refused" and not r:
        r = {"code": res.get("code"), "message": res.get("reason")}
    return not code or (isinstance(r, dict) and r.get("code") == code)


SESSION_ENDED = re.compile(r"session\b.{0,40}\b(has ended|ended|not found|expired|is not active)|session_(ended|not_found|expired)", re.I)


def session_ended(res: Any) -> bool:
    """The driver says the session this call named is over (it ended it itself after its own idle limit)."""
    if not isinstance(res, dict):
        return False
    r = res.get("refusal")
    text = " ".join(str(x) for x in ((r.get("code"), r.get("message")) if isinstance(r, dict) else (r,)) + (res.get("code"), res.get("message"), res.get("error")) if x)
    return bool(SESSION_ENDED.search(text)) and (bool(r) or "code" in res or "error" in res)


def refusal_code(res: dict[str, Any]) -> str:
    """The code of a driver refusal ("refused" when it gave none)."""
    r = res.get("refusal")
    return str((r.get("code") if isinstance(r, dict) else None) or res.get("code") or "refused")


def off_space(st: dict[str, Any]) -> bool:
    """The driver's own report that it could not read a window because it is on another Space (or not resolvable)."""
    return bool(st.get("degraded")) and "ax_window_unresolved" in str(st.get("degraded_reason", "")) and not st.get("elements")


HOST_BUNDLE_ID = "dev.tavix.mac.computeruse"      # the helper app ("Vixi AI Computer Use") that macOS holds responsible for the driver
def sips_jpeg(raw: bytes, max_dim: int, quality: int) -> bytes | None:
    """PNG/JPEG bytes -> smaller JPEG with the macOS `sips` tool (stdlib only; None when it is not there)."""
    sips = "/usr/bin/sips"
    if not os.path.exists(sips):
        return _pil_jpeg(raw, max_dim, quality)
    with tempfile.TemporaryDirectory(prefix="vixi-shot-") as d:
        src, dst = Path(d) / "in", Path(d) / "out.jpg"
        src.write_bytes(raw)
        r = subprocess.run([sips, "-s", "format", "jpeg", "-s", "formatOptions", str(quality), "--resampleHeightWidthMax",
                            str(max_dim), str(src), "--out", str(dst)], capture_output=True, timeout=15)
        return dst.read_bytes() if r.returncode == 0 and dst.exists() else None


def _pil_jpeg(raw: bytes, max_dim: int, quality: int) -> bytes | None:
    """Windows / Linux (no sips): the same JPEG with Pillow (a dependency of the node off macOS). None when it is not installed."""
    try:
        import io
        from PIL import Image  # type: ignore[import-not-found]
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        im.thumbnail((max_dim, max_dim))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=quality)
        return buf.getvalue()
    except Exception:  # noqa: BLE001 - no Pillow or an unreadable picture: the caller keeps the original or drops it
        return None


def _pil_pixels(raw: bytes, side: int) -> bytes | None:
    try:
        import io
        from PIL import Image  # type: ignore[import-not-found]
        im = Image.open(io.BytesIO(raw)).convert("RGB")
        im.thumbnail((side, side))
        return im.tobytes()
    except Exception:  # noqa: BLE001
        return None


def fit_image(b64: str, width: Any = None, height: Any = None) -> dict[str, Any] | None:
    """One screenshot as {mime, data, width, height} that fits a device frame (None: could not be made to fit)."""
    try:
        raw = base64.b64decode(b64, validate=True)
    except ValueError:
        return None
    mime = "image/png" if raw[:4] == b"\x89PNG" else "image/jpeg"
    if len(b64) <= IMAGE_KEEP_PNG_B64:
        return {"mime": mime, "data": b64, "width": width, "height": height}
    for dim, q in ((1400, 70), (1100, 62), (800, 55)):
        jpg = sips_jpeg(raw, dim, q)
        if jpg:
            data = base64.b64encode(jpg).decode("ascii")
            if len(data) <= IMAGE_MAX_B64:
                return {"mime": "image/jpeg", "data": data, "width": None, "height": None}
    return {"mime": mime, "data": b64, "width": width, "height": height} if len(b64) <= IMAGE_MAX_B64 else None


def is_image(key: str, v: Any) -> bool:
    """A base64 picture: a known key, or any long string that starts like a PNG / JPEG (a driver key we do not know)."""
    return isinstance(v, str) and len(v) > 256 and (key in IMAGE_KEYS or (len(v) > 2000 and v[:5] in ("iVBOR", "/9j/4")))


def take_images(v: Any) -> tuple[Any, list[dict[str, Any]]]:
    """Window screenshots leave the text result and go back as `images[]` (never inline: keeps logs small and clean)."""
    found: list[dict[str, Any]] = []

    def walk(x: Any) -> Any:
        if isinstance(x, dict):
            out = {}
            for k, y in x.items():
                if is_image(k, y):
                    img = fit_image(y, x.get("screenshot_width"), x.get("screenshot_height"))
                    if img and len(found) < 2:
                        found.append(img)
                    out[k] = "<image attached>" if img else f"<image {len(y)} bytes, too large to send>"
                else:
                    out[k] = walk(y)
            return out
        if isinstance(x, list):
            return [walk(i) for i in x]
        return x
    return walk(v), found


# Roles that only structure the tree: shown only when they carry a label or value (a bare group says nothing to act on).
STRUCTURAL_ROLES = {"AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXUnknown", "AXToolbar", "AXWindow",
                    "AXList", "AXOutline", "AXTable", "AXColumn", "AXRow", "AXCell", "AXSplitter", "AXWebArea"}
MENU_ROLES = {"AXMenuBar", "AXMenuBarItem", "AXMenu", "AXMenuItem"}
CLICKABLE_ROLES = {"AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXLink", "AXTab",
                   "AXDisclosureTriangle", "AXSlider", "AXSwitch", "AXComboBox", "AXTextField", "AXSearchField", "AXCell", "AXRow", "AXTabButton"}
TEXT_INPUT_ROLES = {"AXTextArea", "AXTextField", "AXComboBox", "AXSearchField"}
LONG_TEXT_ROLES = {"AXTextArea", "AXTextField", "AXComboBox", "AXStaticText", "AXWebArea"}
VALUE_CAP, LONG_VALUE_CAP = 300, 4000
# Driver bookkeeping that tells the model nothing it can act on (routing diagnostics, counts it can read off the list).
STATE_NOISE = {"tree_markdown", "elements", "_note", "background_input", "elements_complete", "returned_element_count", "element_count",
               "total_element_count", "screenshot_frame_valid", "screenshot_scale", "screenshot_mime_type", "snapshot_id"}


def int_frame(f: Any) -> list[int] | None:
    """[x, y, w, h] in whole screen points. The driver spells a frame {x, y, w, h} (older/other sources: width/height)."""
    if isinstance(f, dict):
        w, h = f.get("w", f.get("width")), f.get("h", f.get("height"))
        if all(isinstance(v, (int, float)) for v in (f.get("x"), f.get("y"), w, h)):
            return [round(f["x"]), round(f["y"]), round(w), round(h)]
        return None
    if isinstance(f, (list, tuple)) and len(f) == 4:
        try:
            return [round(v) for v in f]
        except (TypeError, ValueError):
            return None
    return None


def split_menu_bar(elements: list[Any], include_menus: bool) -> tuple[list[dict[str, Any]], list[str], list[dict[str, Any]]]:
    """(window elements, top-level menu titles, menu items when asked for). The menu bar is the same on every read and was most of
    the list (99 of 146 elements in Calculator, with the person's "Recent Items" file names among them); the agent opens a
    menu by NAME (`invoke_menu` with a path), so by default only the titles come back."""
    content: list[dict[str, Any]] = []
    titles: list[str] = []
    items: list[dict[str, Any]] = []
    bar_depth: int | None = None
    skip_depth: int | None = None
    for e in elements:
        if not isinstance(e, dict):
            continue
        depth = e.get("depth") if isinstance(e.get("depth"), int) else None
        if bar_depth is not None and depth is not None and depth > bar_depth:
            if e.get("role") == "AXMenuBarItem" and depth == bar_depth + 1 and e.get("label"):
                titles.append(str(e["label"]))
                skip_depth = depth if str(e["label"]) == "Apple" else None       # the Apple menu is the system's, never shown
            elif include_menus and not (skip_depth is not None and depth > skip_depth):
                items.append(e)
            continue
        bar_depth = None
        if e.get("role") == "AXMenuBar" and depth is not None:
            bar_depth = depth
            continue
        content.append(e)
    return content, titles, items


def compact_element(e: dict[str, Any]) -> dict[str, Any] | None:
    role = str(e.get("role") or "")
    label, value = e.get("label") or e.get("title") or "", e.get("value")
    if role in STRUCTURAL_ROLES and not label and value in (None, ""):
        return None
    # The key is spelled like the parameter it feeds (`element_token`): a shorter "token" made the model look for another way in
    # and fall back to pixel clicks.
    out: dict[str, Any] = {"element_token": e.get("element_token") or e.get("element_index"), "role": role[2:] if role.startswith("AX") else role}
    if label and not (value not in (None, "") and str(label) == str(value)):       # a text area's label is often its own content
        out["label"] = str(label)[:200]
    if value not in (None, "") and not mentions_secret(e):
        cap = LONG_VALUE_CAP if role in LONG_TEXT_ROLES else VALUE_CAP
        v = str(value)
        out["value"] = v if len(v) <= cap else f"{v[:cap]}… (+{len(v) - cap} more characters)"
    for flag, on in (("focused", e.get("focused") is True), ("disabled", e.get("enabled") is False), ("selected", e.get("selected") is True)):
        if on:
            out[flag] = True
    fr = int_frame(e.get("frame"))
    if fr and fr[2] > 0 and fr[3] > 0:
        out["frame"] = fr
    return out


def compact_state(st: Any, limit: int = MAX_AFTER_ELEMENTS, include_menus: bool = False) -> dict[str, Any]:
    """The fresh element list that comes back with an action: what the agent needs to act again, nothing else. Terse keys,
    no structure-only nodes, the menu bar reduced to its titles, long text values capped (with how much was cut)."""
    if not isinstance(st, dict):
        return {}
    raw = st.get("elements") or []
    content, titles, items = split_menu_bar(raw, include_menus)
    in_sheet = sheet_tokens_of(content)
    in_web, scrolled_out = web_tokens(content)
    els = [c for c in (compact_element(e) for e in content) if c is not None and str(c.get("element_token")) not in scrolled_out]
    for c in els:
        if c.get("element_token") in in_sheet:
            c["sheet"] = True
    shown = els[:limit]
    out: dict[str, Any] = {"elements": shown, "total_elements": len(els)}
    if titles:
        out["menus"] = titles
    if include_menus and items:
        out["menu_items"] = [c for c in (compact_element(e) for e in items[:400]) if c is not None]
    for k in ("pid", "window_id", "window_bounds", "off_space", "new_windows", "closed_windows", "modal", "blocked_window"):
        if k in st:
            out[k] = st[k]
    if in_web:
        out["web_page"] = True
    if in_sheet:
        out["sheet_open"] = True
    notes = [n for n in (st.get("note"),
                         "This is a web page: typing is reported unverifiable, so check the picture; for a page, the browser tools "
                         "(user_browser_*) are more reliable than clicks here. Use get_window_state {query: \"text\"} to find an "
                         "element in a long page." if in_web else None,
                         "A sheet is open over this window and blocks the rest of it: act ONLY on the elements marked sheet:true "
                         "(set_value on its fields, click its buttons by token). A pop-up button (Where, File Format) is set with set_value and the "
                         "entry's name, for example Desktop." if in_sheet else None,
                         f"showing {len(shown)} of {len(els)} elements; call get_window_state for the rest" if len(els) > len(shown) else None) if n]
    if notes:
        out["note"] = " ".join(notes)
    return out


def strip_images(v: Any) -> tuple[Any, bool]:
    """Images are returned to the instance as `images[]`; never inline in a text result (keeps logs small and clean)."""
    changed = False
    if isinstance(v, dict):
        out = {}
        for k, x in v.items():
            if is_image(k, x):
                out[k] = f"<image {len(x)} bytes>"
                changed = True
            else:
                y, c = strip_images(x)
                out[k], changed = y, changed or c
        return out, changed
    if isinstance(v, list):
        items = [strip_images(x) for x in v]
        return [i[0] for i in items], any(i[1] for i in items)
    return v, False


def clean(v: Any, cap: int = 120) -> str:
    """One safe line: control, bidi and format characters removed, newlines shown as a symbol, length capped."""
    t = str(v)
    out = []
    for ch in t:
        cat = unicodedata.category(ch)
        if ch in "\n\r":
            out.append("⏎")
        elif cat in ("Cc", "Cf", "Zl", "Zp"):
            continue
        else:
            out.append(ch)
    t = "".join(out)
    return t if len(t) <= cap else t[:cap] + "…"


def text_field(k: str, v: str) -> str:
    """Typed text is shown in full up to 200 characters, then its total length and a hash of all of it."""
    h = hashlib.sha256(v.encode("utf-8", "replace")).hexdigest()[:10]
    shown = clean(v, 200)
    more = f" +{len(v) - 200} more characters" if len(v) > 200 else ""
    return f'{k}="{shown}"{more} ({len(v)} characters, sha256 {h})'


def describe(tool: str, args: dict[str, Any], target: str | None = None, element: str | None = None) -> str:
    """The text the approver sees. Every argument that will be forwarded is listed (nothing travels unseen), values are
    escaped and capped, typed text shows its full length and a hash. `target` and `element` come from the driver's own
    window and element lists, never from the call's arguments."""
    parts = []
    for k, v in args.items():
        if k == "session" or v is None:
            continue
        if isinstance(v, str) and k in ("text", "value"):
            parts.append(text_field(k, v))
        elif isinstance(v, (str, int, float, bool)):
            parts.append(f"{clean(k, 30)}={clean(v)}")
        else:
            parts.append(f"{clean(k, 30)}={clean(json.dumps(v, default=str), 120)}")
    line = f"{tool.replace('_', ' ')} {' '.join(parts)}".strip()
    if target:
        line += f" | app: {clean(target, 120)}"
    if element:
        line += f" | {element}"
    return line[:900]



def slim_window_state(res: dict[str, Any], limit: int, include_menus: bool = False) -> dict[str, Any]:
    """The driver sends the element tree twice (a list and a markdown copy): keep the list, compact, capped."""
    slim = {k: v for k, v in res.items() if k not in STATE_NOISE}
    if isinstance(slim.get("degraded_reason"), str) and len(slim["degraded_reason"]) > 300:
        slim["degraded_reason"] = slim["degraded_reason"][:300] + "…"
    compact = compact_state(res, limit, include_menus)
    slim["elements"], slim["total_elements"] = compact["elements"], compact["total_elements"]
    for k in ("menus", "menu_items", "note", "sheet_open", "web_page", "modal", "blocked_window"):
        if k in compact:
            slim[k] = compact[k]
    return slim


def _bmp_pixels(b64: str, side: int) -> bytes | None:
    """The picture as raw 24-bit pixel bytes at a small size (macOS `sips`): enough to tell whether two pictures differ."""
    sips = "/usr/bin/sips"
    if not os.path.exists(sips):
        try:
            return _pil_pixels(base64.b64decode(b64), side)
        except ValueError:
            return None
    try:
        raw = base64.b64decode(b64)
        with tempfile.TemporaryDirectory(prefix="vixi-diff-") as d:
            src, dst = Path(d) / "in", Path(d) / "out.bmp"
            src.write_bytes(raw)
            r = subprocess.run([sips, "-s", "format", "bmp", "--resampleHeightWidthMax", str(side), str(src), "--out", str(dst)],
                               capture_output=True, timeout=15)
            if r.returncode != 0 or not dst.exists():
                return None
            data = dst.read_bytes()
            return data[int.from_bytes(data[10:14], "little"):]
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def image_changed(before_b64: str | None, after_b64: str | None, side: int = 400) -> float | None:
    """Fraction of the picture (0..1) that differs between two pictures of the same window; None when it cannot be told (no picture, no
    converter). Used to say honestly that a drawing action changed nothing on the canvas."""
    if not before_b64 or not after_b64:
        return None
    a, b = _bmp_pixels(before_b64, side), _bmp_pixels(after_b64, side)
    if a is None or b is None or len(a) != len(b) or not a:
        return None
    step = 3
    diff = sum(1 for i in range(0, len(a) - 2, step) if abs(a[i] - b[i]) + abs(a[i + 1] - b[i + 1]) + abs(a[i + 2] - b[i + 2]) > 24)
    return diff / (len(a) // step)
