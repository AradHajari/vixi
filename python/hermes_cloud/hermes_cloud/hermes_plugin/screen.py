"""computer_use results -> what the model sees (docs: the Mac/Linux node returns window screenshots as `images[]`).

The node strips pictures out of its text result and sends them separately (small, JPEG when big). Here they become
upstream's multimodal tool result, ``{"_multimodal": True, "content": [text, image_url...], "text_summary": ...}``, the
same envelope ``user_browser_screenshot`` and vision_analyze use, so a vision model sees the window itself after
every action. The last picture is also saved under ``$HERMES_HOME/cache/screenshots`` and its path is in
``text_summary`` for providers that cannot take images in tool results. Stdlib only (runs inside the gateway).

Text contract (the chat UI parses it, packages/client/src/activity.ts parseToolResult): the result JSON is a text part
of its own, and ``text_summary`` (the only text upstream keeps for a reload) is one compact JSON line, the hint for the
model in its ``note``. ``json.dumps`` escapes newlines, so the first line of either is always the whole JSON.
``result.screenshot_file`` (``hermes-file:<id>``, set by the instance) is the stored copy of the last picture.
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import time
from pathlib import Path
from typing import Any

MAX_IMAGE_B64 = 900_000
MAX_IMAGES = 3
KEEP_SCREENSHOTS = 12


def _dir() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / "cache" / "screenshots"


def _save(raw: bytes, ext: str) -> str | None:
    try:
        d = _dir()
        d.mkdir(parents=True, exist_ok=True)
        path = d / f"computer-{int(time.time() * 1000)}.{ext}"
        path.write_bytes(raw)
        os.chmod(path, 0o600)
        for p in sorted(d.glob("computer-*"), key=lambda p: p.stat().st_mtime)[:-KEEP_SCREENSHOTS]:
            p.unlink(missing_ok=True)
        return str(path)
    except OSError:
        return None


def _dump(body: Any) -> str:
    """Compact JSON (no spaces after separators, real characters instead of \\u escapes): fewer tokens for the same result."""
    return json.dumps(body, separators=(",", ":"), ensure_ascii=False)


def computer_result(res: dict[str, Any]) -> dict[str, Any] | str:
    """Hands result of `computer.<action>` -> a JSON string, or the multimodal envelope when pictures came back."""
    node = res.get("result") if isinstance(res.get("result"), dict) else {}
    pictures = node.get("images") if res.get("ok") and isinstance(node.get("images"), list) else []
    text_node = {k: v for k, v in node.items() if k != "images"} if node else node
    body = {**{k: v for k, v in res.items() if k != "result"}, "result": text_node}
    good: list[tuple[str, str, bytes]] = []
    for img in pictures[:MAX_IMAGES]:
        if not isinstance(img, dict) or not isinstance(img.get("data"), str):
            continue
        mime, data = str(img.get("mime") or "image/png"), img["data"]
        if mime not in ("image/png", "image/jpeg") or len(data) > MAX_IMAGE_B64:
            continue
        try:
            good.append((mime, data, base64.b64decode(data, validate=True)))
        except (binascii.Error, ValueError):
            continue
    if not good:
        return _dump(body)
    path = _save(good[-1][2], "png" if good[-1][0] == "image/png" else "jpg")
    note = (f"window screenshot saved to {path}; use vision_analyze on it if you cannot see the image"
            if path else "window screenshot omitted")
    return {
        "_multimodal": True,
        "content": [{"type": "text", "text": _dump(body)},
                    {"type": "text", "text": "The attached image is the window as it is now: look at it. Element frames are "
                                             "[x, y, width, height] in screen points; act with the token of what you see."},
                    *({"type": "image_url", "image_url": {"url": f"data:{m};base64,{d}"}} for m, d, _ in good)],
        "text_summary": _dump({**body, "note": note}),
        "meta": {"path": path, "images": len(good), "native_vision": True, "node": res.get("node")},
    }
