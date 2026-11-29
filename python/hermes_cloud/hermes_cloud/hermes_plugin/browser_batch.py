"""``user_browser_batch`` and the GIF export of ``user_browser_record`` (docs/BROWSER-PARITY.md).

**Batch** runs several user_browser_* steps in one call (fewer model turns). It never bypasses a safeguard: before EVERY step it
asks the same pre-tool hook a lone call would go through (``approvals._pre_tool_call``: Vixi's own app, the purchase guard, the
chat's approval mode and Auto keys). A step that would show an approval card, or that is refused, ends the batch BEFORE it
runs and the result says so, so the model runs that one step on its own (the card appears), then carries on. Each step also
passes the tool layer's own backstops (``browser.handler``). By default the batch stops at the first failed step.

**Record export** pulls the frames the browser kept (``browser.record``) one by one and assembles an animated GIF with
Pillow (in the gateway's venv): a red ring marks each click. Without Pillow the frames are saved as numbered JPEGs.
Stdlib otherwise.
"""
from __future__ import annotations

import base64
import binascii
import io
import json
import os
import time
from pathlib import Path
from typing import Any, Callable

MAX_STEPS = 15
BUDGET_S = 150.0
RESULT_CHARS = 24_000      # the whole batch result
STEP_CHARS = 700           # a read step that is not the last one
LAST_CHARS = 14_000        # the last step may be a full snapshot / text
PREFIX = "user_browser_"
FRAME_MS, LAST_FRAME_MS = 900, 2000


def _clip(v: Any, n: int) -> Any:
    """Strings cut to n characters (with a note), recursively; numbers and structure kept."""
    if isinstance(v, str):
        return v if len(v) <= n else v[:n] + f"… (+{len(v) - n} characters)"
    if isinstance(v, dict):
        return {k: _clip(x, n) for k, x in v.items()}
    if isinstance(v, list):
        return [_clip(x, n) for x in v[:60]] + ([f"… (+{len(v) - 60} more)"] if len(v) > 60 else [])
    return v


def _name(step: dict[str, Any]) -> str | None:
    t = str(step.get("tool") or step.get("name") or "").strip()
    if not t:
        return None
    return t if t.startswith(PREFIX) else PREFIX + t


def parse_steps(params: dict[str, Any], schemas: dict[str, Any]) -> tuple[list[tuple[str, dict[str, Any]]] | None, str | None]:
    """[(tool_name, args)] with the batch's `tab` / `browser` filled in, or (None, why)."""
    steps = params.get("steps")
    if not isinstance(steps, list) or not steps:
        return None, 'steps is required: [{"tool": "click", "ref": "e3"}, {"tool": "type", "ref": "e5", "text": "hi"}, ...]'
    if len(steps) > MAX_STEPS:
        return None, f"at most {MAX_STEPS} steps per batch; split it"
    defaults = {k: params[k] for k in ("tab", "browser") if params.get(k) not in (None, "")}
    out: list[tuple[str, dict[str, Any]]] = []
    for i, s in enumerate(steps):
        if not isinstance(s, dict):
            return None, f"step {i} must be an object like {{\"tool\": \"click\", \"ref\": \"e3\"}}"
        name = _name(s)
        if name is None or name not in schemas:
            return None, f"step {i}: unknown tool {s.get('tool')!r} (use the short name, e.g. click, type, press, scroll, wait, snapshot)"
        if name in (PREFIX + "batch",):
            return None, f"step {i}: a batch cannot contain a batch"
        args = {k: v for k, v in s.items() if k not in ("tool", "name")}
        if name == PREFIX + "record" and args.get("action") == "export":
            return None, f"step {i}: export the recording with its own user_browser_record call"
        for k, v in defaults.items():
            args.setdefault(k, v)
        out.append((name, args))
    return out, None


def _gate(name: str, args: dict[str, Any], kwargs: dict[str, Any], acting: frozenset[str]) -> str | None:
    """None = the step may run; else the reason it must be run on its own (approval card, refusal)."""
    try:
        from . import approvals  # noqa: PLC0415 - circular at import time (approvals imports browser)
        verdict = approvals._pre_tool_call(tool_name=name, session_id=kwargs.get("session_id"), args=args,
                                           task_id=str(kwargs.get("task_id") or ""))
    except Exception:  # noqa: BLE001 - an acting step with no answer from the check fails closed
        return "the approval check could not run" if name in acting else None
    if verdict is None:
        return None
    msg = verdict.get("message") if isinstance(verdict, dict) else None
    return str(msg)[:600] if msg else "it needs the user's approval or is refused"


