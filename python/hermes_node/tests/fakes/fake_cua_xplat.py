#!/usr/bin/env python3
"""A fake Windows/Linux cua-driver: bare `mcp` (no serve, no socket), answers from a fixture ($FAKE_FIXTURE: tests/fixtures/cua_windows.json
"answers", or the recorded tests/fixtures/cua_linux_recorded.json "calls"). Every call and the authorization env go to $FAKE_LOG as JSON
lines. Input tools without delivery_mode:"foreground" answer background_unavailable when $FAKE_BG_REFUSE names them (comma list)."""
import json, os, sys

fx = json.load(open(os.environ["FAKE_FIXTURE"]))
answers = dict(fx.get("answers") or {})
for c in fx.get("calls") or []:           # a recording: the last answer of each tool that did not fail (the second window read has "hello")
    if not c["isError"]:
        answers[c["tool"]] = c["structuredContent"]
answers.update(json.loads(os.environ.get("FAKE_ANSWERS") or "{}"))     # per-test overrides; {"isError": true, ...} answers as a refusal
refuse = {t for t in os.environ.get("FAKE_BG_REFUSE", "").split(",") if t}
bg = fx.get("background_refused") or next((c["structuredContent"] for c in fx.get("calls") or [] if c["tool"] == "hotkey" and c["isError"]), {})


def _png(w=48, h=48):
    import base64, struct, zlib
    raw = b"".join(b"\x00" + bytes((x * 5 + y * 3) % 256 for x in range(w * 3)) for y in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return base64.b64encode(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")).decode()


PNG = _png()


def log(x):
    if os.environ.get("FAKE_LOG"):
        with open(os.environ["FAKE_LOG"], "a") as f:
            f.write(json.dumps(x) + "\n")


VERSION = os.environ.get("FAKE_VERSION", "0.44.0")     # the shapes are 0.38's recording; the version is what the node pins now
if sys.argv[1:2] == ["serve"]:
    # the daemon: holds its socket (a plain file here) until it is stopped; every link is its own `mcp --socket` process below
    log({"start": sys.argv[1:], "env": {k: v for k, v in os.environ.items() if k.startswith(("CUA_DRIVER", "DISPLAY", "VIXI_DESK"))}})
    if os.environ.get("FAKE_NO_DAEMON"):
        print("error: unrecognized subcommand 'serve'" if os.environ["FAKE_NO_DAEMON"] == "1" else "Error: fake daemon refuses", file=sys.stderr)
        sys.exit(2)
    sock = sys.argv[sys.argv.index("--socket") + 1]
    open(sock, "w").close()
    import signal, time
    signal.signal(signal.SIGTERM, lambda *_: (os.path.exists(sock) and os.unlink(sock), sys.exit(0)))
    parent = os.getppid()
    while os.getppid() == parent:        # never outlive the test that started it (the real daemon is stopped by the node)
        time.sleep(0.5)
    if os.path.exists(sock):
        os.unlink(sock)
if sys.argv[1:2] != ["mcp"] or (len(sys.argv) > 2 and sys.argv[2:3] != ["--socket"]):
    print("fake: only `mcp`, `mcp --socket S` and `serve --socket S`", file=sys.stderr)
    sys.exit(2)
log({"start": sys.argv[1:], "env": {k: v for k, v in os.environ.items() if k.startswith("CUA_DRIVER")}})
for line in sys.stdin:
    m = json.loads(line)
    rid, method = m.get("id"), m.get("method")
    if rid is None:
        continue
    if method == "initialize":
        res = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "fake-xplat", "version": VERSION}}
    elif method == "tools/list":
        res = {"tools": [{"name": n} for n in (fx.get("tool_names") or answers)]}
    elif method == "ping":
        res = {}
    else:
        name, args = m["params"]["name"], m["params"].get("arguments") or {}
        log({"tool": name, "args": args})
        if name in refuse and args.get("delivery_mode") != "foreground":
            res = {"isError": True, "structuredContent": bg, "content": [{"type": "text", "text": "Background delivery is not available"}]}
        else:
            sc = answers.get(name, {"ok": True})
            if name == "health_report" and isinstance(sc, dict):
                sc = json.loads(json.dumps(sc).replace('"0.38.0"', json.dumps(VERSION)).replace("cua-driver 0.38.0", f"cua-driver {VERSION}"))
            if isinstance(sc, dict) and sc.get("isError"):
                res = {"isError": True, "structuredContent": sc["structuredContent"], "content": [{"type": "text", "text": sc.get("text", "refused")}]}
                sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": rid, "result": res}) + "\n")
                sys.stdout.flush()
                continue
            content = [{"type": "text", "text": json.dumps(sc)}]
            if name == "get_window_state":
                content.append({"type": "image", "data": PNG, "mimeType": "image/png"})
            res = {"structuredContent": sc, "content": content}
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": rid, "result": res}) + "\n")
    sys.stdout.flush()
