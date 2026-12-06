"""Vixi's session in the user's own Safari: which tabs Vixi is driving, in what state, and what the user chose on the pill.

The Safari twin of apps/browser-extension/src/background/session.ts. Pure bookkeeping (no osascript): safari.py does
the talking to Safari and calls into this. Safari has no stable tab ids (`window:position`) and no tab groups, so a
tab is recognised by a random TOKEN the node leaves in the page (`window.__vixiTok`); `Session.reconcile` follows it
when tabs are closed or moved, and the in-page indicator (tools/vixi_overlay.js) shows the state:

    active    Vixi acted on the tab a moment ago      (red outline + pill "Vixi is using this tab", Take over, Stop)
    idle      quiet for IDLE_S                         (the pill shrinks to the logo)
    takeover  the user pressed Take over               (tool calls return user_took_over until "Hand back to Vixi")
    stopped   the user pressed Stop                    (tool calls return user_stopped for STOP_S)
    released  Vixi let go (idle for RELEASE_S, or Dismiss): overlay and title marker removed; a tab Vixi OPENED stays flagged
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any, Callable
from urllib.parse import urlsplit

from hermes_node.tools import ToolError

MARK = "◆ "
IDLE_S = 15.0
RELEASE_S = 90.0
STOP_S = 120.0
TAKEOVER_S = 15 * 60.0
DEFAULT_GROUP = "Vixi"


def strip_mark(title: str) -> str:
    while title.startswith(MARK):
        title = title[len(MARK):]
    return title


def origin_of(url: str) -> str:
    try:
        u = urlsplit(url)
    except ValueError:
        return ""
    return f"{u.scheme}://{u.netloc}" if u.scheme in ("http", "https") and u.netloc else ""


@dataclass
class Rec:
    token: str
    loc: tuple[int, int]
    state: str = "active"
    opened: bool = False
    group: str | None = None  # Vixi's own tab group (metadata: Safari has none): None = the default "Vixi" for a tab Vixi opened, "" = ungrouped
    last_call: float = 0.0
    since: float = 0.0
    calls: int = 0
    until: float | None = None
    url: str = ""
    note: dict[str, str] | None = None
    emu: dict[str, Any] = field(default_factory=dict)
    dirty: bool = True        # the indicator must be told the current state
    ack: bool = False         # ... and must settle the user's Stop / Take over (it lapsed): ctl -> active
    new: bool = False         # first call: bring the window / tab to the front
    abort: ToolError | None = None

    @staticmethod
    def none() -> "Rec":
        return Rec(token="", loc=(0, 0))


def active_state_message(rec: Rec) -> dict[str, Any]:
    state = rec.state if rec.state in ("active", "idle", "takeover", "stopped") else "active"
    msg: dict[str, Any] = {"op": "set", "state": state}
    if rec.note:
        msg["noteKey"], msg["noteArg"] = rec.note["key"], rec.note.get("arg", "")
    if rec.ack:
        msg["ack"] = "active"
    return msg


class Session:
    def __init__(self, clock: Callable[[], float]):
        self.clock = clock
        self.recs: dict[str, Rec] = {}
        self.group_windows: dict[str, str] = {}      # group name -> id of the Safari window Vixi made for it (`window new`, `open {group}`)
        self.group_colors: dict[str, str] = {}

    @staticmethod
    def new_token() -> str:
        return "v" + uuid.uuid4().hex[:14]

    # ------------------------------------------------------------ lookup
    def all(self) -> list[Rec]:
        return list(self.recs.values())

    def live(self) -> list[Rec]:
        return [r for r in self.recs.values() if r.state != "released"]

    def at(self, loc: tuple[int, int]) -> Rec | None:
        for r in self.recs.values():
            if r.loc == loc:
                return r
        return None

    def group_of(self, rec: Rec | None) -> str | None:
        """The group a tab shows in browser.tabs: its own label, else "Vixi" for a tab Vixi opened, else none."""
        if rec is None:
            return None
        if rec.group is not None:
            return rec.group or None
        return DEFAULT_GROUP if rec.opened else None

    def by_token(self, token: str) -> Rec | None:
        return self.recs.get(token)

    # ------------------------------------------------------------ adoption
    def adopt(self, loc: tuple[int, int], token: str, *, opened: bool = False) -> Rec:
        old = self.at(loc)
        if old is not None and old.token != token:
            self.recs.pop(old.token, None)  # another tab used to be here: its record is stale
        now = self.clock()
        rec = Rec(token=token, loc=loc, opened=opened, last_call=now, since=now)
        rec.new = True
        self.recs[token] = rec
        return rec

    def readopt(self, rec: Rec) -> None:
        rec.state = "active"
        rec.until = None
        rec.dirty = True
        rec.new = False
        rec.last_call = self.clock()

    def move(self, rec: Rec, loc: tuple[int, int]) -> None:
        other = self.at(loc)
        if other is not None and other is not rec:
            self.recs.pop(other.token, None)
        rec.loc = loc

    def drop(self, rec: Rec) -> None:
        self.recs.pop(rec.token, None)

    def release(self, rec: Rec) -> None:
        rec.state = "released"
        rec.until = None
        if not rec.opened:
            self.recs.pop(rec.token, None)  # the user's own tab: forget it

    def closed(self, loc: tuple[int, int]) -> None:
        """A tab was closed: forget it and slide the tabs after it in the same window."""
        rec = self.at(loc)
        if rec is not None:
            self.recs.pop(rec.token, None)
        for r in self.recs.values():
            if r.loc[0] == loc[0] and r.loc[1] > loc[1]:
                r.loc = (r.loc[0], r.loc[1] - 1)

    def shift_for_new(self, loc: tuple[int, int]) -> None:
        """A tab appeared at `loc`: tabs from that position on in the window slide up by one."""
        for r in self.recs.values():
            if r.loc[0] == loc[0] and r.loc[1] >= loc[1]:
                r.loc = (r.loc[0], r.loc[1] + 1)

    def reconcile(self, rows: list[dict[str, Any]]) -> None:
        """Follow tokens read by browser.tabs: a Vixi tab that moved gets its new position; a tab that is gone is forgotten."""
        locs: dict[tuple[int, int], dict[str, Any]] = {}
        for row in rows:
            w, _, i = row["tab"].partition(":")
            locs[(int(w), int(i))] = row
        for row_loc, row in locs.items():
            rec = self.recs.get(row.get("tok") or "")
            if rec is not None and rec.loc != row_loc:
                rec.loc = row_loc
        for rec in list(self.recs.values()):
            row = locs.get(rec.loc)
            if row is None:
                self.recs.pop(rec.token, None)
            else:
                rec.url = row.get("url", rec.url)

    # ------------------------------------------------------------ the state machine
    def check(self, rec: Rec) -> None:
        """Start of a call: refuse while the user has the tab."""
        if rec.state == "stopped":
            if rec.until and self.clock() < rec.until:
                raise ToolError("user_stopped", "The user pressed Stop on this tab. Stop working here and tell them; do not retry unless they ask you to continue.")
            rec.state, rec.until, rec.dirty, rec.ack = "active", None, True, True
        elif rec.state == "takeover":
            raise ToolError("user_took_over", "The user took over this tab and is using it. Do not act on it; tell them you are waiting and that they can press 'Hand back to Vixi' when done, or ask them what to do next.")

    def observe(self, rec: Rec, ctl: str) -> ToolError | None:
        """The user's choice on the pill (window.__vixiCtl.state) -> the node's state. Returns the error to abort running
        calls with when the user just stopped or took over."""
        now = self.clock()
        if ctl == "stopped" and rec.state != "stopped":
            rec.state, rec.until, rec.last_call = "stopped", now + STOP_S, now
            return ToolError("user_stopped", "The user pressed Stop on this tab. Stop working here and tell them; do not retry unless they ask you to continue.")
        if ctl == "takeover" and rec.state != "takeover":
            rec.state, rec.until, rec.last_call = "takeover", now + TAKEOVER_S, now
            return ToolError("user_took_over", "The user took over this tab. Stop acting on it and wait for them to hand it back.")
        if ctl == "active" and rec.state in ("stopped", "takeover"):
            rec.state, rec.until, rec.last_call = "active", None, now
        if ctl == "dismissed":
            rec.state = "released"
        return None

    def due(self, now: float) -> list[tuple[Rec, str]]:
        out: list[tuple[Rec, str]] = []
        for rec in self.live():
            idle = now - rec.last_call
            limit = STOP_S if rec.state == "stopped" else TAKEOVER_S if rec.state == "takeover" else RELEASE_S
            if idle >= limit:
                out.append((rec, "release"))
            elif rec.state == "active" and idle >= IDLE_S:
                out.append((rec, "idle"))
        return out
