#!/usr/bin/env python3
"""A fake cua-driver for tests: `serve` makes the socket file and waits, `mcp` speaks newline JSON-RPC, `call` prints JSON.
Events are appended to $FAKE_LOG ("start", "initialize"); $FAKE_NO_MCP makes `mcp` exit like an old driver."""
import json, os, sys, threading, time

log = os.environ.get("FAKE_LOG")


def note(x):
    if log:
        with open(log, "a") as f:
            f.write(x + "\n")


argv = sys.argv[1:]
cmd = argv[0] if argv else ""
sock = argv[argv.index("--socket") + 1] if "--socket" in argv else None
if cmd == "serve":
    open(sock, "w").close()
    time.sleep(120)
elif cmd == "call":
    note("call")
    if argv[1] == "bad":
        print("tool turned down")
    else:
        print(json.dumps({"ok": True, "tool": argv[1]}))
elif cmd == "mcp":
    if os.environ.get("FAKE_NO_MCP"):
        sys.exit(2)
    note("start")
    out_lock = threading.Lock()

    def send(m):
        with out_lock:
            sys.stdout.write(json.dumps(m) + "\n")
            sys.stdout.flush()

    def tool(rid, name, args):
        if name == "sleep":
            time.sleep(args.get("s", 1))
        if name == "crash":
            os._exit(1)
        if name == "rpcerr":
            return send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": "Missing required integer field: pid"}})
        if name == "bad":
            return send({"jsonrpc": "2.0", "id": rid, "result": {"isError": True, "content": [{"type": "text", "text": "tool  turned\ndown"}]}})
        if name == "image":
            return send({"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": json.dumps({"ok": True})},
                                                                              {"type": "image", "data": "QUJD", "mimeType": "image/png"}]}})
        send({"jsonrpc": "2.0", "id": rid, "result": {"structuredContent": {"ok": True, "tool": name, "args": args}, "content": []}})

    for line in sys.stdin:
        m = json.loads(line)
        meth, rid = m.get("method"), m.get("id")
        if meth == "initialize":
            note("initialize")
            send({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": "2025-06-18", "capabilities": {}}})
        elif meth == "tools/list":
            send({"jsonrpc": "2.0", "id": rid, "result": {"tools": [{"name": "click"}]}})
        elif meth == "ping":
            if not os.environ.get("FAKE_DEAF"):
                send({"jsonrpc": "2.0", "id": rid, "result": {}})
        elif meth == "tools/call":
            p = m["params"]
            if p["name"] == "hang":
                os.environ["FAKE_DEAF"] = "1"      # never answers, never pings back
                continue
            threading.Thread(target=tool, args=(rid, p["name"], p["arguments"]), daemon=True).start()
