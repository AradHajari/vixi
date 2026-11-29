"""Live background-process scenarios inside a real Vixi instance container (run as root with the image's python).

Every scenario is a real chat: real gateway, real model, real processes. User turns are sent the way the sidecar sends
them (POST /api/sessions/{id}/chat/stream); notice turns are started by the plugin through the sidecar socket.
Writes /tmp/bg-live.json (transcripts + verdicts)."""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request

BASE = "http://127.0.0.1:8642"
KEY = [l.split("=", 1)[1].strip() for l in open("/opt/data/.env") if l.startswith("API_SERVER_KEY=")][0]
BANNER = "[VIXI BACKGROUND]"
OUT = {}
LOCK = threading.Lock()


def req(method, path, body=None, timeout=60):
    r = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                               headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        return json.loads(resp.read() or b"null")


def new_chat(title):
    d = req("POST", "/api/sessions", {"title": f"{title}-{int(time.time()*1000) % 10**8}"})
    s = d.get("session", d)
    return s["id"]


def send(sid, text, timeout=400):
    """One user turn; returns (seconds, tool names seen in the stream)."""
    t0 = time.time()
    r = urllib.request.Request(BASE + f"/api/sessions/{sid}/chat/stream", method="POST",
                               data=json.dumps({"message": text}).encode(),
                               headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json",
                                        "Accept": "text/event-stream"})
    tools, raw = [], b""
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        for line in resp:
            raw += line
            if line.startswith(b"data:") and b'"tool' in line:
                try:
                    d = json.loads(line[5:])
                    n = d.get("tool_name") or d.get("name") or (d.get("tool") or {}).get("name")
                    if n:
                        tools.append(n)
                except ValueError:
                    pass
    return round(time.time() - t0, 1), tools


def messages(sid):
    d = req("GET", f"/api/sessions/{sid}/messages?limit=200")
    rows = d.get("data") or d.get("messages") or []
    return rows


def text_of(m):
    c = m.get("content")
    if isinstance(c, list):
        return " ".join(str(x.get("text", "")) for x in c if isinstance(x, dict))
    return str(c or "")


def notice_rows(sid):
    return [m for m in messages(sid) if m.get("role") == "user" and text_of(m).lstrip().startswith(BANNER)]


def wait_notice(sid, n=1, timeout=180):
    end = time.time() + timeout
    while time.time() < end:
        rows = notice_rows(sid)
        if len(rows) >= n:
            # and the assistant answered after it
            ms = messages(sid)
            idx = max(i for i, m in enumerate(ms) if m.get("role") == "user" and text_of(m).lstrip().startswith(BANNER))
            if any(m.get("role") == "assistant" and text_of(m).strip() for m in ms[idx + 1:]) and not run_active(sid):
                return True
        time.sleep(2)
    return False


def run_active(sid):
    try:
        import sqlite3
        c = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
        row = c.execute("SELECT state FROM runs WHERE session=?", (sid,)).fetchone()
        return bool(row and row[0] in ("running", "waiting_for_approval"))
    except Exception:
        return False


def transcript(sid):
    out = []
    for m in messages(sid):
        t = text_of(m)
        tc = m.get("tool_calls")
        names = []
        if isinstance(tc, list):
            for c in tc:
                f = (c or {}).get("function") or {}
                names.append(f"{f.get('name')}({(f.get('arguments') or '')[:160]})")
        out.append({"role": m.get("role"), "kind": m.get("display_kind"), "text": t[:700], "tools": names})
    return out


def alive(needle):
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                cmd = open(f"/proc/{d}/cmdline", "rb").read().replace(b"\0", b" ").decode(errors="replace")
                st = open(f"/proc/{d}/stat").read().split(") ", 1)[1][:1]
            except OSError:
                continue
            if needle in cmd and "live_driver" not in cmd and st != "Z":
                return True
    return False


def record(name, ok, sid, **extra):
    with LOCK:
        OUT[name] = {"ok": bool(ok), "chat": sid, **extra, "transcript": transcript(sid)}
    print(("PASS " if ok else "FAIL ") + name, json.dumps(extra)[:300], flush=True)


def all_text(sid, after_notice=False):
    ms = messages(sid)
    return "\n".join(text_of(m) for m in ms if m.get("role") == "assistant")


def tool_results(sid):
    return "\n".join(text_of(m) for m in messages(sid) if m.get("role") == "tool")


