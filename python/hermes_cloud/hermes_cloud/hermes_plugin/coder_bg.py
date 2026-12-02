"""Background coding runs: ``code_delegate`` starts an external coding agent (Claude Code, Codex, Gemini CLI, OpenCode, ...)
on the user's computer and returns in seconds; this module follows the run until it ends, however long that takes.

Why (prod 2026-12-02): the old path was one blocking tool call. Upstream cuts every tool call at 420 s, so a big Claude
Code task died at "7m 06s", and a deploy restarting the edge or the instance cut it too. Now:

* the node runs the agent under a detached run host (node cap ``coder.durable``): it keeps going when the app closes, the
  node restarts or Vixi is redeployed, until it finishes or the user / the parent stops it;
* a gateway thread (:class:`Driver`) long-polls ``coder.events`` from a cursor in short calls (≤ 25 s), so nothing can
  cut it: a failed poll is just tried again. Its handle lives in swarm.db (kv ``coder_run:<member>``), so after a gateway
  restart :func:`reattach_all` picks every open run up where it left off (``reconcile_boot`` leaves these members alone);
* the coder's events become the member chat (transcript, live step, cost and tokens on the helper row: the agent's own
  subscription, never Vixi spend), its approvals go through the same helper approval card as before, but most are
  decided on the computer by the run's policy (no round trip per tool call: that made Claude Code slow);
* a question from the coder (its ``ask_parent`` tool) and the final result reach the parent as root mail with
  ``wake``: an idle chat gets a ``[VIXI WAKE]`` turn, a busy one sees it at its next step. The parent's context gets a
  compact report, never the transcript (``code_run log`` reads that on demand);
* the parent (``code_run``) can read status, message or answer the coder mid-run, wait a bounded time, read the log, or
  stop it; every message and answer is kept in the member transcript (the audit trail).

A computer whose Vixi is too old for durable runs gets the previous blocking path, run on a thread here, so the parent's
turn is still never held and the result still comes back as mail. Stdlib only (the gateway loads a flat copy).
"""
from __future__ import annotations

import json
import logging
import threading
import time
from typing import Any, Callable

from . import client
from . import swarm_store
from . import swarm_transcripts as tr

log = logging.getLogger("hermes_cloud.plugin.coder_bg")

KV = "coder_run:"
POLL_WAIT_S = 20.0
OFFLINE_NOTE_S = 30.0            # the row says the computer is unreachable after this long without an answer
OFFLINE_GIVE_UP_S = 24 * 3600.0  # then the member settles as interrupted (the run may still finish on the computer)
KEEP_FINISHED_S = 3 * 24 * 3600.0
SAVE_EVERY_S = 5.0
MAX_ACTIVE_PER_CHAT = 6
REPORT_MAX = 1300          # the whole wake mail must fit ROOT_MAIL_WAKE_LINE (2000) unclipped
CHANGES_MAX = 700
NAMES = {"claude-code": "Claude Code", "codex": "Codex", "opencode": "OpenCode", "cursor": "Cursor",
         "antigravity": "Antigravity", "gemini": "Gemini CLI"}

_LOCK = threading.Lock()
_DRIVERS: dict[str, "Driver"] = {}


# ------------------------------------------------------------------------------------------------ store / node helpers
def _store() -> swarm_store.Store:
    return swarm_store.default()


def save(h: dict[str, Any]) -> None:
    try:
        _store().kv_set(KV + h["mid"], h)
    except Exception:  # noqa: BLE001 - the handle is also in memory; the next save tries again
        log.debug("coder_bg: handle not saved", exc_info=True)


def load(mid: str) -> dict[str, Any] | None:
    try:
        v, _ = _store().kv_get(KV + mid)
    except Exception:  # noqa: BLE001
        return None
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            return None
    return v if isinstance(v, dict) else None


def handles() -> list[dict[str, Any]]:
    """Every stored handle (open and recently finished), newest first."""
    try:
        rows = _store().conn().execute("SELECT key, value FROM kv WHERE key LIKE ?", (KV + "%",)).fetchall()
    except Exception:  # noqa: BLE001
        return []
    out = []
    for r in rows:
        try:
            v = json.loads(r[1]) if isinstance(r[1], str) else r[1]
        except ValueError:
            continue
        if isinstance(v, dict) and v.get("mid"):
            out.append(v)
    return sorted(out, key=lambda h: -float(h.get("started_at") or 0))


def _drop_old() -> None:
    now = time.time()
    for h in handles():
        if h.get("finished") and now - float(h.get("finished_at") or 0) > KEEP_FINISHED_S:
            try:
                with _store().tx() as c:
                    c.execute("DELETE FROM kv WHERE key=?", (KV + h["mid"],))
            except Exception:  # noqa: BLE001
                pass


