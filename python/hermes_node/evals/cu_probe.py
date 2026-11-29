#!/usr/bin/env python3
"""Computer use v2: raw background-capability probe of the bundled cua-driver on THIS Mac (docs/COMPUTER-USE-V2.md §Verification).

Talks to the installed node's private driver daemon (`cua-driver call --socket .../cua.sock`, the helper's TCC identity) and checks after
EVERY action that the user's desktop was not touched: same frontmost app, real cursor where it was, clipboard change count unchanged.
It answers one question per capability: does it work in the background with zero interference on driver vX?

usage: python3 -I cu_probe.py [--only calc,textedit,web] [--out DIR]
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

SUP = Path.home() / "Library/Application Support/Tavix/node/computer"
DRV = SUP / "cua-driver/cua-driver"
SOCK = SUP / "cua.sock"
HERE = Path(__file__).resolve().parent

JXA = ('ObjC.import("AppKit"); var w=$.NSWorkspace.sharedWorkspace.frontmostApplication; var p=$.NSEvent.mouseLocation;'
       'JSON.stringify({front: w.bundleIdentifier.js, x: Math.round(p.x), y: Math.round(p.y), clip: $.NSPasteboard.generalPasteboard.changeCount})')


def desk() -> dict[str, Any]:
    out = subprocess.run(["osascript", "-l", "JavaScript", "-e", JXA], capture_output=True, text=True, timeout=10).stdout
    return json.loads(out)


class _Mcp:
    """One `cua-driver mcp` stdio link to the node's daemon, like the node's own (snapshots and tokens live per link)."""
    def __init__(self) -> None:
        env = {**os.environ, "CUA_DRIVER_EMBEDDED": "1", "CUA_DRIVER_HOST_BUNDLE_ID": "dev.tavix.mac.computeruse"}
        self.p = subprocess.Popen([str(DRV), "mcp", "--embedded", "--host-bundle-id", "dev.tavix.mac.computeruse", "--socket", str(SOCK)],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env, bufsize=1)
        self.n = 0
        self.req("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "cu-probe", "version": "1"}})
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")

    def req(self, method: str, params: dict[str, Any]) -> Any:
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("driver link closed")
            m = json.loads(line)
            if m.get("id") == self.n:
                return m.get("result") if "result" in m else {"isError": True, "content": [{"type": "text", "text": json.dumps(m.get("error"))}]}


_LINK: _Mcp | None = None


def call(tool: str, **args: Any) -> dict[str, Any]:
    global _LINK
    if _LINK is None:
        _LINK = _Mcp()
    r = _LINK.req("tools/call", {"name": tool, "arguments": args})
    if not isinstance(r, dict):
        return {}
    text = next((str(c.get("text") or "") for c in r.get("content") or [] if c.get("type") == "text"), "")
    if r.get("isError"):
        sc = r.get("structuredContent") or {}
        return {"status": "refused", "refusal": {"code": sc.get("code") or "error", "message": text[:300]}}
    if isinstance(r.get("structuredContent"), dict):
        return r["structuredContent"]
    try:
        v = json.loads(text)
        return v if isinstance(v, dict) else {"text": text}
    except ValueError:
        return {"text": text[:500]}


class Probe:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    def act(self, name: str, tool: str, **args: Any) -> dict[str, Any]:
        """One action with the desktop read before and after. touched = the user's front app, Space, cursor or clipboard changed."""
        b = desk()
        b["space"] = space()
        t0 = time.monotonic()
        res = call(tool, **args)
        ms = int((time.monotonic() - t0) * 1000)
        a = desk()
        a["space"] = space()
        touched = ([f"space:{b['space']}->{a['space']}"] if a["space"] != b["space"] else []) + ([f"front:{b['front']}->{a['front']}"] if a["front"] != b["front"] else []) + (["clip"] if a["clip"] != b["clip"] else []) + \
            (["cursor"] if abs(a["x"] - b["x"]) + abs(a["y"] - b["y"]) > 2 else [])
        refused = isinstance(res, dict) and (res.get("status") == "refused" or bool(res.get("refusal")))
        row = {"probe": name, "tool": tool, "ms": ms, "refused": refused, "touched": touched,
               "code": (res.get("refusal") or {}).get("code") if refused else None, "effect": res.get("effect") if isinstance(res, dict) else None}
        if refused:
            row["msg"] = str((res.get("refusal") or {}).get("message", ""))[:200]
        self.rows.append(row)
        print(json.dumps(row), flush=True)
        return res


def space() -> Any:
    """The Space the user is looking at (the driver's list_windows reports it; reading it changes nothing)."""
    return call("list_windows", pid=os.getpid()).get("current_space_id")


