"""Session devices: which of the user's computers a chat uses (docs/handoffs/devices-live-contract.md A).

A chat has none, one or several connected devices, one of them the default. The sidecar is the only writer of
``$HERMES_HOME/vixi-session-meta.sqlite`` (``PUT/DELETE /hermes-cloud/sessions/:id/devices/:deviceId``, the origin
computer on the first ``PUT .../meta``, and every node call that reaches a computer: ``Agent._device_used`` stamps
``last_used_at`` and connects a computer the chat did not have yet with ``addedBy: agent``). This side only reads:

* ``pick(tool, session_id, body)`` (node tool handler + ``pre_tool_call``): ``node`` omitted -> the chat's default
  device, else its only connected one; a chat whose computers were all disconnected by the user is refused; a chat
  with no device rows is unchanged (the sidecar then uses the only paired computer or asks ``node_required``).
  ``node`` named -> allowed, unless the user disconnected that computer in this chat: refused.
  This is the early answer only. The sidecar (``Agent.pick_device``) applies the same rules to every call with the node
  list it holds, so a failed ``nodes_list`` here never lets a disconnected computer through.
* ``pre_llm_call``: one short block naming the chat's devices and the other paired computers. Two computers with the
  same name are shown as ``name #<short id>``; ``node`` takes that, or the id. Upstream appends it to the current user
  message and replays it on every later call, so it is injected only when the model's context does not already hold it
  unchanged (docs/handoffs/context/DESIGN.md TC-4): no devices block in the history (first turn, or a compaction or an
  edit removed it), or the devices changed (``state_key``: default, connected and disconnected ids, names, online, os).
  A message that names a computer still gets its one-line nudge on that turn.

A swarm helper reads its root chat's devices (a bound helper's ``node`` is filled by delegation_ext first).
Stdlib only (the gateway loads this file); ``device_rows`` is shared with the sidecar's sessions.py. Never raises
into the gateway.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
from pathlib import Path
from typing import Any

from . import client, context_state as cs

NODE_TOOLS = frozenset({"node_run", "node_read_file", "node_write_file", "node_put_file", "node_list_files", "computer_use"})
OS_LABELS = {"macos": "macOS", "windows": "Windows", "linux": "Linux"}
_turn_of: dict[str, str] = {}
MARKER = "Devices in this chat: "     # turn_context's opening
# session id -> (state key, the block injected last, without a per-message nudge): what this process put in the context
_injected: dict[str, tuple[str, str]] = {}
INJECTED_MAX = 2000
_REF_SUFFIX = re.compile(r"^(.+?)\s*#\s*([0-9a-z]{2,32})$")


def meta_path() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / "vixi-session-meta.sqlite"


def device_rows(db: sqlite3.Connection, session_id: str, origin: dict[str, Any] | None) -> list[dict[str, Any]]:
    """The chat's ``SessionDevice`` rows, oldest first. A node-origin chat from before session devices has no rows: its
    origin computer counts as connected and default (the sidecar writes that row on the chat's first device change)."""
    try:
        rows = db.execute("SELECT device_id, state, added_by, added_at, last_used_at, is_default FROM session_devices "
                          "WHERE session=? ORDER BY added_at, device_id", (session_id,)).fetchall()
    except sqlite3.OperationalError:   # a file from before the table (a read-only opener cannot create it)
        rows = []
    if not rows and isinstance(origin, dict) and origin.get("kind") == "node" and origin.get("deviceId"):
        if device_removed(db, str(origin["deviceId"]).lower()):
            return []   # the origin computer was removed from the user's devices: it is no device of the chat any more
        return [{"deviceId": str(origin["deviceId"]).lower(), "state": "connected", "addedBy": "origin", "addedAt": 0,
                 "lastUsedAt": None, "isDefault": True}]
    return [{"deviceId": r[0], "state": r[1], "addedBy": r[2], "addedAt": int(r[3] * 1000),
             "lastUsedAt": int(r[4] * 1000) if r[4] is not None else None, "isDefault": bool(r[5])} for r in rows]


def device_removed(db: sqlite3.Connection, device_id: str) -> bool:
    """The sidecar recorded that this device was removed for good (``SessionMeta.forget_device``)."""
    try:
        return bool(db.execute("SELECT 1 FROM removed_devices WHERE device_id=?", (device_id,)).fetchone())
    except sqlite3.OperationalError:   # a file from before the table
        return False


def devices_view(devices: list[dict[str, Any]]) -> dict[str, Any]:
    """``{devices, defaultDeviceId}`` (the routes' response shape)."""
    default = next((d["deviceId"] for d in devices if d["isDefault"] and d["state"] == "connected"), None)
    return {"devices": devices, "defaultDeviceId": default}


def devices(session_id: str | None) -> list[dict[str, Any]]:
    """The chat's devices, read-only (a local sqlite read per call: a Disconnect in the app applies to the next call)."""
    path = meta_path()
    if not session_id or not path.exists():
        return []
    try:
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=2)
        try:
            row = db.execute("SELECT origin FROM meta WHERE session=?", (session_id,)).fetchone()
            return device_rows(db, session_id, json.loads(row[0]) if row else None)
        finally:
            db.close()
    except (sqlite3.Error, ValueError):
        return []


