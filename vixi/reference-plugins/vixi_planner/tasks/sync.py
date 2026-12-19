"""Two-way sync of the local task list with Google Tasks, Microsoft To Do or Todoist.

The local list stays the source the tools and pages read; sync runs on demand (``task_sync``, the
Tasks page) and after local writes when a sync service is chosen. Rules, per linked task:

* changed here since the last sync → pushed (title, notes, due, done);
* else changed there → pulled;
* gone there → removed here (Todoist lists open tasks only, so gone there means done there);
* new there and open → added here; open here and never synced → created there.

When both sides changed, this side wins: the push overwrites the remote fields.
"""

from __future__ import annotations

import logging
import urllib.parse
from dataclasses import dataclass
from datetime import UTC, tzinfo
from typing import Any, Optional, Protocol

from ..connectors import Connection, ConnectorError, Connectors
from ..db import write_lock
from ..timeutil import is_date_only
from .store import TaskStore

logger = logging.getLogger(__name__)

SYNC_SERVICES = {"google": "google-tasks", "microsoft": "microsoft-todo", "todoist": "todoist"}


@dataclass
class RemoteTask:
    remote_id: str
    title: str
    notes: str = ""
    due: Optional[str] = None
    done: bool = False
    priority: int = 0


class TaskProvider(Protocol):
    service: str
    list_id: str

    def list(self) -> list[RemoteTask]: ...

    def create(self, task: RemoteTask) -> str: ...

    def update(self, task: RemoteTask) -> None: ...


def _q(value: str) -> str:
    return urllib.parse.quote(value, safe="")


class GoogleTasks:
    service = "google-tasks"
    BASE = "https://www.googleapis.com/tasks/v1"

    def __init__(self, conn: Connection, tz: tzinfo) -> None:
        self.conn, self.tz = conn, tz
        lists = (conn.json("GET", f"{self.BASE}/users/@me/lists?maxResults=100") or {}).get("items") or []
        if not lists:
            raise ConnectorError("Google Tasks has no task list", service=self.service)
        self.list_id = str(lists[0]["id"])  # the first list is the user's default list

    def list(self) -> list[RemoteTask]:
        out: list[RemoteTask] = []
        page = ""
        while True:
            url = (f"{self.BASE}/lists/{_q(self.list_id)}/tasks?showCompleted=true&showHidden=true&maxResults=100"
                   + (f"&pageToken={_q(page)}" if page else ""))
            data = self.conn.json("GET", url) or {}
            for item in data.get("items") or []:
                if item.get("deleted") or not item.get("title"):
                    continue
                due = str(item["due"])[:10] if item.get("due") else None
                out.append(RemoteTask(str(item["id"]), str(item["title"]), str(item.get("notes") or ""), due,
                                      item.get("status") == "completed"))
            page = data.get("nextPageToken") or ""
            if not page:
                return out

    def _body(self, task: RemoteTask) -> dict[str, Any]:
        body: dict[str, Any] = {"title": task.title, "notes": task.notes,
                                "status": "completed" if task.done else "needsAction"}
        # Google Tasks keeps a day only; a time stays on the Vixi side
        body["due"] = f"{task.due[:10]}T00:00:00.000Z" if task.due else None
        return body

    def create(self, task: RemoteTask) -> str:
        data = self.conn.json("POST", f"{self.BASE}/lists/{_q(self.list_id)}/tasks", json=self._body(task))
        return str(data["id"])

    def update(self, task: RemoteTask) -> None:
        self.conn.request("PATCH", f"{self.BASE}/lists/{_q(self.list_id)}/tasks/{_q(task.remote_id)}",
                          json=self._body(task))


