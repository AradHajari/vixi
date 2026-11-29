"""Live Send now / Stop / laptop-process scenarios inside a real Vixi instance container (feat/next-stop).

Runs as root with the image's sidecar python (/opt/hermes-cloud/venv/bin/python), in a container started by
stop-live-start.sh (HERMES_EDGE_URL=http://127.0.0.1:8799). This script IS the edge: a websocket server the sidecar's
tunnel dials. Through it, it (a) sends the app's requests the way the edge forwards them (``/v1/runs/{id}/interrupt``,
``/v1/runs/{id}/stop``, ``/hermes-cloud/background``, approval mode), so the sidecar's tunnel hooks run for real, and
(b) plays a paired laptop (HNP node "fake-mac": node.register, heartbeats, tool.invoke terminal runs the command in a
subprocess under /tmp/laptop, tool.cancel kills it). Chat turns go straight to the gateway's stream route.
Real gateway, real model, real processes. Writes /tmp/stop-live.json."""
import asyncio
import base64
import itertools
import json
import os
import signal
import sqlite3
import sys
import threading
import time
import urllib.request

from websockets.asyncio.server import serve

BASE = "http://127.0.0.1:8642"
KEY = [l.split("=", 1)[1].strip() for l in open("/opt/data/.env") if l.startswith("API_SERVER_KEY=")][0]
BANNER = "[VIXI BACKGROUND]"
DEV = "dev-fake-mac"
OUT = {}
LOOP = asyncio.new_event_loop()
EDGE = {"ws": None, "pending": {}, "procs": {}, "ids": itertools.count(1)}
LAPTOP = "/tmp/laptop"


# ---------------------------------------------------------------------------- fake edge + fake laptop
async def _send(frame):
    ws = EDGE["ws"]
    if ws is None:
        raise RuntimeError("tunnel not connected")
    await ws.send(json.dumps(frame))


async def _laptop_invoke(mid, p):
    cid, cmd = p.get("call_id"), (p.get("args") or {}).get("command", "")
    proc = await asyncio.create_subprocess_shell(cmd, cwd=LAPTOP, stdout=asyncio.subprocess.PIPE,
                                                 stderr=asyncio.subprocess.STDOUT, start_new_session=True,
                                                 env={**os.environ, "FAKE_LAPTOP": "1"})
    EDGE["procs"][cid] = proc
    out = b""
    try:
        while True:
            chunk = await proc.stdout.read(4096)
            if not chunk:
                break
            out += chunk
            await _send({"t": "hands", "from": DEV, "frame": {"jsonrpc": "2.0", "method": "tool.stream",
                                                               "params": {"call_id": cid, "stream": "stdout", "chunk": chunk.decode(errors="replace")}}})
        code = await proc.wait()
    finally:
        EDGE["procs"].pop(cid, None)
    cancelled = code is not None and code < 0
    await _send({"t": "hands", "from": DEV, "frame": {"jsonrpc": "2.0", "id": mid, "result": {
        "call_id": cid, "ok": True, "truncated": False,
        "result": {"exit_code": code, "stdout": out.decode(errors="replace")[-8000:], "stderr": "", "timed_out": False,
                   "cancelled": cancelled}}}})


async def _on_hands(frame):
    msg = frame.get("frame") or {}
    if isinstance(msg, dict) and msg.get("ch") == "hands":
        msg = msg.get("body") or {}
    m = msg.get("method")
    if m == "tool.invoke":
        asyncio.ensure_future(_laptop_invoke(msg.get("id"), msg.get("params") or {}))
    elif m == "tool.cancel":
        proc = EDGE["procs"].get((msg.get("params") or {}).get("call_id"))
        if proc is not None and proc.returncode is None:
            os.killpg(proc.pid, signal.SIGTERM)
        if msg.get("id") is not None:
            await _send({"t": "hands", "from": DEV, "frame": {"jsonrpc": "2.0", "id": msg["id"], "result": {"cancelled": True}}})


