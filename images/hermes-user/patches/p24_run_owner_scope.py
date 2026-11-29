"""A session-chat run's admission carries its owner scope, so a killed run can be acknowledged after a restart (QA-095).

``POST /v1/runs/{id}/resolve-unknown`` (and every run control) first asks ``_request_owns_run``: the in-memory ``_run_owners``
map, which a restart empties, then ``owns_api_run``, which compares the caller's scope with ``run_owner_scope`` stored in the
admission payload. Only the ``/v1/runs`` and Chat Completions doors stored it; ``/api/sessions/{id}/chat/stream`` (the door
every Vixi chat turn uses) set ``_run_owners[run_id]`` and nothing durable. After a container kill mid-turn the next gateway
fences the admission ``unknown`` and every later turn of that chat fails ``unknown_execution``; the sidecar's
``resolve-unknown`` call answered 404 (not the owner), so Continue returned 502 ``resume_failed`` forever and new messages
in the chat failed too.

``_run_agent`` now fills a missing ``run_owner_scope`` from ``_run_owners[active_run_id]`` (the scope the door claimed
inside the request's profile), so the admission persists it like the other doors.

Upstream PR: "api_server: persist the run owner scope for session-chat runs".
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"
OLD = ('        if getattr(self.gateway_runner, "session_authority", None) is not None:\n'
       '            from gateway.session_api_turn import run_api_turn\n')
NEW = ('        if run_owner_scope is None and active_run_id:  # Vixi p24: durable owner scope for session-chat runs\n'
       '            run_owner_scope = self._run_owners.get(active_run_id)\n' + OLD)


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / API, "run_owner_scope = self._run_owners.get(active_run_id)")