def _root(session_id: Any) -> str | None:
    if not session_id:
        return None
    try:
        from . import delegation_ext
        return str(delegation_ext.resolve_root(session_id))
    except Exception:  # noqa: BLE001
        return str(session_id)


def _computers() -> list[dict[str, Any]] | None:
    try:
        res = client.nodes_list() or {}
    except Exception:  # noqa: BLE001
        return None
    if not res.get("ok", True):
        return None
    return [n for n in res.get("nodes") or [] if isinstance(n, dict) and n.get("id") and n.get("computer", True)]


def _compact(device_id: Any) -> str:
    return re.sub(r"[^0-9a-z]", "", str(device_id).lower())


def refs(nodes: list[dict[str, Any]]) -> dict[str, str]:
    """device id (lower case) -> what the model calls it: the name, plus `` #<start of the id>`` when another computer
    has the same name (the sidecar's HandsRouter._refs builds the same)."""
    groups: dict[str, list[dict[str, Any]]] = {}
    for n in nodes:
        groups.setdefault(str(n.get("name") or n["id"]).lower(), []).append(n)
    out: dict[str, str] = {}
    for same in groups.values():
        ids = [_compact(n["id"]) or str(n["id"]).lower() for n in same]
        k = 4
        while k < 32 and len({i[:k] for i in ids}) < len(set(ids)):
            k += 1
        for n, i in zip(same, ids):
            name = str(n.get("name") or n["id"])
            out[str(n["id"]).lower()] = f"{name} #{i[:k]}" if len(same) > 1 else name
    return out


def find(ref: str, nodes: list[dict[str, Any]]) -> dict[str, Any] | None:
    """A computer by id, node id, name, ``name #<short id>`` or unique prefix (the sidecar's HandsRouter matches the
    same way)."""
    r = ref.strip().lower()
    m = _REF_SUFFIX.match(r)
    if m:
        hits = [n for n in nodes if m.group(1) in (str(n.get("name", "")).lower(), str(n.get("host_name") or "").lower())
                and _compact(n.get("id", "")).startswith(m.group(2))]
        if len(hits) == 1:
            return hits[0]
    for pred in (lambda n: r in (str(n.get("id", "")).lower(), str(n.get("node_id", "")).lower()),
                 lambda n: str(n.get("name", "")).lower() == r or str(n.get("host_name") or "").lower() == r,
                 lambda n: str(n.get("name", "")).lower().startswith(r) or str(n.get("node_id", "")).lower().startswith(r)):
        hits = [n for n in nodes if pred(n)]
        if hits:
            return hits[0] if len(hits) == 1 else None
    return None