def node(action: str, body: dict[str, Any], timeout: float = 60.0) -> dict[str, Any]:
    """POST /nodes/<action> on the sidecar; always a dict ``{ok, result?, error?}``."""
    try:
        status, payload = client.call("POST", f"/nodes/{action}", body, timeout=timeout)
    except Exception as exc:  # noqa: BLE001 - socket trouble is a retry, never a crash
        return {"ok": False, "error": {"code": "sidecar_unreachable", "message": str(exc)[:200]}}
    if status != 200 or not isinstance(payload, dict):
        err = (payload or {}).get("error") if isinstance(payload, dict) else None
        return {"ok": False, "error": err if isinstance(err, dict) else {"code": f"http_{status}", "message": str(payload)[:200]}}
    return payload


def _err_code(res: dict[str, Any]) -> str:
    e = res.get("error")
    if not isinstance(e, dict) and isinstance(res.get("result"), dict):
        e = res["result"].get("error")
    return str((e or {}).get("code") or "") if isinstance(e, dict) else ""


def _err_msg(res: dict[str, Any]) -> str:
    e = res.get("error")
    if not isinstance(e, dict) and isinstance(res.get("result"), dict):
        e = res["result"].get("error")
    return str((e or {}).get("message") or "") if isinstance(e, dict) else str(e or "")


def _dur(s: float) -> str:
    s = int(max(0, s))
    return f"{s // 3600}h {s % 3600 // 60}m" if s >= 3600 else f"{s // 60}m {s % 60:02d}s" if s >= 60 else f"{s}s"


def _tok(n: int | None) -> str:
    n = int(n or 0)
    return f"{n / 1e6:.1f}M" if n >= 1_000_000 else f"{n / 1e3:.0f}k" if n >= 1000 else str(n)


# ------------------------------------------------------------------------------------------------ starting a run
def start_durable(*, mid: str, agent: str, adapter: str, p: dict[str, Any], session_id: Any, cwd: str | None,
                  scratch: bool, worktree: str | None, branch: str | None, run_id: str, root_session: str,
                  body: dict[str, Any], policy_session: Any) -> dict[str, Any]:
    """``coder.start`` on the computer; on success a Driver follows the run. Returns the node's answer (``ok``) or an
    error dict whose code ``no_durable`` means: use the blocking path."""
    auto, allow = False, []
    try:
        from . import approvals
        auto = approvals.is_auto(str(session_id)) if session_id else False
        allow = approvals.auto_allow_list(str(session_id)) if auto else []
    except Exception:  # noqa: BLE001 - not Auto: the coder asks for anything risky
        auto = False
    # The parent sometimes names a folder of its own in the brief (prod 2026-12-02: "~/scratch/parallel-test"); the coder then
    # wrote there, outside the folder Vixi tracks. Say where it works, first.
    folder = (f"Your working folder is {cwd}. Create new files and folders only inside it, even if the brief below names another "
              "folder for new work; paths elsewhere are inputs to read unless the brief says to change those exact files.\n\n")
    args = {"agent": adapter, "prompt": folder + str(p["task"]), "cwd": cwd, "model": p.get("model"),
            "mode": p.get("mode") or ("auto" if auto else "accept_edits"), "policy": {"auto": auto, "allow": allow},
            "parent": {"chat": root_session, "member": mid, "title": str(p.get("why") or "")[:120]},
            "session_id": p.get("resume_session") or None}
    res = node("coder-start", {**{k: body[k] for k in ("node", "session_id") if body.get(k)}, "policy_session": policy_session,
                               "args": {k: v for k, v in args.items() if v is not None}}, timeout=120)
    if not res.get("ok"):
        code = _err_code(res)
        if code in ("unknown_tool", "no_durable") or "does not provide tool" in _err_msg(res):
            return {"ok": False, "error": {"code": "no_durable", "message": _err_msg(res)}}
        return res
    r = res.get("result") if isinstance(res.get("result"), dict) else {}
    h = {"mid": mid, "agent": agent, "adapter": adapter, "why": str(p.get("why") or "")[:300], "task": str(p["task"])[:4000],
         "run_id": run_id, "root_session": root_session, "session_id": str(session_id or ""), "node": body.get("node"),
         "node_id": res.get("node_id"), "node_label": res.get("node"), "node_run_id": r.get("run_id"),
         "cwd": r.get("cwd") or cwd, "scratch": scratch, "worktree": worktree, "branch": branch, "model": p.get("model"),
         "started_at": time.time(), "cursor": 0, "durable": True, "finished": False, "cost_usd": None,
         "input_tokens": 0, "output_tokens": 0, "questions": {}, "progress": [], "step": "Starting"}
    save(h)
    _spawn(h)
    return {"ok": True, "handle": h}


def start_legacy(h: dict[str, Any], run: Callable[[], dict[str, Any]]) -> None:
    """A computer without durable runs: the old blocking path on a thread; its card comes back as mail like a durable one."""
    h.update(durable=False, started_at=time.time(), finished=False)
    save(h)

    def work() -> None:
        try:
            card = run()
        except Exception as exc:  # noqa: BLE001
            card = {"outcome": "failed", "result": f"the computer could not be reached ({type(exc).__name__})"}
        h.update(finished=True, finished_at=time.time(), card=card)
        save(h)
        _post_result(h, card)
    threading.Thread(target=work, daemon=True, name=f"coder-legacy-{h['mid']}").start()


