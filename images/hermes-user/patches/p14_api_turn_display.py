"""An admitted API turn persists as the user's own message, not as an internal notification.

``gateway/session_ingress.py`` executes every admitted ``api_turn_v1`` turn with ``event.internal = True`` (trust comes
from the private binding, never client JSON), and ``gateway/response_filters.py`` ``display_kind_for_event`` maps any
internal event to ``display_kind: internal_notification``. So every message a user types into an API session (all of
Vixi's chats) is stored as machinery: upstream's rewind (``rewind_user_turn`` via ``user_originated_turn_view``) refuses
it as "not a user-originated turn", and compaction's ``_is_actionable_user_turn`` skips it as "not human input".

The seam keeps ``event.internal`` (authorization and gateway-control trust read it) and only changes the persisted row
kind: inside an API execution (``session_api_turn.api_execution`` set, which only ``api_turn_v1`` admissions do) the
row has no display kind, like any typed message. Producer cards, the hidden kind admission committed, heartbeats and
automation / wake / plugin injections (local_automation_v1, internal events outside an API execution) are unchanged.
Rows stored before this patch keep their kind (edit / branch refuse them with ``not_rewindable``).

Upstream PR: "session ingress: admitted API turns persist without the internal_notification display kind".
"""
from pathlib import Path

from install import edit, must_contain

FILE = "gateway/response_filters.py"
OLD = '''    if getattr(event, "internal", False) and _producer_card(event):
        return event.metadata["display_kind"]
    if getattr(event, "internal", False) or getattr(event, "_heartbeat_session_id", None):
        return INTERNAL_NOTIFICATION_DISPLAY_KIND
'''
NEW = '''    if getattr(event, "internal", False) and _producer_card(event):
        return event.metadata["display_kind"]
    from gateway.session_api_turn import api_execution  # Vixi p14: an admitted API turn is the user's typed message
    if api_execution.get() is not None and not getattr(event, "_heartbeat_session_id", None):
        return None
    if getattr(event, "internal", False) or getattr(event, "_heartbeat_session_id", None):
        return INTERNAL_NOTIFICATION_DISPLAY_KIND
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, NEW)