# ---------------------------------------------------------------------------- scenarios
def s1_explicit():
    sid = new_chat("s1")
    secs, _ = send(sid, "Run the shell command `sleep 20; echo BUILD-OK-123` in the background with a notification when "
                        "it finishes. Do not wait for it: reply with one short line right away.")
    got = wait_notice(sid, 1, 150)
    txt = all_text(sid)
    record("s1_explicit_background_notice", secs < 20 and got and "BUILD-OK-123" in txt, sid, first_turn_s=secs,
           notice_turn=got)


def s2_auto_background():
    sid = new_chat("s2")
    secs, _ = send(sid, "Run this exact command in the foreground (not background) with timeout=10: "
                        "`sleep 30; echo SLOW-DONE-7`. Then reply with one line saying what happened.")
    tr = tool_results(sid)
    moved = "yielded_to_background" in tr and "moved_to_background_after_s" in tr
    got = wait_notice(sid, 1, 150)
    txt = all_text(sid)
    record("s2_auto_background_on_timeout", moved and secs < 30 and got and "SLOW-DONE-7" in (txt + tool_results(sid)), sid,
           first_turn_s=secs, moved=moved, notice_turn=got)


def s3_keep_working():
    sid = new_chat("s3")
    secs, _ = send(sid, "Start `sleep 25; echo DATA-READY-9 > /tmp/bgdata.txt; echo wrote` in the background with a "
                        "notification. While it runs, do not wait: write a 4-line poem about rivers to /tmp/poem.txt now. "
                        "When the background job finishes, read /tmp/bgdata.txt and tell me exactly what it contains.")
    poem = os.path.exists("/tmp/poem.txt")
    got = wait_notice(sid, 1, 180)
    ms = messages(sid)
    idx = max((i for i, m in enumerate(ms) if m.get("role") == "user" and text_of(m).lstrip().startswith(BANNER)), default=-1)
    after = "\n".join(text_of(m) for m in ms[idx + 1:]) if idx >= 0 else ""
    # either reacted mid-turn (notice in a tool result) or in the notice turn
    reacted = "DATA-READY-9" in after or ("background_notice" in tool_results(sid) and "DATA-READY-9" in all_text(sid))
    record("s3_keeps_working_then_reacts", poem and secs < 25 and reacted, sid, first_turn_s=secs, poem_written=poem,
           notice_turn=got)


def s4_blocked_wait():
    sid = new_chat("s4")
    secs, _ = send(sid, "Run `sleep 12; echo ANSWER=42` in the background. I need the number it prints before you can "
                        "answer, so wait for it to finish (use process_manage wait), then tell me the number.")
    time.sleep(15)
    n = len(notice_rows(sid))
    txt = all_text(sid)
    record("s4_blocked_agent_waits_then_continues", "42" in txt and n == 0, sid, turn_s=secs, extra_notice_turns=n)


def s5_watch_and_agent_stop():
    sid = new_chat("s5")
    secs, _ = send(sid, "Start a fake server in the background: `sleep 8; echo SERVER READY on 9999; sleep 300` "
                        "and ask to be notified when it prints 'SERVER READY'. Then reply 'waiting'.")
    got = wait_notice(sid, 1, 120)
    txt = all_text(sid)
    record("s5_watch_pattern_fires", got and "9999" in (txt + "\n".join(text_of(m) for m in notice_rows(sid))), sid,
           first_turn_s=secs)
    before = len(notice_rows(sid))
    send(sid, "Stop the fake server now.")
    time.sleep(12)
    still = alive("SERVER READY on 9999")
    record("s7_stop_by_agent", not still and len(notice_rows(sid)) == before, sid, still_running=still)


def s6_failure():
    sid = new_chat("s6")
    send(sid, "Run `sleep 6; echo oops-disk-full >&2; exit 7` in the background with a notification. Reply 'ok' now.")
    got = wait_notice(sid, 1, 120)
    nt = "\n".join(text_of(m) for m in notice_rows(sid))
    txt = all_text(sid)
    record("s6_failure_exit_code_reported", got and "exit code 7" in nt and ("7" in txt), sid)