class MicrosoftTodo:
    service = "microsoft-todo"
    BASE = "https://graph.microsoft.com/v1.0/me/todo/lists"

    def __init__(self, conn: Connection, tz: tzinfo) -> None:
        self.conn, self.tz = conn, tz
        lists = (conn.json("GET", self.BASE) or {}).get("value") or []
        default = next((item for item in lists if item.get("wellknownListName") == "defaultList"), lists[0] if lists else None)
        if default is None:
            raise ConnectorError("Microsoft To Do has no task list", service=self.service)
        self.list_id = str(default["id"])

    def list(self) -> list[RemoteTask]:
        out: list[RemoteTask] = []
        url = f"{self.BASE}/{_q(self.list_id)}/tasks?$top=100"
        while url:
            data = self.conn.json("GET", url) or {}
            for item in data.get("value") or []:
                due_raw = (item.get("dueDateTime") or {}).get("dateTime")
                out.append(RemoteTask(
                    str(item["id"]), str(item.get("title") or ""), str((item.get("body") or {}).get("content") or ""),
                    str(due_raw)[:10] if due_raw else None, item.get("status") == "completed",
                    {"high": 3, "low": 1}.get(str(item.get("importance") or ""), 0)))
            url = data.get("@odata.nextLink") or ""
        return out

    def _body(self, task: RemoteTask) -> dict[str, Any]:
        tzn = getattr(self.tz, "key", "UTC")
        return {"title": task.title, "body": {"contentType": "text", "content": task.notes},
                "status": "completed" if task.done else "notStarted",
                "importance": {3: "high", 1: "low"}.get(task.priority, "normal"),
                "dueDateTime": {"dateTime": f"{task.due[:10]}T00:00:00", "timeZone": tzn} if task.due else None}

    def create(self, task: RemoteTask) -> str:
        return str(self.conn.json("POST", f"{self.BASE}/{_q(self.list_id)}/tasks", json=self._body(task))["id"])

    def update(self, task: RemoteTask) -> None:
        self.conn.request("PATCH", f"{self.BASE}/{_q(self.list_id)}/tasks/{_q(task.remote_id)}", json=self._body(task))


class Todoist:
    service = "todoist"
    BASE = "https://api.todoist.com/api/v1"
    list_id = "inbox"

    def __init__(self, conn: Connection, tz: tzinfo) -> None:
        self.conn, self.tz = conn, tz

    def list(self) -> list[RemoteTask]:
        out: list[RemoteTask] = []
        cursor = ""
        while True:
            data = self.conn.json("GET", f"{self.BASE}/tasks?limit=200" + (f"&cursor={_q(cursor)}" if cursor else "")) or {}
            items = data.get("results") if isinstance(data, dict) else data
            for item in items or []:
                due = item.get("due") or {}
                due_s = due.get("datetime") or due.get("date")
                out.append(RemoteTask(str(item["id"]), str(item.get("content") or ""), str(item.get("description") or ""),
                                      str(due_s) if due_s else None, bool(item.get("checked")),
                                      max(0, int(item.get("priority") or 1) - 1)))
            cursor = data.get("next_cursor") if isinstance(data, dict) else ""
            if not cursor:
                return out

    def _body(self, task: RemoteTask) -> dict[str, Any]:
        body: dict[str, Any] = {"content": task.title, "description": task.notes, "priority": task.priority + 1}
        if task.due:
            body["due_date" if is_date_only(task.due) else "due_datetime"] = task.due
        else:
            body["due_string"] = "no date"
        return body

    def create(self, task: RemoteTask) -> str:
        rid = str(self.conn.json("POST", f"{self.BASE}/tasks", json=self._body(task))["id"])
        if task.done:
            self.conn.request("POST", f"{self.BASE}/tasks/{_q(rid)}/close")
        return rid

    def update(self, task: RemoteTask) -> None:
        self.conn.request("POST", f"{self.BASE}/tasks/{_q(task.remote_id)}", json=self._body(task))
        self.conn.request("POST", f"{self.BASE}/tasks/{_q(task.remote_id)}/{'close' if task.done else 'reopen'}")


