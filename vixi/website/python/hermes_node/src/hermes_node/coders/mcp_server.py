"""Vixi MCP server for coding agents: `vixi-node mcp-coder --run <run dir>` (stdio, newline JSON-RPC 2.0, MCP 2025-06-18).

The coding agent (Claude Code, Codex, OpenCode, ACP agents) starts it as one of its own MCP servers. It talks to Vixi only through
files in the run dir and the node's local control socket, so it needs nothing from the run host's memory:
  ask_parent   -> <dir>/mcp-out.jsonl {"type":"question"}; blocks until <dir>/answers/<id>.json (written by the run host)
  tell_parent  -> <dir>/mcp-out.jsonl {"type":"progress"}
  vixi_browser -> local op `browser.invoke` (Safari or the Vixi Chrome window, whichever the node uses)
  vixi_computer-> local op `computer.invoke`
Stdlib only and no package imports beyond this file: the agent waits for it to start.
"""

from __future__ import annotations

import json
import os
import socket
import sys
import time
import uuid
from typing import Any

PROTOCOL = "2025-06-18"
KNOWN = ("2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07")
NO_ANSWER = "No answer yet. Continue with your best judgment, state the assumption in your final report."
BROWSER_ACTIONS = ("tabs", "open", "navigate", "snapshot", "text", "find", "click", "type", "press", "select", "form_input", "hover",
                   "scroll", "drag", "wait", "screenshot", "evaluate", "console", "errors", "network", "dialog", "upload", "downloads",
                   "pdf", "close", "activate", "window", "tab_action", "storage", "emulate", "dom")


def tools(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [
        {"name": "ask_parent", "description": "Ask Vixi (the user's assistant that delegated this task) a question only the user can answer, "
         "and wait for the answer. Use it instead of stopping to ask in text. Returns the answer text.",
         "inputSchema": {"type": "object", "properties": {"question": {"type": "string"}, "options": {"type": "array", "items": {"type": "string"},
                         "description": "Short choices, when the answer is one of a few"}, "wait_s": {"type": "integer", "default": 900}},
                         "required": ["question"]}},
        {"name": "tell_parent", "description": "Tell Vixi about a milestone (not every step). Does not wait.",
         "inputSchema": {"type": "object", "properties": {"message": {"type": "string"}}, "required": ["message"]}},
    ]
    if cfg.get("browser"):
        out.append({"name": "vixi_browser", "description": "Use the user's browser on this computer through Vixi (real sign-ins). Actions: "
                    + ", ".join(BROWSER_ACTIONS) + ". Typical flow: open {url} -> snapshot (refs) -> click/type {tab, ref, text} -> screenshot. "
                    "args are the action's arguments, e.g. {\"url\": \"https://...\"} or {\"tab\": \"vc1\", \"ref\": \"e12\"}.",
                    "inputSchema": {"type": "object", "properties": {"action": {"type": "string", "enum": list(BROWSER_ACTIONS)},
                                    "args": {"type": "object"}}, "required": ["action"]}})
    if cfg.get("computer"):
        out.append({"name": "vixi_computer", "description": "Control a desktop app on this computer through Vixi (accessibility first). "
                    "Actions include list_apps, get_window_state {app}, click {app, element_index | x,y}, type_text {app, text}, press_key "
                    "{app, key}, scroll, launch_app, screenshot. Risky actions may need the user's approval.",
                    "inputSchema": {"type": "object", "properties": {"action": {"type": "string"}, "args": {"type": "object"}},
                                    "required": ["action"]}})
    return out


def _append(path: str, obj: dict[str, Any]) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, (json.dumps(obj, separators=(",", ":")) + "\n").encode())
    finally:
        os.close(fd)


def local_call(home: str, op: str, timeout: float, **fields: Any) -> dict[str, Any]:
    """One request to the node's control socket (same protocol as local_api.call_local, without asyncio)."""
    tok = open(os.path.join(home, "control.token")).read().strip()
    ep = os.path.join(home, "node.endpoint")
    if os.path.isfile(ep):
        e = json.load(open(ep))
        s = socket.create_connection((e["host"], int(e["port"])), timeout=timeout)
    else:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(timeout)
        s.connect(os.path.join(home, "node.sock"))
    try:
        s.sendall((json.dumps({"id": 1, "op": op, "token": tok, **fields}) + "\n").encode())
        buf = b""
        while not buf.endswith(b"\n"):
            chunk = s.recv(1 << 20)
            if not chunk:
                break
            buf += chunk
        return json.loads(buf or b"{}")
    finally:
        s.close()


def _content(result: Any) -> list[dict[str, Any]]:
    """A tool result as MCP content: every {mime: image/*, data: b64} becomes an image block, the rest stays JSON text."""
    images: list[dict[str, Any]] = []

    def strip(v: Any) -> Any:
        if isinstance(v, dict):
            if str(v.get("mime") or v.get("mimeType") or "").startswith("image/") and isinstance(v.get("data"), str):
                images.append({"type": "image", "data": v["data"], "mimeType": v.get("mime") or v.get("mimeType")})
                return {k: x for k, x in v.items() if k != "data"} | {"image": len(images)}
            return {k: strip(x) for k, x in v.items()}
        if isinstance(v, list):
            return [strip(x) for x in v]
        return v
    text = strip(result)
    return [{"type": "text", "text": text if isinstance(text, str) else json.dumps(text, ensure_ascii=False)[:100_000]}, *images]