def s7b_user_stop():
    sid = new_chat("s7b")
    send(sid, "Start `sleep 400; echo LONGJOB` in the background with a notification and reply 'started'.")
    time.sleep(2)
    procs = json.load(open("/opt/data/processes.json"))
    entries = procs if isinstance(procs, list) else list(procs.values())
    mine = [e for e in entries if not e.get("exited") and "sleep 400" in str(e.get("command"))]
    pid = mine[0]["session_id"] if mine else None
    r = subprocess.run(["/opt/hermes-cloud/venv/bin/python",
                        "-c", f"from hermes_cloud.activity import request_background_stop; from pathlib import Path; "
                              f"print(request_background_stop(Path('/opt/data'), '{pid}'))"], capture_output=True, text=True)
    time.sleep(8)
    still = alive("sleep 400")
    n = len(notice_rows(sid))
    send(sid, "What happened to the long job?")
    last = [text_of(m) for m in messages(sid) if m.get("role") == "assistant"][-1]
    record("s7b_stop_by_user", pid and not still and n == 0 and "stop" in last.lower(), sid, stop_route=r.stdout.strip()[:120],
           stderr=r.stderr[-200:], still_running=still, notice_turns=n, reply=last[:200])


def s8_two_at_once():
    sid = new_chat("s8")
    send(sid, "Start two background jobs, each with a notification: `sleep 10; echo ONE-DONE` and "
              "`sleep 13; echo TWO-DONE`. Reply 'started both' and nothing else.")
    end = time.time() + 150
    while time.time() < end:
        nt = "\n".join(text_of(m) for m in notice_rows(sid))
        if "ONE-DONE" in nt and "TWO-DONE" in nt and not run_active(sid):
            break
        time.sleep(2)
    nt = "\n".join(text_of(m) for m in notice_rows(sid))
    txt = all_text(sid)
    record("s8_two_processes_at_once", "ONE-DONE" in nt and "TWO-DONE" in nt and "ONE" in txt and "TWO" in txt, sid,
           notice_turns=len(notice_rows(sid)))


def s10_mid_turn():
    sid = new_chat("s10")
    secs, _ = send(sid, "Do these in order: 1) start `sleep 5; echo QUICK-DONE` in the background with a notification; "
                        "2) then run in the foreground `sleep 20; echo LONG-FG` with timeout 60; 3) then tell me the output "
                        "of both commands.")
    time.sleep(8)
    attached = "background_notice" in tool_results(sid)
    n = len(notice_rows(sid))
    txt = all_text(sid)
    record("s10_notice_mid_turn_in_tool_result", attached and n == 0 and "QUICK-DONE" in txt, sid, turn_s=secs,
           notice_turns=n)


def s11_user_mid_turn_queued():
    sid = new_chat("s11")
    send(sid, "Start `sleep 18; echo QUEUED-NOTICE-5` in the background with a notification. Reply 'ok'.")
    time.sleep(10)
    t0 = time.time()
    send(sid, "Without using any tools, write a 700-word story about a lighthouse keeper.")
    long_turn = time.time() - t0
    got = wait_notice(sid, 1, 150)
    ms = messages(sid)
    kinds = [(m.get("role"), text_of(m)[:30]) for m in ms]
    nt = "\n".join(text_of(m) for m in notice_rows(sid))
    record("s11_notice_while_user_mid_turn_is_queued", got and "QUEUED-NOTICE-5" in nt, sid, story_turn_s=round(long_turn, 1),
           order=[k[0] for k in kinds])


GROUPS = [[s1_explicit, s6_failure, s4_blocked_wait], [s2_auto_background, s8_two_at_once],
          [s3_keep_working, s10_mid_turn], [s5_watch_and_agent_stop, s7b_user_stop, s11_user_mid_turn_queued]]


def run_group(g):
    for fn in g:
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            with LOCK:
                OUT[fn.__name__] = {"ok": False, "error": repr(e)[:500]}
            body = e.read()[:400] if hasattr(e, "read") else b""
            import traceback; traceback.print_exc()
            print("ERROR", fn.__name__, repr(e)[:300], body, flush=True)


if __name__ == "__main__":
    only = sys.argv[1:]
    groups = [[fn for fn in g if not only or fn.__name__ in only] for g in GROUPS]
    ts = [threading.Thread(target=run_group, args=(g,)) for g in groups if g]
    for t in ts:
        t.start()
        time.sleep(1)
    for t in ts:
        t.join()
    json.dump(OUT, open("/tmp/bg-live.json", "w"), indent=1)
    print("SUMMARY", sum(1 for v in OUT.values() if v.get("ok")), "/", len(OUT))