def run(params: dict[str, Any], kwargs: dict[str, Any], *, schemas: dict[str, Any], acting: frozenset[str],
        call: Callable[[str], Callable[..., Any]], clock: Callable[[], float] = time.monotonic) -> Any:
    steps, err = parse_steps(params, schemas)
    if steps is None:
        return json.dumps({"ok": False, "error": {"code": "invalid", "message": err}})
    stop_on_error = params.get("stop_on_error") is not False
    started = clock()
    done: list[dict[str, Any]] = []
    stopped: dict[str, Any] | None = None
    last_raw: Any = None
    for i, (name, args) in enumerate(steps):
        short = name[len(PREFIX):]
        if clock() - started > BUDGET_S:
            stopped = {"at": i, "tool": short, "why": "time_budget", "message": f"{int(BUDGET_S)} s used: send the rest as another batch"}
            break
        why = _gate(name, args, kwargs, acting)
        if why:
            stopped = {"at": i, "tool": short, "why": "needs_approval",
                       "message": f"{why} Nothing of this step ran. Run it yourself as {name} (the approval card appears if the chat needs one), "
                                  "then send the remaining steps as a new batch."}
            break
        raw = call(name)(dict(args), **kwargs)
        last_raw = raw
        data: Any = raw
        if isinstance(raw, dict) and raw.get("_multimodal"):
            data = {"ok": True, "result": {"image": "screenshot taken" + ("" if i == len(steps) - 1 else
                                                                           " (images are shown only when the screenshot is the LAST step)")}}
        elif isinstance(raw, str):
            try:
                data = json.loads(raw)
            except ValueError:
                data = {"ok": True, "result": {"text": raw}}
        ok = not (isinstance(data, dict) and data.get("ok") is False)
        last = i == len(steps) - 1
        row: dict[str, Any] = {"i": i, "tool": short, "ok": ok}
        if isinstance(data, dict):
            cap = LAST_CHARS if last else STEP_CHARS
            inner = data.get("result")
            if ok:
                row["result"] = _clip(inner if isinstance(inner, dict) else {k: v for k, v in data.items() if k not in ("ok", "node", "node_id")}, cap)
            else:   # the single call's error and its hint (next step) ride along
                err = data.get("error") or (inner.get("error") if isinstance(inner, dict) else None)
                row["error"] = _clip(err, cap)
                for k in ("hint", "connect", "vixi_site_blocked"):
                    if data.get(k):
                        row[k] = _clip(data[k], 600)
        done.append(row)
        if not ok and stop_on_error:
            stopped = {"at": i, "tool": short, "why": "error", "message": "the step failed; later steps did not run. Fix it, then send the rest as a new batch."}
            break
    all_ok = stopped is None and all(r["ok"] for r in done)
    out: dict[str, Any] = {"ok": all_ok, "done": len(done), "of": len(steps), "steps": done}
    if stopped:
        out["stopped"] = stopped
        out["remaining"] = [{"tool": n[len(PREFIX):], **a} for n, a in steps[len(done):]][:MAX_STEPS]
    text = json.dumps(out, ensure_ascii=False)
    if len(text) > RESULT_CHARS:
        for r in done:
            if "result" in r:
                r["result"] = _clip(r["result"], 300)
        text = json.dumps(out, ensure_ascii=False)[:RESULT_CHARS]
    # A screenshot as the last step is shown (the batch summary rides along as text).
    if isinstance(last_raw, dict) and last_raw.get("_multimodal") and stopped is None and done and done[-1]["tool"] == "screenshot":
        content = list(last_raw.get("content") or [])
        return {**last_raw, "content": [{"type": "text", "text": text}] + content, "text_summary": text[:2000] + "\n" + str(last_raw.get("text_summary") or "")}
    return text


# ------------------------------------------------------------------------------------------------ record export
def _pil():
    try:
        from PIL import Image, ImageDraw  # noqa: PLC0415 - in the gateway's venv (upstream vision); optional
        return Image, ImageDraw
    except Exception:  # noqa: BLE001
        return None


def _recordings_dir() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / "workspaces" / "browser-recordings"