async def _register():
    await _send({"t": "hands", "from": DEV, "frame": {"jsonrpc": "2.0", "id": "reg", "method": "node.register", "params": {
        "node_id": DEV, "name": "fake-mac", "os": "macos", "version": "0.0-live",
        "caps": ["terminal", "file.read", "file.write", "file.list", "tool.cancel", "tool.stream"], "workspaces": [LAPTOP]}}})


async def _heartbeats():
    while True:
        await asyncio.sleep(8)
        if EDGE["ws"] is not None:
            try:
                await _send({"t": "hands", "from": DEV, "frame": {"jsonrpc": "2.0", "method": "node.heartbeat",
                                                                   "params": {"node_id": DEV, "running": list(EDGE["procs"])}}})
            except Exception:  # noqa: BLE001
                pass


async def _tunnel(ws):
    EDGE["ws"] = ws
    print("edge: tunnel connected", flush=True)
    await _register()
    try:
        async for raw in ws:
            f = json.loads(raw)
            t = f.get("t")
            if t == "ping":
                await _send({"t": "pong"})
            elif t == "hands":
                await _on_hands(f)
            elif t in ("res", "data", "end", "err"):
                st = EDGE["pending"].get(f.get("id"))
                if st is None:
                    continue
                if t == "res":
                    st["status"] = f.get("status")
                elif t == "data":
                    st["body"] += base64.b64decode(f["b64"])
                else:
                    if t == "err":
                        st["status"], st["body"] = 599, f.get("message", "").encode()
                    st["done"].set()
    finally:
        EDGE["ws"] = None


async def _edge_main(ready):
    os.makedirs(LAPTOP, exist_ok=True)
    async with serve(_tunnel, "127.0.0.1", 8799, max_size=32 * 1024 * 1024):
        asyncio.ensure_future(_heartbeats())
        ready.set()
        await asyncio.Future()


def edge(method, path, body=None, timeout=60):
    """A client request forwarded by the edge through the tunnel: (status, json)."""
    async def go():
        rid = f"r{next(EDGE['ids'])}"
        st = EDGE["pending"][rid] = {"status": None, "body": b"", "done": asyncio.Event()}
        frame = {"t": "req", "id": rid, "method": method, "path": path, "headers": {"content-type": "application/json"}}
        if body is not None:
            frame["body"] = base64.b64encode(json.dumps(body).encode()).decode()
        await _send(frame)
        try:
            await asyncio.wait_for(st["done"].wait(), timeout)
        finally:
            EDGE["pending"].pop(rid, None)
        try:
            return st["status"], json.loads(st["body"] or b"null")
        except ValueError:
            return st["status"], st["body"][:300].decode(errors="replace")
    return asyncio.run_coroutine_threadsafe(go(), LOOP).result(timeout + 5)


# ---------------------------------------------------------------------------- gateway helpers
def req(method, path, body=None, timeout=60):
    r = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                               headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        return json.loads(resp.read() or b"null")


def new_chat(title):
    d = req("POST", "/api/sessions", {"title": f"{title}-{int(time.time() * 1000) % 10**8}"})
    sid = d.get("session", d)["id"]
    edge("PUT", f"/hermes-cloud/sessions/{sid}/approval-mode", {"mode": "auto"})
    return sid


class Turn:
    def __init__(self):
        self.run_id, self.ended, self.events, self.t0, self.t_end = None, None, [], time.time(), None


