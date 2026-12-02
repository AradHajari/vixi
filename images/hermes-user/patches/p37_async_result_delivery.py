"""A background helper's result reaches a busy chat at the turn's next safe point, exactly once (``agent/vixi_async_delivery.py``).

Upstream delivers an async-delegation completion to an API-server chat only between turns, and the transcript writer
refuses it while the chat's turn holds the session turn lease. Each refusal spent a ledger delivery attempt (8, then the
row is terminally ``dropped``), so a person who kept chatting never got the helpers' findings into the chat and the
model re-read the files itself (evals/context ``banners``, 0 of 3 before this patch).

Seams:
- ``gateway/run_notifications.py`` ``_self_post_api_server``: a delivery refused only by the turn lease raises a
  non-permanent ``WakeNotAccepted`` (``vixi_async_delivery.held_for_turn``), so the ledger refunds the attempt (defer)
  instead of spending it; the watcher's backoff only paces it.
- ``persistence/sqlite/conversation/_store/detached_results.py`` (and its repository method in
  ``persistence/sqlite/conversation/messages.py``): ``append_delegation_delivery`` takes the writer's ``turn_lease_holder``; the
  holder of the chat's lease may append (the lineage dedupe and the closed-parent check stay in the same txn).
- ``agent/turn_facade.py``: right after the lease is admitted (``at_turn_start``: results that finished between turns
  land before the person's message, in the store and in this turn's history) and in the finally, still under the
  lease (``at_turn_end``: results that finished during the turn land after its answer).
- ``agent/turn_iteration_prep.py`` ``prepare_iteration``: before the next model call, right after a tool result
  (``mid_turn``: appended as a user row at the tail and flushed, the way upstream delivers a mid-turn /steer).

Upstream PR: "api_server: deliver async delegation results to a busy session at its next safe point".
"""
from pathlib import Path

from install import edit, must_contain

NOTIFY = "gateway/run_notifications.py"
DETACHED = "persistence/sqlite/conversation/_store/detached_results.py"
REPO = "persistence/sqlite/conversation/messages.py"
FACADE = "agent/turn_facade.py"
PREP = "agent/turn_iteration_prep.py"

HELD_OLD = '''            return True
        except Exception as e:
            logger.warning(fail, raw_sid, e)
            return False
'''
HELD_NEW = '''            return True
        except Exception as e:
            from agent.vixi_async_delivery import held_for_turn as _vixi_held_for_turn  # Vixi p37
            if _vixi_held_for_turn(evt, raw_sid, e):  # the busy turn takes it: refund the attempt, never drop it
                from gateway.wake import WakeNotAccepted
                raise WakeNotAccepted(f"session {raw_sid} is mid-turn; its turn takes the result", reason="session_busy") from e
            logger.warning(fail, raw_sid, e)
            return False
'''