def refusal(names: str | list[str]) -> str:
    """The model-facing answer for a computer the user disconnected from this chat (also the sidecar's)."""
    names = [names] if isinstance(names, str) else list(names)
    who = ", ".join(names[:-1]) + (" and " if len(names) > 1 else "") + names[-1] if names else "the computer"
    return (f"The user disconnected {who} from this chat, so nothing was run. Ask them to reconnect it in the chat's "
            "device menu, or continue without a computer.")


def pick(tool_name: str, session_id: str | None, body: dict[str, Any]) -> str | None:
    """Fill ``body['node']`` from the chat's devices; return a refusal message for a disconnected computer, else None."""
    if tool_name not in NODE_TOOLS:
        return None
    rows = devices(_root(session_id))
    if not rows:
        return None
    ref = body.get("node")
    if not isinstance(ref, str) or not ref.strip():
        nodes = _computers()
        if nodes is not None:   # a computer the user removed is no default (QA-094): the stored row may outlive it
            paired = {str(n["id"]).lower() for n in nodes}
            rows = [d for d in rows if str(d["deviceId"]).lower() in paired]
        connected = [d for d in rows if d["state"] == "connected"]
        default = devices_view(rows)["defaultDeviceId"] or (connected[0]["deviceId"] if len(connected) == 1 else None)
        if default:
            body["node"] = default
        elif rows and not connected and nodes is not None:
            # every computer of this chat was disconnected by the user: never fall back to "the only paired computer"
            names = refs(nodes)
            return refusal([names.get(str(d["deviceId"]).lower(), str(d["deviceId"])) for d in rows])
        return None
    off = {d["deviceId"] for d in rows if d["state"] == "disconnected"}
    if not off:
        return None   # any named computer is allowed; the sidecar connects it on first use
    n = find(ref, _computers() or [])
    if n is None:
        return refusal(ref.strip()) if ref.strip().lower() in off else None   # unknown names: the sidecar answers
    dev = str(n["id"]).lower()
    if dev in off:
        return refusal(str(n.get("name") or ref.strip()))
    body["node"] = n["id"]
    return None


def pre_tool_call(tool_name: str = "", session_id: str | None = None, args: Any = None, **_: Any):
    try:
        if tool_name not in NODE_TOOLS or not isinstance(args, dict):
            return None
        msg = pick(tool_name, session_id, args)
        return {"action": "block", "message": msg} if msg else None
    except Exception:  # noqa: BLE001 - never break a tool call over device choice
        return None


NAMED_RULE = ("When the user names one of their computers (or says my computer / laptop / Mac / PC), do that work ON it "
              "with node=<name> (node_run, node_read_file / node_list_files, computer_use): do not try terminal, "
              "read_file or search_files in the cloud first, they do not see that computer.")


def named_in(message: Any, nodes: list[dict[str, Any]]) -> list[str]:
    """The paired computers whose name appears in the user's message (whole words, any case)."""
    text = message if isinstance(message, str) else ""
    if not text:
        return []
    out = []
    for n in nodes:
        name = str(n.get("name") or "").strip()
        if len(name) >= 3 and re.search(r"(?<!\w)" + re.escape(name) + r"(?!\w)", text, re.I):
            out.append(name)
    return out