def _spawn(h: dict[str, Any]) -> "Driver | None":
    with _LOCK:
        d = _DRIVERS.get(h["mid"])
        if d is not None and d.is_alive():
            return d
        d = _DRIVERS[h["mid"]] = Driver(h)
    d.start()
    return d


def active_in_chat(root_session: str) -> list[dict[str, Any]]:
    return [h for h in handles() if h.get("root_session") == root_session and not h.get("finished")]


def reattach_all() -> int:
    """Gateway start: follow every open durable run again from its saved cursor (the runs kept going on the computers)."""
    n = 0
    _drop_old()
    for h in handles():
        if h.get("finished") or not h.get("durable"):
            if not h.get("finished") and not h.get("durable"):
                # a blocking run died with the old gateway: nothing can follow it any more
                _settle(h, "interrupted", "Vixi restarted while this ran on an older Vixi app; ask the user to update Vixi "
                                          "on that computer, then start it again.")
            continue
        m = _store().get_member(h["run_id"], h["mid"]) if h.get("run_id") else None
        if m is not None and m.get("status") not in swarm_store.MEMBER_ACTIVE:
            h["finished"] = True
            save(h)
            continue
        try:   # this gateway follows it now (its boot id), so nothing else takes it for a dead helper
            with _store().tx() as c:
                c.execute("UPDATE members SET gw_boot=? WHERE run_id=? AND id=?", (swarm_store.BOOT, h.get("run_id"), h["mid"]))
        except Exception:  # noqa: BLE001
            pass
        _spawn(h)
        n += 1
    return n