def assemble(frames: list[dict[str, Any]], out_dir: Path, stamp: int) -> dict[str, Any]:
    """frames: [{data (base64 jpeg), width, height, vw, vh, tool, click?}] -> a GIF (Pillow) or numbered JPEGs. Never raises."""
    out_dir.mkdir(parents=True, exist_ok=True)
    raws: list[bytes] = []
    for f in frames:
        try:
            raws.append(base64.b64decode(str(f.get("data") or ""), validate=True))
        except (binascii.Error, ValueError):
            raws.append(b"")
    pil = _pil()
    if pil is None or not any(raws):
        series = out_dir / f"rec-{stamp}"
        series.mkdir(parents=True, exist_ok=True)
        paths = []
        for i, r in enumerate(raws):
            if r:
                p = series / f"frame-{i:02d}.jpg"
                p.write_bytes(r)
                paths.append(str(p))
        return {"frames": len(paths), "dir": str(series), "files": paths[:60],
                "note": "Pillow is not available here, so the frames are saved as numbered JPEGs (no animation)."}
    Image, Draw = pil
    imgs = []
    for f, r in zip(frames, raws):
        if not r:
            continue
        try:
            im = Image.open(io.BytesIO(r)).convert("RGB")
        except Exception:  # noqa: BLE001
            continue
        w, h = im.size
        dr = Draw.Draw(im, "RGBA")
        c = f.get("click")
        if isinstance(c, dict) and f.get("vw") and f.get("vh"):
            cx, cy = float(c["x"]) * w / float(f["vw"]), float(c["y"]) * h / float(f["vh"])
            rad = max(10, w // 40)
            dr.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=(255, 59, 48, 255), width=max(2, w // 200), fill=(255, 59, 48, 70))
            dr.ellipse([cx - 3, cy - 3, cx + 3, cy + 3], fill=(255, 59, 48, 255))
        label = str(f.get("tool") or "")
        if label:
            dr.rectangle([0, h - 18, min(w, 12 + 7 * len(label)), h], fill=(0, 0, 0, 150))
            dr.text((6, h - 15), label, fill=(255, 255, 255, 255))
        imgs.append(im)
    if not imgs:
        return {"frames": 0, "note": "the browser returned no usable frames"}
    size = imgs[0].size
    imgs = [i if i.size == size else i.resize(size) for i in imgs]
    pal = [i.convert("P", palette=Image.ADAPTIVE, colors=128) for i in imgs]
    path = out_dir / f"rec-{stamp}.gif"
    dur = [FRAME_MS] * len(pal)
    dur[-1] = LAST_FRAME_MS
    pal[0].save(path, save_all=True, append_images=pal[1:], duration=dur, loop=0, optimize=True, disposal=1)
    return {"frames": len(pal), "path": str(path), "bytes": path.stat().st_size, "width": size[0], "height": size[1],
            "seconds": round(sum(dur) / 1000, 1)}


def export(params: dict[str, Any], browser_action: Callable[..., dict[str, Any]], clock: Callable[[], float] = time.time) -> dict[str, Any]:
    """Pull every frame of the tab's recording and assemble it. ``browser_action(tool, body)`` is client.browser_action."""
    base = {k: params[k] for k in ("tab", "browser", "session_id") if params.get(k) not in (None, "")}
    st = browser_action("record", {**base, "action": "stop"})
    if not isinstance(st, dict) or not st.get("ok"):
        return st if isinstance(st, dict) else {"ok": False, "error": {"code": "agent_error", "message": "no answer"}}
    n = int((st.get("result") or {}).get("frames") or 0)
    if n < 1:
        return {"ok": False, "error": {"code": "invalid", "message": "the recording has no frames: call user_browser_record action=start, act, then export"}}
    frames: list[dict[str, Any]] = []
    for i in range(n):
        r = browser_action("record", {**base, "action": "frame", "index": i})
        if not isinstance(r, dict) or not r.get("ok"):
            return r if isinstance(r, dict) else {"ok": False, "error": {"code": "agent_error", "message": "no answer"}}
        frames.append(r.get("result") or {})
    try:
        info = assemble(frames, _recordings_dir(), int(clock() * 1000))
    except OSError as exc:
        return {"ok": False, "error": {"code": "save_failed", "message": f"Could not save the recording: {exc}"}}
    browser_action("record", {**base, "action": "clear"})
    info["note"] = info.get("note") or "Saved in your workspace: send it to the user as a file (share_file) if they asked for it."
    return {"ok": True, "result": info}
