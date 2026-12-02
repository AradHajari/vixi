"""Background processes in Vixi chats behave like Claude Code's (tools/vixi_bg.py; docs/BACKGROUND.md).

Upstream v0.23 binds every API-server turn with ``async_delivery=False`` (``api_server._bind_api_server_session``), so in
all of Vixi's chats ``terminal(background=true, notify=...)`` drops the notify flags ("cannot receive an async
completion ... poll it"), the anti-polling promotion in ``process_registry_wait_policy`` never engages, and a foreground
command that outlives its timeout is killed (exit 124). Seams, each calling the fail-soft ``tools/vixi_bg.py`` (copied
in by install.py; without the hermes-cloud plugin every call returns upstream's behaviour):

- ``terminal_tool_background._apply_async_support`` / ``_stamp_routing_if_gateway``: a process started from a Vixi chat
  is claimed (``vixi_bg.claim``): notify / watch flags kept, the plugin delivers its events;
- ``yield_to_background_handler`` marks the handler ``vixi_on_timeout`` and ``terminal_backends/environment._wait_for_process``
  hands a command still running at its deadline to that handler (the registry adopts the live process) instead of
  killing it; ``terminal_tool._run_foreground`` returns Vixi's note for it; ``terminal_backends/local`` does not wait
  up to 2 s on the secret hand-off reader of a command that is still running (handed over, by timeout or Send now);
- ``gateway/run._drain_gateway_watch_events``: claimed events (completion, watch_match, heartbeat) go to the plugin
  (``vixi_bg.take``) instead of the platform injector, which would self-post them as a user prompt to a run id;
- ``process_registry_wait_policy``: the repeated-wait/poll promotion to notify engages in a Vixi chat (claim, no
  platform watcher);
- ``process_manage`` (``tools/process_manage_tool.py``): ``wait`` takes ``pattern`` (block until a line containing it appears), new ``watch`` action;
- ``response_filters.display_kind_for_event``: the notice turn (text opening with ``vixi_bg.BANNER``) is stored as an
  ``internal_notification`` row, not as the user's own message (p14 would otherwise make it one).
Upstream PR: "api_server: deliver background-process completions to the owning session" (the delivery itself is Vixi's
sidecar path, so only the seams are proposable).
"""
from pathlib import Path

from install import edit, must_contain

BG = "tools/terminal_tool_background.py"
BASE = "terminal_backends/environment.py"
TT = "tools/terminal_tool.py"
RUN = "gateway/run.py"
POLICY = "tools/process_registry_wait_policy.py"
PR = "tools/process_manage_tool.py"
FILTERS = "gateway/response_filters.py"