APPEND_OLD = '''def append_delegation_delivery(holder: StoreHolder, session_id: str, content: str, metadata: dict[str, Any]) -> int:
'''
APPEND_NEW = '''def append_delegation_delivery(holder: StoreHolder, session_id: str, content: str, metadata: dict[str, Any],
                               turn_lease_holder: Optional[str] = None) -> int:  # Vixi p37: the busy turn's own write
'''
CALL_OLD = '''    return _append_detached_result(holder, session_id, content, kind, metadata, _DELEGATION_DELIVERY_MATCH,
                                        (delegation_id, metadata.get("delivery_notice", "")))
'''
CALL_NEW = '''    return _append_detached_result(holder, session_id, content, kind, metadata, _DELEGATION_DELIVERY_MATCH,
                                        (delegation_id, metadata.get("delivery_notice", "")),
                                        turn_lease_holder=turn_lease_holder)
'''
DEF_OLD = '''def _append_detached_result(holder: StoreHolder, session_id: str, content: str, display_kind: str, metadata: dict[str, Any],
                            match_sql: str, params: tuple) -> int:
'''
DEF_NEW = '''def _append_detached_result(holder: StoreHolder, session_id: str, content: str, display_kind: str, metadata: dict[str, Any],
                            match_sql: str, params: tuple, turn_lease_holder: Optional[str] = None) -> int:
'''
GUARD_OLD = '''        _check_transcript_write_guards(holder, conn, session_id, None, reject_active_turn_lease=True)
'''
GUARD_NEW = '''        _check_transcript_write_guards(holder, conn, session_id, None, turn_lease_holder=turn_lease_holder,  # Vixi p37
                                       reject_active_turn_lease=not turn_lease_holder)
'''
TYPING_OLD = "from typing import Any\n"
TYPING_NEW = "from typing import Any, Optional\n"
# The repository method (persistence.sqlite.conversation.messages) forwards the holder to the store function.
REPO_OLD = '''    def append_delegation_delivery(self, session_id: SessionId, delivery: DelegationDelivery) -> MessageId:
        holder = self._store.holder()
        with _refusals(holder, session_id):
            return MessageId(append_delegation_delivery(holder, session_id, delivery.content, dict(delivery.metadata)))
'''
REPO_NEW = '''    def append_delegation_delivery(self, session_id: SessionId, delivery: DelegationDelivery,
                                   turn_lease_holder: Optional[str] = None) -> MessageId:  # Vixi p37
        holder = self._store.holder()
        with _refusals(holder, session_id):
            return MessageId(append_delegation_delivery(holder, session_id, delivery.content, dict(delivery.metadata),
                                                        turn_lease_holder=turn_lease_holder))
'''

START_OLD = '''            lease = admission.lease
            conversation_history = admission.conversation_history
'''
START_NEW = '''            lease = admission.lease
            conversation_history = admission.conversation_history
            from agent import vixi_async_delivery as _vixi_async  # Vixi p37: helper results that finished between turns
            conversation_history = _vixi_async.at_turn_start(self, lease, conversation_history)
'''
END_OLD = '''                        lease.clear_interrupt()  # refresher interrupt between stop and join; AFTER join
                        lease.release()
'''
END_NEW = '''                        lease.clear_interrupt()  # refresher interrupt between stop and join; AFTER join
                        from agent import vixi_async_delivery as _vixi_async_end  # Vixi p37: results that finished meanwhile
                        _vixi_async_end.at_turn_end(self, lease)  # still under this turn's lease, after its answer
                        lease.release()
'''
MID_OLD = '''    if _pre_api_steer:
        _inject_steer_after_newest_tool_result(agent, messages, _pre_api_steer)
'''
MID_NEW = MID_OLD + '''    from agent import vixi_async_delivery as _vixi_async  # Vixi p37: a helper result that finished during the tool call
    _vixi_async.mid_turn(agent, messages)
'''


def apply(root: Path) -> list[Path]:
    return [
        edit(root / NOTIFY, (HELD_OLD, HELD_NEW)),
        edit(root / DETACHED, (TYPING_OLD, TYPING_NEW), (APPEND_OLD, APPEND_NEW), (CALL_OLD, CALL_NEW),
             (DEF_OLD, DEF_NEW), (GUARD_OLD, GUARD_NEW)),
        edit(root / REPO, (REPO_OLD, REPO_NEW)),
        edit(root / FACADE, (START_OLD, START_NEW), (END_OLD, END_NEW)),
        edit(root / PREP, (MID_OLD, MID_NEW)),
    ]


def verify(root: Path) -> None:
    must_contain(root / NOTIFY, "_vixi_held_for_turn(evt, raw_sid, e)", 'reason="session_busy"')
    must_contain(root / DETACHED, "turn_lease_holder=turn_lease_holder,  # Vixi p37",
                 "reject_active_turn_lease=not turn_lease_holder", "turn_lease_holder: Optional[str] = None) -> int:")
    must_contain(root / REPO, "turn_lease_holder=turn_lease_holder))")
    must_contain(root / FACADE, "_vixi_async.at_turn_start(self, lease, conversation_history)",
                 "_vixi_async_end.at_turn_end(self, lease)")
    must_contain(root / PREP, "_vixi_async.mid_turn(agent, messages)")