# ------------------------------------------------------------------------------------------------ the follower
class Driver(threading.Thread):
    """Follows one durable run: events -> member chat, approvals, questions, steer / stop from the member chat, result."""

    def __init__(self, h: dict[str, Any]) -> None:
        super().__init__(daemon=True, name=f"coder-{h['mid']}")
        from .coder_feed import Mapper
        self.h = h
        self.mp = Mapper(h.get("task") or "")
        if h.get("cursor"):
            self.mp.goal = ""          # the goal row was written by the first follower
        self.mp.cost = h.get("cost_usd")
        self.answering: set[str] = set()
        self.started: dict[str, tuple[float, str]] = {}
        self.cond = threading.Condition()
        self.state = "running"
        self.result: dict[str, Any] | None = None
        self.stop_sent = False
        self.last_save = 0.0
        self.last_live = ""
        self.ask: Any = None
        self.rules: list[Any] = []
        self.proj_id: Any = None
        self.pa: Any = None

    # -- small helpers
    def _call(self, action: str, args: dict[str, Any], timeout: float = 45.0) -> dict[str, Any]:
        return node(action, {"node_id": self.h.get("node_id"), "node": self.h.get("node"), "args": {"run_id": self.h["node_run_id"], **args}},
                    timeout=timeout)

    def _transcript(self, rows: list[dict[str, Any]]) -> None:
        if rows:
            tr.append(self.h["run_id"], self.h["mid"], rows)

    def _notify(self) -> None:
        with self.cond:
            self.cond.notify_all()

    def _setup_approvals(self) -> None:
        try:
            from .coder_feed import member_for_approvals
            from . import delegation_ext as dx
            self.ask = dx.approval_callback(member_for_approvals(self.h["root_session"], self.h["run_id"], self.h["mid"],
                                                                 self.h.get("task") or "", self.h.get("node_label")))
        except Exception:  # noqa: BLE001 - outside the gateway: anything that reaches the parent is declined, never allowed
            self.ask = None
        try:
            from . import project_approvals as pa
            from . import time_common as tc
            self.pa = pa
            self.proj_id, self.rules = pa.load(tc, self.h["root_session"])
        except Exception:  # noqa: BLE001
            self.pa, self.proj_id, self.rules = None, None, []

    # -- the loop
    def run(self) -> None:
        try:
            self._setup_approvals()
            self._loop()
        except Exception:  # noqa: BLE001 - a crashed follower must still settle the member
            log.warning("coder_bg: follower of %s crashed", self.h["mid"], exc_info=True)
            if not self.h.get("finished"):
                _settle(self.h, "interrupted", "Vixi lost track of this run (internal error); it may still be running on "
                                               "the computer. code_run(action=\"status\") checks again.")
        finally:
            with _LOCK:
                if _DRIVERS.get(self.h["mid"]) is self:
                    _DRIVERS.pop(self.h["mid"], None)
            self._notify()

    def _loop(self) -> None:
        h = self.h
        down_since: float | None = None
        backoff = 1.0
        while True:
            self._mail()
            res = self._call("coder-events", {"after": int(h.get("cursor") or 0), "wait_s": POLL_WAIT_S, "limit": 500},
                             timeout=POLL_WAIT_S + 45)
            if not res.get("ok"):
                code = _err_code(res)
                if code in ("not_found", "no_run", "unknown_run"):
                    self._finish({"outcome": "failed", "summary": "The computer no longer knows this run (its run folder "
                                                                  "was removed)."}, lost=True)
                    return
                now = time.time()
                down_since = down_since or now
                if now - down_since > OFFLINE_NOTE_S:
                    label = h.get("node_label") or "the computer"
                    swarm_store.default().member_progress(h["mid"], run_id=h["run_id"],
                                                          step=f"Waiting for {label} to come back online (it keeps working there)")
                if now - down_since > OFFLINE_GIVE_UP_S:
                    _settle(h, "interrupted", f"{h.get('node_label') or 'The computer'} was unreachable for a day. The run may "
                                              "have finished there; code_run(action=\"status\") checks again.")
                    return
                time.sleep(backoff)
                backoff = min(backoff * 2, 30.0)
                continue
            down_since, backoff = None, 1.0
            r = res.get("result") if isinstance(res.get("result"), dict) else {}
            for ev in r.get("events") or []:
                if isinstance(ev, dict):
                    self._event(ev)
            h["cursor"] = int(r.get("cursor") or h.get("cursor") or 0)
            pend = r.get("pending") if isinstance(r.get("pending"), dict) else {}
            for ev in pend.get("approvals") or []:          # after a reattach: asks nobody is answering any more
                if isinstance(ev, dict):
                    self._approval(ev)
            for ev in pend.get("questions") or []:
                if isinstance(ev, dict):
                    self._question(ev)
            self._progress()
            self.state = str(r.get("state") or "running")
            if self.state in ("finished", "lost"):
                self._finish(r.get("result") if isinstance(r.get("result"), dict) else {}, lost=self.state == "lost")
                return
            if time.time() - self.last_save > SAVE_EVERY_S:
                save(h)
                self.last_save = time.time()
            self._notify()

    def _event(self, ev: dict[str, Any]) -> None:
        from .coder_feed import step_events, _emit
        h = self.h
        t = ev.get("type")
        rows = self.mp.add(ev)
        for name, payload in step_events(ev, self.mp, h["run_id"], h["mid"], self.started):
            _emit(h["root_session"], name, payload)
        if t == "approval.request":
            self._approval(ev)
        elif t == "approval.auto":
            pass   # decided on the computer by the run's policy; the transcript row is enough noise
        elif t == "question":
            self._question(ev)
        elif t == "question.answered":
            q = h["questions"].get(str(ev.get("id") or ""))
            if q is not None:
                q["answered"] = True
                q["answer"] = str(ev.get("text") or "")[:2000]
            swarm_store.default().member_progress(h["mid"], run_id=h["run_id"], status="running")
        elif t == "progress":
            text = str(ev.get("text") or "").strip()[:500]
            if text:
                h["progress"] = (h.get("progress") or [])[-4:] + [text]
                rows.append({"role": "assistant", "content": "Progress: " + text})
                self.mp.step = text[:160]
        elif t == "usage":
            for k_ev, k_h in (("input_tokens", "input_tokens"), ("output_tokens", "output_tokens")):
                v = ev.get(k_ev)
                if isinstance(v, int) and not isinstance(v, bool):
                    h[k_h] = int(h.get(k_h) or 0) + v
            for k in ("cache_read_tokens",):
                v = ev.get(k)
                if isinstance(v, int) and not isinstance(v, bool):
                    h["cache_read_tokens"] = int(h.get("cache_read_tokens") or 0) + v
            h["cost_usd"] = self.mp.cost
            swarm_store.default().member_usage(h["mid"], run_id=h["run_id"], cost_usd=self.mp.cost,
                                               input_tokens=int(h.get("input_tokens") or 0),
                                               output_tokens=int(h.get("output_tokens") or 0))
        self._transcript(rows)

    def _progress(self) -> None:
        h = self.h
        live = self.mp.text.strip()
        if live != self.last_live:
            tr.write_live(h["run_id"], h["mid"], live)
            self.last_live = live
        from .coder_feed import QUIET_STEPS
        step = self.mp.step if self.mp.step and self.mp.step not in QUIET_STEPS and not self.mp.step.startswith("Waiting for you") else None
        if step:
            h["step"] = step
        swarm_store.default().member_progress(h["mid"], run_id=h["run_id"], step=step, tool_count=self.mp.tool_count)

    # -- approvals: most were decided on the computer; what reaches here is risky (outside the folder, git push, sudo...)
    def _approval(self, ev: dict[str, Any]) -> None:
        rid = str(ev.get("id") or "")
        if not rid or rid in self.answering:
            return
        self.answering.add(rid)
        swarm_store.default().member_progress(self.h["mid"], run_id=self.h["run_id"], status="waiting")
        threading.Thread(target=self._answer, args=(ev,), daemon=True, name=f"coder-ask-{self.h['mid']}").start()

    def _answer(self, ev: dict[str, Any]) -> None:
        from .coder_feed import DECISION, _s
        h = self.h
        rid = str(ev.get("id") or "")
        opts = ev.get("options") or ["allow_once", "decline"]
        agent = h.get("agent") or ""
        rule = self.pa.matches(self.rules, agent, ev) if self.pa and self.rules else None
        if rule is not None:
            self._transcript([{"role": "assistant", "content": "Allowed by project rule: " + (_s(ev.get("title"), 200) or _s(ev.get("detail"), 200))}])
            self._call("coder-approve", {"id": rid, "decision": "allow_once"})
        else:
            choice, feedback = "deny", ""
            if self.ask is not None:
                try:
                    choice = self.ask(_s(ev.get("detail"), 600) or _s(ev.get("title"), 300), _s(ev.get("title"), 300) or _s(ev.get("tool"), 80),
                                      allow_permanent=False, allow_session="allow_session" in opts,
                                      pattern_key=f"coder:{ev.get('kind') or 'permission'}")
                    feedback = str(getattr(self.ask, "feedback", lambda: "")() or "")
                except Exception:  # noqa: BLE001
                    choice = "deny"
            dec = DECISION.get(choice if choice in DECISION else "deny", "decline")
            if dec == "allow_session" and self.pa and self.proj_id:
                try:
                    from . import time_common as tc
                    if self.pa.remember(tc, self.proj_id, agent, ev):
                        self.rules.append({"agent": agent, **(self.pa.classify(ev) or {})})
                except Exception:  # noqa: BLE001
                    pass
            self._call("coder-approve", {"id": rid, "decision": dec, **({"message": feedback} if feedback and dec == "decline" else {})})
        swarm_store.default().member_progress(h["mid"], run_id=h["run_id"], status="running")

    # -- questions to the parent
    def _question(self, ev: dict[str, Any]) -> None:
        h = self.h
        qid = str(ev.get("id") or "")
        if not qid or qid in h["questions"]:
            return
        text = str(ev.get("text") or "").strip()[:2000]
        opts = [str(o)[:200] for o in ev.get("options") or [] if isinstance(o, (str, int, float))][:8]
        h["questions"][qid] = {"text": text, "options": opts, "at": time.time(), "answered": False}
        save(h)
        swarm_store.default().member_progress(h["mid"], run_id=h["run_id"], status="waiting",
                                              step="Asking you: " + text[:140])
        name = NAMES.get(h["agent"], h["agent"])
        body = (f"{name} ({h['mid']}) asks you, and waits for the answer: {text}"
                + (f"\nOptions: {' | '.join(opts)}" if opts else "")
                + f"\nAnswer it: code_run(action=\"answer\", id=\"{h['mid']}\", text=\"...\"). If only the user can decide, "
                  "ask them first, then answer. It keeps waiting until you answer (about 15 minutes, then it goes on with "
                  "its best guess).")
        _mail(h, body, kind="question", key=f"q:{qid}")

    # -- the member chat: the person's steer and Stop reach the coding agent
    def _mail(self) -> None:
        h = self.h
        try:
            st = swarm_store.default()
            if not self.stop_sent and st.stop_requested(h["run_id"], h["mid"]):
                self.stop_sent = True
                self._call("coder-cancel", {})
            for m in st.take(h["run_id"], h["mid"], kind="steer"):
                text = str(m.get("body") or "").strip()
                if text:
                    send(h, text, by="user")
        except Exception:  # noqa: BLE001 - the next poll tries again
            log.debug("coder_bg: mailbox read failed", exc_info=True)

    # -- the end
    def _finish(self, result: dict[str, Any], *, lost: bool = False) -> None:
        h = self.h
        rows = self.mp.add({"type": "run.finished", "outcome": result.get("outcome") or ("failed" if lost else "completed")})
        self._transcript(rows)
        tr.write_live(h["run_id"], h["mid"], "")
        outcome = "failed" if lost else str(result.get("outcome") or "completed")
        u = result.get("usage") if isinstance(result.get("usage"), dict) else {}
        cost = result.get("cost_usd") if isinstance(result.get("cost_usd"), (int, float)) else self.mp.cost
        h.update(cost_usd=cost, input_tokens=int(u.get("input_tokens") or h.get("input_tokens") or 0),
                 output_tokens=int(u.get("output_tokens") or h.get("output_tokens") or 0),
                 session=result.get("session_id"))
        summary = str(result.get("summary") or self.mp.summary or "").strip()
        if lost and not summary:
            summary = "The run stopped on the computer without finishing (its process ended: a reboot or a crash)."
        changes = _changes(h)
        card = _card_for(h, outcome, summary, changes, cost)
        self.result = card
        h.update(finished=True, finished_at=time.time(), card=card)
        save(h)
        _post_result(h, card)