def make_provider(choice: str, connectors: Connectors, tz: tzinfo) -> TaskProvider:
    service = SYNC_SERVICES.get(choice)
    if service is None:
        raise ValueError("task sync is off (choose google, microsoft or todoist in the settings)")
    conn = connectors.require(service)
    return {"google-tasks": GoogleTasks, "microsoft-todo": MicrosoftTodo, "todoist": Todoist}[service](conn, tz)


def _local_remote(row: Any) -> RemoteTask:
    return RemoteTask(row["remote_id"] or "", row["title"], row["notes"] or "", row["due"], row["status"] == "done",
                      int(row["priority"] or 0))


def sync(store: TaskStore, provider: TaskProvider) -> dict[str, Any]:
    service = provider.service
    stamp = store.clock().astimezone(UTC).isoformat(timespec="seconds")
    stats = {"pushed": 0, "pulled": 0, "added_here": 0, "added_there": 0, "removed_here": 0, "errors": []}
    remote = {r.remote_id: r for r in provider.list()}
    db = store.db

    def mark(task_id: str, **extra: Any) -> None:
        sets = {"synced_at": stamp, **extra}
        with write_lock():
            db.execute(f"UPDATE tasks SET {', '.join(f'{k} = ?' for k in sets)} WHERE id = ?", (*sets.values(), task_id))
            db.commit()

    linked = db.execute("SELECT * FROM tasks WHERE remote_service = ? AND remote_id IS NOT NULL", (service,)).fetchall()
    for row in linked:
        changed_here = (row["updated_at"] or "") > (row["synced_at"] or "")
        there = remote.pop(row["remote_id"], None)
        try:
            if row["status"] == "deleted":
                continue  # removing a task here never deletes it there
            if there is None:
                if changed_here and row["status"] == "open":
                    rid = provider.create(_local_remote(row))
                    mark(row["id"], remote_id=rid, remote_list=provider.list_id)
                    stats["added_there"] += 1
                elif service == "todoist" and row["status"] == "open":
                    store.complete(row["id"], True, _from_sync=True)
                    mark(row["id"])
                    stats["pulled"] += 1
                elif row["status"] == "open":
                    mark(row["id"], status="deleted")
                    stats["removed_here"] += 1
                continue
            if changed_here:
                provider.update(_local_remote(row))
                mark(row["id"])
                stats["pushed"] += 1
                continue
            local = _local_remote(row)
            remote_due_day = there.due[:10] if there.due else None
            local_due_day = local.due[:10] if local.due else None
            fields: dict[str, Any] = {}
            if there.title and there.title != local.title:
                fields["title"] = there.title
            if there.notes != local.notes:
                fields["notes"] = there.notes
            if remote_due_day != local_due_day:
                fields["due"] = there.due
            if fields:
                store.update(row["id"], _from_sync=True, **fields)
            if there.done != local.done:
                store.complete(row["id"], there.done, _from_sync=True)
            if fields or there.done != local.done:
                stats["pulled"] += 1
            mark(row["id"])
        except ConnectorError as exc:
            stats["errors"].append(f"{row['title']}: {exc}")
    for there in remote.values():
        if there.done or not there.title:
            continue
        try:
            store.add(there.title, due=there.due, notes=there.notes, priority=there.priority,
                      remote=(service, provider.list_id, there.remote_id))
            stats["added_here"] += 1
        except ValueError as exc:
            stats["errors"].append(f"{there.title}: {exc}")
    unlinked = db.execute("SELECT * FROM tasks WHERE status = 'open' AND remote_id IS NULL").fetchall()
    for row in unlinked:
        try:
            rid = provider.create(_local_remote(row))
            mark(row["id"], remote_service=service, remote_id=rid, remote_list=provider.list_id)
            stats["added_there"] += 1
        except ConnectorError as exc:
            stats["errors"].append(f"{row['title']}: {exc}")
    from ..db import set_meta
    set_meta(db, f"sync:{service}:at", stamp)
    return {"service": service, "at": stamp, **stats}
