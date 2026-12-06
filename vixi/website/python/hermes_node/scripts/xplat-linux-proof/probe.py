"""Record real cua-driver 0.38 Linux answers (tests/fixtures/cua_linux_recorded.json came from this) over bare `mcp` (stdlib only). Usage: probe.py <driver> <outdir>"""
import json, os, subprocess, sys, time, threading, queue

DRV, OUT = sys.argv[1], sys.argv[2]
TOOLS = ["start_session", "end_session", "list_apps", "list_windows", "get_window_state", "get_accessibility_tree", "zoom", "verify_state",
         "check_permissions", "get_session", "get_screen_size", "launch_app", "click", "double_click", "right_click", "scroll", "type_text",
         "press_key", "hotkey", "set_value", "invoke_menu", "health_report", "run_steps", "bring_to_front", "move_cursor", "set_agent_cursor_motion"]

def short(o, d=0):
    if isinstance(o, dict):
        return {k: (f"<{len(v)} chars>" if isinstance(v, str) and len(v) > 400 else short(v, d+1)) for k, v in o.items()}
    if isinstance(o, list):
        return [short(x, d+1) for x in o[:80]]
    return o

def manifest(apps_lines, tools=TOOLS):
    m = ["version: 3", "expires_after: 8h", "idle_timeout: 30m", "", "allow:", "  tools:", *[f"    - {t}" for t in tools], "", "resources:"]
    m += apps_lines or ["  apps: []"]
    m += ["", "  desktop:", "    display: true", ""]
    return "\n".join(m)

class M:
    def __init__(self, argv, env):
        self.p = subprocess.Popen(argv, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(os.path.join(OUT, "stderr.log"), "ab"))
        self.q, self.n = queue.Queue(), 0
        threading.Thread(target=self._r, daemon=True).start()
    def _r(self):
        for line in self.p.stdout:
            try: self.q.put(json.loads(line))
            except ValueError: pass
        self.q.put(None)
    def req(self, method, params, t=30):
        self.n += 1; rid = self.n
        self.p.stdin.write((json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}) + "\n").encode()); self.p.stdin.flush()
        end = time.time() + t
        while time.time() < end:
            try: m = self.q.get(timeout=max(0.1, end - time.time()))
            except queue.Empty: break
            if m is None: return {"_closed": True}
            if m.get("id") == rid: return m
        return {"_timeout": True}
    def note(self, method, params=None):
        self.p.stdin.write((json.dumps({"jsonrpc": "2.0", "method": method, **({"params": params} if params else {})}) + "\n").encode()); self.p.stdin.flush()
    def call(self, tool, args, t=30):
        return self.req("tools/call", {"name": tool, "arguments": args}, t)
    def close(self):
        try: self.p.stdin.close(); self.p.wait(5)
        except Exception: self.p.kill()

def run(label, apps_lines, script):
    mp = os.path.join(OUT, f"manifest-{label}.yaml"); open(mp, "w").write(manifest(apps_lines))
    argv = [DRV, "mcp"]
    env = {**os.environ, "CUA_DRIVER_PERMISSION_MODE": "bounded", "CUA_DRIVER_CAPABILITY_MANIFEST_FILE": mp, "CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED": "1",
           "CUA_DRIVER_RS_TELEMETRY_ENABLED": "0", "CUA_DRIVER_RS_UPDATE_CHECK": "0"}
    m = M(argv, env); rec = {"argv": argv}
    rec["initialize"] = short(m.req("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "probe", "version": "1"}}, 20))
    m.note("notifications/initialized")
    tl = m.req("tools/list", {}, 20)
    rec["tool_names"] = sorted(t["name"] for t in (tl.get("result") or {}).get("tools", []))
    rec["tools_schema"] = {t["name"]: t.get("inputSchema") for t in (tl.get("result") or {}).get("tools", []) if t["name"] in ("launch_app", "hotkey", "press_key", "type_text", "list_apps", "health_report", "set_value", "click")}
    calls = []
    ctx = {}
    for name, args in script:
        if callable(args): args = args(ctx)
        if args is None: continue
        r = m.call(name, args, 40)
        res = r.get("result") or {}
        sc = res.get("structuredContent")
        if name == "list_apps" and isinstance(sc, dict):
            for a in sc.get("apps", []):
                if "mousepad" in json.dumps(a).lower(): ctx["pid"] = a.get("pid") or ctx.get("pid")
        if name == "launch_app" and isinstance(sc, dict) and sc.get("pid"): ctx["pid"] = sc["pid"]
        if name == "list_windows" and isinstance(sc, dict):
            for w in sc.get("windows", []):
                if w.get("pid") == ctx.get("pid"): ctx["wid"] = w.get("window_id")
        if name == "get_window_state" and isinstance(sc, dict):
            for e in sc.get("elements") or []:
                if isinstance(e, dict) and "text" in str(e.get("role", "")).lower() and e.get("element_token"):
                    ctx["tok"] = e["element_token"]
        calls.append({"tool": name, "args": args, "isError": res.get("isError"), "error": r.get("error"),
                      "structured": short(sc), "text": [short(c.get("text")) if c.get("type") == "text" else {"type": c.get("type"), "mime": c.get("mimeType"), "len": len(c.get("data") or "")} for c in res.get("content") or []][:3],
                      "flags": {k: v for k, v in r.items() if k.startswith("_")}})
    rec["calls"] = calls
    m.close()
    json.dump(rec, open(os.path.join(OUT, f"rec-{label}.json"), "w"), indent=1, default=str)
    print(label, "done", [(c["tool"], bool(c["isError"])) for c in calls], flush=True)

S = "probe"
base = [("health_report", {}), ("start_session", {"session": S}), ("check_permissions", {"session": S}), ("list_apps", {"session": S}),
        ("launch_app", {"session": S, "name": "mousepad"}), ("list_windows", {"session": S}),
        ("get_window_state", lambda c: {"session": S, "pid": c.get("pid"), "window_id": c.get("wid"), "full_output": True} if c.get("wid") else None),
        ("type_text", lambda c: {"session": S, "pid": c.get("pid"), "window_id": c.get("wid"), "text": "hello"} if c.get("wid") else None),
        ("hotkey", lambda c: {"session": S, "pid": c.get("pid"), "window_id": c.get("wid"), "keys": ["ctrl", "a"]} if c.get("wid") else None),
        ("get_window_state", lambda c: {"session": S, "pid": c.get("pid"), "window_id": c.get("wid"), "full_output": True} if c.get("wid") else None),
        ("set_value", lambda c: {"session": S, "pid": c.get("pid"), "window_id": c.get("wid"), "element_token": c["tok"], "value": "set by probe"} if c.get("tok") else None),
        ("press_key", lambda c: {"session": S, "pid": c.get("pid"), "window_id": c.get("wid"), "key": "end"} if c.get("wid") else None),
        ("run_steps", lambda c: {"session": S, "steps": [{"tool": "press_key", "args": {"pid": c.get("pid"), "window_id": c.get("wid"), "key": "home"}}]} if c.get("wid") else None),
        ("end_session", {"session": S})]
mode = sys.argv[3] if len(sys.argv) > 3 else "all"
if mode in ("all", "bundle"):
    run("bundle", ["  apps:", '    - bundle_id: "org.xfce.mousepad"', "      launch: true", "      windows: all", "      terminate: driver_launched"], base)
if mode in ("all", "exe"):
    run("exe", ["  apps:", '    - executable: "/usr/bin/mousepad"', "      launch: true", "      windows: all", "      terminate: driver_launched"], base)
if mode in ("all", "none"):
    run("none", None, base[:7])