# ------------------------------------------------------------------------------------------------ results and mail
def _changes(h: dict[str, Any]) -> str:
    try:
        from . import factory
        body = {k: v for k, v in (("node", h.get("node_id") or h.get("node")), ("session_id", h.get("session_id"))) if v}
        if h.get("scratch"):
            st = factory.scratch_folder(body, h.get("session_id"), status=True) or {}
            return str(st.get("changes") or "")[:CHANGES_MAX]
        if h.get("cwd"):
            r = factory._sh(body, "git status --short | head -40 && git diff --stat HEAD | tail -5", h["cwd"])
            return str(r.get("stdout") or "")[:CHANGES_MAX]
    except Exception:  # noqa: BLE001
        log.debug("coder_bg: changes not read", exc_info=True)
    return ""


def _card_for(h: dict[str, Any], outcome: str, summary: str, changes: str, cost: Any) -> dict[str, Any]:
    from . import factory
    card = factory._card(h["agent"], {"why": h.get("why"), "model": h.get("model")}, outcome=outcome, run_id=h.get("node_run_id"),
                         worktree=h.get("worktree"), branch=h.get("branch"),
                         **({"scratch": True, "folder": h.get("cwd")} if h.get("scratch") else {}),
                         cost_usd=cost, cost_note="" if cost is not None else "not reported",
                         result=((summary + "\n" if summary else "") + changes).strip()[:factory.RESULT_MAX]
                         or "finished; no changes in the working tree")
    card["duration_s"] = int(time.time() - float(h.get("started_at") or time.time()))
    card["tokens"] = {"input": h.get("input_tokens") or 0, "output": h.get("output_tokens") or 0}
    return card