def send(sid, text, on_event=None, timeout=400):
    """One user turn read to its end. ``on_event(turn, event, data)`` may act mid-turn."""
    t = Turn()
    r = urllib.request.Request(BASE + f"/api/sessions/{sid}/chat/stream", method="POST",
                               data=json.dumps({"message": text}).encode(),
                               headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json",
                                        "Accept": "text/event-stream"})
    ev = None
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        for line in resp:
            line = line.decode(errors="replace").rstrip("\n")
            if line.startswith("event:"):
                ev = line[6:].strip()
            elif line.startswith("data:"):
                try:
                    d = json.loads(line[5:])
                except ValueError:
                    continue
                name = ev or (d.get("type") if isinstance(d, dict) else None) or ""
                if isinstance(d, dict) and d.get("run_id") and not t.run_id:
                    t.run_id = d["run_id"]
                t.events.append((name, d))
                if name.startswith("run.") and name in ("run.completed", "run.failed", "run.cancelled"):
                    t.ended = name
                if on_event:
                    on_event(t, name, d)
    t.t_end = time.time()
    return t


def messages(sid):
    d = req("GET", f"/api/sessions/{sid}/messages?limit=200")
    return d.get("data") or d.get("messages") or []


def text_of(m):
    c = m.get("content")
    if isinstance(c, list):
        return " ".join(str(x.get("text", "")) for x in c if isinstance(x, dict))
    return str(c or "")


def notice_rows(sid):
    return [m for m in messages(sid) if m.get("role") == "user" and text_of(m).lstrip().startswith(BANNER)]


def assistant_text(sid):
    return "\n".join(text_of(m) for m in messages(sid) if m.get("role") == "assistant")


def tool_text(sid):
    return "\n".join(text_of(m) for m in messages(sid) if m.get("role") == "tool")


def run_active(sid):
    try:
        c = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
        row = c.execute("SELECT state FROM runs WHERE session=?", (sid,)).fetchone()
        return bool(row and row[0] in ("running", "waiting_for_approval"))
    except Exception:  # noqa: BLE001
        return False


def alive(needle, laptop=None):
    for d in os.listdir("/proc"):
        if not d.isdigit():
            continue
        try:
            cmd = open(f"/proc/{d}/cmdline", "rb").read().replace(b"\0", b" ").decode(errors="replace")
            st = open(f"/proc/{d}/stat").read().split(") ", 1)[1][:1]
            env = open(f"/proc/{d}/environ", "rb").read() if laptop is not None else b""
        except OSError:
            continue
        if needle in cmd and "stop-live" not in cmd and st != "Z":
            if laptop is None or (b"FAKE_LAPTOP=1" in env) == laptop:
                return True
    return False


def wait_for(fn, timeout, every=1.0):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(every)
    return None


def background():
    st, b = edge("GET", "/hermes-cloud/background")
    return b if st == 200 and isinstance(b, dict) else {}


def mine(sid, key):
    return [p for p in background().get(key) or [] if p.get("sessionId") == sid]


def record(name, ok, sid, **extra):
    OUT[name] = {"ok": bool(ok), "chat": sid, **extra}
    print(("PASS " if ok else "FAIL ") + name, json.dumps(extra, default=str)[:600], flush=True)


def interrupt_when(cond, path_verb, state, delay=2.0):
    """on_event: the first time ``cond(event, data)`` holds, wait ``delay`` s and POST /v1/runs/<id>/<verb> via the edge."""
    def on_event(t, ev, d):
        if "st" in state or not t.run_id or not cond(ev, d):
            return

        def fire():
            time.sleep(delay)
            state["at"] = time.time()
            state["st"], state["b"] = edge("POST", f"/v1/runs/{t.run_id}/{path_verb}", {})
            state["took"] = round(time.time() - state["at"], 2)
        state["st"] = None
        threading.Thread(target=fire, daemon=True).start()
    return on_event


def tool_started(name=None):
    return lambda ev, d: ev.startswith("tool.") and "start" in ev and (name is None or name in json.dumps(d))


