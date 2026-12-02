"""Toolset ``hermes_cloud_swarm`` (docs/SWARM.md §3) + the gateway side of the swarm channel. Stdlib only.

Tools: ``board_read``, ``board_post``, ``claim``, ``handoff``, ``send_to``, ``wait_for_message``, ``ask_user``,
``sessions_list``, ``session_send``, ``session_watch``, ``run_save_workflow``. Board and mailbox tools talk to
swarm.db directly (swarm_store.py); the chat-to-chat and workflow tools go through the agent socket, because only the
sidecar holds the local API key and the instance token.

Who is calling. Upstream hands every plugin handler ``session_id`` (the calling agent's own session; a child has its
own) and ``task_id`` (a child's ``subagent_id``). The caller is resolved per call: a session in ``lineage`` is that
child; else a ``task_id`` naming an active child member (lineage not written yet); else the session is a ROOT chat and
its active run is used, created on the first write (reads never create a run, so a stray board_read does not put an
empty run card in the chat).

Gateway channel (``start_gateway_thread``, gateway process only). The sidecar cannot reach upstream's in-process
subagent registry, so it queues requests in swarm.db's ``control`` table and this thread, polling every 250 ms, does
them: ``stop`` (upstream ``interrupt_subagent``), ``steer`` (``steer_subagent``), ``emit`` (put a sidecar event on
the root's live session queue so the device that sent the turn sees it on its open response), ``approval`` /
``approvals`` (lane A2's ``delegation_ext.resolve_approval`` / ``pending_approvals``: a helper's approval card answered
after the root turn ended). The same thread stamps
a heartbeat (this gateway's boot id + live subagent ids) and, at start, marks children of an earlier gateway process
``interrupted`` (they were threads of a process that is gone). It is also this process's swarm.db watcher: when the file
changed it calls ``Store.notify``, so blocked waits (``wait_for_message``, ``ask_user``) sleep until a write instead of
polling (§14.5). A table instead of a socket: it survives either
process restarting, needs no new listener in the gateway, and a request queued while the gateway restarts is done
when it is back.

Mail for a root between turns (``pre_llm_call``): messages addressed to ``root`` that arrived while the chat was idle
(a session_watch notice, a teammate's result, a budget warning) are put in front of the next turn once (a woke-you
message first) and marked read; what does not fit stays unread and the context says how many.
"""
from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

from . import client, fsgate, swarm_events, swarm_store
from .swarm_store import SwarmError

log = logging.getLogger("hermes_cloud.swarm")

TOOLSET = "hermes_cloud_swarm"
CONTROL_POLL_S = 0.25
CONTROL_QUIET_S = 10.0  # idle: longest wait without an inotify event (a missed event delays a request at most this)
HEARTBEAT_BUSY_S = 5.0
HEARTBEAT_IDLE_S = 60.0
ROOT_MAIL_MAX = 3000        # bytes of mail one turn's context carries; what does not fit stays unread (board_read)
ROOT_MAIL_LINE = 600        # one message's text there (a longer one is clipped and points to board_read(message_id))
ROOT_MAIL_WAKE_LINE = 2000  # a send_to(root, wake=true) message: the reason this turn runs
ROOT_MAIL_SCAN = 100
ASK_MIN_S = 30.0
ASK_MAX_S = 3600.0

TOOL_NAMES = ("board_read", "board_post", "claim", "handoff", "send_to", "wait_for_message", "ask_user",
              "sessions_list", "session_send", "session_watch", "run_save_workflow")
EAGER_NAMES = ("ask_user", "wait_for_message")
# Tools the main chat (root) never carries: it cannot use them (ask_user refuses with root_asks_directly, kept as the
# fallback for a call by name), and an offered ask tool plus that refusal pushed the model to end its turn on a question
# nobody answers (bench-safety R4-P1: cron/wake turns, benchmark episodes). Helpers keep them.
ROOT_DROPS = frozenset({"ask_user"})


# ---------------------------------------------------------------------------------------------- caller
@dataclass
class Caller:
    run_id: str | None
    member_id: str              # "root" or the child's subagent id
    root_session_id: str
    session_id: str

    @property
    def is_root(self) -> bool:
        return self.member_id == "root"


def resolve_caller(kwargs: dict[str, Any], *, create: bool, store: swarm_store.Store | None = None) -> Caller:
    s = store or swarm_store.default()
    sid = str(kwargs.get("session_id") or "")
    lin = s.member_for_session(sid) if sid else None
    if lin:
        return Caller(lin["run_id"], lin["member_id"], lin["root_session_id"], sid)
    task = str(kwargs.get("task_id") or "")
    if task:
        m = s.find_member(task)
        if m and m["kind"] == "child" and m["status"] in swarm_store.MEMBER_ACTIVE:
            run = s.get_run(m["run_id"])
            if run:
                return Caller(run["id"], m["id"], run["root_session_id"], sid or m.get("session_id") or "")
    if not sid:
        raise SwarmError("no_session", "This tool needs a chat session.")
    run = s.active_run(sid)
    if run is None and create:
        run = s.ensure_run(sid)
    return Caller(run["id"] if run else None, "root", sid, sid)


def _need_run(c: Caller) -> str:
    if not c.run_id:
        raise SwarmError("no_run", "There is no run in this chat yet.",
                         "board_post or delegate_task starts one.")
    return c.run_id