def els(st: dict[str, Any]) -> list[dict[str, Any]]:
    return [e for e in st.get("elements") or [] if isinstance(e, dict)]


def find(st: dict[str, Any], label: str, role: str | None = None) -> dict[str, Any] | None:
    for e in els(st):
        lab = str(e.get("label") or e.get("title") or e.get("description") or "")
        if lab.lower() == label.lower() and (role is None or e.get("role") == role):
            return e
    return None


def windows(pid: int) -> list[dict[str, Any]]:
    return [w for w in call("list_windows", pid=pid).get("windows") or [] if w.get("pid") == pid]


def main_window(pid: int, tries: int = 20) -> dict[str, Any] | None:
    for _ in range(tries):
        ws = [w for w in windows(pid) if (w.get("bounds") or w.get("frame") or {}).get("width", 100) > 50]
        if ws:
            return ws[0]
        time.sleep(0.4)
    return None


def state(pid: int, wid: int, shot: bool = False, tries: int = 12) -> dict[str, Any]:
    """A window's tree; a window that just opened has an empty tree for a moment: read again until it has elements."""
    for _ in range(tries):
        st = _state(pid, wid, shot)
        if els(st):
            return st
        time.sleep(0.4)
    return st


def _state(pid: int, wid: int, shot: bool) -> dict[str, Any]:
    return call("get_window_state", pid=pid, window_id=wid, tree_format="elements", **({} if shot else {"include_screenshot": False}))


def quit_app(bundle: str) -> None:
    subprocess.run(["osascript", "-e", f'tell application id "{bundle}" to quit saving no'], capture_output=True, timeout=20)


# ------------------------------------------------------------------ probes
def probe_calc(p: Probe) -> None:
    quit_app("com.apple.calculator")
    time.sleep(1)
    r = p.act("calc", "launch_app", bundle_id="com.apple.calculator")
    pid = r["pid"]
    w = main_window(pid)
    assert w, "no calculator window"
    st = state(pid, w["window_id"])
    for key in ("7", "Multiply", "6", "Equals"):
        e = find(st, key) or find(st, {"Multiply": "×", "Equals": "="}.get(key, key))
        if not e:
            print(json.dumps({"probe": "calc", "missing": key, "labels": [x.get("label") for x in els(st)][:40]}))
            return
        p.act("calc", "click", pid=pid, window_id=w["window_id"], element_token=e["element_token"])
    st = state(pid, w["window_id"])
    shown = [str(e.get("value") or e.get("label") or "") for e in els(st) if e.get("role") == "AXStaticText"]
    print(json.dumps({"probe": "calc", "display": shown[:4], "ok": any("42" in s for s in shown)}))
    quit_app("com.apple.calculator")


def probe_textedit(p: Probe, folder: Path) -> None:
    quit_app("com.apple.TextEdit")
    time.sleep(1)
    r = p.act("textedit", "launch_app", bundle_id="com.apple.TextEdit")
    pid = r["pid"]
    time.sleep(1.5)
    p.act("textedit", "invoke_menu", pid=pid, path=["File", "New"])
    time.sleep(1)
    w = next((w for w in windows(pid) if "Untitled" in str(w.get("title"))), None)
    if not w:
        print(json.dumps({"probe": "textedit", "error": "no Untitled window", "windows": windows(pid)}))
        return
    wid = w["window_id"]
    st = state(pid, wid)
    area = next((e for e in els(st) if e.get("role") == "AXTextArea"), None)
    p.act("textedit", "type_text", pid=pid, window_id=wid, text="hello from vixi in the background", **({"element_token": area["element_token"]} if area else {}))
    r = p.act("textedit", "invoke_menu", pid=pid, window_id=wid, path=["File", "Save"])
    if (r.get("refusal") or {}).get("code") or r.get("status") == "refused":
        p.act("textedit", "hotkey", pid=pid, window_id=wid, keys=["cmd", "s"], delivery_mode="foreground")
    time.sleep(1.2)
    st = state(pid, wid)
    rows = [(e.get("element_index"), e.get("role"), e.get("label") or e.get("title"), e.get("value"), e.get("parent_index")) for e in els(st)]
    sheet = next((e for e in els(st) if e.get("role") == "AXSheet"), None)
    print(json.dumps({"probe": "textedit", "has_sheet": bool(sheet), "windows": [(x.get("window_id"), x.get("title")) for x in windows(pid)]}))
    print(json.dumps({"probe": "textedit", "rows": [r for r in rows if r[1] in ("AXSheet", "AXTextField", "AXButton", "AXPopUpButton", "AXComboBox")][:30]}))
    if not sheet:
        return
    target = f"cu2-probe-{int(time.time())}"
    name = next((e for e in els(st) if e.get("role") == "AXTextField" and e.get("value") and "untitled" in str(e.get("value")).lower()), None) \
        or next((e for e in els(st) if e.get("role") == "AXTextField"), None)
    if name:
        p.act("textedit", "set_value", pid=pid, window_id=wid, element_token=name["element_token"], value=str(folder / target))
    time.sleep(0.5)
    st3 = state(pid, wid)
    print(json.dumps({"probe": "textedit", "name_now": next((e.get("value") for e in els(st3) if e.get("role") == "AXTextField"), None)}))
    save = find(st3, "Save", "AXButton")
    if save:
        r = p.act("textedit", "click", pid=pid, window_id=wid, element_token=save["element_token"])
        if r.get("status") == "refused":
            p.act("textedit", "click", pid=pid, window_id=wid, element_token=save["element_token"], delivery_mode="foreground")
    time.sleep(1.5)
    st4 = state(pid, wid)
    print(json.dumps({"probe": "textedit", "sheet_after": any(e.get("role") == "AXSheet" for e in els(st4)), "title": next((x.get("title") for x in windows(pid) if x.get("window_id") == wid), None)}))
    saved = sorted(x.name for x in folder.iterdir())
    anywhere = list(Path.home().glob(f"Documents/{target}*")) + list(Path.home().glob(f"Desktop/{target}*"))
    print(json.dumps({"probe": "textedit", "saved_in_folder": saved, "saved_elsewhere": [str(x) for x in anywhere], "ok": bool(saved)}))
    for x in anywhere:
        if x.name.startswith("cu2-probe-"):
            x.unlink()
    quit_app("com.apple.TextEdit")