APPLY_OLD = '''    from gateway.session_context import async_delivery_supported, get_session_env
    from terminal_backends.hosted_scope import hosted_scope

'''
APPLY_NEW = '''    from gateway.session_context import async_delivery_supported, get_session_env
    from terminal_backends.hosted_scope import hosted_scope

    from tools import vixi_bg  # Vixi p15: a Vixi chat receives the notice through the hermes-cloud plugin
    if vixi_bg.claim(proc_session):
        return notify_on_complete, watch_patterns
'''
STAMP_OLD = '''    from gateway.session_context import async_delivery_supported, get_session_env
    if not async_delivery_supported():
        session.notify_on_complete = False
'''
STAMP_NEW = '''    from gateway.session_context import async_delivery_supported, get_session_env
    from tools import vixi_bg  # Vixi p15
    if vixi_bg.claim(session):
        session.notify_on_complete = True
        return
    if not async_delivery_supported():
        session.notify_on_complete = False
'''
HANDLER_OLD = '''            "output": output_so_far, "returncode": None, "yielded_session_id": session.id, "pid": session.pid,
        }
    return _handler
'''
HANDLER_NEW = '''            "output": output_so_far, "returncode": None, "yielded_session_id": session.id, "pid": session.pid,
        }
    from tools import vixi_bg  # Vixi p15: decided here, in the tool thread that owns the session context
    _handler.vixi_on_timeout = vixi_bg.background_on_timeout()
    return _handler
'''
DEADLINE_OLD = '''                if time.monotonic() > deadline:
                    trace.timed_out()
                    _kill_and_join()
'''
DEADLINE_NEW = '''                if time.monotonic() > deadline and getattr(yield_handler, "vixi_on_timeout", False):
                    # Vixi p15: still running at its deadline -> background it (the registry adopts it), not a kill.
                    drain_stop.set()
                    drain_thread.join(timeout=1)
                    try:
                        handed = yield_handler(proc, output.render(final=False), output.held_back())
                    except Exception:
                        logger.warning("timeout-to-background handoff failed; killing as upstream", exc_info=True)
                        handed = None
                    if handed is not None:
                        output.close_spill()
                        return {**handed, "vixi_timed_out": timeout}
                    drain_stop.clear()
                    drain_thread = _start_drain_thread(proc, output, drain_stop)
                if time.monotonic() > deadline:
                    trace.timed_out()
                    _kill_and_join()
'''
NOTE_OLD = '''            "pid": result.get("pid"), "notify_on_complete": True, "note": _YIELDED_NOTE,
'''
NOTE_NEW = '''            "pid": result.get("pid"), "notify_on_complete": True,
            "note": __import__("tools.vixi_bg", fromlist=["yield_note"]).yield_note(result) or _YIELDED_NOTE,  # Vixi p15
            **({"moved_to_background_after_s": result["vixi_timed_out"]} if result.get("vixi_timed_out") else {}),
'''
DRAIN_OLD = '''        except Exception:
            break
        evt_type = evt.get("type", "completion")
        if not event_visible(evt) or evt_type == "async_delegation":
'''
DRAIN_NEW = '''        except Exception:
            break
        from tools import vixi_bg  # Vixi p15: a Vixi chat's process events go to the hermes-cloud plugin
        if vixi_bg.take(evt):
            continue
        evt_type = evt.get("type", "completion")
        if not event_visible(evt) or evt_type == "async_delegation":
'''
CAN_OLD = '''    if not async_delivery_supported() or is_delegated_child_context():
        return False
'''
CAN_NEW = '''    from tools import vixi_bg  # Vixi p15: a Vixi chat receives the completion through the plugin
    if vixi_bg.can_deliver():
        return True
    if not async_delivery_supported() or is_delegated_child_context():
        return False
'''
PROMOTE_OLD = '''    from tools.terminal_tool_background import _register_completion_watcher, _stamp_gateway_routing
    from gateway.session_context import get_session_env
    if not session.watcher_platform:
'''
PROMOTE_NEW = '''    from tools.terminal_tool_background import _register_completion_watcher, _stamp_gateway_routing
    from gateway.session_context import get_session_env
    from tools import vixi_bg  # Vixi p15
    if not session.watcher_platform and vixi_bg.claim(session):
        pass
    elif not session.watcher_platform:
'''
WAIT_OLD = '''    "wait": (lambda sid, a: process_registry.wait(sid, timeout=a.get("timeout")), True),
'''
WAIT_NEW = '''    "wait": (lambda sid, a: __import__("tools.vixi_bg", fromlist=["wait"]).wait(process_registry, sid, a), True),  # Vixi p15: pattern
'''
WATCH_OLD = '''    if action in _SESSION_ACTIONS:
        if not session_id:
            return tool_error(f"session_id is required for {action}")
'''
WATCH_NEW = '''    if action == "watch":  # Vixi p15: notify this chat when a running process prints a matching line
        if not session_id:
            return tool_error("session_id is required for watch")
        from tools import vixi_bg
        return json.dumps(vixi_bg.watch(process_registry, session_id, args), ensure_ascii=False)
    if action in _SESSION_ACTIONS:
        if not session_id:
            return tool_error(f"session_id is required for {action}")
'''
ENUM_OLD = '''                "enum": ["list", "poll", "log", "wait", "kill", "write", "submit", "close", "handoff"]
            },
'''
ENUM_NEW = '''                "enum": ["list", "poll", "log", "wait", "kill", "write", "submit", "close", "handoff", "watch"]
            },
            "pattern": {
                "type": "string",
                "description": "wait: return as soon as a line containing this text is printed (already printed counts). watch: notify you when a new line contains it."
            },
'''
LOCAL = "terminal_backends/local.py"
READER_OLD = '''            if (reader := getattr(proc, "_hermes_secret_reader", None)) is not None:
                reader.join(timeout=2)
'''
READER_NEW = '''            # Vixi p15: a command handed to the background keeps the pipe open; joining would hold the tool up to 2 s.
            if (reader := getattr(proc, "_hermes_secret_reader", None)) is not None and proc.poll() is not None:
                reader.join(timeout=2)
'''
FILTER_OLD = '''    from gateway.session_api_turn import api_execution  # Vixi p14: an admitted API turn is the user's typed message
'''
FILTER_NEW = '''    from tools.vixi_bg import is_notice  # Vixi p15: a background notice turn is machinery, not the user's words
    if is_notice(getattr(event, "text", None)):
        return INTERNAL_NOTIFICATION_DISPLAY_KIND
    from gateway.session_api_turn import api_execution  # Vixi p14: an admitted API turn is the user's typed message
'''


def apply(root: Path) -> list[Path]:
    return [
        edit(root / BG, (APPLY_OLD, APPLY_NEW), (STAMP_OLD, STAMP_NEW), (HANDLER_OLD, HANDLER_NEW)),
        edit(root / BASE, (DEADLINE_OLD, DEADLINE_NEW)),
        edit(root / LOCAL, (READER_OLD, READER_NEW)),
        edit(root / TT, (NOTE_OLD, NOTE_NEW)),
        edit(root / RUN, (DRAIN_OLD, DRAIN_NEW)),
        edit(root / POLICY, (CAN_OLD, CAN_NEW), (PROMOTE_OLD, PROMOTE_NEW)),
        edit(root / PR, (WAIT_OLD, WAIT_NEW), (WATCH_OLD, WATCH_NEW), (ENUM_OLD, ENUM_NEW)),
        edit(root / FILTERS, (FILTER_OLD, FILTER_NEW)),
    ]


def verify(root: Path) -> None:
    must_contain(root / BG, APPLY_NEW, STAMP_NEW, HANDLER_NEW)
    must_contain(root / BASE, DEADLINE_NEW)
    must_contain(root / LOCAL, READER_NEW)
    must_contain(root / TT, NOTE_NEW)
    must_contain(root / RUN, DRAIN_NEW)
    must_contain(root / POLICY, CAN_NEW, PROMOTE_NEW)
    must_contain(root / PR, WAIT_NEW, WATCH_NEW, ENUM_NEW)
    must_contain(root / FILTERS, FILTER_NEW)