def _settle(h: dict[str, Any], status: str, reason: str) -> None:
    h.update(finished=True, finished_at=time.time(), card={"outcome": "failed", "result": reason})
    save(h)
    try:
        swarm_store.default().record_child_finish(h["mid"], run_id=h.get("run_id"), status=status, summary=reason[:500],
                                                  count_spend=False)
    except Exception:  # noqa: BLE001
        pass
    _mail(h, f"{NAMES.get(h['agent'], h['agent'])} ({h['mid']}): {reason}", kind="system", key="end")


def _mail(h: dict[str, Any], body: str, *, kind: str, key: str) -> None:
    """Root mail that wakes an idle parent ([VIXI WAKE]) and shows at a busy one's next step. Idempotent per key."""
    try:
        st = swarm_store.default()
        tag = f"{h['mid']}|{key}"
        if st.find_message(h["run_id"], "coder", tag):
            return
        st.send(h["run_id"], h["mid"], "root", body, kind=kind, meta={"wake": True, "coder": tag}, resolve=False)
    except Exception:  # noqa: BLE001
        log.warning("coder_bg: mail to the parent failed for %s", h.get("mid"), exc_info=True)


def report_text(h: dict[str, Any], card: dict[str, Any]) -> str:
    name = NAMES.get(h["agent"], h["agent"])
    cost = card.get("cost_usd")
    usage = f"${cost:.2f} on the user's {name} plan" if isinstance(cost, (int, float)) else "cost not reported"
    toks = h.get("input_tokens") or h.get("output_tokens")
    head = (f"{name} ({h['mid']}) finished: {card.get('outcome')} after {_dur(card.get('duration_s') or 0)}, {usage}"
            + (f", {_tok(h.get('input_tokens'))} in / {_tok(h.get('output_tokens'))} out tokens" if toks else "") + ".")
    where = (f"\nFolder: {h['cwd']}" if h.get("cwd") else "") + (f" (branch {h['branch']}; merge it when it is good)" if h.get("branch") else "")
    return (head + "\nReport:\n" + str(card.get("result") or "")[:REPORT_MAX] + where
            + "\nCheck the result yourself (read the diff, run the check) before telling the user it works. "
              f"The whole transcript: code_run(action=\"log\", id=\"{h['mid']}\").")


def _post_result(h: dict[str, Any], card: dict[str, Any]) -> None:
    from . import factory
    factory.audit(card)
    st = {"completed": "done", "cancelled": "stopped", "blocked": "failed", "failed": "failed", "limited": "failed"}.get(
        str(card.get("outcome")), "done")
    if not h.get("consumed"):
        _mail(h, report_text(h, card), kind="system" if st != "done" else "text", key="end")
    try:
        swarm_store.default().record_child_finish(
            h["mid"], run_id=h.get("run_id"), status=st, summary=str(card.get("result") or "")[:500],
            cost_usd=card.get("cost_usd") if isinstance(card.get("cost_usd"), (int, float)) else None,
            input_tokens=h.get("input_tokens") or None, output_tokens=h.get("output_tokens") or None,
            count_spend=False)
    except Exception:  # noqa: BLE001
        log.warning("coder_bg: member %s not settled", h.get("mid"), exc_info=True)


def _consume_end_mail(h: dict[str, Any]) -> None:
    """The parent read the result from code_run itself: its wake mail is not needed any more."""
    h["consumed"] = True
    save(h)
    try:
        st = swarm_store.default()
        m = st.find_message(h["run_id"], "coder", f"{h['mid']}|end")
        if m and not m.get("read_at"):
            with st.tx() as c:
                c.execute("UPDATE messages SET read_at=?, meta=json_set(COALESCE(meta,'{}'), '$.woke', 1) WHERE id=?",
                          (time.time(), m["id"]))
    except Exception:  # noqa: BLE001
        pass


