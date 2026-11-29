"""Nested helpers keep their identity on the way up; a helper's tool results and live text reach the root (SWARM.md §14.3).

Upstream's ``_ChildProgressRelay`` (``tools/delegate_tool_progress.py``) wraps the parent's progress callback once per
child. A depth-2 child's relay calls its depth-1 parent's relay with ``subagent.*`` events that already carry the
depth-2 identity (``subagent_id``, ``parent_id``, ``depth``, p08's ``member_id``), and the depth-1 relay lost them:

- ``subagent.tool`` is neither a lifecycle event nor a ``DelegateEvent``, so ``_normalize_event`` returned None and the
  event was dropped (a grandchild's tool calls never reached the root chat);
- ``subagent.text`` went through ``_on_text``, which re-relayed it with the depth-1 identity (credited to the parent);
- ``subagent.start`` / ``subagent.complete`` were merged over the depth-1 identity, so a key the grandchild did not
  have yet (``member_id`` is stamped after ``subagent.start``) leaked in from its parent.

And no helper event reached the chat at all on the main path (coordinator e2e, 2026-11-19): every relay calls
``parent_agent.tool_progress_callback``, and in the session-runner path the root agent's callback forwards only its own
``tool.started`` / ``tool.completed`` to the chat stream (``gateway/session_api_turn.wire_api_observers``), so p01's
projection never saw a ``subagent.*`` event; a background helper also outlives the root turn and its stream.

Seams:

1. ``_relay``: every event a relay emits for its OWN child (start, tool, tool_done, text, complete) also goes to
   ``vixi_events.relay_event`` with the delegating agent's session; the hermes-cloud plugin (``swarm_feed.relay``)
   resolves the ROOT chat and journals it there (its live run while one runs, else one journal row), text goes to the
   live feed. Independent of the parent callback, the root turn and the depth. p01's projection drops ``subagent.*``.
2. ``_build_child_progress_callback``: a parent without a progress callback still gets a relay (a no-op parent
   callback) while the plugin is loaded.
3. ``__call__``: a ``subagent.*`` event whose ``subagent_id`` is not this relay's own child is a nested child's, already
   stamped (and reported) by its own relay: it goes up unchanged. The orchestrator's own events for this child never
   carry a ``subagent_id`` (they pass ``preview``/``status``/... and the relay adds the identity).
4. ``subagent.tool`` carries the executor's ``tool_call_id`` (p01 hands it to the progress callback).
5. ``TASK_TOOL_COMPLETED`` (``tool.completed``, upstream ignored it) relays a new ``subagent.tool_done`` with
   ``tool_call_id``, ``is_error``, ``duration`` and the raw ``result``; ``vixi_events.subagent_payload`` turns it into
   ``duration_ms`` and a redacted preview of at most 1 KB.
6. ``_on_text`` lets an identity in kwargs win over this relay's (belt and braces for seam 3).

7. ``_validate_child_output_schema`` (``tools/delegate_tool_child_run.py``): the one schema-retry turn of a local helper
   is a new model turn with no tool event before it; ``vixi_events.new_turn`` restarts the member's live ring first
   (its first answer is persisted already and showed twice: messages + ``live_text``, review-instance #17).

The API server also gets ``GET /api/vixi/subagents/{member_id}/live`` (``vixi_events.subagent_live_handler``): the
not-yet-persisted text of a running helper and its position (``live_gen``, ``live_end``), read on demand by the
sidecar's transcript route (no write, no poll).
Upstream PR: "delegate relay: nested children keep their identity; relay tool completion with its call id".
"""
from pathlib import Path

from install import edit, must_contain

PROG = "tools/delegate_tool_progress.py"
API = "gateway/platforms/api_server.py"
CHILD_RUN = "tools/delegate_tool_child_run.py"

NESTED_OLD = ('_LIFECYCLE_EVENTS = frozenset({"subagent.spawn_requested", "subagent.start", "subagent.complete", '
              '"subagent.text"})\n')
NESTED_NEW = NESTED_OLD + (
    "# Vixi p31: subagent.* a NESTED child's relay already stamped with its own identity; relayed up unchanged.\n"
    '_VIXI_NESTED = frozenset({"subagent.spawn_requested", "subagent.start", "subagent.tool", "subagent.tool_done",\n'
    '                          "subagent.text", "subagent.complete"})\n'
    "\n"
    "\n"
    "def _vixi_relay(event_type, tool_name, preview, args, kwargs, parent_agent) -> None:\n"
    '    """Vixi p31: this relay\'s own child event to the hermes-cloud plugin, which journals it on the ROOT chat."""\n'
    "    with _quiet(\"Vixi relay failed: %s\"):\n"
    "        from gateway.platforms import vixi_events as _vixi_events\n"
    "        _vixi_events.relay_event(event_type, tool_name, preview, args, kwargs, getattr(parent_agent, \"session_id\", None))\n"
    "\n"
    "\n"
    "def _vixi_parent_cb(parent_cb):\n"
    '    """Vixi p31: a relay is built even when the parent has no progress callback (it still reports to the plugin)."""\n'
    "    if parent_cb:\n"
    "        return parent_cb\n"
    "    with _quiet(None):\n"
    "        from gateway.platforms import vixi_events as _vixi_events\n"
    "        if _vixi_events.feed_installed():\n"
    "            return _vixi_events.noop_progress\n"
    "    return None\n")