class Server:
    def __init__(self, run_dir: str):
        self.dir = os.path.abspath(run_dir)
        try:
            self.cfg = json.load(open(os.path.join(self.dir, "vixi.json")))
        except (OSError, ValueError):
            self.cfg = {}

    def call(self, name: str, a: dict[str, Any]) -> tuple[list[dict[str, Any]], bool]:
        out = os.path.join(self.dir, "mcp-out.jsonl")
        if name == "ask_parent":
            q = str(a.get("question") or "").strip()
            if not q:
                return [{"type": "text", "text": "question is required"}], True
            qid = "q" + uuid.uuid4().hex[:10]
            opts = [str(o)[:200] for o in a.get("options") or [] if isinstance(o, (str, int, float))][:10]
            _append(out, {"type": "question", "id": qid, "text": q[:4000], **({"options": opts} if opts else {})})
            wait = a.get("wait_s")
            deadline = time.time() + (float(wait) if isinstance(wait, (int, float)) and 0 < wait <= 3600 else 900.0)
            ans = os.path.join(self.dir, "answers", qid + ".json")
            while time.time() < deadline:
                if os.path.exists(ans):
                    try:
                        return [{"type": "text", "text": str(json.load(open(ans)).get("text") or "")}], False
                    except ValueError:
                        pass        # being written: next poll
                time.sleep(0.3)
            _append(out, {"type": "question.expired", "id": qid})
            return [{"type": "text", "text": NO_ANSWER}], False
        if name == "tell_parent":
            _append(out, {"type": "progress", "text": str(a.get("message") or "")[:2000]})
            return [{"type": "text", "text": "Sent."}], False
        if name in ("vixi_browser", "vixi_computer") and self.cfg.get("browser" if name == "vixi_browser" else "computer"):
            action, args = a.get("action"), a.get("args") if isinstance(a.get("args"), dict) else {}
            if not isinstance(action, str) or not action:
                return [{"type": "text", "text": "action is required"}], True
            fields: dict[str, Any] = {"action": action, "args": args, "timeout_s": 60}
            if name == "vixi_computer":
                fields["approval_mode"] = self.cfg.get("approval_mode") or "smart"
            try:
                r = local_call(str(self.cfg.get("home") or ""), "browser.invoke" if name == "vixi_browser" else "computer.invoke", 120.0, **fields)
            except (OSError, ValueError) as e:
                return [{"type": "text", "text": f"Vixi on this computer is not reachable ({type(e).__name__}). Is the Vixi AI app running?"}], True
            if not r.get("ok"):
                return [{"type": "text", "text": str(r.get("error") or "failed") + (f" ({r['code']})" if r.get("code") else "")}], True
            return _content(r.get("result")), False
        return [{"type": "text", "text": f"unknown tool {name}"}], True

    def handle(self, m: dict[str, Any]) -> dict[str, Any] | None:
        method, mid, p = m.get("method"), m.get("id"), m.get("params") or {}
        if "id" not in m:
            return None          # notifications (initialized, cancelled): nothing to answer
        if method == "initialize":
            want = p.get("protocolVersion")
            return {"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": want if want in KNOWN else PROTOCOL,
                    "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "vixi", "title": "Vixi", "version": "1"},
                    "instructions": "Vixi delegated this task. ask_parent for decisions only the user can make; tell_parent for milestones."}}
        if method == "ping":
            return {"jsonrpc": "2.0", "id": mid, "result": {}}
        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": mid, "result": {"tools": tools(self.cfg)}}
        if method == "tools/call":
            content, err = self.call(str(p.get("name") or ""), p.get("arguments") or {})
            return {"jsonrpc": "2.0", "id": mid, "result": {"content": content, "isError": err}}
        if method in ("resources/list", "prompts/list"):
            return {"jsonrpc": "2.0", "id": mid, "result": {method.split("/")[0]: []}}
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}


def serve(run_dir: str, inp: Any = None, out: Any = None) -> int:
    import threading
    srv, inp, out = Server(run_dir), inp or sys.stdin, out or sys.stdout
    lock = threading.Lock()

    def answer(m: dict[str, Any]) -> None:
        try:
            r = srv.handle(m)
        except Exception as e:  # noqa: BLE001 - one bad call never ends the server
            r = {"jsonrpc": "2.0", "id": m.get("id"), "error": {"code": -32603, "message": f"{type(e).__name__}: {str(e)[:200]}"}}
        if r is not None:
            with lock:
                out.write(json.dumps(r, separators=(",", ":")) + "\n")
                out.flush()
    for line in inp:
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if isinstance(m, dict):
            # a blocking ask_parent must not hold up ping or a second call: each call answers on its own thread
            if m.get("method") == "tools/call":
                threading.Thread(target=answer, args=(m,), daemon=True).start()
            else:
                answer(m)
    return 0


def main(argv: list[str]) -> int:
    if "--run" not in argv or argv.index("--run") + 1 >= len(argv):
        print("usage: vixi-node mcp-coder --run <run dir>", file=sys.stderr)
        return 2
    return serve(argv[argv.index("--run") + 1])