# ------------------------------------------------------------------------------------------------ talking to a run
def send(h: dict[str, Any], text: str, *, by: str = "vixi", question_id: str | None = None) -> dict[str, Any]:
    """A message (steer) or an answer to the coder's question. Written to the member transcript first: the audit trail."""
    text = str(text or "").strip()[:8000]
    if not text:
        return {"ok": False, "error": {"code": "invalid", "message": "text is required"}}
    open_q = [q for q, v in (h.get("questions") or {}).items() if not v.get("answered")]
    qid = question_id or (open_q[-1] if len(open_q) >= 1 else None)
    who = "The user" if by == "user" else "Vixi"
    if not h.get("durable"):
        return {"ok": False, "error": {"code": "not_supported", "message": "This run is on an older Vixi app: it cannot take "
                                                                            "messages. Stop it and start a new one, or let it finish."}}
    tr.append(h["run_id"], h["mid"], [{"role": "user", "content": (f"{who} answered: " if qid else f"{who}: ") + text}])
    res = node("coder-send", {"node_id": h.get("node_id"), "node": h.get("node"),
                              "args": {"run_id": h["node_run_id"], "text": text, **({"question_id": qid} if qid else {})}}, timeout=60)
    if not res.get("ok"):
        return {"ok": False, "error": {"code": _err_code(res) or "not_delivered", "message": _err_msg(res) or "not delivered"}}
    r = res.get("result") if isinstance(res.get("result"), dict) else {}
    if qid and r.get("how") == "answer":
        q = h["questions"].get(qid)
        if q is not None:
            q.update(answered=True, answer=text[:2000])
        save(h)
    if h.get("finished") and r.get("how") == "resume":       # a finished run picked up again with this message
        h.update(finished=False, consumed=False)
        h.pop("card", None)
        save(h)
        try:
            swarm_store.default().record_child_start(h["root_session"], h["mid"], goal=f"{NAMES.get(h['agent'], h['agent'])} · "
                                                     + (h.get("why") or "follow-up"), run_id=h["run_id"])
        except Exception:  # noqa: BLE001
            pass
        _spawn(h)
    return {"ok": True, "delivered": bool(r.get("delivered", True)), "how": r.get("how") or "live",
            **({"answered": qid} if r.get("how") == "answer" else {})}


def status_of(h: dict[str, Any]) -> dict[str, Any]:
    d = _DRIVERS.get(h["mid"])
    name = NAMES.get(h["agent"], h["agent"])
    out: dict[str, Any] = {"id": h["mid"], "agent": name, "task": h.get("why") or h.get("task", "")[:120],
                           "state": "finished" if h.get("finished") else ("waiting for your answer" if any(
                               not q.get("answered") for q in (h.get("questions") or {}).values()) else "running"),
                           "elapsed": _dur((h.get("finished_at") or time.time()) - float(h.get("started_at") or time.time())),
                           "computer": h.get("node_label"), "folder": h.get("cwd")}
    if h.get("cost_usd") is not None:
        out["cost"] = f"${float(h['cost_usd']):.2f} ({name} plan)"
    if h.get("input_tokens") or h.get("output_tokens"):
        out["tokens"] = f"{_tok(h.get('input_tokens'))} in / {_tok(h.get('output_tokens'))} out"
    if not h.get("finished"):
        out["now"] = (d.mp.step if d else None) or h.get("step") or "working"
        if d:
            out["tool_calls"] = d.mp.tool_count
            tail = (d.mp.text or d.mp.summary or "").strip()
            if tail:
                out["last_words"] = tail[-300:]
        if h.get("progress"):
            out["progress"] = h["progress"][-3:]
    qs = [{"question_id": k, "text": v.get("text"), **({"options": v["options"]} if v.get("options") else {})}
          for k, v in (h.get("questions") or {}).items() if not v.get("answered")]
    if qs:
        out["open_questions"] = qs
    if h.get("finished") and isinstance(h.get("card"), dict):
        out["report"] = report_text(h, h["card"])
    return out


def wait(h: dict[str, Any], timeout_s: float) -> dict[str, Any]:
    """Block until the run ends or asks a question (or ``timeout_s``)."""
    end = time.time() + max(1.0, min(float(timeout_s), 300.0))
    seen_q = {k for k, v in (h.get("questions") or {}).items() if not v.get("answered")}
    while time.time() < end:
        cur = load(h["mid"]) or h
        d = _DRIVERS.get(h["mid"])
        live = d.h if d else cur
        if live.get("finished"):
            _consume_end_mail(live)
            return status_of(live)
        if {k for k, v in (live.get("questions") or {}).items() if not v.get("answered")} - seen_q:
            return status_of(live)
        if d is None:
            if cur.get("durable") and not cur.get("finished"):
                _spawn(cur)
            time.sleep(1.0)
            continue
        with d.cond:
            d.cond.wait(timeout=min(5.0, max(0.1, end - time.time())))
    return {**status_of(load(h["mid"]) or h), "note": "Still running. You will be woken when it finishes or asks something: "
                                                     "end your turn, or do other work meanwhile."}