DONE_OLD = "    DelegateEvent.TASK_TOOL_COMPLETED: None,\n"
DONE_NEW = '    DelegateEvent.TASK_TOOL_COMPLETED: "_on_tool_completed",  # Vixi p31: was ignored\n'
TEXT_OLD = '        self._relay("subagent.text", preview=preview)\n'
TEXT_NEW = '        self._relay("subagent.text", preview=preview, **kwargs)  # Vixi p31: an identity in kwargs wins\n'
TOOL_OLD = '            self._relay("subagent.tool", tool_name, preview, args)\n'
TOOL_NEW = ('            self._relay("subagent.tool", tool_name, preview, args,  # Vixi p31: pairs with subagent.tool_done\n'
            '                        **({"tool_call_id": kwargs["tool_call_id"]} if kwargs.get("tool_call_id") else {}))\n')
COMPLETED_OLD = "    def _on_tool_started(self, tool_name, preview, args, kwargs):\n"
COMPLETED_NEW = '''    def _on_tool_completed(self, tool_name, preview, args, kwargs):
        # Vixi p31: the child's tool finished. The raw result rides along; the session stream redacts and caps it.
        self._relay("subagent.tool_done", tool_name, None, None, tool_call_id=kwargs.get("tool_call_id"),
                    is_error=bool(kwargs.get("is_error")), duration=kwargs.get("duration"), result=kwargs.get("result"))

''' + COMPLETED_OLD
CALL_OLD = ("    def __call__(self, event_type, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs):\n"
            "        key = _normalize_event(event_type)\n")
CALL_NEW = ("    def __call__(self, event_type, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs):\n"
            "        if event_type in _VIXI_NESTED and kwargs.get(\"subagent_id\") not in (None, self.subagent_id):\n"
            "            # Vixi p31: a nested child's event keeps ITS identity (no drop, no relabel as this child's)\n"
            "            if self.parent_cb:\n"
            "                with _quiet(\"Parent callback relay failed: %s\"):\n"
            "                    self.parent_cb(event_type, tool_name, preview, args, **kwargs)\n"
            "            return\n"
            "        key = _normalize_event(event_type)\n")

RELAY_OLD = ("    def _relay(self, event_type: str, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs):\n"
             "        if self.parent_cb:\n")
RELAY_NEW = ("    def _relay(self, event_type: str, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs):\n"
             "        if event_type in _VIXI_NESTED:  # Vixi p31: every helper's own events reach the ROOT chat's journal\n"
             "            _vixi_relay(event_type, tool_name, preview, args, {**self._identity_kwargs(), **kwargs},\n"
             "                        self.parent_scope or self.session_ref.get(\"_parent_scope\"))\n"
             "        if self.parent_cb:\n")
PARENT_OLD = '    parent_cb = getattr(parent_agent, "tool_progress_callback", None)\n'
PARENT_NEW = '    parent_cb = _vixi_parent_cb(getattr(parent_agent, "tool_progress_callback", None))  # Vixi p31\n'

TURN_OLD = "            _retry_result = child.run_conversation(\n"
TURN_NEW = ("            try:  # Vixi p31: a new model turn of this helper: its live text ring restarts (no doubled first answer)\n"
            "                from gateway.platforms import vixi_events as _vixi_events\n"
            "                _vixi_events.new_turn(child_task_id)\n"
            "            except Exception:\n"
            "                pass\n" + TURN_OLD)

ROUTE_OLD = '            ("GET", "/api/sessions/{session_id}/messages", self._handle_session_messages),\n'
ROUTE_NEW = ('            ("GET", "/api/vixi/subagents/{member_id}/live", _vixi_events.subagent_live_handler(self)),  # Vixi p31\n'
             + ROUTE_OLD)


def apply(root: Path) -> list[Path]:
    prog = edit(root / PROG, (NESTED_OLD, NESTED_NEW), (DONE_OLD, DONE_NEW), (TEXT_OLD, TEXT_NEW), (TOOL_OLD, TOOL_NEW),
                (COMPLETED_OLD, COMPLETED_NEW), (CALL_OLD, CALL_NEW), (RELAY_OLD, RELAY_NEW), (PARENT_OLD, PARENT_NEW))
    return [prog, edit(root / API, (ROUTE_OLD, ROUTE_NEW)), edit(root / CHILD_RUN, (TURN_OLD, TURN_NEW))]


def verify(root: Path) -> None:
    must_contain(root / PROG, NESTED_NEW, DONE_NEW, TEXT_NEW, TOOL_NEW, COMPLETED_NEW, CALL_NEW, RELAY_NEW, PARENT_NEW)
    must_contain(root / API, ROUTE_NEW, "import vixi_events as _vixi_events")
    must_contain(root / CHILD_RUN, TURN_NEW)
