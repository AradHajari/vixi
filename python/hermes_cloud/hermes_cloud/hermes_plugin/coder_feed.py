"""An external coding agent's event stream (``coder.event``, qa-archive/software-factory/ADAPTER-EVENTS.md) as the member
chat of its node in the subagent tree.

``code_delegate`` (factory.py) registers a swarm member for the delegation; this module turns the node's events into
(1) transcript rows in ``swarm_transcripts`` (the same file the remote helpers use, so ``GET members/<mid>/transcript``,
the member chat and the tool-call cards need no new route), (2) the member's live step text and cost, and (3) approval
asks through the helper approval path (``delegation_ext.approval_callback``: the pinned card in the root chat, any depth).

``Mapper`` is pure (events in, messages out; unit tested). ``drive`` runs the node call on a worker thread while this
thread polls the sidecar's feed (``/factory/coder/events``) and answers approvals (``/factory/coder/approve``). Stdlib only.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from typing import Any, Callable

from . import swarm_store
from . import swarm_transcripts as tr

log = logging.getLogger(__name__)

# the existing tool-call cards render by tool name: map the adapter's kinds onto the names they already know
TOOL_NAME = {"command": "terminal", "read": "read_file", "edit": "patch", "search": "search_files", "web": "web_search",
             "mcp": "mcp", "agent": "delegate_task", "other": "tool"}
QUIET_STEPS = ("Starting", "Writing", "Thinking", "Working", "Waiting")
DECISION = {"once": "allow_once", "session": "allow_session", "deny": "decline"}


def _TC() -> Any:
    from . import time_common
    return time_common


def _s(v: Any, n: int = 4000) -> str:
    return v if isinstance(v, str) and len(v) <= n else (v[:n] if isinstance(v, str) else "")


class Mapper:
    """Feed events with :meth:`add`; it returns the transcript rows to append now. ``step`` is the live one-line status,
    ``cost`` the summed ``cost_usd`` (None while nothing reported), ``done`` after ``run.finished``."""

    def __init__(self, goal: str = "") -> None:
        self.text = ""
        self.reasoning = ""
        self.tools: dict[str, dict[str, Any]] = {}
        self.diffs: dict[str, list[str]] = {}
        self.step = ""
        self.cost: float | None = None
        self.tool_count = 0
        self.done = False
        self.outcome: str | None = None
        self.summary = ""
        self.goal = goal

    def _flush_text(self) -> list[dict[str, Any]]:
        t, self.text = self.text.strip(), ""
        r, self.reasoning = self.reasoning.strip(), ""
        if not t and not r:
            return []
        return [{"role": "assistant", "content": t, **({"reasoning": r} if r else {})}]

    def add(self, ev: dict[str, Any]) -> list[dict[str, Any]]:
        t = ev.get("type")
        ts = ev.get("ts") if isinstance(ev.get("ts"), (int, float)) else time.time()
        out: list[dict[str, Any]] = []
        if t == "run.started":
            self.step = "Starting"
            if self.goal:
                out.append({"role": "user", "content": self.goal})
        elif t == "message.delta":
            self.text += _s(ev.get("text"), 20000)
            self.step = "Writing"
        elif t == "message":
            if ev.get("final") is False:
                self.text += _s(ev.get("text"), 20000)
            else:
                self.text = ""     # the whole message replaces its deltas
                m = _s(ev.get("text"), 32000).strip()
                r, self.reasoning = self.reasoning.strip(), ""
                if m or r:
                    out.append({"role": "assistant", "content": m, **({"reasoning": r} if r else {})})
                if m:
                    self.summary = m
        elif t == "reasoning.delta":
            self.reasoning += _s(ev.get("text"), 20000)
            self.step = "Thinking"
        elif t == "tool.started":
            out += self._flush_text()
            tid = _s(ev.get("id"), 128) or f"t{len(self.tools)}"
            name = TOOL_NAME.get(str(ev.get("kind") or "other"), "tool")
            args = ev.get("input") if isinstance(ev.get("input"), dict) else {}
            if name == "tool":
                args = {**args, "title": _s(ev.get("title"), 200)}
            self.tools[tid] = {"name": name, "args": args, "out": []}
            self.tool_count += 1
            self.step = _s(ev.get("title"), 160) or _s(ev.get("name"), 80) or name
            out.append({"role": "assistant", "content": "", "tool_calls": [
                {"id": tid, "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}]})
        elif t == "tool.output":
            tool = self.tools.get(_s(ev.get("id"), 128))
            if tool is not None:
                tool["out"].append(_s(ev.get("text"), 8000))
        elif t == "diff":
            self.diffs.setdefault(_s(ev.get("id"), 128), []).append(
                _s(ev.get("unified"), 6000) or f"{ev.get('change') or 'update'} {_s(ev.get('path'), 300)}")
        elif t == "tool.finished":
            tid = _s(ev.get("id"), 128)
            tool = self.tools.pop(tid, None)
            body = _s(ev.get("output"), 8000) or "".join(tool["out"] if tool else [])
            if self.diffs.get(tid):
                body = (body + "\n" if body else "") + "\n".join(self.diffs.pop(tid))
            if ev.get("ok") is False:
                body = body or "failed"
            out.append({"role": "tool", "tool_call_id": tid, "name": tool["name"] if tool else "tool", "content": body or "ok"})
        elif t == "plan":
            steps = [s for s in ev.get("steps") or [] if isinstance(s, dict)]
            todos = [{"id": str(i + 1), "content": _s(s.get("text"), 300),
                      "status": {"done": "completed", "active": "in_progress"}.get(str(s.get("status")), "pending")}
                     for i, s in enumerate(steps)]
            cid = f"plan{int(ts * 1000) % 10**9}"
            out += self._flush_text()
            out.append({"role": "assistant", "content": "", "tool_calls": [
                {"id": cid, "function": {"name": "todo", "arguments": json.dumps({"todos": todos})}}]})
            out.append({"role": "tool", "tool_call_id": cid, "name": "todo", "content": json.dumps({"todos": todos})})
        elif t == "usage":
            c = ev.get("cost_usd")
            if isinstance(c, (int, float)) and not isinstance(c, bool):
                self.cost = (self.cost or 0.0) + float(c)
        elif t == "approval.request":
            self.step = "Waiting for you: " + (_s(ev.get("title"), 120) or _s(ev.get("detail"), 120) or "approval")
        elif t == "approval.resolved":
            self.step = "Working"
        elif t == "status" and ev.get("state") == "running":
            self.step = self.step if self.step not in ("", "Waiting") else "Working"
        elif t == "error":
            out += self._flush_text()
            m = _s(ev.get("message"), 1000) or "The coding agent reported an error."
            out.append({"role": "assistant", "content": m})
            self.summary = m
        elif t == "run.finished":
            out += self._flush_text()
            self.done, self.outcome = True, _s(ev.get("outcome"), 40) or "completed"
            self.step = ""
        return out


def _sock(method: str, path: str, body: Any = None, timeout: float = 30.0) -> dict[str, Any]:
    from . import client
    status, payload = client.call(method, path, body, timeout=timeout)
    return payload if isinstance(payload, dict) else {}


def step_events(ev: dict[str, Any], mp: "Mapper", run_id: str, mid: str, started: dict[str, tuple[float, str]]) -> list[tuple[str, dict[str, Any]]]:
    """The swarm stream events (``subagent.tool`` / ``subagent.tool_done``, the same ones a remote helper's tool progress
    emits) for one adapter event, so the helper row shows the coding agent's steps live and in the same wording.
    Call AFTER ``mp.add(ev)`` (``mp.tool_count`` is the running count)."""
    t = ev.get("type")
    tid = _s(ev.get("id"), 128)
    base = {"swarm_run_id": run_id, "member_id": mid, "subagent_id": mid}
    if t == "tool.started" and tid:
        name = TOOL_NAME.get(str(ev.get("kind") or "other"), "tool")
        args = ev.get("input") if isinstance(ev.get("input"), dict) else {}
        args = {k: (v if not isinstance(v, str) else v[:500]) for k, v in list(args.items())[:8]}
        title = _s(ev.get("title"), 200)
        if name == "tool":
            args = {**args, "title": title}
        started[tid] = (time.time(), name)
        return [("subagent.tool", {**base, "tool_name": name, "tool_call_id": tid, "args": args,
                                   "preview": title or _s(args.get("command") or args.get("path") or args.get("query"), 200),
                                   "tool_count": mp.tool_count})]
    if t == "tool.finished" and tid:
        t0, nm = started.pop(tid, (None, ""))
        out = _s(ev.get("output"), 300)
        return [("subagent.tool_done", {**base, "tool_name": nm or "tool", "tool_call_id": tid,
                                        "is_error": ev.get("ok") is False, "preview": out,
                                        **({"duration_ms": int((time.time() - t0) * 1000)} if t0 else {})})]
    return []


def _emit(root_session: str, name: str, payload: dict[str, Any]) -> None:
    try:
        from . import swarm_a2
        swarm_a2.emit_event(root_session, name, payload)
    except Exception:  # noqa: BLE001 - live steps are best effort; the transcript has them all
        log.debug("coder feed: %s not emitted", name, exc_info=True)


def member_for_approvals(root_session: str, run_id: str, mid: str, goal: str, node: str | None) -> Any:
    """Register the delegation as a helper of the gateway (own approval queue ``swarm:<mid>``, the card in the root chat)."""
    from . import delegation_ext as dx
    from tools import approval as up
    m = dx.Member(member_id=mid, run=dx.Run(root_session=root_session, run_id=run_id), goal=goal, node=node, status="running")
    m.approval_key = f"swarm:{mid}"
    up.register_gateway_notify(m.approval_key, lambda data, _m=m: dx.notify_root(_m, data))
    with dx._LOCK:
        dx._MEMBERS[mid] = m
    return m


def drive(call: Callable[[], dict[str, Any]], *, feed_id: str, run_id: str, mid: str, goal: str, root_session: str,
          node: str | None = None, sock: Callable[..., dict[str, Any]] = _sock, home: Any = None,
          ask: Callable[..., str] | None = None, poll_wait: float = 15.0, agent: str = "",
          project: Any = None) -> dict[str, Any]:
    """Run ``call`` (the blocking node call) on a thread; meanwhile read the sidecar feed, write the member's transcript
    and progress, and route approvals. Returns ``{result, error, cost, summary, outcome}``."""
    box: dict[str, Any] = {}

    def work() -> None:
        try:
            box["res"] = call()
        except BaseException as e:  # noqa: BLE001 - handed to the caller
            box["err"] = e
    th = threading.Thread(target=work, daemon=True, name=f"coder-{mid}")
    th.start()
    mp = Mapper(goal)
    after, run_node_id = 0, None
    answering: set[str] = set()
    if ask is None:
        try:
            from . import delegation_ext as dx
            ask = dx.approval_callback(member_for_approvals(root_session, run_id, mid, goal, node))
        except Exception:  # noqa: BLE001 - outside the gateway: approvals are declined, never allowed silently
            log.warning("coder %s: no approval queue; asks are declined", mid, exc_info=True)
            ask = None

    steer_to = {"node": node}
    stopped = False

    def mail() -> None:
        """The person's steer to this member (its chat, the run card) and Stop: to the running coding agent."""
        nonlocal stopped
        try:
            st = swarm_store.default()
            if not stopped and st.stop_requested(run_id, mid):
                stopped = True
                sock("POST", "/factory/coder/cancel", {"feed_id": feed_id, "run_id": run_node_id}, timeout=20)
            for m in st.take(run_id, mid, kind="steer"):
                text = str(m.get("body") or "").strip()
                if text and run_node_id:
                    tr.append(run_id, mid, [{"role": "user", "content": text}], home=home)
                    sock("POST", "/factory/coder/steer", {"feed_id": feed_id, "run_id": run_node_id, "text": text}, timeout=20)
        except Exception:  # noqa: BLE001 - the run goes on; the next poll tries again
            log.debug("coder %s: mailbox read failed", mid, exc_info=True)

    pa = None
    if project is not None:
        try:
            from . import project_approvals as pa
        except Exception:  # noqa: BLE001
            pa = None
    proj_id, rules = (project() if (pa and callable(project)) else (None, []))   # (project id, stored rules) read once per run

    def answer(ev: dict[str, Any]) -> None:
        rid = str(ev.get("id") or "")
        opts = ev.get("options") or ["allow_once", "decline"]
        choice, feedback = "deny", ""
        rule = pa.matches(rules, agent, ev) if pa and rules else None
        if rule is not None:
            # a stored project rule covers this ask: no card, but the member transcript says so (never for the never-classes)
            tr.append(run_id, mid, [{"role": "assistant", "content": "Allowed by project rule: " + (_s(ev.get("title"), 200) or _s(ev.get("detail"), 200))}], home=home)
            try:
                sock("POST", "/factory/coder/approve", {"feed_id": feed_id, "run_id": run_node_id, "id": rid, "decision": "allow_once"}, timeout=30)
            except Exception:  # noqa: BLE001
                log.warning("coder %s: approval answer not delivered", mid, exc_info=True)
            swarm_store.member_progress(mid, run_id=run_id, status="running")
            return
        if ask is not None:
            try:
                choice = ask(_s(ev.get("detail"), 600) or _s(ev.get("title"), 300), _s(ev.get("title"), 300) or _s(ev.get("tool"), 80),
                             allow_permanent=False, allow_session="allow_session" in opts,
                             pattern_key=f"coder:{ev.get('kind') or 'permission'}")
                feedback = str(getattr(ask, "feedback", lambda: "")() or "")
            except Exception:  # noqa: BLE001
                choice = "deny"
        dec = DECISION.get(choice if choice in DECISION else "deny", "decline")
        signed = getattr(ask, "answer", lambda: None)() if ask is not None else None
        if dec == "allow_session" and pa and proj_id and pa.remember(_TC(), proj_id, agent, ev, signed):
            rules.append({"agent": agent, **(pa.classify(ev) or {})})   # later asks in this run match at once
        try:
            sock("POST", "/factory/coder/approve", {"feed_id": feed_id, "run_id": run_node_id, "id": rid, "decision": dec,
                                                          **({"message": feedback} if feedback and dec == "decline" else {})}, timeout=30)
        except Exception:  # noqa: BLE001
            log.warning("coder %s: approval answer not delivered", mid, exc_info=True)
        swarm_store.member_progress(mid, run_id=run_id, status="running")

    last_live = ""
    started: dict[str, tuple[float, str]] = {}
    while True:
        got: dict[str, Any] = {}
        try:
            got = sock("GET", f"/factory/coder/events?feed={feed_id}&after={after}&wait={poll_wait if th.is_alive() else 0}",
                       None, timeout=poll_wait + 10)
        except Exception:  # noqa: BLE001 - the feed is best effort; the call's own result still comes back
            if not th.is_alive():
                break
            time.sleep(1.0)
        rows: list[dict[str, Any]] = []
        for ev in got.get("events") or []:
            if not isinstance(ev, dict):
                continue
            run_node_id = ev.get("run_id") or run_node_id
            rows += mp.add(ev)
            for name, payload in step_events(ev, mp, run_id, mid, started):
                _emit(root_session, name, payload)
            if ev.get("type") == "approval.request":
                swarm_store.member_progress(mid, run_id=run_id, status="waiting")
                threading.Thread(target=answer, args=(ev,), daemon=True, name=f"coder-ask-{mid}").start()
        after = int(got.get("cursor") or after)
        mail()
        if rows:
            tr.append(run_id, mid, rows, home=home)
        live = mp.text.strip()
        if live != last_live or rows:       # the reply being written reaches the member chat as it is produced (live_text)
            tr.write_live(run_id, mid, live, home=home)
            last_live = live
        # the row's step list comes from subagent.tool events; plain words (Starting, Writing, Thinking, Waiting) are not steps
        step = mp.step if mp.step and mp.step not in QUIET_STEPS and not mp.step.startswith("Waiting for you") else None
        swarm_store.member_progress(mid, run_id=run_id, step=step, tool_count=mp.tool_count)
        if (got.get("done") or not th.is_alive()) and not got.get("events"):
            break
        if not got and th.is_alive():
            time.sleep(0.5)
    th.join(5)
    tr.write_live(run_id, mid, "", home=home)
    return {"result": box.get("res"), "error": box.get("err"), "cost": mp.cost, "summary": mp.summary, "outcome": mp.outcome}