# ---------------------------------------------------------------------------- scenarios
def a_sendnow_foreground():
    sid, state = new_chat("a"), {}
    t = send(sid, "Use the terminal tool in the FOREGROUND (not background) with timeout 300 to run exactly: "
                  "`for i in $(seq 1 30); do echo tick-$i; sleep 1; done; echo FG-DONE-A`. Then tell me the last line.",
             on_event=interrupt_when(tool_started("terminal"), "interrupt", state, delay=4))
    ended_after = round(t.t_end - state.get("at", t.t_end), 1)
    running = alive("FG-DONE-A")
    t0 = time.time()
    t2 = send(sid, "Reply with exactly NOW-A and nothing else.")
    answered = round(time.time() - t0, 1)
    got_now = "NOW-A" in assistant_text(sid)
    yielded = "yielded_to_background" in tool_text(sid)
    listed = [p for p in mine(sid, "processes") if "FG-DONE-A" in p.get("command", "")]
    notice = wait_for(lambda: any("FG-DONE-A" in text_of(m) for m in notice_rows(sid)) and not run_active(sid), 90, 2)
    record("a_sendnow_long_foreground_command", state.get("st") == 200 and running and yielded and got_now and notice
           and ended_after < 8, sid, interrupt=state.get("b"), interrupt_took_s=state.get("took"), turn_ended=t.ended,
           turn_end_after_interrupt_s=ended_after, kept_running=running, yielded=yielded, listed_running=bool(listed),
           next_answer_s=answered, next_ended=t2.ended, completion_notice=bool(notice),
           reply_after_notice=assistant_text(sid)[-200:])


def b_sendnow_writing():
    sid, state = new_chat("b"), {}
    t = send(sid, "Without using any tools, write a 900-word story about a lighthouse keeper named Ada.",
             on_event=interrupt_when(lambda ev, d: "delta" in ev, "interrupt", state, delay=3))
    partial = [text_of(m) for m in messages(sid) if m.get("role") == "assistant"]
    t2 = send(sid, "Reply with exactly NOW-B and nothing else.")
    record("b_sendnow_while_writing", state.get("st") == 200 and t.ended == "run.cancelled" and partial and partial[-1].strip()
           and "NOW-B" in assistant_text(sid), sid, interrupt=state.get("b"), turn_ended=t.ended,
           partial_chars=len(partial[-1]) if partial else 0, next_ended=t2.ended,
           turn_end_after_interrupt_s=round(t.t_end - state.get("at", t.t_end), 1))


def c_stop_closes_background():
    sid, state = new_chat("c"), {}
    send(sid, "Start these two shell commands in the background, each with notify_on_complete: `sleep 300; echo BG-ONE-C` and "
              "`sleep 301; echo BG-TWO-C`. Reply 'started' and nothing else.")
    two = wait_for(lambda: len([p for p in mine(sid, "processes") if "-C" in p.get("command", "")]) >= 2, 30)
    t = send(sid, "Run `sleep 40; echo FG-C` in the foreground terminal, then reply done.",
             on_event=interrupt_when(tool_started("terminal"), "stop", state, delay=3))
    gone = wait_for(lambda: not alive("BG-ONE-C") and not alive("BG-TWO-C"), 15)
    fin = wait_for(lambda: [p for p in mine(sid, "finished") if "-C" in p.get("command", "") and p.get("stoppedBy") == "user"]
                   if len([p for p in mine(sid, "finished") if p.get("stoppedBy") == "user" and "BG-" in p.get("command", "")]) >= 2 else None, 15)
    before = len(notice_rows(sid))
    time.sleep(12)
    record("c_stop_closes_both_background_processes", two and state.get("st") == 200 and gone and fin and len(notice_rows(sid)) == before == 0,
           sid, stop=state.get("b"), turn_ended=t.ended, both_killed=bool(gone),
           finished=[(p["command"][:30], p.get("stoppedBy")) for p in mine(sid, "finished")], notice_turns=len(notice_rows(sid)))


def d_agent_kill():
    sid = new_chat("d")
    send(sid, "Start `sleep 300; echo KILLME-D` in the background with notify_on_complete. Reply 'ok'.")
    wait_for(lambda: alive("KILLME-D"), 20)
    send(sid, "Kill that background process now with process_manage, then reply 'killed'.")
    fin = wait_for(lambda: [p for p in mine(sid, "finished") if "KILLME-D" in p.get("command", "")], 20)
    time.sleep(8)
    record("d_agent_kill_listed_stopped_by_vixi", fin and fin[0].get("stoppedBy") == "vixi" and not alive("KILLME-D")
           and not notice_rows(sid), sid, finished=fin, notice_turns=len(notice_rows(sid)))