def log_of(h: dict[str, Any], offset: int = 0, limit: int = 40) -> dict[str, Any]:
    rows, cursor, _trunc = tr.read(h["run_id"], h["mid"], after=offset or None)
    rows = rows[: max(1, min(int(limit or 40), 200))]
    lines = []
    for r in rows:
        role = r.get("role")
        c = str(r.get("content") or "")
        if r.get("tool_calls"):
            for tc in r["tool_calls"]:
                fn = tc.get("function") or {}
                lines.append(f"[{r.get('idx')}] tool {fn.get('name')}: {str(fn.get('arguments') or '')[:300]}")
        elif role == "tool":
            lines.append(f"[{r.get('idx')}] -> {c[:400]}")
        elif c:
            lines.append(f"[{r.get('idx')}] {role}: {c[:1200]}")
    text = "\n".join(lines)
    nxt = rows[-1].get("idx") if rows else cursor
    return {"id": h["mid"], "entries": text[:12000], "next_offset": nxt, "more": len(rows) >= limit}


def stop(h: dict[str, Any]) -> dict[str, Any]:
    if h.get("finished"):
        return {"ok": True, "already": "finished"}
    try:
        swarm_store.default().request_stop(h["run_id"], h["mid"])
    except Exception:  # noqa: BLE001
        pass
    if h.get("durable"):
        res = node("coder-cancel", {"node_id": h.get("node_id"), "node": h.get("node"), "args": {"run_id": h["node_run_id"]}}, timeout=45)
        if not res.get("ok"):
            return {"ok": False, "error": {"code": _err_code(res) or "not_stopped", "message": _err_msg(res)}}
    return {"ok": True, "stopping": h["mid"]}


# ------------------------------------------------------------------------------------------------ the parent's tool
CODE_RUN = {
    "name": "code_run",
    "description": (
        "Follow, talk to or stop a coding agent started with code_delegate (it runs on its own on the user's computer). "
        "status: what it is doing now (cost, tokens, open questions); answer: reply to its question (it waits for you); "
        "send: steer it mid-run (it reads the message at once, or continues the finished session with it); wait: block up to "
        "timeout_s (≤300) for it to finish or ask; log: its full transcript, paged (only when the report is not enough); "
        "stop; list: every coding run of this chat. You are woken by itself when it finishes or asks: do not poll."),
    "parameters": {"type": "object", "properties": {
        "action": {"type": "string", "enum": ["status", "answer", "send", "wait", "log", "stop", "list"]},
        "id": {"type": "string", "description": "The run's id from code_delegate (coder:...); default: this chat's only/latest run."},
        "text": {"type": "string", "description": "answer / send: the message."},
        "question_id": {"type": "string", "description": "answer: which question (default: the open one)."},
        "timeout_s": {"type": "number", "description": "wait: at most 300."},
        "offset": {"type": "integer", "description": "log: entries after this index."},
    }, "required": ["action"]},
}


def _pick(p: dict[str, Any], root: str) -> dict[str, Any] | None:
    want = str(p.get("id") or "").strip()
    mine = [h for h in handles() if h.get("root_session") == root]
    if want:
        for h in mine:
            if h["mid"] == want or h["mid"].endswith(want) or h.get("node_run_id") == want:
                d = _DRIVERS.get(h["mid"])
                return d.h if d else h
        return None
    live = [h for h in mine if not h.get("finished")]
    h = (live or mine or [None])[0]
    if h is None:
        return None
    d = _DRIVERS.get(h["mid"])
    return d.h if d else h


def code_run(p: dict[str, Any], session_id: Any) -> dict[str, Any]:
    from . import time_common as tc
    root = str(tc.attribution(session_id).get("vixi_session") or session_id or "")
    act = str(p.get("action") or "status")
    if act == "list":
        return {"ok": True, "runs": [status_of(h) for h in handles() if h.get("root_session") == root][:12]}
    h = _pick(p, root)
    if h is None:
        return {"ok": False, "error": {"code": "not_found", "message": "No coding run with that id in this chat. "
                                                                        "code_run(action=\"list\") shows them."}}
    if act == "status":
        if not h.get("finished") and h.get("durable") and h["mid"] not in _DRIVERS:
            _spawn(h)        # nobody followed it (an old gateway died): follow it again now
        if h.get("finished"):
            _consume_end_mail(h)
        return {"ok": True, **status_of(h)}
    if act in ("answer", "send"):
        return send(h, str(p.get("text") or ""), question_id=str(p["question_id"]) if p.get("question_id") else None) \
            if act == "send" or p.get("question_id") or any(not q.get("answered") for q in (h.get("questions") or {}).values()) \
            else {"ok": False, "error": {"code": "no_question", "message": "It has no open question; use send to steer it."}}
    if act == "wait":
        try:
            t = float(p.get("timeout_s") or 240)
        except (TypeError, ValueError):
            t = 240.0
        return {"ok": True, **wait(h, t)}
    if act == "log":
        return {"ok": True, **log_of(h, int(p.get("offset") or 0))}
    if act == "stop":
        return stop(h)
    return {"ok": False, "error": {"code": "invalid", "message": f"unknown action {act}"}}


def handle(params, **kwargs):
    try:
        return json.dumps(code_run(dict(params or {}), kwargs.get("session_id")), ensure_ascii=False, default=str)
    except client.AgentUnavailable as exc:
        return json.dumps({"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}})