def block(rows: list[dict[str, Any]], nodes: list[dict[str, Any]]) -> str | None:
    """The devices block without the per-message nudge, or None when the user has no paired computer."""
    if not nodes:
        return None
    by_id = {str(n["id"]).lower(): n for n in nodes}
    names = refs(nodes)   # two computers with one name: "name #<short id>", so the model can say which

    def label(i: str, default: bool) -> str:
        n = by_id[i]
        flags = (["default"] if default else []) + ["online" if n.get("online") else "offline"]
        if OS_LABELS.get(str(n.get("os") or "").lower()):
            flags.append(OS_LABELS[str(n["os"]).lower()])
        return f"{names[i]} ({', '.join(flags)})"

    default = devices_view(rows)["defaultDeviceId"]
    mine = [label(d["deviceId"], d["deviceId"] == default) for d in rows
            if d["state"] == "connected" and d["deviceId"] in by_id]
    off = [names[d["deviceId"]] for d in rows if d["state"] == "disconnected" and d["deviceId"] in by_id]
    used = {d["deviceId"] for d in rows}
    others = [names[i] for i in by_id if i not in used]
    parts = [MARKER + ("; ".join(mine) if mine else "none yet") + "."]
    if others:
        parts.append("Other paired computers you can use when the user asks: " + ", ".join(others) + ".")
    if off:
        parts.append("Disconnected from this chat by the user (do not use them until they connect them again): "
                     + ", ".join(off) + ".")
    parts.append("Use node=<name> to work on a specific one; several devices can be used in the same chat.")
    parts.append(NAMED_RULE)
    return " ".join(parts)


def nudge(message: Any, nodes: list[dict[str, Any]]) -> str:
    """The per-message line when the user's text names a computer ("" otherwise)."""
    named = named_in(message, nodes or [])
    return f"This message names {', '.join(named)}: start with node_* tools on it." if named else ""


def turn_context(rows: list[dict[str, Any]], nodes: list[dict[str, Any]], message: Any = None) -> str | None:
    """The turn's devices block, or None when the user has no paired computer. ``message``: the user's text; a
    computer it names gets a one-line nudge to work there (the model reached for cloud tools first)."""
    text = block(rows, nodes)
    if not text:
        return None
    line = nudge(message, nodes)
    return text + " " + line if line else text


def state_key(rows: list[dict[str, Any]], nodes: list[dict[str, Any]]) -> str:
    """What the block shows, from the underlying state (never the user's message): the default device, each device row's
    id and state, every paired computer's id and name (as the model calls it), and the online flag and os of the ones
    connected to this chat (the block shows those only for them)."""
    names = refs(nodes)
    connected = {str(d.get("deviceId")).lower() for d in rows if d.get("state") == "connected"}
    return json.dumps([devices_view(rows)["defaultDeviceId"],
                       sorted((str(d.get("deviceId")), str(d.get("state"))) for d in rows),
                       sorted((i, names.get(i, "")) for i in (str(n["id"]).lower() for n in nodes)),
                       sorted((str(n["id"]).lower(), bool(n.get("online")), str(n.get("os") or "").lower())
                              for n in nodes if str(n["id"]).lower() in connected)])


def pre_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, conversation_history: Any = None,
                 **_: Any) -> dict[str, str] | None:
    """Once per turn id (joined into the plugin's one ``pre_llm_call``): the devices block when the model's context does
    not already hold it unchanged, plus the nudge when this message names a computer (alone when the block is held)."""
    try:
        sid, tid = str(session_id or ""), str(turn_id or "")
        if tid and _turn_of.get(sid) == tid:
            return None
        _turn_of[sid] = tid
        if len(_turn_of) > 2000:
            _turn_of.clear()
            _turn_of[sid] = tid
        nodes = _computers()
        if not nodes:
            return None
        rows = devices(_root(session_id))
        text = block(rows, nodes)
        if not text:
            return None
        key = state_key(rows, nodes)
        rec = _injected.get(sid)
        held = bool(rec and rec[0] == key and cs.still_injected(conversation_history, MARKER, rec[1]))
        line = nudge(user_message, nodes)
        if held:
            return {"context": line} if line else None
        _injected.pop(sid, None)
        _injected[sid] = (key, text)
        while len(_injected) > INJECTED_MAX:
            _injected.pop(next(iter(_injected)))
        return {"context": text + " " + line if line else text}
    except Exception:  # noqa: BLE001 - never break the gateway
        return None