def e_laptop_sendnow():
    sid, state = new_chat("e"), {}
    t = send(sid, "On my computer fake-mac, use node_run (timeout_s 300, not background) to run exactly "
                  "`for i in $(seq 1 25); do echo lap-$i; sleep 1; done; echo LAPTOP-DONE-E`, then tell me the last line.",
             on_event=interrupt_when(tool_started("node_run"), "interrupt", state, delay=4))
    running = alive("LAPTOP-DONE-E", laptop=True)
    listed = [p for p in mine(sid, "processes") if p.get("where") == "computer"]
    send(sid, "Reply with exactly NOW-E and nothing else.")
    notice = wait_for(lambda: any("LAPTOP-DONE-E" in text_of(m) for m in notice_rows(sid)) and not run_active(sid), 90, 2)
    fin = [p for p in mine(sid, "finished") if p.get("where") == "computer"]
    record("e_laptop_command_sendnow_keeps_running_and_notifies", state.get("st") == 200 and running and listed and notice
           and "NOW-E" in assistant_text(sid), sid, interrupt=state.get("b"), turn_ended=t.ended, kept_running=running,
           listed=listed, completion_notice=bool(notice), finished=fin, moved="moved_to_background" in tool_text(sid))


def f_laptop_survives_stop():
    sid, state = new_chat("f"), {}
    t = send(sid, "On my computer fake-mac, use node_run (timeout_s 300, not background) to run exactly "
                  "`sleep 200; echo LAPTOP-F`, then tell me what it printed.",
             on_event=interrupt_when(tool_started("node_run"), "stop", state, delay=4))
    time.sleep(4)
    survived = alive("LAPTOP-F", laptop=True)
    listed = [p for p in mine(sid, "processes") if p.get("where") == "computer" and "LAPTOP-F" in p.get("command", "")]
    stopped = None
    if listed:
        stopped = edge("POST", f"/hermes-cloud/background/{listed[0]['id']}/stop", {})
    gone = wait_for(lambda: not alive("LAPTOP-F", laptop=True), 15)
    fin = wait_for(lambda: [p for p in mine(sid, "finished") if "LAPTOP-F" in p.get("command", "")], 15)
    time.sleep(6)
    record("f_laptop_command_survives_turn_stop_then_person_stops_it", state.get("st") == 200 and survived and listed and gone
           and fin and fin[0].get("stoppedBy") == "user" and not notice_rows(sid), sid, stop=state.get("b"),
           turn_ended=t.ended, survived_stop=survived, listed=listed, chip_stop=stopped, finished=fin,
           notice_turns=len(notice_rows(sid)))


SCENARIOS = [a_sendnow_foreground, b_sendnow_writing, c_stop_closes_background, d_agent_kill, e_laptop_sendnow,
             f_laptop_survives_stop]

if __name__ == "__main__":
    ready = threading.Event()
    threading.Thread(target=lambda: LOOP.run_until_complete(_edge_main(ready)), daemon=True).start()
    ready.wait(10)
    if not wait_for(lambda: EDGE["ws"] is not None, 90):
        print("the sidecar never dialled the fake edge")
        sys.exit(2)
    time.sleep(2)
    only = sys.argv[1:]
    for fn in SCENARIOS:
        if only and fn.__name__ not in only:
            continue
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            OUT[fn.__name__] = {"ok": False, "error": repr(e)[:500]}
            print("ERROR", fn.__name__, repr(e)[:300], flush=True)
    json.dump(OUT, open("/tmp/stop-live.json", "w"), indent=1, default=str)
    print("SUMMARY", sum(1 for v in OUT.values() if v.get("ok")), "/", len(OUT))