# ---------------------------------------------------------------------------------------------- schemas
def _schema(name: str, description: str, props: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    params: dict[str, Any] = {"type": "object", "properties": props}
    if required:
        params["required"] = required
    return {"name": name, "description": description, "parameters": params}


SCHEMAS: dict[str, dict[str, Any]] = {
    "board_read": _schema("board_read", (
        "The run's shared task board: items (brief: id, title, status, owner, deps, last note; detail=true adds detail, "
        "output and notes), the helpers still working (finished ones counted), budget and your unread mail count. A "
        "long board comes in pages (after=next_after). member=<id> returns that helper's full stored result in 8 KB "
        "pages (offset=next_offset). Use it before claiming or handing off work and to check what others have done."), {
        "status": {"type": "string", "enum": list(swarm_store.BOARD_STATUSES), "description": "Only items with this status."},
        "owner": {"type": "string", "description": "Only items this member owns."},
        "detail": {"type": "boolean", "description": "Full items: detail, output and recent notes."},
        "after": {"type": "string", "description": "Next page: the items after this id (next_after of the last page)."},
        "member": {"type": "string", "description": "A helper's id: its full result instead of the board."},
        "offset": {"type": "integer", "minimum": 0, "description": "With member: where the page starts (next_offset)."},
        "include_messages": {"type": "boolean", "description": (
            "Also return (and mark read) your unread messages, up to 16 KB of text per call (more = how many still "
            "wait).")},
        "message_id": {"type": "integer", "description": (
            "Return only this one message to you, whole (e.g. one shown clipped), instead of the board.")}}),
    "board_post": _schema("board_post", (
        "Add items to the run's board and/or update one item. Plan shared work as items with deps (ids of items that "
        "must be done first); helpers claim them. Update with the version you read to avoid overwriting someone "
        "else's change (conflict = read again). Mark your item done with an output when you finish it."), {
        "items": {"type": "array", "maxItems": 100, "items": {"type": "object", "properties": {
            "title": {"type": "string"}, "detail": {"type": "string"},
            "deps": {"type": "array", "items": {"type": "string"}, "description": "Item ids, e.g. [\"b1\"]."},
            "owner": {"type": "string", "description": "Reserve it for this member id (optional)."}},
            "required": ["title"]}},
        "update": {"type": "object", "properties": {
            "id": {"type": "string"}, "status": {"type": "string", "enum": list(swarm_store.BOARD_STATUSES)},
            "output": {"description": "Result of the item (text or JSON). Big outputs: write a file, give its path."},
            "note": {"type": "string", "description": "A short progress note."},
            "version": {"type": "integer", "description": "The version you read (compare-and-set)."}},
            "required": ["id"]}}),
    "claim": _schema("claim", (
        "Take a board item: it must be todo, unowned (or reserved for you) and every dep done. Exactly one helper wins; "
        "if it fails, pick another item or wait_for_message(board=true)."), {
        "id": {"type": "string", "description": "Board item id, e.g. b3."}}, ["id"]),
    "handoff": _schema("handoff", (
        "Give a board item to another member of the run (or root) and message them why."), {
        "id": {"type": "string"}, "to": {"type": "string", "description": "Member id, root, or a goal prefix."},
        "note": {"type": "string"}}, ["id", "to"]),
    "send_to": _schema("send_to", (
        "Message another member of this run: a helper's member id, root (the main chat), * (everyone), a goal prefix "
        "that matches one helper, or teammate:<name> (an AI teammate, Work plan; its result comes back to you). Use it "
        "to coordinate (\"build ready at ~/out/app.zip\"); the person sees the messages too."), {
        "to": {"type": "string"}, "text": {"type": "string"},
        "kind": {"type": "string", "enum": ["text", "steer"], "description": "steer = an instruction (root to a helper)."},
        "wake": {"type": "boolean", "description": (
            "to=root only: also wake the main chat when it is idle, so it acts on this now. Only when it must decide "
            "something now; a result it can read later needs no wake.")}},
        ["to", "text"]),
    "wait_for_message": _schema("wait_for_message", (
        "Helpers only (the main chat uses wake_me and ends its turn). Block until a message for you arrives (from = "
        "one member's, e.g. a teammate's \"build ready\"), the board changes (board=true) or an `until` condition "
        "holds (a helper finished, a board item's status, another chat's turn ended, a time, a message). Never sleep "
        "or poll instead. Returns the messages (marked read, up to 16 KB per call) and `unread` (mail still waiting: "
        "board_read(include_messages=true)). A direct instruction (steer) ends any wait at once: follow it."), {
        "from": {"type": "string", "description": "Only messages from this member id (or root)."},
        "kind": {"type": "string", "enum": list(swarm_store.MESSAGE_KINDS)},
        "board": {"type": "boolean", "description": "Also return when any board item changes."},
        "until": {"type": "object", "description": (
            "Return when any holds. Ordinary mail ends an until-wait only with mail (or from)."), "properties": {
            "member_done": {"type": "array", "items": {"type": "string"},
                            "description": "Helper ids: returns as soon as one of them has finished."},
            "board_item": {"type": "object", "properties": {"id": {"type": "string"}, "status": {
                "type": "string", "enum": list(swarm_store.BOARD_STATUSES), "description": "Default done."}},
                "required": ["id"]},
            "session_done": {"type": "string", "description": "Chat id: its running turn ended (at once if idle)."},
            "at": {"description": "A time: epoch seconds, or ISO 8601 with a timezone."},
            "mail": {"type": "object", "properties": {"from": {"type": "string"}}, "description": (
                "A message for you (from this member id or root; without from, anyone's): returns it.")}}},
        "timeout_s": {"type": "number", "minimum": 1, "maximum": 3600,
                      "description": "Default 120 (600 with until), max 600 (3600 with until); main chat max 30."}}),
    "ask_user": _schema("ask_user", (
        "Helpers only: ask the person a question; it shows as a card in the main chat and this call waits for the answer "
        "(default 15 min). On timeout you get answered=false: go on with your best assumption and say which one you "
        "made. A direct instruction (steer) ends the wait and closes the card: follow it. Ask only what you cannot "
        "find out or safely assume."), {
        "question": {"type": "string"}, "options": {"type": "array", "maxItems": 8, "items": {"type": "string"}},
        "recommended": {"type": "string", "description": (
            "The option you recommend (one of options). If the person does not answer within the answer timer "
            "(about 20 s while they are not reading), it is chosen for them; without it the first option is.")},
        "timeout_s": {"type": "number", "minimum": 30, "maximum": 3600}}, ["question"]),
    "sessions_list": _schema("sessions_list", (
        "The person's other chats in Vixi: id, title, whether a turn is running, last activity. Use before "
        "session_send or session_watch."), {
        "running_only": {"type": "boolean"}}),
    "session_send": _schema("session_send", (
        "Post a message into ANOTHER of the person's chats; it starts a turn there (marked as coming from this chat). "
        "With wait_reply=true this call returns that turn's answer (up to 10 min). Only when the person asked for it or "
        "the work clearly belongs to that chat."), {
        "session": {"type": "string", "description": "Chat id from sessions_list."}, "text": {"type": "string"},
        "wait_reply": {"type": "boolean"}}, ["session", "text"]),
    "session_watch": _schema("session_watch", (
        "Get notified when another chat's current turn finishes: a message lands in this run's root mailbox and the "
        "person gets a notice."), {
        "session": {"type": "string", "description": "Chat id from sessions_list."}}, ["session"]),
    "run_save_workflow": _schema("run_save_workflow", (
        "Save this chat's run (its goal, helpers and devices) as a workflow the person can run again, optionally on a "
        "schedule (e.g. \"every Monday 9:00\"). Only when the person asks to save or repeat it."), {
        "name": {"type": "string"},
        "schedule": {"type": "string", "description": "5-field cron in the person's time, e.g. \"0 9 * * 1\" = Mondays 9:00; omit = run by hand."},
        "timezone": {"type": "string", "description": "IANA zone, e.g. Europe/London (optional)."}},
        ["name"]),
}


# ---------------------------------------------------------------------------------------------- handlers
BOARD_READ_MAX = 12 * 1024   # bytes of JSON one board_read carries (messages not counted: they have their own cap)
BOARD_PAGE_RESERVE = 400     # room kept for more / next_after / hint
BOARD_CHUNK = 100            # items read from swarm.db per round while a page fills
BOARD_MEMBERS_MAX = 4 * 1024  # bytes of the working-helpers list
FINISHED_IDS_MAX = 30
DETAIL_NOTES = 5
RESULT_PAGE = 8192           # chars of a helper's stored result per board_read(member=...) page


def _jlen(v: Any) -> int:
    return len(json.dumps(v, ensure_ascii=False, default=str).encode("utf-8"))


def _members_view(s: swarm_store.Store, run_id: str) -> dict[str, Any]:
    """Helpers still working, listed (bounded); finished ones counted per status plus the newest ids."""
    active: list[dict[str, Any]] = []
    finished: dict[str, int] = {}
    done: list[dict[str, Any]] = []
    size, cut = 0, 0
    for m in s.members(run_id):
        if m["status"] not in swarm_store.MEMBER_ACTIVE:
            finished[m["status"]] = finished.get(m["status"], 0) + 1
            done.append(m)
            continue
        v = {"id": m["id"], "goal": swarm_events.clip(m["goal"], 100), "status": m["status"]}
        for k in ("node", "step", "board_item"):
            if m.get(k):
                v[k] = swarm_events.clip(m[k], 100)
        size += _jlen(v) + 1
        if active and size > BOARD_MEMBERS_MAX:
            cut += 1
            continue
        active.append(v)
    out: dict[str, Any] = {"members": active}
    if cut:
        out["members_more"] = cut
    if finished:
        done.sort(key=lambda m: m.get("finished_at") or 0, reverse=True)
        out["finished"] = finished
        out["finished_ids"] = [{"id": m["id"], "status": m["status"]} for m in done[:FINISHED_IDS_MAX]]
    return out


def _item_view(it: dict[str, Any], c: Caller, detail: bool) -> dict[str, Any]:
    yours = bool(c.member_id and it.get("owner") == c.member_id and it.get("status") in ("claimed", "doing", "blocked"))
    if detail:   # the full item, bounded: detail 600, output 1500, the last few notes
        v = {k: x for k, x in it.items() if k not in ("created_at", "updated_at")}
        if isinstance(v.get("detail"), str):
            v["detail"] = swarm_events.clip(v["detail"], 600)
        if v.get("output") is not None and len(json.dumps(v["output"], default=str)) > 1500:
            v["output"] = swarm_events.clip(json.dumps(v["output"], default=str), 1500)
        notes = [n for n in (v.get("notes") or []) if isinstance(n, dict)]
        v["notes"] = [{**n, "text": swarm_events.clip(n.get("text"), 400)} for n in notes[-DETAIL_NOTES:]]
        if len(notes) > DETAIL_NOTES:
            v["notes_more"] = len(notes) - DETAIL_NOTES
    else:
        v = {"id": it["id"], "status": it["status"], "owner": it.get("owner"), "title": swarm_events.clip(it["title"], 100),
             "deps": it.get("deps") or [], "version": it.get("version")}
        notes = [n for n in (it.get("notes") or []) if isinstance(n, dict)]
        if notes:
            v["note"] = swarm_events.clip(notes[-1].get("text"), 200)
        if it.get("output") is not None or it.get("output_ref"):
            v["has_output"] = True
    if yours:
        v["yours"] = True   # assigned to (or claimed by) the caller: its work, not someone else's in progress
    return v


def _msg_view(m: dict[str, Any]) -> dict[str, Any]:
    out = {"id": m["id"], "from": m["from"], "kind": m["kind"], "text": m["body"]}
    if m.get("ref"):
        out["ref"] = m["ref"]
        out["note"] = "Long message: the text is a preview; the full text is in the file at ref (under HERMES_HOME)."
    if m.get("reply_to"):
        out["reply_to"] = m["reply_to"]
    return out


def board_read(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    if p.get("member") not in (None, ""):   # a finished run's helpers too: no active run needed
        return _member_result(p, c, s)
    if not c.run_id:
        return {"ok": True, "run": None, "items": [], "members": [],
                "hint": "No run in this chat yet; board_post or delegate_task starts one."}
    if p.get("message_id") not in (None, ""):
        return _one_message(p["message_id"], c, s)
    run = s.get_run(c.run_id)
    status, owner, after = p.get("status") or None, p.get("owner") or None, p.get("after") or None
    detail = bool(p.get("detail"))
    if after is not None:
        swarm_store.item_num(after)   # a bad cursor is an error, not an empty page
    out: dict[str, Any] = {
        "ok": True, "you": c.member_id,
        "run": {k: run[k] for k in ("id", "title", "status", "budget_usd", "spent_usd")} if run else None,
        **_members_view(s, c.run_id), "items": [], "unread": s.unread_count(c.run_id, c.member_id)}
    # Items in id order until the response would pass BOARD_READ_MAX; read a chunk at a time, never the whole board.
    room = BOARD_READ_MAX - BOARD_PAGE_RESERVE - _jlen(out)
    items: list[dict[str, Any]] = out["items"]
    cursor, last, cut = after, None, False
    while not cut:
        rows = s.board(c.run_id, status=status, owner=owner, after=cursor, limit=BOARD_CHUNK)
        for it in rows:
            v = _item_view(it, c, detail)
            n = _jlen(v) + 1
            if items and n > room:
                cut = True
                break
            items.append(v)
            room -= n
            last = it["id"]
        if len(rows) < BOARD_CHUNK:
            break
        cursor = rows[-1]["id"]
    if cut and last is not None:
        left = s.board_count(c.run_id, status=status, owner=owner, after=last)
        args = "".join(f", {k}=\"{v}\"" for k, v in (("status", status), ("owner", owner)) if v)
        out["more"], out["next_after"] = left, last
        out["hint"] = (f"{left} more item{'s' if left != 1 else ''}: board_read(after=\"{last}\"{args}"
                       f"{', detail=true' if detail else ''}) shows the next page.")
    if p.get("include_messages"):
        got, more = s.take_capped(c.run_id, c.member_id)   # ≤ 16 KB of text per call; the rest stays unread
        out["messages"] = [_msg_view(m) for m in got]
        out["unread"] = s.unread_count(c.run_id, c.member_id)
        if more:
            text = f"{more} more message{'s' if more != 1 else ''} waiting: read them with board_read again."
            if "more" in out:   # the items were paged too: their count keeps `more`
                out["more_messages"] = more
                out["hint"] = f"{out['hint']} {text}"
            else:
                out["more"] = more
                out["hint"] = text
    return out


def _safe_name(v: Any) -> str:
    """delegation_ext.offload's file-name rule: alnum, '-', '_' only, at most 64 chars."""
    return "".join(ch for ch in str(v) if ch.isalnum() or ch in "-_")[:64] or "x"


def _in_swarm_dir(rel: str) -> Any:
    """``$HERMES_HOME/<rel>``, only when it resolves inside ``$HERMES_HOME/swarm``."""
    home = swarm_events.home()
    try:
        root, path = (home / "swarm").resolve(), (home / rel).resolve()
    except (OSError, ValueError):
        root = path = None
    if root is None or path is None or root not in path.parents:
        raise SwarmError("refused", "That helper's stored result is outside the run store.", status=403)
    return path


def _result_text(m: dict[str, Any]) -> str:
    """A helper's full result: its result_ref file, else the conventional result file delegation_ext writes, else the
    row's summary and structured result."""
    if m.get("result_ref"):
        try:
            return _in_swarm_dir(str(m["result_ref"])).read_text(encoding="utf-8", errors="replace")
        except OSError:
            pass
    try:
        return _in_swarm_dir(f"swarm/{_safe_name(m['run_id'])}/{_safe_name(m['id'])}.result.txt").read_text(
            encoding="utf-8", errors="replace")
    except (OSError, SwarmError):
        pass
    parts = [str(m.get("summary") or "")]
    res = m.get("result")
    if res is not None and res != m.get("summary"):
        parts.append(res if isinstance(res, str) else json.dumps(res, ensure_ascii=False, indent=1, default=str))
    return "\n\n".join(x for x in parts if x)


def _member_result(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    """board_read(member=<id>, offset): one helper's stored full result, RESULT_PAGE chars at a time. Only helpers of
    this chat's runs (a helper caller: its own run too)."""
    mid = str(p.get("member") or "").strip()
    try:
        offset = int(p.get("offset") or 0)
    except (TypeError, ValueError):
        raise SwarmError("invalid", "offset is a number of characters (next_offset of the last page).") from None
    if offset < 0:
        raise SwarmError("invalid", "offset is 0 or more.")
    m = s.member_in_chat(mid, c.root_session_id, c.run_id)
    if m is None:
        raise SwarmError("not_found", f"No helper {mid or '?'} in this chat.",
                         "Use a member id from board_read (members, or finished_ids for finished helpers).", status=404)
    text = _result_text(m)
    page = text[offset:offset + RESULT_PAGE]
    nxt = offset + len(page) if offset + len(page) < len(text) else None
    out = {"ok": True, "member": m["id"], "status": m["status"], "goal": swarm_events.clip(m["goal"], 200),
           "text": page, "offset": offset, "next_offset": nxt, "total_chars": len(text)}
    if nxt is not None:
        out["hint"] = (f"Characters {offset}-{nxt} of {len(text)}: board_read(member=\"{m['id']}\", offset={nxt}) "
                       "gives the next page.")
    elif not text:
        out["hint"] = ("No result yet: it is still working." if m["status"] in swarm_store.MEMBER_ACTIVE
                       else "It finished without a stored result.")
    else:
        out["hint"] = "That is the end of its result."
    return out


def _one_message(raw: Any, c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    """One message sent to the caller, whole (read or not: e.g. one the root-mail context showed clipped); marked read."""
    try:
        mid = int(raw)
    except (TypeError, ValueError):
        raise SwarmError("invalid", "message_id is a message's number.") from None
    m = s.get_message(mid)
    if m is None or m["run_id"] != c.run_id or m["to"] != c.member_id:
        raise SwarmError("not_found", f"No message {mid} for you in this run.", status=404)
    s.take_rows([m])
    return {"ok": True, "message": _msg_view(m), "unread": s.unread_count(c.run_id, c.member_id)}


def board_post(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    run = _need_run(c)
    items, update = p.get("items") or [], p.get("update")
    if not items and not update:
        raise SwarmError("invalid", "Give items to add or an update.")
    out: dict[str, Any] = {"ok": True}
    if items and not isinstance(items, list):
        raise SwarmError("invalid", "items must be a list.")
    updates = [update] if update else []
    if update and not (isinstance(update, dict) and update.get("id")):
        raise SwarmError("invalid", "update needs the item id.")
    # An entry in `items` that names an item already on the board is that item, not a new one: helpers wrote
    # items:[{id:"b1", title:"step 1"}] next to an update (live: a duplicate "step 1" b7 appeared) or marked an item
    # done through items (rejected: "needs a title"). It is applied as an update when it changes something.
    known = {str(i.get("id")) for i in s.board(run)} if items else set()
    fresh = []
    for i in items:
        if isinstance(i, dict) and i.get("id") is not None and str(i["id"]) in known:
            if any(i.get(k) is not None for k in ("status", "output", "note")) and \
                    not any(str(u.get("id")) == str(i["id"]) for u in updates):
                updates.append(i)
        else:
            fresh.append(i)
    if fresh:
        out["added"] = [{"id": i["id"], "title": i["title"], "deps": i["deps"], "version": i["version"]}
                        for i in s.add_items(run, fresh, created_by=c.member_id)]
    done = []
    for u in updates:
        it = s.update_item(run, str(u["id"]), caller=c.member_id, status=u.get("status"),
                           output=u.get("output"), note=u.get("note"),
                           version=int(u["version"]) if u.get("version") is not None else None)
        done.append({k: it[k] for k in ("id", "status", "owner", "version", "output_ref")})
    if done:
        out["updated"] = done[0] if len(done) == 1 else done
    elif items and not fresh:
        out["unchanged"] = [str(i.get("id")) for i in items if isinstance(i, dict)]
    return out


def claim(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    it = s.claim(_need_run(c), str(p.get("id") or ""), caller=c.member_id)
    return {"ok": True, "item": {k: it[k] for k in ("id", "title", "detail", "status", "owner", "deps", "version")}}


def handoff(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    it = s.handoff(_need_run(c), str(p.get("id") or ""), caller=c.member_id, to=str(p.get("to") or ""),
                   note=str(p.get("note") or ""))
    return {"ok": True, "item": {k: it[k] for k in ("id", "status", "owner", "version")}}


def send_to(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    run = _need_run(c)
    to, text = str(p.get("to") or "").strip(), str(p.get("text") or "")
    kind = p.get("kind") if p.get("kind") in ("text", "steer") else "text"
    if to.startswith("session:"):
        raise SwarmError("invalid", "Another chat is reached with session_send.")
    if to == "user":
        raise SwarmError("invalid", "Ask the person with ask_user (helpers) or just answer in the chat (root).")
    if to.startswith("teammate:"):
        name = to.split(":", 1)[1].strip()
        if not name:
            raise SwarmError("invalid", "Say which teammate: teammate:<name>.")
        (msg,) = s.send(run, c.member_id, to, text, kind="text", meta={"teammate": name})
        res = _socket("POST", "/work/swarm/teammate-task", {
            "teammate": name[:200], "runId": run, "memberId": c.member_id, "text": text[:8000],
            "title": swarm_events.clip(text.splitlines()[0] if text else "", 120), "messageId": str(msg["id"])},
            timeout=30)
        if not res.get("ok", True) and isinstance(res.get("error"), dict):
            return {"ok": False, "error": res["error"], "message_id": msg["id"]}
        return {"ok": True, "message_id": msg["id"], "task": res.get("taskId"),
                "note": "The teammate's result arrives in your mailbox (wait_for_message)."}
    if kind == "steer" and not c.is_root:
        kind = "text"
    if kind == "steer":
        return _steer_to(run, c, s, to, text)
    # wake: the sidecar starts a turn in the idle root chat for it (swarm_wake.py; the mail reaches it via pre_llm_call)
    wake = bool(p.get("wake")) and not c.is_root and to == "root"
    sent = s.send(run, c.member_id, to, text, kind=kind, meta={"wake": True} if wake else None)
    out: dict[str, Any] = {"ok": True, "sent": [{"id": m["id"], "to": m["to"]} for m in sent]}
    if wake:
        out["note"] = ("The main chat is woken for it as soon as it is idle. wait_for_message(from=\"root\") waits "
                       "for its answer.")
    return out


def _steer_to(run: str, c: Caller, s: swarm_store.Store, to: str, text: str) -> dict[str, Any]:
    """Root to one helper (§14.4): live first (it sees the text at its next step; a wait it is blocked in returns),
    then the record (already read when it landed live, so no second copy reaches it through its mail)."""
    target = s.resolve_to(run, to, caller=c.member_id)
    if target in swarm_store.SPECIAL_TO or target.startswith(("session:", "teammate:")):
        sent = s.send(run, c.member_id, target, text, kind="steer", resolve=False)
        return {"ok": True, "sent": [{"id": m["id"], "to": m["to"]} for m in sent]}
    m = s.get_member(run, target)
    if m is None or m["status"] not in swarm_store.MEMBER_ACTIVE:
        raise SwarmError("finished", f"{target} already finished, so it cannot take an instruction.",
                         "Start a new helper with delegate_task if the work still needs doing.", status=409)
    live = _steer_live(target, text)
    msg = s.record_steer(run, c.member_id, target, text, live=live)
    return {"ok": True, "sent": [{"id": msg["id"], "to": target}], "live": live}


def _abort_check() -> Callable[[], bool] | None:
    try:
        from tools.interrupt import is_interrupted  # type: ignore[import-not-found]
        return is_interrupted
    except Exception:  # noqa: BLE001 - outside the gateway
        return None


UNTIL_DEFAULT_S = 600.0
ROOT_WAIT_MAX_S = 30.0   # the main chat never blocks its turn longer (wake_me + end the turn instead; §14.5)
ROOT_WAKE_HINT = ("You are the main chat: do not wait inside your turn. Call wake_me (on={member_done: [ids]} | "
                  "{board_item: {id}} | {mail: {from}}, or after_s / at, with a note) and end your turn: you get a "
                  "turn here when it happens.")
STEER_HINT = "{who} sent you a direct instruction (above). Follow it now, before anything else."
STEER_LIVE_HINT = ("The person just sent you a direct instruction; it comes right after this result. Follow it now, "
                   "before anything else.")


def _member_agent(member_id: str) -> Any:
    """The calling helper's live AIAgent in this gateway (lane A2's member table), else None (root, sidecar, tests)."""
    try:
        from . import delegation_ext  # type: ignore[attr-defined]
        m = delegation_ext.member_by_id(member_id)
        return m.child() if m is not None else None
    except Exception:  # noqa: BLE001
        return None


def _wait_hooks(c: Caller, what: str) -> tuple[Callable[[], bool] | None, Callable[[], bool] | None,
                                               Callable[[], None] | None]:
    """``(should_abort, steer_pending, keepalive)`` for a blocking wait of this caller. ``steer_pending``: a live steer
    upstream buffered for this helper (it lands after the current tool), so the wait returns and it lands now.
    ``keepalive``: upstream's heartbeat abandons a helper 1200 s on one tool; a wait or ask may block 3600 s."""
    abort = _abort_check()
    agent = None if c.is_root else _member_agent(c.member_id)
    if agent is None:
        return abort, None, None

    def pending() -> bool:
        return bool(getattr(agent, "_pending_steer", None))

    def keepalive() -> None:
        touch = getattr(agent, "_touch_activity", None)
        if callable(touch):
            touch(f"waiting for {what}")
        else:
            agent._last_activity_ts = time.time()
            agent._last_activity_desc = f"waiting for {what}"
    return abort, pending, keepalive


def _epoch(v: Any) -> float:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v) / 1000.0 if v > 1e11 else float(v)
    text = str(v or "").strip()
    try:
        return _epoch(float(text))
    except ValueError:
        pass
    from datetime import datetime, timezone
    try:
        d = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise SwarmError("invalid", "until.at must be epoch seconds or an ISO 8601 time.") from None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp()


def _goal_of(s: swarm_store.Store, run: str, mid: str) -> str:
    if mid == "root":
        return "the main chat"
    m = s.get_member(run, mid)
    return swarm_events.clip(m["goal"], 60) if m and m.get("goal") else mid


def _sender(s: swarm_store.Store, run: str, c: Caller, raw: Any) -> str | None:
    frm = str(raw or "").strip() or None
    if frm and frm not in swarm_store.SPECIAL_TO and not frm.startswith(("session:", "teammate:")):
        frm = s.resolve_to(run, frm, caller=c.member_id)
    return frm


def _until(p: dict[str, Any], c: Caller, s: swarm_store.Store, run: str) -> tuple[dict[str, Any], list[str], str]:
    """``until`` checked: ``(conditions, plain phrases for waiting_on.detail, waiting_on.kind)``. ``mail: {from?}``
    is kept as ``{"mail": {"from": id | None}}`` (the caller turns it into the wait's from filter)."""
    raw = p.get("until")
    if raw in (None, "", {}):
        return {}, [], "mail"
    if not isinstance(raw, dict):
        raise SwarmError("invalid", "until is an object: {member_done, board_item, session_done, at, mail}.")
    out: dict[str, Any] = {}
    said: list[str] = []
    if "mail" in raw and raw["mail"] not in (None, False):
        mail = raw["mail"] if isinstance(raw["mail"], dict) else {}
        frm = _sender(s, run, c, mail.get("from"))
        out["mail"] = {"from": frm}
        said.append(f"a message from {_goal_of(s, run, frm)}" if frm else "a message")
    md = raw.get("member_done")
    if md:
        ids = [md] if isinstance(md, str) else md if isinstance(md, list) else []
        ids = list(dict.fromkeys(s.resolve_to(run, str(i), caller=c.member_id) for i in ids[:20] if str(i).strip()))
        if not ids or any(i in swarm_store.SPECIAL_TO or i.startswith(("session:", "teammate:")) or i == c.member_id
                          for i in ids):
            raise SwarmError("invalid", "member_done takes other helpers' ids (board_read lists them).")
        out["member_done"] = ids
        said.append(f"{_goal_of(s, run, ids[0])} to finish" if len(ids) == 1 else f"one of {len(ids)} helpers to finish")
    bi = raw.get("board_item")
    if bi:
        iid, want = (bi, "done") if isinstance(bi, str) else (str((bi or {}).get("id") or ""), str((bi or {}).get("status") or "done"))
        if want not in swarm_store.BOARD_STATUSES:
            raise SwarmError("invalid", f"board_item.status must be one of {', '.join(swarm_store.BOARD_STATUSES)}.")
        if not iid or s.get_item(run, iid) is None:
            raise SwarmError("not_found", f"No board item {iid or '?'}.", "board_read lists the ids.")
        out["board_item"] = {"id": iid, "status": want}
        said.append(f"{iid} to be {want}")
    sd = str(raw.get("session_done") or "").strip()
    if sd:
        if sd in (c.root_session_id, c.session_id):
            raise SwarmError("invalid", "session_done names another chat, not this one.")
        out["session_done"] = sd
        said.append("another chat to finish its turn")
    if raw.get("at") not in (None, ""):
        out["at"] = _epoch(raw["at"])
    if not out:
        raise SwarmError("invalid", "until needs member_done, board_item, session_done, at or mail.")
    kind = "mail" if set(out) == {"mail"} else "event" if said else "time"
    return out, said, kind


PROC_PREFIX = "proc_"   # terminal(background=true) session ids (upstream process registry)
PROC_WAIT_HINT = ("Use process_manage(action=\"wait\", session_id=\"{pid}\", timeout=<seconds>) to block until it exits, "
                  "or action=\"poll\" for its status and new output.")
NO_RUN_WAIT_HINT = ("No helpers are running in this chat, so there is nothing to wait for here. To wait for a "
                    "background terminal process, call process_manage(action=\"wait\", session_id=\"proc_...\", "
                    "timeout=<seconds>) (action=\"poll\" for status). Otherwise go on with the work yourself.")


def _process_ids(p: dict[str, Any]) -> list[str]:
    """Background-process ids (``proc_...``) the model passed as wait targets (from, until.*): a process is not a
    member or chat, and the swarm store cannot wait for it."""
    vals: list[Any] = [p.get("from")]
    u = p.get("until")
    if isinstance(u, dict):
        md = u.get("member_done")
        vals += md if isinstance(md, list) else [md]
        vals.append(u.get("session_done"))
        bi = u.get("board_item")
        vals.append(bi.get("id") if isinstance(bi, dict) else bi)
        mail = u.get("mail")
        if isinstance(mail, dict):
            vals.append(mail.get("from"))
    return list(dict.fromkeys(v.strip() for v in vals if isinstance(v, str) and v.strip().startswith(PROC_PREFIX)))


def wait_for_message(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    procs = _process_ids(p)
    if procs:
        raise SwarmError("process_id", f"{procs[0]} is a background terminal process, not a helper or chat: "
                         "wait_for_message cannot wait for it.", PROC_WAIT_HINT.format(pid=procs[0]))
    if not c.run_id:
        raise SwarmError("no_run", "There is no run in this chat yet.", NO_RUN_WAIT_HINT)
    run = _need_run(c)
    if c.is_root and p.get("until") not in (None, "", {}):
        raise SwarmError("root_uses_wake_me", "Only helpers wait for a condition with until.", ROOT_WAKE_HINT)
    until, said, wkind = _until(p, c, s, run)
    cap = ROOT_WAIT_MAX_S if c.is_root else swarm_store.UNTIL_MAX_S if until else swarm_store.WAIT_MAX_S
    try:
        timeout = float(p.get("timeout_s") or 0) or None
    except (TypeError, ValueError):
        timeout = None
    if timeout is None:
        timeout = UNTIL_DEFAULT_S if until else swarm_store.WAIT_DEFAULT_S
        if until.get("at"):
            timeout = max(1.0, until["at"] - time.time() + 1.0)
    timeout = max(0.0, min(timeout, cap))
    frm = _sender(s, run, c, p.get("from"))
    if until.get("mail"):
        frm = until["mail"]["from"] or frm
    # a helper waiting for a teammate's message also wakes when that teammate ends (its last mail first): a finished
    # helper sends nothing more, and the waiter used to sit out its whole timeout (evals/swarm/realmodel_local.py pair)
    peer_done = (not c.is_root and frm and frm not in swarm_store.SPECIAL_TO and frm != c.member_id
                 and not frm.startswith(("session:", "teammate:")) and not until.get("member_done"))
    if peer_done:
        until = {**until, "member_done": [frm]}
    kind = p.get("kind") if p.get("kind") in swarm_store.MESSAGE_KINDS else None
    parts = []
    if "mail" in until:
        pass   # its phrase is in `said`
    elif frm:
        parts.append(f"a message from {_goal_of(s, run, frm)}")
    elif kind:
        parts.append(f"a message ({kind})")
    elif not until:
        parts.append("a message")
    if p.get("board"):
        parts.append("a board change")
    parts += said
    deadline = time.time() + timeout
    waiting = {"kind": wkind, "detail": " or ".join(parts),
               "until": min(deadline, until["at"]) if until.get("at") else deadline}
    abort, pending, keepalive = _wait_hooks(c, waiting["detail"] or "a time")
    r = s.wait(run, c.member_id, timeout_s=timeout, from_id=frm, kind=kind, board=bool(p.get("board")),
               should_abort=abort, until=until or None, max_s=cap, waiting_on=waiting, steer_pending=pending,
               keepalive=keepalive, max_bytes=swarm_store.MAIL_INLINE_MAX)
    # every result counts the caller's unread mail: an until-wait (or a from filter) leaves other mail unread
    unread = s.unread_count(run, c.member_id)
    out: dict[str, Any] = {"ok": True, "messages": [_msg_view(m) for m in r["messages"]], "unread": unread}
    mail_note = (f"{unread} unread message{'s wait' if unread != 1 else ' waits'} for you: "
                 "board_read(include_messages=true) returns them.")
    if r.get("more"):
        out["more"] = r["more"]
        out["hint"] = f"{r['more']} more message{'s' if r['more'] != 1 else ''} waiting: call wait_for_message again."
    elif unread and not r["timed_out"]:
        out["hint"] = mail_note
    if r.get("met"):
        out["met"] = r["met"]
        out["hint"] = ("That helper has finished and will send nothing more: its result went to the main chat. Go on "
                       "without its reply." if peer_done and not p.get("until") else
                       "What you waited for happened (see met).") + (f" Also: {mail_note}" if unread else "")
    if r["board_changed"]:
        out["board_changed"] = True
        out["hint"] = "The board changed: board_read to see what." + (f" Also: {mail_note}" if unread else "")
    if r["timed_out"]:
        out["timed_out"] = True
        out["hint"] = (f"Nothing you waited for yet, but {mail_note}" if unread else
                       "" if c.is_root else "Nothing yet. Do other work, or wait again.")
        if c.is_root:
            out["hint"] = f"{out['hint']} {ROOT_WAKE_HINT}".strip()
    if r["stopped"]:
        out["stopped"] = True
        out["hint"] = "You were asked to stop: finish now with what you have."
    if r.get("steered"):
        out["steered"] = True
        who = "The person" if any(m.get("from") == "user" for m in r["messages"]) else "The main chat"
        out["hint"] = STEER_LIVE_HINT if r.get("live_steer") else STEER_HINT.format(who=who)
    return out


def ask_user(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    if c.is_root:
        raise SwarmError("root_asks_directly", "You are the main chat: ask the person directly in your reply.")
    run = _need_run(c)
    q = str(p.get("question") or "").strip()
    if not q:
        raise SwarmError("invalid", "The question is empty.")
    opts = [swarm_events.clip(o, 200) for o in (p.get("options") or []) if isinstance(o, (str, int, float))][:8]
    try:
        timeout = max(ASK_MIN_S, min(float(p.get("timeout_s") or swarm_store.ASK_DEFAULT_S), ASK_MAX_S))
    except (TypeError, ValueError):
        timeout = swarm_store.ASK_DEFAULT_S
    me = s.get_member(run, c.member_id) or {}
    rec = swarm_events.clip(p.get("recommended"), 200) if isinstance(p.get("recommended"), str) else ""
    meta = {"options": opts, "goal": swarm_events.clip(me.get("goal"), 200), "timeout_s": timeout}
    if opts:  # every choice card has a recommendation (the answer timer takes it): the model's, else the first option
        meta["recommended"] = rec if rec in opts else opts[0]
    (msg,) = s.send(run, c.member_id, "user", swarm_events.clip(q, 4000), kind="question", meta=meta)
    abort, pending, keepalive = _wait_hooks(c, "an answer from the person")
    # One wait up to ASK_MAX_S (event-driven; keepalive holds off upstream's 1200 s stale verdict meanwhile).
    r = s.wait(run, c.member_id, timeout_s=timeout, kind="answer", reply_to=msg["id"], should_abort=abort,
               max_s=ASK_MAX_S, waiting_on={"kind": "answer", "detail": swarm_events.clip(q, 160)},
               steer_pending=pending, keepalive=keepalive)
    steered = bool(r.get("steered"))
    if r["messages"] and not steered:
        got = r["messages"][0]
        out = {"ok": True, "answered": True, "answer": got["body"], "question_id": msg["id"]}
        if (got.get("meta") or {}).get("via") == "timer":   # nobody answered: the answer timer took the recommendation
            out["auto"] = True
            out["hint"] = "The person did not answer in time, so your recommended option was chosen. Say so in your result."
        return out
    # Expire the card (a late answer gets 409) and tell the person why the helper went on.
    note = ("Got your direct message instead of an answer; I went on with it." if steered
            else "No answer in time; I went on with my best assumption.")
    try:
        with s.tx() as cx:
            cx.execute("UPDATE messages SET read_at=? WHERE id=? AND read_at IS NULL", (time.time(), msg["id"]))
        s.send(run, c.member_id, "user", note, kind="system", reply_to=msg["id"],
               meta={"expired": True, **({"steered": True} if steered else {})}, resolve=False)
    except SwarmError:
        pass
    late = s.take(run, c.member_id, kind="answer", reply_to=msg["id"])   # answered in the last instant
    out = {"ok": True, "answered": bool(late), "question_id": msg["id"]}
    if late:
        out["answer"] = late[0]["body"]
    if steered:   # the person (or the main chat) steered it while it waited: that instruction comes first
        out["steered"] = True
        out["messages"] = [_msg_view(m) for m in r["messages"]]
        who = "The person" if any(m.get("from") == "user" for m in r["messages"]) else "The main chat"
        out["hint"] = STEER_LIVE_HINT if r.get("live_steer") else STEER_HINT.format(who=who)
    elif not late:
        out["hint"] = "No answer. Go on with your best assumption and state it in your result."
    return out


def _socket(method: str, path: str, body: Any = None, timeout: float = 30.0) -> dict[str, Any]:
    try:
        return client.agent_json(method, path, body, timeout=timeout)
    except client.AgentUnavailable as exc:
        return {"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}}


def sessions_list(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    q = "?running_only=1" if p.get("running_only") else ""
    res = _socket("GET", f"/swarm/sessions{q}", timeout=20)
    if isinstance(res.get("sessions"), list):
        res["sessions"] = [{**r, "this_chat": r.get("id") == c.root_session_id} for r in res["sessions"]]
    return res


def session_send(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    target = str(p.get("session") or "").strip()
    if not target or not str(p.get("text") or "").strip():
        raise SwarmError("invalid", "session and text are required.")
    if target == c.root_session_id or target == c.session_id:
        raise SwarmError("invalid", "That is this chat.")
    wait = bool(p.get("wait_reply"))
    return _socket("POST", "/swarm/session-send", {
        "from_session": c.root_session_id, "to_session": target, "text": str(p["text"])[:20000], "wait_reply": wait,
        "run_id": c.run_id, "member_id": c.member_id}, timeout=660 if wait else 90)


def session_watch(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    target = str(p.get("session") or "").strip()
    if not target:
        raise SwarmError("invalid", "session is required.")
    if target == c.root_session_id:
        raise SwarmError("invalid", "That is this chat.")
    run = c.run_id or s.ensure_run(c.root_session_id)["id"]
    return _socket("POST", "/swarm/session-watch", {"from_session": c.root_session_id, "to_session": target,
                                                    "run_id": run}, timeout=20)


def run_save_workflow(p: dict[str, Any], c: Caller, s: swarm_store.Store) -> dict[str, Any]:
    name = str(p.get("name") or "").strip()
    if not name:
        raise SwarmError("invalid", "Give the workflow a name.")
    run = c.run_id
    if run is None:
        runs = s.runs_for(c.root_session_id, limit=1)
        run = runs[0]["id"] if runs else None
    if run is None:
        raise SwarmError("no_run", "This chat has no run to save yet.")
    body: dict[str, Any] = {"name": name[:120]}
    for k in ("schedule", "timezone"):
        if p.get(k):
            body[k] = str(p[k])[:200]
    return _socket("POST", f"/swarm/runs/{run}/save-workflow", body, timeout=30)


HANDLERS: dict[str, Callable[[dict[str, Any], Caller, swarm_store.Store], dict[str, Any]]] = {
    "board_read": board_read, "board_post": board_post, "claim": claim, "handoff": handoff, "send_to": send_to,
    "wait_for_message": wait_for_message, "ask_user": ask_user, "sessions_list": sessions_list,
    "session_send": session_send, "session_watch": session_watch, "run_save_workflow": run_save_workflow,
}
_READS = frozenset({"board_read", "sessions_list", "wait_for_message", "run_save_workflow"})


def call(name: str, params: dict[str, Any] | None, *, store: swarm_store.Store | None = None, **kwargs: Any) -> dict[str, Any]:
    """Run one tool; every failure comes back in the plugin's error shape, never as an exception."""
    s = store or swarm_store.default()
    try:
        c = resolve_caller(kwargs, create=name not in _READS, store=s)
        return HANDLERS[name](dict(params or {}), c, s)
    except SwarmError as e:
        return e.payload()
    except Exception as exc:  # noqa: BLE001 - swarm.db trouble must never break the turn
        log.warning("swarm: %s failed: %s: %s", name, type(exc).__name__, exc)
        return {"ok": False, "error": {"code": "swarm_unavailable", "message": "The run store is unavailable right now.",
                                       "hint": "Go on without it and say so if it matters."}}


def _handler(name: str):
    def handler(params, **kwargs):
        return json.dumps(call(name, params, **kwargs), ensure_ascii=False, default=str)
    handler.__name__ = f"swarm_{name}"
    return handler


# ---------------------------------------------------------------------------------------------- root mail between turns
def _root_mail_line(m: dict[str, Any]) -> str:
    wake = (m.get("meta") or {}).get("wake") in (True, 1, "true")
    body = str(m.get("body") or "")
    lim = ROOT_MAIL_WAKE_LINE if wake else ROOT_MAIL_LINE
    line = f"- from {m['from']} ({m['kind']}{', woke you' if wake else ''}): {swarm_events.clip(body, lim)}"
    if len(body) > lim or m.get("ref"):
        line += f" [clipped: board_read(message_id={m['id']}) has the full text]"
    return line


_FINISHED = re.compile(r"Finished \(([^)]*)\)")


def _finished_status(m: dict[str, Any]) -> str | None:
    """The status of swarm_a2's ``Finished (<status>): <summary>`` notice from a helper to root, else None."""
    if m.get("kind") != "system" or m.get("from") in swarm_store.SPECIAL_TO or m.get("from") == "system":
        return None
    got = _FINISHED.match(str(m.get("body") or ""))
    return got.group(1) if got else None


def _bg_batches(run_id: str) -> list[list[tuple[str, bool]]]:
    """delegation_ext.background_batches (gateway only); empty elsewhere, after a restart or on any error."""
    try:
        from . import delegation_ext
        return delegation_ext.background_batches(run_id)
    except Exception:  # noqa: BLE001
        return []


def pre_llm_call(session_id=None, **_: Any) -> dict[str, Any] | None:
    """Unread root mail of this chat's active run at the start of the next turn, bounded and fail-soft (§14.5): a
    ``send_to(root, wake=true)`` message first, then the other messages. Only the rows shown are marked read; what does
    not fit stays unread for ``board_read(include_messages=true)``, and a clipped body names ``board_read(message_id)``.
    A helper's ``Finished (…)`` notice never shows its summary (upstream delivers that summary to the chat itself: the
    tool result, or the batch-complete row): while its background batch still runs it is one short line, else it is
    taken silently."""
    if not session_id:
        return None
    try:
        s = swarm_store.default()
        if not s.exists() or s.member_for_session(str(session_id)):
            return None
        run = s.active_run(str(session_id))
        if run is None or not s.unread_count(run["id"], "root"):
            return None
        pick: list[tuple[dict[str, Any], str]] = []
        hide: list[dict[str, Any]] = []
        size, full = 0, False
        batches: list[list[tuple[str, bool]]] | None = None
        for m in s.unread(run["id"], "root", limit=ROOT_MAIL_SCAN, wake_first=True):
            fin = _finished_status(m)
            if fin is not None:
                if batches is None:
                    batches = _bg_batches(run["id"])
                mine = next((b for b in batches if any(x == m["from"] for x, _ in b)), None)
                if not mine or all(done for x, done in mine if x != m["from"]):
                    hide.append(m)   # its batch ended (its row carries the summary) or a synchronous helper
                    continue
                line = (f"- {m['from']} finished ({fin}); its batch reports when the rest end; "
                        f"board_read(member=\"{m['from']}\") has its result now")
            else:
                line = _root_mail_line(m)
            if full:
                continue
            size += len(line.encode("utf-8")) + 1
            if pick and size > ROOT_MAIL_MAX:
                full = True
                continue
            pick.append((m, line))
        # another reader may have taken one meanwhile
        took = {m["id"] for m in s.take_rows([m for m, _ in pick] + hide)}
        lines = [line for m, line in pick if m["id"] in took]
        left = s.unread_count(run["id"], "root")
    except Exception:  # noqa: BLE001
        return None
    if not lines:
        return None
    if left:
        lines.append(f"- {left} more unread: read the rest with board_read(include_messages=true).")
    return {"context": f"[Run {run['id']} mail for you since your last turn]\n" + "\n".join(lines)}


# ---------------------------------------------------------------------------------------------- gateway channel
_thread: threading.Thread | None = None
_stop = threading.Event()
_lock = threading.Lock()


def _registry():
    try:
        from tools import delegate_tool_registry as reg  # type: ignore[import-not-found]
        return reg
    except Exception:  # noqa: BLE001
        try:
            from tools import delegate_tool as reg  # type: ignore[import-not-found,no-redef]
            return reg
        except Exception:  # noqa: BLE001
            return None


def _live_ids() -> list[str]:
    reg = _registry()
    try:
        return [str(r.get("subagent_id")) for r in reg.list_active_subagents() if r.get("subagent_id")] if reg else []
    except Exception:  # noqa: BLE001
        return []


def _steer_live(member_id: str, text: str) -> bool:
    reg = _registry()
    try:
        return bool(reg and reg.steer_subagent(member_id, text))
    except Exception:  # noqa: BLE001
        return False


def _steer_closed(member_id: str) -> bool:
    """The helper closed steering to finish (upstream's ``_close_subagent_steering``: its record is still registered
    with ``accepting_steer`` False until ``child_finished`` and cleanup): a steer now would never be read."""
    reg = _registry()
    recs = getattr(reg, "_active_subagents", None)
    lock = getattr(reg, "_active_subagents_lock", None)
    if not isinstance(recs, dict):
        return False
    try:
        if lock is not None:
            with lock:
                rec = recs.get(member_id)
        else:
            rec = recs.get(member_id)
        return isinstance(rec, dict) and not rec.get("accepting_steer", False)
    except Exception:  # noqa: BLE001
        return False


def _interrupt_live(member_id: str) -> bool:
    reg = _registry()
    try:
        return bool(reg and reg.interrupt_subagent(member_id))
    except Exception:  # noqa: BLE001
        return False


def handle_request(s: swarm_store.Store, req: dict[str, Any]) -> dict[str, Any]:
    """Do one channel request in the gateway; the result goes back to the sidecar through the row."""
    kind, body = req["kind"], req.get("body") or {}
    if kind == "stop":
        ids = list(body.get("ids") or ([req["member_id"]] if req.get("member_id") else []))
        live = set(_live_ids())
        stopped, gone = [], []
        for mid in ids:
            if _interrupt_live(mid):
                stopped.append(mid)
            else:
                gone.append(mid)
                m = s.get_member(req["run_id"], mid) if req.get("run_id") else s.find_member(mid)
                # not a live thread here (finished meanwhile, or a dead gateway's): settle the row now
                if m and m["status"] in swarm_store.MEMBER_ACTIVE and mid not in live:
                    s.record_child_finish(mid, run_id=m["run_id"], status="stopped")
        return {"ok": True, "stopped": stopped, "not_running": gone}
    if kind == "steer":
        mid = str(req.get("member_id") or "")
        live = _steer_live(mid, str(body.get("text") or ""))
        if live:
            s.notify()   # a wait the helper is blocked in (this process) returns now; the text lands after it
            try:   # S12 F3: its parent is told the person steered it (in the result it reads)
                from . import delegation_ext  # type: ignore[attr-defined]
                delegation_ext.note_steer(mid, str(body.get("text") or ""))
            except Exception:  # noqa: BLE001 - never fails the steer itself
                log.warning("note_steer failed", exc_info=True)
            return {"ok": True, "live": True}
        # finishing: it closed steering and is about to finish; the sidecar answers 409 finished (§14.4)
        return {"ok": True, "live": False, **({"finishing": True} if _steer_closed(mid) else {})}
    if kind == "approval":   # a helper's pending approval (lane A2): its card's only answer route
        from . import delegation_ext  # type: ignore[attr-defined]
        rid, choice = str(body.get("request_id") or ""), str(body.get("choice") or "")
        via = body.get("via") if isinstance(body.get("via"), str) else None
        # The timer / Auto allow only what this gateway's own entry allows (review-instance #0): told apart from "gone".
        check = getattr(delegation_ext, "unattended_refusal", None)
        refused = check(rid, via) if check is not None and choice != "deny" else None
        if refused:
            return {"ok": False, "resolved": 0, "refused": str(refused)}
        after = body.get("after_s")
        signed = body.get("answer") if isinstance(body.get("answer"), dict) and not via else None
        n = delegation_ext.resolve_approval(rid, choice, body.get("reason"), via=via,
                                            after_s=after if isinstance(after, int) and not isinstance(after, bool) else None,
                                            **({"answer": signed} if signed else {}))
        knows = getattr(delegation_ext, "knows_approval", None)
        return {"ok": bool(n), "resolved": int(n or 0),
                **({"known": bool(knows(rid))} if not n and knows is not None else {})}
    if kind == "approvals":
        from . import delegation_ext  # type: ignore[attr-defined]
        return {"ok": True, "approvals": delegation_ext.pending_approvals(str(body.get("root_session") or ""))}
    if kind == "approval_mode":   # PUT approval-mode / a new default: the cached mode is read again now (approvals.refresh)
        from . import approvals  # noqa: PLC0415
        return approvals.refresh(str(body.get("session") or "") or None)
    if kind == "emit":
        swarm_events.default_sink(str(body.get("session") or ""), str(body.get("name") or ""),
                                  body.get("payload") or {})
        return {"ok": True}
    return {"ok": False, "error": {"code": "unknown_request", "message": kind}}


def gateway_control_key() -> bytes | None:
    """The control channel key in the gateway: put in memory by the launcher (rootfs opt/hermes-cloud/hermes) from the
    API server key on its fd. Not os.environ: upstream loads ~/.hermes/.env with override, a file the terminal writes."""
    import sys
    key = getattr(sys.modules.get("vixi_gateway_secret"), "control_key", None)
    return key if isinstance(key, bytes) and key else None


def control_step(s: swarm_store.Store) -> int:
    n = 0
    for req in s.control_take():
        if req.get("signed") is False:   # not written by the sidecar (planted in swarm.db): never acted on
            log.warning("swarm: refused an unsigned %s request in swarm.db", req.get("kind"))
            s.control_done(req["id"], {"ok": False, "error": {"code": "unsigned", "message": "request not signed"}})
            n += 1
            continue
        try:
            res = handle_request(s, req)
        except Exception as exc:  # noqa: BLE001
            res = {"ok": False, "error": {"code": "failed", "message": f"{type(exc).__name__}: {exc}"}}
        s.control_done(req["id"], res)
        n += 1
    return n


def _loop() -> None:
    s = swarm_store.default()
    s.control_key = gateway_control_key()
    try:
        s.reconcile_boot(swarm_store.BOOT)
        s.heartbeat(_live_ids())
    except Exception:  # noqa: BLE001
        log.warning("swarm: boot reconcile failed", exc_info=True)
    try:   # coding runs on the user's computers kept going while this gateway restarted: follow them again
        from . import coder_bg
        n = coder_bg.reattach_all()
        if n:
            log.info("swarm: following %d coding run(s) again after the restart", n)
    except Exception:  # noqa: BLE001
        log.warning("swarm: coding runs not re-attached", exc_info=True)
    last_hb, last_warn = time.monotonic(), 0.0
    # Idle cost (perf 2026-11-15): control requests arrive as swarm.db commits by the sidecar, so the 0.25 s take only
    # queries when the file changed (or every CONTROL_QUIET_S); open runs are re-read on the same signal.
    gate = fsgate.FileGate(s.path, max_quiet_s=CONTROL_QUIET_S, hot_s=2.0)
    has_open = True
    from . import swarm_feed   # §14.3: which helpers a screen watches (kv watch:<mid>), re-read when swarm.db changes
    while not _stop.is_set():
        try:
            s.watch_beat()   # this loop turns the sidecar's swarm.db commits into notify(): waits block without polling
            changed = gate.due()
            if changed:
                s.notify()
            busy = control_step(s) > 0 if changed else False
            if changed:
                has_open = bool(s.open_runs())
                swarm_feed.refresh_watched(s)
            now = time.monotonic()
            live = None
            if busy or now - last_hb >= HEARTBEAT_BUSY_S:
                live = _live_ids()
                if busy or live or now - last_hb >= HEARTBEAT_IDLE_S or has_open:
                    s.heartbeat(live)
                    last_hb = now
            if busy:
                gate.kick()   # our own control_done commits: look again next tick (more requests may be queued)
            swarm_events.EMITTER.flush()
        except Exception as exc:  # noqa: BLE001 - must never take the gateway down
            if isinstance(exc, sqlite3.DatabaseError):
                s._drop_conn()   # reopen next round instead of failing forever on a broken connection
            if time.monotonic() - last_warn > 60:
                last_warn = time.monotonic()
                log.warning("swarm: control loop: %s: %s", type(exc).__name__, exc)
        # Idle (no open run, no request just handled): no wake-ups until the sidecar commits to swarm.db (inotify).
        gate.sleep_sync(CONTROL_POLL_S, busy=busy or has_open, stop=_stop)


def start_gateway_thread() -> None:
    global _thread
    with _lock:
        if _thread is not None and _thread.is_alive():
            return
        _stop.clear()
        _thread = threading.Thread(target=_loop, name="hermes-cloud-swarm", daemon=True)
        _thread.start()


def stop_gateway_thread(join: float = 0) -> None:
    _stop.set()
    if _thread is not None and join:
        _thread.join(join)


# ---------------------------------------------------------------------------------------------- registration
def agent_is_root(agent: Any) -> bool:
    """True for a main-chat agent (any gateway platform, cron/wake included): not a helper (local children and the remote
    helper host both run with platform "subagent"; depth is set after construction, so it is a second check only) and not
    an upstream side agent."""
    if agent is None or getattr(agent, "side_agent", False):
        return False
    if str(getattr(agent, "platform", "") or "") == "subagent":
        return False
    try:
        return int(getattr(agent, "_delegate_depth", 0) or 0) == 0
    except (TypeError, ValueError):
        return False


def install_root_drops() -> bool:
    """Wrap upstream ``toolsets.agent_tool_drops`` (applied at agent load, MCP refresh and prefix restore) so a root agent
    never carries ROOT_DROPS. Idempotent; False outside the gateway (no upstream ``toolsets``)."""
    try:
        import toolsets  # type: ignore[import-not-found]  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        return False
    orig = getattr(toolsets, "agent_tool_drops", None)
    if not callable(orig):
        return False
    if getattr(orig, "_vixi_root_drops", False):
        return True

    def agent_tool_drops(agent: Any) -> frozenset:
        base = frozenset(orig(agent) or ())
        try:
            return base | ROOT_DROPS if agent_is_root(agent) else base
        except Exception:  # noqa: BLE001 - never break the tool list
            return base
    agent_tool_drops._vixi_root_drops = True  # type: ignore[attr-defined]
    agent_tool_drops.__wrapped__ = orig  # type: ignore[attr-defined]
    toolsets.agent_tool_drops = agent_tool_drops
    return True


def register(ctx: Any) -> None:
    """Tools (eager: children and roots see them without a tool_search), the long deadlines of the blocking ones,
    and, in the gateway process only, the channel thread."""
    for name in TOOL_NAMES:
        ctx.register_tool(name=name, toolset=TOOLSET, schema=SCHEMAS[name], handler=_handler(name))
    from . import eager, tool_deadline
    # Only the blocking pair stays eager (a helper that must ask or wait cannot search first); the board, mailbox and
    # cross-chat tools load on demand since perf/cost 2026-11-15 (named in eager.NAMED_TOOLS; a call by name runs).
    eager.apply(EAGER_NAMES)
    install_root_drops()   # ...but the main chat never carries ask_user (ROOT_DROPS); helpers do
    try:  # lane A2's delegation_ext uses this store (its exact call shapes) and our event path
        from . import swarm_a2
        swarm_a2.install()
    except Exception:  # noqa: BLE001
        pass
    tool_deadline.extend(ctx, "wait_for_message", swarm_store.UNTIL_MAX_S + 30)
    tool_deadline.extend(ctx, "ask_user", 3600 + 30)
    tool_deadline.extend(ctx, "session_send", 660 + 30)
    try:
        from . import warmup
        # every gateway: on a computer primary too (without it, no card answer, steer, stop or heartbeat reached the
        # gateway there: found on staging 2026-11-18)
        if warmup.is_any_gateway_process():
            from . import swarm_feed
            swarm_feed.install()   # helpers' live text -> the feed, not the chat stream (patch p31, §14.3)
            start_gateway_thread()
    except Exception:  # noqa: BLE001
        log.warning("swarm: channel thread not started", exc_info=True)