def probe_web(p: Probe) -> None:
    page = HERE / "fixtures" / "cu_probe_page.html"
    subprocess.run(["open", "-g", "-a", "Google Chrome", page.as_uri()], check=True)
    time.sleep(2.5)
    apps = call("list_apps").get("apps") or []
    pid = next((a["pid"] for a in apps if a.get("bundle_id") == "com.google.Chrome" and a.get("running")), None)
    if not pid:
        print(json.dumps({"probe": "web", "error": "chrome not running"}))
        return
    w = next((w for w in windows(pid) if "cu-probe" in str(w.get("title"))), None)
    if not w:
        print(json.dumps({"probe": "web", "error": "probe tab not found", "titles": [x.get("title") for x in windows(pid)]}))
        return
    wid = w["window_id"]
    st = state(pid, wid, shot=True)
    sw, sh = st.get("screenshot_width") or 0, st.get("screenshot_height") or 0
    print(json.dumps({"probe": "web", "shot": [sw, sh], "keys": sorted(k for k in st.keys() if "shot" in k or "scale" in k)}))

    def title() -> str:
        return next((str(x.get("title")) for x in windows(pid) if x.get("window_id") == wid), "")

    # the page's target box fills the top-left quarter of the viewport, the canvas the bottom half (see the fixture)
    bx, by = int(sw * 0.25), int(sh * 0.35)
    p.act("web", "right_click", pid=pid, window_id=wid, x=bx, y=by)
    time.sleep(0.5)
    print(json.dumps({"probe": "web", "after_right_click": title()}))
    p.act("web", "click", pid=pid, window_id=wid, x=bx, y=by)
    time.sleep(0.5)
    print(json.dumps({"probe": "web", "after_left_click": title()}))
    cy = int(sh * 0.8)
    p.act("web", "drag", pid=pid, window_id=wid, from_x=int(sw * 0.2), from_y=cy, to_x=int(sw * 0.7), to_y=cy)
    time.sleep(0.5)
    print(json.dumps({"probe": "web", "after_drag": title()}))
    p.act("web", "scroll", pid=pid, window_id=wid, x=bx, y=by, direction="down", amount=3)
    time.sleep(0.5)
    print(json.dumps({"probe": "web", "after_scroll": title()}))
    p.act("web", "hotkey", pid=pid, window_id=wid, keys=["cmd", "w"])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="calc,textedit,web")
    a = ap.parse_args()
    p = Probe()
    print(json.dumps({"driver": subprocess.run([str(DRV), "--version"], capture_output=True, text=True).stdout.strip(), "desk": desk()}))
    folder = Path(tempfile.mkdtemp(prefix="cu2-probe-"))
    for name in [x for x in a.only.split(",") if x]:
        try:
            {"calc": probe_calc, "textedit": lambda pp: probe_textedit(pp, folder), "web": probe_web}[name](p)
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"probe": name, "harness_error": f"{type(e).__name__}: {e}"}))
    bad = [r for r in p.rows if r["touched"]]
    print(json.dumps({"summary": {"actions": len(p.rows), "touched_user": len(bad), "refused": sum(r["refused"] for r in p.rows)}}))
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
