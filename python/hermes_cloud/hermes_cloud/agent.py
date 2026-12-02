"""``hermes-cloud-agent``: tunnel + activity reporter + flush/backup, supervised by s6.

Subcommands:
  run (default)        long-running daemon
  flush                ask the running daemon to checkpoint, report and back up (reaper hook)
  snapshot             print the current ActivitySnapshot JSON (debug)
  db-snapshot <dir>    consistent copies of Hermes SQLite DBs into <dir> (used by hermes-backup)
  checkpoint           WAL-checkpoint Hermes DBs once and exit
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import binascii
import contextlib
import json
import logging
import os
import random
import re
import shutil
import signal
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, quote, unquote

import httpx

from . import __version__
from . import account_export
from . import browser as browser_tools
from . import factory_policy, node_put
from .activity import BACKGROUND_BANNER, ActivityState, compute_snapshot, iso_z, live_subagents, material
from .config import Settings, load_fd_secrets
from .files import FileError, FileStore
from .flush import checkpoint_all, snapshot_dbs
from .idempotency import IdempotencyStore, header as _header_value
from .hands import CAP_BROWSER, CAP_COMPUTER, HandsError, HandsRouter, Node, root_session
from .hermes_plugin import session_devices, swarm_wake
from .hermes_plugin.fsgate import FileGate
from .hermes_plugin.swarm_store import control_key_from as swarm_control_key

IDLE_REPORT_S = 30.0  # longest an idle instance's activity snapshot waits without a file change or event
ACTIVITY_RETRY_BASE_S = 5.0  # first retry of a failed activity POST; doubles per failure
ACTIVITY_RETRY_MAX_S = 60.0  # longest back-off between activity POSTs while control keeps failing
STOP_BUDGET_S = 62.0  # the whole SIGTERM path; must end inside S6_SERVICES_GRACETIME (70 s, images/hermes-user/Dockerfile)
RUNNER_STOP_BUDGET_S = 36.0  # on a computer: inside the node's STOP_SIDECAR_S (40 s, hermes_node/runner.py)
# Hibernate (gVisor checkpoint/restore, vixi-hibernate in the image): POST /hibernate/prepare's whole budget (busy check,
# tunnel pause, flush) and how long the tunnel stays paused when no resume comes (the checkpoint never happened).
HIBERNATE_BUDGET_S = 55.0
HIBERNATE_PAUSE_MAX_S = 180.0
# control's busyReasons (services/control/src/services/orchestrator.ts): what blocks a non-forced sleep (activeSubagents
# is counted as control's liveSubagents there: hibernate_busy).
BUSY_REASONS = (("activeRuns", "active_runs"), ("activeSubagents", "active_subagents"),
                ("backgroundProcesses", "background_processes"), ("kanbanRunning", "kanban_running"),
                ("browserBusy", "browser_busy"), ("voiceOpen", "voice_open"))
INSTANCE_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{1,256}")
from .hermes_plugin.screen import MAX_IMAGE_B64 as SHOT_MAX_B64, MAX_IMAGES as SHOT_MAX_IMAGES
from .localapi import LocalAPI
from .runner_state import Checkpointer
from .node_jobs import JOB_MAX_S, NodeJobs
from .connections_apply import ConnectionManager
from .delegation import CronWatcher, DelegationWatcher
from . import events_journal
from .edu import EduSidecar
from .permissions import PermissionSync, pin_managed
from .answer_timer import AnswerTimers, TimerSettings
from .prompt_sources import PromptSources
from .hermes_plugin import approvals as approvals_plugin
from .hermes_plugin.payments import holds_card_number
from .browser_view import BrowserViewer, ViewError
from .screen_view import TOOK_OVER_MESSAGE, ScreenViewer
from .telegram_account import SignedOut, TelegramAccount
from .tunnel import TunnelClient
from .turn_origins import TurnOrigins
from . import tool_preview
from .usage_guard import UsageGuard
from .memguard import MemGuard, gateway_pid, list_procs
from .warmup import BOOT_APPLIED, BootWarmup, PluginReadiness, TurnTimers
from .whatsapp import WhatsAppLinker, child_env
from . import backup, outcomes
from .run_supervisor import HttpGateway, RunSupervisor
from .sessions import SessionMeta, SessionReporter, unlisted_on_gateway
from .knowledge import Knowledge
from .model_choice import ChoiceError, ModelChoices
from .resume import Resumer
from .session_edit import SessionEditor
from . import sessions as session_live
from .shopify_proxy import ShopifyProxy
from .swarm.http import CONTROL_WAIT_S as SWARM_CONTROL_WAIT_S, SwarmHTTP
from .swarm.usage_report import HelperUsageReporter
from .work_proxy import WorkProxy
from .time_proxy import TimeProxy, handles as time_handles  # Calendar / Todos / Automations (docs/TIME.md)
from .automations_watch import AutomationWatcher
from . import cron_import

log = logging.getLogger("hermes_cloud.agent")



# Computer screenshots of a deleted chat: checked this long after the DELETE goes upstream, plus a sweep for chats
# deleted any other way (first 10 min after start, then every 6 h).
SHOT_FORGET_DELAY = 2.0
SHOT_SWEEP_FIRST = 600.0
SHOT_SWEEP_EVERY = 6 * 3600.0



def _exit_replaced() -> None:
    """Another container now holds this instance's tunnel (QA-089): stop this whole container, not just the agent.
    s6 would restart a lone agent and it would dial straight back in, evicting the other container in turn."""
    import subprocess
    import threading
    try:
        subprocess.Popen(["/run/s6/basedir/bin/halt"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,  # noqa: S603
                         env=child_env(Path(os.environ.get("HERMES_HOME", "/opt/data"))))  # without this process's secrets
    except OSError:
        log.warning("replaced: s6 halt unavailable, exiting the agent")
    # s6 supervision (or a missing halt) must not leave a stale agent behind.
    threading.Timer(15.0, lambda: os._exit(75)).start()


_CHAT_PATH = re.compile(r"/api/sessions/([^/]+)/chat(/stream)?$")


def thinking_body(method: str, path: str, body: Any, effort: Callable[[str], str] | None = None) -> Any:
    """Set the turn's thinking effort from the chat's model pick: Best high, Fast low, Default medium (owner 2026-11-27;
    model_choice.TIER_EFFORT) as Hermes' ``model_options.reasoning`` (api_server ``_runtime_options_from_model_options``).
    The app's old per-chat Thinking flag (``{"thinking": ..}`` / ``metadata.thinking``) is dropped: the pick decides.
    ``effort`` maps the session id to the level; without it (tests, no choices) the body only loses the old flag."""
    if method.upper() != "POST" or not isinstance(body, (bytes, bytearray)):
        return body
    m = _CHAT_PATH.search(path.split("?", 1)[0])
    if not m or (effort is None and b'"thinking"' not in body):
        return body
    try:
        d = json.loads(body)
    except ValueError:
        return body
    if not isinstance(d, dict):
        return body
    d.pop("thinking", None)
    if isinstance(d.get("metadata"), dict):
        d["metadata"].pop("thinking", None)
    if effort is not None:
        opts = d.get("model_options") if isinstance(d.get("model_options"), dict) else {}
        d["model_options"] = {**opts, "reasoning": {"enabled": True, "effort": effort(unquote(m.group(1)))}}
    return json.dumps(d).encode()


# device_call: error codes of a call that was sent to the device and was (or may have been) running there.
DEVICE_REACHED_CODES = frozenset({"node_timeout", "node_dropped", "rpc_error"})
DEVICE_USED_AFTER_S = 2.0   # a call still open on the device after this is recorded as a use while it runs


def _json_resp(status: int, payload: Any) -> tuple[int, dict[str, str], bytes]:
    return status, {"content-type": "application/json"}, json.dumps(payload).encode()


def _settled_card(rec: dict[str, Any]) -> tuple[int, dict[str, str], bytes] | None:
    """The 409 for an approval card that is no longer waiting (``events_journal.card_outcome``), or None."""
    a = rec.get("answer")
    if a:
        details = {k: a[k] for k in ("choice", "via", "after_s") if a.get(k) is not None}
        return _json_resp(409, {"error": {"code": "already_answered", "message": "That request was already answered.",
                                          "details": details}})
    x = rec.get("expired")
    if x:
        return _json_resp(409, {"error": {"code": "expired", "message": "That request stopped waiting before it was answered.",
                                          "details": {"reason": str(x.get("reason") or "")}}})
    return None


def _epoch_s(v: Any) -> float | None:
    """A gateway timestamp (epoch seconds; ms or ISO tolerated) as epoch seconds, or None."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v / 1000 if v > 1e11 else float(v) if v > 0 else None
    if isinstance(v, str) and v:
        try:
            return float(v) if v.replace(".", "", 1).isdigit() else datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None



def _describe_event(ev: Any) -> str:
    """A gateway stream event for the log: its type and field names, never its content."""
    if not isinstance(ev, dict):
        return type(ev).__name__
    kind = ev.get("type") or ev.get("event") or ev.get("status")
    return f"{kind if isinstance(kind, str) and len(kind) < 40 else '?'}[{','.join(sorted(map(str, ev))[:12])}]"


from .agent_payments import (
    AgentPaymentsMixin,
    _PAYMENT_PRIVATE_KEYS,
    _UUID_RE,
    _bad_method,
    _is_amount,
    _opt_str,
    _strip_payment,
    _trimmed,
    validate_payment_complete,
    validate_payment_proposal,
    validate_payment_routes,
)
from .agent_hibernate import AgentHibernateMixin
from .agent_hands import AgentHandsMixin
from .agent_sessions import AgentSessionsMixin


class Agent(AgentPaymentsMixin, AgentHibernateMixin, AgentHandsMixin, AgentSessionsMixin):
    def __init__(self, settings: Settings, *, proc: Path = Path("/proc")) -> None:
        self.s = settings
        self.proc = proc
        self.state = ActivityState()
        self.http = httpx.AsyncClient(timeout=httpx.Timeout(10.0))
        self.tunnel: TunnelClient | None = None
        # On-device runner (docs/perf/on-device-offload.md): HERMES_RUNNER_GEN is set only on a computer.
        runner_gen = os.environ.get("HERMES_RUNNER_GEN", "")
        self.checkpointer: Checkpointer | None = (
            Checkpointer(settings.hermes_home, settings.api_url, settings.instance_token, device=runner_gen.isdigit(),
                         gen=int(runner_gen) if runner_gen.isdigit() else 0, http=self.http)
            if settings.api_url and settings.instance_token and os.environ.get("HERMES_CKPT", "1") != "0" else None)
        self.idempotency = IdempotencyStore(settings.hermes_home / ".hermes-cloud" / "chat-keys.json")
        self.files = FileStore(settings.hermes_home, on_activity=self.on_user_activity,
                               links=lambda m, p, b: self.control_proxy(m, "/internal/instance/file-links" + p, b))
        self._last_reconcile = -1e9
        self.hands = HandsRouter(self._send_hands, state_path=settings.hermes_home / ".hermes-cloud" / "nodes.json",
                                 on_change=lambda: self._report_now.set(), emit=self._emit_event,
                                 names=self._device_names, on_forget=self._device_forgotten)
        # Laptop commands that outlive their step (node_run jobs: Send now, Stop, timeout_s, background=true). They run
        # through device_call like every other node tool call.
        self.node_jobs = NodeJobs(settings.hermes_home, self.device_call)
        # Wake latency (docs/qa/2026-10-29/fixes/wake-cold-start-latency.md): the tunnel dials only once a turn can start
        # warm, and every chat turn logs one "turn timing" line.
        self._report_now = asyncio.Event()
        self.turn_timers = TurnTimers()
        run_dir = settings.socket_path.parent
        self.warmup = BootWarmup(http=self.http, api_base=settings.api_base, api_key_fn=settings.local_api_key,
                                 run_dir=run_dir, plugin_yaml=settings.hermes_home / "plugins" / "hermes-cloud" / "plugin.yaml",
                                 proc=proc, on_done=self._report_now.set)
        self._boot_reported = False
        # The gateway really loaded our plugin (node_run, the vixi delegation backend): QA r3 #50. On a computer a miss
        # restarts the gateway once; in the cloud container it is reported (status()["gatewayPlugin"]).
        self.plugin_ready = PluginReadiness(run_dir, restart=self._restart_desktop_gateway if runner_gen else None)
        # Cross-device sessions (docs/handoffs/cross-device-contract.md): origin store + control reporter. Built before
        # the tunnel, which tells the reporter about deletes / renames / stops the gateway answered.
        self.session_meta = SessionMeta(settings.hermes_home)
        self.session_reporter = SessionReporter(settings.hermes_home, self.session_meta, self._post_sessions,
                                                self._session_info, index=self._get_session_index,
                                                gateway_list=self._list_gateway_sessions,
                                                helper_waiting=lambda sid: self.swarm.asks.has_open(sid))
        # Which device sent each user turn (from the edge-stamped x-hermes-device): `vixi_origin` on history rows.
        self.turn_origins = TurnOrigins(settings.hermes_home)
        if settings.tunnel_url and settings.instance_token:
            self.tunnel = TunnelClient(
                url=settings.tunnel_url, token=settings.instance_token, api_base=settings.api_base,
                api_key_fn=settings.local_api_key, local_handler=self.handle_tunnel_local,
                on_user_activity=self.on_user_activity, on_stream_change=self.on_stream_change,
                on_forwarded=self.after_forwarded, on_steered=self.after_steered, on_hands=self.hands.handle, on_refresh=self.on_refresh,
                rewrite_body=self.rewrite_body, ping_interval=settings.ping_interval,
                stream_filter=lambda method, path: self.edu.stream_filter(method, path),
                dedupe=self.idempotency.check, ready=self.warmup.wait_ready, turn_timers=self.turn_timers,
                turn_origin=self.turn_origins.claim_for_request, on_replaced=_exit_replaced,
                # history reads: tool outputs as previews (tool_preview.py), then each user row's device
                json_filter=tool_preview.chain(tool_preview.messages_filter, self.turn_origins.messages_filter),
                # A reply sent over the dead tunnel is lost: calls fail now, not at their timeout, except those of a
                # computer that can resume (hands.py holds them until it lists its calls again, RECONNECT_GRACE_S at most).
                on_disconnect=lambda: self.hands.fail_all("the connection to Vixi dropped"),
            )
        self.local = LocalAPI(settings.socket_path, self.handle_socket)
        # Device runner only: tool calls to this computer go to its node directly (local_hands.py).
        from .local_hands import LocalHands
        self.local_hands = LocalHands.from_env(self.hands.handle, on_state=self.hands.set_local)
        self.edu = EduSidecar(self.control_proxy, http=self.http, api_url=settings.api_url,
                              instance_token=settings.instance_token, home=settings.hermes_home,
                              model_proxy_url=settings.model_proxy_url, model_key=settings.model_key,
                              guard_model=settings.edu_guard_model, check_path=self.files.check_shareable)
        self._last_material: dict[str, Any] | None = None
        self._last_post = 0.0
        # A failing control (5xx, unreachable): back off instead of POSTing on every reporter tick.
        self._post_failures = 0
        self._post_retry_at = 0.0
        self.last_snapshot: dict[str, Any] | None = None
        self.reports_sent = 0
        # Swarms (docs/SWARM.md): runs/board/mailboxes in swarm.db, public /hermes-cloud/swarm/*, resume + watches.
        self.swarm = SwarmHTTP(settings.hermes_home, start_message=self.start_vixi_turn, gateway_get=self._gateway_get,
                               control_proxy=self.control_proxy, push=self._emit_event,
                               instance_token=lambda: self.s.instance_token, title=self._session_title,
                               on_activity=self.on_user_activity, in_org=self._in_org,
                               remote_stop=lambda mid, why: self.remote_helpers.stop(mid, why),
                               remote_steer=lambda mid, text: self.remote_helpers.steer_if_remote(mid, text),
                               release_screen=getattr(self.hands, "release_screen", None),
                               screen_leases=lambda: {d: self.hands.screen_info(d) for d in list(self.hands.screens)},
                               socket_call=lambda m, p, d: self.handle_socket(m, p, json.dumps(d).encode()))
        # The gateway acts only on control rows signed with the API server key's derived key (swarm_store.control_sig).
        self.swarm.store.control_key = swarm_control_key(settings.local_api_key())
        # The ask book (swarm/asks.py): helper asks re-report their root chat (waiting_for_approval) and every swarm event
        # of a chat goes to the person's screens as a tunnel `swarm.event` frame (§14.2).
        self.swarm.asks.touch = self.session_reporter.touch
        self.swarm.asks.send_frame = self._send_event_frame
        self.swarm.asks.deliver = self._post_ask_event   # swarm_ask / swarm_ask_done: outbox, retried until control has it
        if getattr(self.hands, "on_screen", "unset") is None:   # swarm.screen on lease changes (docs/SWARM.md §5, §6)
            self.hands.on_screen = self.swarm.on_screen
        self.delegation = DelegationWatcher(settings.hermes_home / "state.db", settings.api_base, settings.local_api_key, self.http,
                                            swarm=self.swarm.store)
        # Helper loops placed on the person's other computers (remote_helpers.py, docs/handoffs/multi-device.md).
        from .remote_helpers import RemoteHelpers
        self.remote_helpers = RemoteHelpers(self.hands, lambda: self.swarm.store)
        self.coder_feeds: dict[str, dict[str, Any]] = {}   # feed_id -> {events, done, node, t} (factory coder.event streams)
        from .helper_leases import HelperLeases
        self.helper_leases = HelperLeases(self.control_proxy, active=self._active_members)
        # The answer timer (answer_timer.py): cards nobody answers are answered for the person after N s (floors wait).
        self.answer_timers = AnswerTimers(
            TimerSettings(settings.hermes_home / ".hermes-cloud" / "answer_timer.json", key=settings.api_key),
            waiting=lambda: events_journal.waiting_sessions(self.s.hermes_home), pending=self._pending_cards,
            answer_card=self._answer_by_timer, store=self.swarm.store, helper_approvals=self.swarm.approvals,
            # helpers' asks come from the ask book (no gateway round trip); their clock counts only while a screen shows them
            helper_asks=self.swarm.asks.timer_cards,
            answer_helper=lambda run_id, rid, after_s, via="timer": self.swarm.approve(
                run_id, {"request_id": rid, "choice": "once"}, via=via, after_s=after_s if via == "timer" else None),
            # Auto chats: every card Auto runs is allowed at once (owner policy 2026-11-09, QA-015)
            auto_allow=lambda s: self.permissions.auto_allow if self.permissions.effective(s) == "auto" else None,
            answer_auto=self._answer_by_auto,
            gate=FileGate(events_journal.journal_path(settings.hermes_home), self.swarm.store.path, max_quiet_s=30.0))
        self.swarm.asks.timer = self.answer_timers
        self.answer_timers.on_seen = self.swarm.asks.seen
        self._tasks: list[asyncio.Task] = []
        # What Vixi knows (docs/handoffs/knowledge-api-2026-10-29.md): the user's view of memory and learned skills.
        # Open chats rebuild their frozen system prompt once when SOUL.md, the skills index or the time zone changed
        # (upstream `hermes sessions refresh-prompts`; prompt_sources.py).
        self.prompt_sources = PromptSources(settings.hermes_home, self.run_cmd, settings.upstream_ops_cmd)
        self.knowledge = Knowledge(settings.hermes_home, upstream=self._upstream_ops,
                                   on_prompt_change=lambda: self.prompt_sources.poke("knows edit"))
        # Scheduled jobs run in their own cron session with no run row: report it to the session index the moment it
        # fires (sidebar row on every device) and again when it answers (title), then toast/push (BUG-CONN-5).
        self.cron_watch = CronWatcher(settings.hermes_home / "state.db", self._emit_event,
                                      on_session=lambda sid: self.session_reporter.touch(sid, title_recheck=True),
                                      state_file=settings.hermes_home / ".hermes-cloud" / "cron-announced.json")
        self.resumer = Resumer(self)  # turns a restart cut off (resume.py)
        self.session_edit = SessionEditor(self)  # edit an earlier message / branch from it (session_edit.py)
        self.run_supervisor = RunSupervisor(settings.hermes_home, HttpGateway(self.http, settings.api_base, settings.local_api_key),
                                            self.hands)
        # The plan's daily AI allowance (usage_guard.py, docs/BILLING.md "Plan usage limits"): new turns are refused and
        # everything running (turns + swarm runs) stops with a plain explanation once it is used up.
        self.usage = UsageGuard(
            lambda: self.control_proxy("GET", "/internal/instance/usage", timeout=5.0),
            active_runs=lambda: [(r[0], r[1]) for r in events_journal.active_runs(self.s.hermes_home)],
            stop_run=self.run_supervisor.stop_with,
            open_swarm_runs=lambda: [str(r["id"]) for r in self.swarm.store.open_runs()] if self.swarm.store.exists() else [],
            stop_swarm=lambda rid, msg: self.swarm.stop(rid, None, notice=msg),
            files_gate=FileGate(events_journal.journal_path(settings.hermes_home), self.swarm.store.path, max_quiet_s=30.0))
        self._message_tasks: set[asyncio.Task] = set()
        self._backup_lock = asyncio.Lock()
        self.last_backup: dict[str, Any] | None = None
        self._hibernate_lock = asyncio.Lock()
        self._pause_watchdog: asyncio.Task | None = None
        self.browser_view = BrowserViewer(control=self.control_proxy)
        self.screen_view = ScreenViewer(self.hands, home=settings.hermes_home)   # live screens of paired computers (docs/SCREEN-VIEW.md)
        self.chat_tabs = browser_tools.ChatTabs()   # tabs each chat opened in the user's browsers: closed at turn end
        self.whatsapp = WhatsAppLinker(
            home=settings.hermes_home, node=settings.node_bin, bridge_script=settings.whatsapp_bridge,
            config_cmd=settings.whatsapp_config_cmd, restart_cmd=settings.gateway_restart_cmd,
            report=self.report_whatsapp, fetch_state=self.fetch_whatsapp_state, on_activity=self.on_user_activity,
        )
        self.telegram = TelegramAccount(
            home=settings.hermes_home, api_id=settings.telegram_api_id, api_hash=settings.telegram_api_hash,
            report=self.report_telegram_account, on_activity=self.on_user_activity,
        )
        self.permissions = PermissionSync(
            fetch=lambda: self.control_proxy("GET", "/internal/instance/settings"), run=self.run_cmd,
            config_cmd=settings.approval_config_cmd, model_cmd=settings.model_config_cmd,
            tz_cmd=settings.tz_config_cmd, compact_cmd=settings.compact_config_cmd, on_time_zone=lambda: self.prompt_sources.check("time zone"),
            state_file=settings.hermes_home / ".hermes-cloud" / "approval_overrides.json",
            on_change=self._settle_waiting, on_state=lambda: self._spawn(self._push_approval_state(None)),
            on_models=lambda: self.models.reconcile(),
            boot_applied=run_dir / BOOT_APPLIED, state_key=settings.api_key,
            pin=(lambda mode: pin_managed(settings.managed_fd, mode)) if settings.managed_fd is not None else None)
        # Per-chat model choice (Smart / Fast / Default) through upstream's session model lock (model_choice.py).
        self.models = ModelChoices(
            gateway=self._gateway_send, tiers=lambda: self.permissions.model_tiers,
            default_model=lambda: self.permissions.default_model,
            state_file=settings.hermes_home / ".hermes-cloud" / "model_choices.json",
            refresh=self.permissions.sync_once)
        # Settings → Usage: helper sessions → control, so their model calls count as helpers (docs/BILLING.md).
        self.helper_usage = HelperUsageReporter(self.swarm.store, self.control_proxy,
                                                settings.hermes_home / ".hermes-cloud" / "helper-usage.json")
        # Vixi AI for Work: org context, knowledge, teammates and policy (gateway-only /work/* → /internal/*).
        self.work = WorkProxy(self.control_proxy, settings.hermes_home / ".hermes-cloud")
        # Calendar / Todos / Automations (docs/TIME.md §5.3): socket proxy, run reports, the one-time jobs.json import.
        self.time = TimeProxy(self.http, settings.api_url, self._control_headers)
        self.automation_watch = AutomationWatcher(
            settings.hermes_home, lambda run, body: self.control_proxy("POST", f"/internal/instance/automations/runs/{quote(run, safe='')}", body),
            swarm_runs=lambda sid: self.swarm.store.runs_for(sid) if self.swarm.store.exists() else None,
            state_file=settings.hermes_home / ".hermes-cloud" / "automation-runs.json")
        # Shopify Store Ops: gateway-only /shopify/* -> control /internal/shopify/* (docs/SHOPIFY.md).
        self.shopify = ShopifyProxy(self.control_proxy, settings.hermes_home / ".hermes-cloud",
                                    on_activity=self.on_user_activity)
        self.connections = ConnectionManager(
            home=settings.hermes_home, fetch_list=self.fetch_connections, vault_get=self.fetch_vault,
            run=self.run_cmd, restart_gateway=self.restart_gateway, telegram_cmd=settings.telegram_config_cmd,
            vault_sync_cmd=settings.vault_sync_cmd, bot_info=self.telegram_bot_info,
            on_remote={"whatsapp": self.whatsapp.sync_remote, "telegram_account": self.telegram.sync_remote},
            interval=settings.connections_interval,
        )

    # ------------------------------------------------------------------ hooks
    async def refresh_work(self, what: str = "work") -> None:
        """Control says the org or plan changed: re-read now instead of waiting for the next poll."""
        self.usage.invalidate()   # a new plan has a new allowance (and a fresh window)
        try:
            await self.work.context(fresh=True)
            await self.permissions.sync_once()
        except Exception:  # noqa: BLE001
            log.debug("refresh (%s) failed", what, exc_info=True)

    async def on_refresh(self, what: Any) -> None:
        await self.refresh_work(str(what))

    async def _post_ask_event(self, kind: str, body: dict[str, Any]) -> int:
        """``swarm_ask`` / ``swarm_ask_done`` to control; its HTTP status (the ask book retries until 2xx)."""
        status, _ = await self.control_proxy("POST", "/internal/instance/events", {"kind": kind, "body": body}, timeout=5.0)
        return int(status or 0)

    async def _send_event_frame(self, frame: dict[str, Any]) -> bool:
        """A ``{t:"event"}`` frame to the edge (swarm.event, §14.2); False while the tunnel is down (the chat stream and
        the snapshot still carry the event)."""
        if not self.tunnel or not self.tunnel.connected.is_set():
            return False
        await self.tunnel.send(frame)
        return True

    async def _send_hands(self, frame: dict[str, Any]) -> None:
        if self.local_hands is not None and self.local_hands.wants(frame):
            try:
                await self.local_hands.send(frame)
                return
            except (ConnectionError, OSError) as exc:
                log.info("local hands send failed (%s); using the tunnel", exc)
        if not self.tunnel or not self.tunnel.connected.is_set():
            raise ConnectionError("tunnel not connected")
        await self.tunnel.send(frame)

    def on_user_activity(self) -> None:
        self.state.bump()
        self._report_now.set()

    def on_stream_change(self, rid: str, active: bool) -> None:
        (self.state.inflight_user_streams.add if active else self.state.inflight_user_streams.discard)(rid)
        self._report_now.set()

    # ------------------------------------------------------------------ hermes
    async def api_health(self) -> tuple[bool, dict | None]:
        """(``/health`` ok, ``/health/detailed`` payload or None)."""
        try:
            r = await self.http.get(self.s.api_base + "/health", timeout=3.0)
            ok = r.status_code == 200
        except httpx.HTTPError:
            return False, None
        detail = None
        key = self.s.local_api_key()
        if ok and key:
            try:
                r = await self.http.get(self.s.api_base + "/health/detailed",
                                        headers={"Authorization": f"Bearer {key}"}, timeout=5.0)
                if r.status_code == 200:
                    detail = r.json()
            except (httpx.HTTPError, ValueError):
                detail = None
        return ok, detail

    async def snapshot(self) -> dict[str, Any]:
        _, detail = await self.api_health()
        snap = await asyncio.to_thread(
            compute_snapshot, instance_id=self.s.instance_id, home=self.s.hermes_home, state=self.state,
            health=detail, proc=self.proc,
        )
        # A command running on one of the user's computers is active work too (B4).
        snap["activeRuns"] = max(snap["activeRuns"], len(self.hands.calls))
        # Boot phases ride along until control has them once (control logs them as instance.boot.timing).
        boot = None if self._boot_reported else self.warmup.boot()
        if boot is not None:
            snap["boot"] = boot
        self.last_snapshot = snap
        return snap

    # ------------------------------------------------------------------ control
    def _control_headers(self) -> dict[str, str]:
        return {"Authorization": f"Instance {self.s.instance_token}"}

    async def post_activity(self, snap: dict[str, Any]) -> bool:
        if not (self.s.api_url and self.s.instance_token):
            return False
        try:
            r = await self.http.post(self.s.api_url + "/internal/instance/activity", json=snap,
                                     headers=self._control_headers(), timeout=10.0)
        except httpx.HTTPError as exc:
            log.warning("activity: post failed: %s", exc)
            return False
        if r.status_code >= 300:
            log.warning("activity: control answered %s", r.status_code)
            return False
        self.reports_sent += 1
        if "boot" in snap:
            self._boot_reported = True
        return True

    async def report_once(self, force: bool = False, *, through_backoff: bool | None = None) -> bool:
        """``through_backoff`` (default: ``force``) posts even while control is failing: flush and shutdown. The reporter's
        event-forced ticks (user activity, streams, nodes) wait out the back-off like its polls; a change made meanwhile
        is still material when it ends, so it posts then."""
        snap = await self.snapshot()
        mat = material(snap)
        due = force or mat != self._last_material or time.monotonic() - self._last_post >= self.s.report_interval
        bypass = force if through_backoff is None else through_backoff
        if not due or (not bypass and time.monotonic() < self._post_retry_at):
            return False
        ok = await self.post_activity(snap)
        if ok:
            self._last_material = mat
            self._last_post = time.monotonic()
            self._post_failures, self._post_retry_at = 0, 0.0
        elif self.s.api_url and self.s.instance_token:
            self._post_failures += 1
            delay = min(ACTIVITY_RETRY_MAX_S, ACTIVITY_RETRY_BASE_S * 2 ** (self._post_failures - 1))
            self._post_retry_at = time.monotonic() + delay * random.uniform(0.8, 1.2)
        return ok

    def _snapshot_idle(self) -> bool:
        """Nothing running per the last snapshot: the reporter may wait for a file change instead of polling."""
        snap = self.last_snapshot or {}
        return bool(snap) and not self.state.inflight_user_streams and not self.hands.calls and not any(
            snap.get(k) for k in ("activeRuns", "activeSubagents", "backgroundProcesses", "kanbanRunning", "browserBusy",
                                  "voiceOpen"))

    async def reporter_loop(self) -> None:
        # Idle (perf 2026-11-15): each snapshot is two gateway HTTP calls, state.db reads and a /proc walk, every 5 s. With
        # nothing running, wait for a write to what a new run or schedule touches (state.db, the events journal, cron jobs,
        # the sidecar state dir: inotify) or a stream/tunnel event, at most IDLE_REPORT_S; busy keeps the 5 s poll.
        home = self.s.hermes_home
        gate = FileGate(home / "state.db", events_journal.journal_path(home), home / "cron" / "jobs.json",
                        dirs=(home / ".hermes-cloud",), max_quiet_s=IDLE_REPORT_S)
        while True:
            try:
                await self.report_once(force=self._report_now.is_set(), through_backoff=False)
            except Exception:  # noqa: BLE001
                log.exception("activity: snapshot failed")
            self._report_now.clear()
            await gate.sleep(self.s.poll_interval, busy=not self._snapshot_idle(), also=self._report_now)
            if self._report_now.is_set():
                await asyncio.sleep(0.25)  # coalesce bursts

    async def fetch_active_devices(self) -> list[dict[str, Any]] | None:
        """The user's signed-in computers and browsers according to control (None when control cannot say)."""
        status, payload = await self.control_proxy("GET", "/internal/instance/devices", timeout=8.0)
        devices = payload.get("devices") if status == 200 and isinstance(payload, dict) else None
        return devices if isinstance(devices, list) else None

    def reconcile_nodes_soon(self, *, force: bool = False) -> None:
        """Drop nodes control no longer lists (a sign-out this instance missed). In the background, at most every 20 s."""
        now = time.monotonic()
        if not force and now - self._last_reconcile < 20.0:
            return
        self._last_reconcile = now
        t = asyncio.create_task(self._reconcile_devices(prune_chats=force))
        self._tasks.append(t)
        t.add_done_callback(lambda d: self._tasks.remove(d) if d in self._tasks else None)

    async def _reconcile_devices(self, *, prune_chats: bool = False) -> None:
        """Forget the nodes control no longer lists; on boot (``prune_chats``) also drop the chats' rows of devices that
        were removed before removals cleaned up after themselves, so the reporter stops sending them to control."""
        listed: list[Any] = []

        async def fetch() -> list[dict[str, Any]] | None:
            devices = await self.fetch_active_devices()
            if devices is not None:
                listed.append(devices)
            return devices

        await self.hands.reconcile(fetch)
        if not (prune_chats and listed):
            return
        try:
            active = {str(d.get("id")) for d in listed[0] if isinstance(d, dict) and d.get("id")}
            for sid in await asyncio.to_thread(self.session_meta.keep_devices, active):
                self.session_reporter.touch(sid)
        except Exception as exc:  # noqa: BLE001 - housekeeping
            log.info("session devices: stale rows not pruned: %s", exc)

    async def _device_forgotten(self, device_id: str) -> None:
        """HandsRouter.on_forget: a computer was removed for good, so no chat keeps it as a device."""
        for sid in await asyncio.to_thread(self.session_meta.forget_device, device_id):
            self.session_reporter.touch(sid)

    async def control_proxy(self, method: str, path: str, body: Any = None, timeout: float = 15.0) -> tuple[int, Any]:
        if not (self.s.api_url and self.s.instance_token):
            return 503, {"error": {"code": "instance_unavailable", "message": "control plane not configured"}}
        try:
            r = await self.http.request(method, self.s.api_url + path, json=body, headers=self._control_headers(),
                                        timeout=timeout)
        except httpx.HTTPError as exc:
            return 502, {"error": {"code": "instance_unavailable", "message": type(exc).__name__}}
        try:
            payload = r.json() if r.content else None
        except ValueError:
            payload = {"error": {"code": "invalid", "message": "non-JSON response from control"}}
        return r.status_code, payload

    # ------------------------------------------------------------------ approval cards settled by Auto
    def _spawn(self, coro: Any) -> None:
        task = asyncio.create_task(coro)
        self._message_tasks.add(task)
        task.add_done_callback(self._message_tasks.discard)

    def _pending_cards(self, session: str) -> list[dict[str, Any]]:
        run = events_journal.run_row(self.s.hermes_home, session)
        if not run or run[1] != "waiting_for_approval":
            return []
        return events_journal.pending_approvals(self.s.hermes_home, session, run[0], run[2])

    async def _answer_by_timer(self, card: dict[str, Any], after_s: int) -> tuple:
        """The answer timer allows a card nobody answered (answer_timer.py): journaled ``via: "timer"`` + ``after_s``."""
        return await self._answer_by_auto(card, via="timer", after_s=after_s)

    async def _answer_by_auto(self, card: dict[str, Any], *, via: str = "auto", after_s: int | None = None) -> tuple:
        """Allow one pending approval once, through the gateway's own approval route (patch p04 journals the answer, so
        every device's card updates). ``X-Vixi-Via: auto`` labels it "Allowed by Auto". The session-authority gateway
        accepts exactly ``{request_id, execution_generation, choice}``, so the card's generation goes along when it has
        one. Returns ``(status, gateway error code)``; ``(409, "refused", reason)`` when the gateway re-checked the card on
        its own queue entry and refused a timer / Auto answer (``vixi_events.approval_refusal``: a floor, or not Auto)."""
        key = self.s.local_api_key()
        headers = {"X-Vixi-Via": via, **({"X-Vixi-After": str(int(after_s))} if after_s is not None else {}),
                   **({"Authorization": f"Bearer {key}"} if key else {})}
        body: dict[str, Any] = {"choice": "once", "request_id": card["request_id"]}
        gen = card.get("execution_generation")
        if isinstance(gen, int) and not isinstance(gen, bool):
            body["execution_generation"] = gen
        r = await self.http.post(self.s.api_base + f"/v1/runs/{quote(str(card['run_id']), safe='')}/approval",
                                 timeout=10.0, json=body, headers=headers)
        code, reason = "", ""
        if r.status_code != 200:
            try:
                err = (r.json() or {}).get("error")
                code = str(err.get("code") if isinstance(err, dict) else err or "")[:60]
                reason = str(err.get("reason") or "")[:40] if isinstance(err, dict) else ""
            except Exception as _exc:  # noqa: BLE001 - not JSON: the status is enough
                log.debug("agent: suppressed error: %s", _exc)
        if r.status_code == 409 and code == "refused":
            return r.status_code, code, reason or "refused"
        return r.status_code, code

    async def _settle_mode(self, session: str, only: set[str] | None = None) -> int:
        """``only``: the request ids a switch to Smart may settle (see ``PermissionSync.release``)."""
        try:
            return await self.permissions.release(session, pending=self._pending_cards, answer=self._answer_by_auto,
                                                  only=only)
        except Exception as exc:  # noqa: BLE001 - the cards stay; the user can still answer them
            log.warning("permissions: settling cards in %s failed: %s", session[:8], type(exc).__name__)
            return 0

    async def _push_approval_state(self, session: str | None) -> bool:
        """Tell the gateway that a chat's approval state (``session``) or the default / Auto allow-list (None) changed,
        over the swarm control channel (kind ``approval_mode``, hermes_plugin/approvals.refresh), and wait for it (the
        stop route's bound: ``CONTROL_WAIT_S``, 1 s when no gateway heartbeat is fresh). True when the gateway confirmed
        it read the new state. A request nobody took is withdrawn: a gateway started later has no cache to correct."""
        store = self.swarm.store
        try:
            if not await asyncio.to_thread(store.exists):   # no swarm.db: no gateway channel (and no cache) yet
                return False
            alive = await asyncio.to_thread(store.gateway_alive)
            req = await asyncio.to_thread(store.control_request, "approval_mode", body={"session": session})
            res = await asyncio.to_thread(store.control_result, req, SWARM_CONTROL_WAIT_S if alive else 1.0)
            if res is None:
                await asyncio.to_thread(store.control_cancel, req)
        except Exception as exc:  # noqa: BLE001 - the switch is saved; the gateway's risky calls read it again anyway
            log.warning("permissions: telling the gateway about %s failed: %s", (session or "the default")[:8], type(exc).__name__)
            return False
        return isinstance(res, dict) and res.get("ok") is True and res.get("read") is True

    async def _settle_mode_later(self, session: str, delay: float) -> None:
        await asyncio.sleep(delay)
        await self._settle_mode(session)

    async def _settle_waiting(self) -> None:
        """The default (or the Auto allow-list) changed: settle every waiting chat that is now on Auto or Smart."""
        for session in events_journal.waiting_sessions(self.s.hermes_home):
            # Smart settles only the cards open now (the ones waiting when the default changed), see release()
            await self._settle_mode(session, {str(c.get("request_id")) for c in self._pending_cards(session)})

    # ------------------------------------------------------------------ cross-device sessions















    # ------------------------------------------------------------------ the one path to a computer









    async def report_whatsapp(self, state: str, account: str | None) -> bool:
        status, _ = await self.control_proxy("POST", "/internal/instance/connections/whatsapp/state",
                                             {"state": state, "account": account})
        if status >= 300:
            log.warning("whatsapp: control answered %s to the %s report", status, state)
        return status < 300

    async def fetch_whatsapp_state(self) -> dict[str, Any] | None:
        status, payload = await self.control_proxy("GET", "/internal/instance/connections/whatsapp")
        return payload if status == 200 and isinstance(payload, dict) else None

    async def report_telegram_account(self, state: str, account: str | None) -> bool:
        status, _ = await self.control_proxy("POST", "/internal/instance/connections/telegram_account/state",
                                             {"state": state, "account": account})
        if status >= 300:
            log.warning("telegram account: control answered %s to the %s report", status, state)
        return status < 300

    # ------------------------------------------------------------------ connections
    async def fetch_connections(self) -> list[dict[str, Any]] | None:
        status, payload = await self.control_proxy("GET", "/internal/instance/connections")
        if status != 200 or not isinstance(payload, list):
            if status != 503:
                log.warning("connections: control answered %s", status)
            return None
        return [c for c in payload if isinstance(c, dict)]

    async def fetch_vault(self, ref: str) -> dict[str, str] | None:
        status, payload = await self.control_proxy("GET", f"/internal/instance/vault/{quote(ref, safe='')}")
        if status != 200 or not isinstance(payload, dict) or not isinstance(payload.get("values"), dict):
            log.warning("connections: vault read for %s answered %s", ref, status)
            return None
        return {str(k): str(v) for k, v in payload["values"].items()}

    def _upstream_ops(self, args: list[str]) -> tuple[int, str]:
        """upstream_ops.py from a worker thread (the knows API): skill lock / unlock / forget through upstream's API."""
        import subprocess  # noqa: PLC0415
        try:
            p = subprocess.run([*self.s.upstream_ops_cmd, *args], stdin=subprocess.DEVNULL, capture_output=True,
                               timeout=30, env=child_env(self.s.hermes_home), check=False)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return 124, str(exc)
        return p.returncode, (p.stdout + p.stderr).decode("utf-8", "replace")

    async def run_cmd(self, cmd: list[str], stdin: bytes | None, timeout: float) -> tuple[int, str]:
        """Run a helper with a scrubbed env (no instance token); secrets go in on stdin, never argv."""
        try:
            p = await asyncio.create_subprocess_exec(
                *cmd, stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, env=child_env(self.s.hermes_home))
        except OSError as exc:
            return 127, str(exc)
        try:
            out, _ = await asyncio.wait_for(p.communicate(stdin), timeout=timeout)
        except asyncio.TimeoutError:
            p.kill()
            await p.wait()
            return 124, "timeout"
        return p.returncode or 0, out.decode("utf-8", "replace")

    async def _restart_desktop_gateway(self, pid: int) -> bool:
        """A computer's gateway whose plugin load was abandoned: end it and the node respawns it (runner._supervise).
        Only a pid that IS our sibling gateway (localapi.is_desktop_gateway) is signalled, never a recycled one."""
        from .localapi import desktop_gateway_pid
        reported, pid = pid, (desktop_gateway_pid(pid, proc=self.proc) if pid >= 1 and sys.platform != "win32" else None) or 0
        if pid <= 1:   # in the bubblewrap box the gateway reports its namespace pid: mapped to the host pid above
            log.warning("gateway plugin: pid %s is not this computer's gateway; not restarting it", reported)
            return False
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError as exc:
            log.warning("gateway plugin: could not stop gateway %s: %s", pid, exc)
            return False
        log.error("gateway plugin: restarting the gateway (pid %s) once so the plugin loads again", pid)
        return True

    async def restart_gateway(self) -> None:
        code, out = await self.run_cmd(self.s.gateway_restart_cmd, None, 120)
        if code != 0:
            log.warning("gateway restart failed (%s): %s", code, out[-300:])

    async def telegram_bot_info(self, token: str) -> dict[str, Any] | None:
        """Bot username via getMe (cosmetic). The URL carries the token: never log the exception text."""
        try:
            r = await self.http.get(f"https://api.telegram.org/bot{token}/getMe", timeout=10.0)
            data = r.json() if r.status_code == 200 else {}
        except (httpx.HTTPError, ValueError) as exc:
            log.info("telegram: getMe failed (%s)", type(exc).__name__)
            return None
        res = data.get("result") if isinstance(data, dict) else None
        return res if isinstance(res, dict) else None

    async def telegram_tool(self, action: str, d: dict[str, Any]) -> tuple[int, Any]:
        """Socket endpoints behind the telegram_* tools (the user's own account, read + send)."""
        self.on_user_activity()
        try:
            if action == "chats":
                return 200, await self.telegram.chats(int(d.get("limit") or 20))
            if action == "read":
                return 200, await self.telegram.read(d.get("chat"), int(d.get("limit") or 30), d.get("since"))
            if action == "find":
                return 200, await self.telegram.find_contact(str(d.get("query") or ""))
            if action == "send":
                return 200, await self.telegram.send(d.get("to"), d.get("text"))
        except LookupError as exc:  # the plugin attaches the Connect / Reconnect card (messaging._with_card)
            code = "signed_out" if isinstance(exc, SignedOut) else "not_connected"
            return 200, {"ok": False, "error": {"code": code, "message": str(exc)}}
        except (ValueError, TypeError) as exc:
            return 200, {"ok": False, "error": {"code": "invalid", "message": str(exc)[:300]}}
        except Exception as exc:  # noqa: BLE001 - Telethon RPC errors (e.g. PeerIdInvalid, FloodWait)
            log.warning("telegram account: %s failed (%s)", action, type(exc).__name__)
            return 200, {"ok": False, "error": {"code": "telegram_error", "message": f"{type(exc).__name__}: {str(exc)[:200]}"}}
        return 404, {"error": {"code": "not_found", "message": f"unknown telegram action {action}"}}

    # ------------------------------------------------------------------ flush/backup




    # ------------------------------------------------------------------ hibernate (gVisor checkpoint/restore)
    # Control freezes the whole sandbox with `docker checkpoint create` and restores it on wake. Around that it runs
    # vixi-hibernate as root: prepare (stop dialing the edge, flush) before the freeze; resume (the rotated instance
    # token, dial now) after the restore. The restore drops every outside TCP connection; loopback ones survive.













    # ------------------------------------------------------------------ local handlers
    async def status(self) -> dict[str, Any]:
        api_ok, _ = await self.api_health()
        return {
            "ok": True, "version": __version__, "instanceId": self.s.instance_id or None,
            "apiServer": api_ok,
            "tunnel": bool(self.tunnel and self.tunnel.connected.is_set()),
            "tunnelConnects": self.tunnel.connects if self.tunnel else 0,
            "reportsSent": self.reports_sent, "lastBackup": self.last_backup,
            "taintedRuns": len(self.work.tainted_runs),
            # failed calls to the user's computers and browsers since this sidecar started: {reason: {tool: count}}
            "deviceCallFailures": self.hands.failure_counts(),
            # ok | restarting | needs_attention | unknown (older gateway plugin): is node_run / delegation registered
            "gatewayPlugin": dict(self.plugin_ready.state),
        }

    async def rewrite_body(self, method: str, path: str, body: bytes):
        """Chat turns: ``metadata.edu`` → ``<edu>`` system block (docs/education/CONTRACT.md §4), then
        ``attachments`` (docs/FILES.md §3) → text + attachment block + image parts. A chat delete also takes that
        chat's computer screenshots with it (once upstream confirms the chat is gone). A new turn while the plan's daily
        AI allowance is used up is answered 429 ``plan_limit`` with the reason (usage_guard.py)."""
        try:
            refused = await self.usage.gate(method, path)
        except Exception:  # noqa: BLE001 - the allowance check never blocks a turn by failing (the proxy still caps)
            log.exception("usage: gate failed")
            refused = None
        if refused is not None:
            return refused
        self.automation_watch.note_chat(method, path, body)   # an automation run's turn: session -> run (docs/TIME.md)
        routed = await self.approval_route(method, path, body)
        if routed is not None:
            return routed
        if method.upper() == "DELETE":
            m = re.fullmatch(r"/api/sessions/([^/?]+)", path.split("?", 1)[0].rstrip("/"))
            if m:
                self.models.forget(unquote(m.group(1)))
                for job in (self.forget_chat_shots(unquote(m.group(1)), delay=SHOT_FORGET_DELAY),
                            self.forget_chat_wakes(unquote(m.group(1)), delay=SHOT_FORGET_DELAY)):
                    task = asyncio.create_task(job)
                    self._message_tasks.add(task)
                    task.add_done_callback(self._message_tasks.discard)
        try:
            body = await self.edu.rewrite_chat(method, path, body)
        except Exception:  # noqa: BLE001 - the education context must never block a chat turn
            log.exception("edu: chat rewrite failed")
        try:
            body = await self.files.rewrite_chat(method, path, body)
        except FileError as e:
            return e.response()
        return thinking_body(method, path, self.approval_choice_body(method, path, body), self.models.effort)

    async def session_model(self, method: str, session: str, body: bytes):
        """``GET|PUT /hermes-cloud/sessions/<id>/model``: this chat's model choice (ModelChoiceState); PUT ``{tier}`` with a
        tier name or null (= the plan's default). Model ids never leave the instance."""
        if not session or "/" in session:
            return _json_resp(400, {"error": {"code": "invalid", "message": "session is required"}})
        if method == "GET":
            return _json_resp(200, self.models.state(session))
        try:
            parsed = json.loads(body) if body else {}
        except ValueError:
            parsed = None
        if not isinstance(parsed, dict) or "tier" not in parsed:
            return _json_resp(400, {"error": {"code": "invalid", "message": "body must be {\"tier\": <name> | null}"}})
        self.on_user_activity()
        try:
            return _json_resp(200, await self.models.set(session, parsed["tier"]))
        except ChoiceError as e:
            return _json_resp(e.status, e.body())

    async def approval_route(self, method: str, path: str, body: Any) -> tuple[int, dict[str, str], bytes] | None:
        """``POST /v1/runs/<id>/approval`` with a ``request_id``, answered from the journal before the gateway sees it
        (QA-012); None = forward it as it is.

        * Already answered (the answer timer, Auto, another device): 409 ``already_answered`` with that answer in
          ``details`` (``choice``, ``via``, ``after_s``), so the card shows what happened instead of "expired".
        * Ended unanswered (``approval.expired``: the helper stopped waiting): 409 ``expired`` with the reason.
        * A helper's card (``swarm`` on it): answered on the swarm channel, its only route. The root run never holds it."""
        if method.upper() != "POST" or not isinstance(body, (bytes, bytearray)):
            return None
        m = re.fullmatch(r"/v1/runs/([^/]+)/approval", path.split("?", 1)[0].rstrip("/"))
        if not m:
            return None
        try:
            d = json.loads(body)
        except ValueError:
            return None
        rid = d.get("request_id") if isinstance(d, dict) else None
        session = events_journal.session_of_run(self.s.hermes_home, unquote(m.group(1))) if isinstance(rid, str) and rid else None
        if not session and isinstance(rid, str) and rid:
            # A helper's card stamped with a run the runs table no longer maps (an older turn of the chat, ``swarm:<run>``,
            # or a card from before the fix carrying a session key): found by its request id (root-cause bug 3).
            rec_open = self.swarm.asks.open.get(rid)
            session = rec_open["session"] if rec_open else await asyncio.to_thread(events_journal.session_of_card,
                                                                                    self.s.hermes_home, rid)
        if not session:
            return None
        rec = await asyncio.to_thread(events_journal.card_outcome, self.s.hermes_home, session, rid)
        done = _settled_card(rec)
        if done is not None:
            return done
        helper = (rec["card"] or {}).get("swarm")
        if not isinstance(helper, dict):
            return None
        from .tunnel import APPROVAL_PROOF, REQUEST_HEADERS
        status, payload = await self.swarm.approve(str(helper.get("run_id") or ""), {
            "request_id": rid, "choice": d.get("choice"), **({"reason": d["reason"]} if isinstance(d.get("reason"), str) else {})},
            proof=REQUEST_HEADERS.get().get(APPROVAL_PROOF))
        if status == 404:   # not waiting any more: say why when the journal knows (answered meanwhile), else it ended
            rec = await asyncio.to_thread(events_journal.card_outcome, self.s.hermes_home, session, rid)
            return _settled_card(rec) or _settled_card({**rec, "expired": {"reason": "ended"}})
        return _json_resp(status, payload)

    def approval_choice_body(self, method: str, path: str, body: Any) -> Any:
        """A hand-made ``always`` for a card that does not offer it (every Vixi ask: the gateway builds ``choices`` from
        ``allow_permanent: False``) becomes ``session``. The session-authority gateway checks the answer against the card's
        ``choices`` (``session_pending_controls.respond``) and answers 400 ``invalid_params``, so the downgrade in
        ``approvals.install_force_ask`` never runs there and the run would stay blocked. A card that offers ``always``
        (upstream's own patterns) and a card without ``session`` (smart-denied) pass through untouched."""
        if method.upper() != "POST" or not isinstance(body, (bytes, bytearray)) or b'"always"' not in body:
            return body
        m = re.fullmatch(r"/v1/runs/([^/]+)/approval", path.split("?", 1)[0].rstrip("/"))
        if not m:
            return body
        try:
            d = json.loads(body)
        except ValueError:
            return body
        rid = d.get("request_id") if isinstance(d, dict) else None
        if not isinstance(rid, str) or d.get("choice") != "always":
            return body
        run_id = unquote(m.group(1))
        session = events_journal.session_of_run(self.s.hermes_home, run_id)
        card = next((c for c in self._pending_cards(session) if c.get("request_id") == rid and c.get("run_id") == run_id),
                    None) if session else None
        choices = card.get("choices") if card else None
        if not isinstance(choices, list) or "always" in choices or "session" not in choices:
            return body
        return json.dumps({**d, "choice": "session"}).encode()

    async def handle_tunnel_local(self, method: str, path: str, headers: dict, body: bytes):
        """``/hermes-cloud/*`` over the tunnel (edge-authenticated user or control via edge)."""
        p = path.split("?", 1)[0].rstrip("/")
        if p == "/hermes-cloud/files" or p.startswith("/hermes-cloud/files/"):
            return await self.files.handle(method, path, headers, body)
        if p == "/hermes-cloud/browser" or p.startswith("/hermes-cloud/browser/"):
            return await self.browser_view.dispatch(method, path, body)
        if p.startswith("/hermes-cloud/screens/"):
            return await self.screen_view.dispatch(method, path, body)
        if p == "/hermes-cloud/memory" or p.startswith(("/hermes-cloud/memory/", "/hermes-cloud/skills/")):
            if method != "GET":
                self.on_user_activity()
            return await asyncio.to_thread(self.knowledge.handle, method, path, body)
        if p == "/hermes-cloud/account/export" and method == "GET":
            # "Download your data": control fetches this through the edge with the requesting device's token.
            return await asyncio.to_thread(account_export.handle, self.s.hermes_home, self.knowledge)
        if p == "/hermes-cloud/factory/op" and method == "POST":   # the Add a project flow and git panel on the cloud computer
            from . import cloud_projects  # noqa: PLC0415
            from .factory_node.compat import ToolError  # noqa: PLC0415
            try:
                req = json.loads(body) if body else {}
                if not isinstance(req, dict):
                    raise ValueError("body")
                self.on_user_activity()
                res = await asyncio.to_thread(cloud_projects.handle, str(req.get("op") or ""), req, self.s.hermes_home)
                return _json_resp(200, {"result": res})
            except ToolError as e:
                return _json_resp(400, {"error": {"code": e.code, "message": e.message}})
            except ValueError:
                return _json_resp(400, {"error": {"code": "invalid_args", "message": "bad request"}})
        if p == "/hermes-cloud/health" and method == "GET":
            return _json_resp(200, await self.status())
        if p == "/hermes-cloud/activity" and method == "GET":
            return _json_resp(200, await self.snapshot())
        if p == "/hermes-cloud/sessions/archived" and method == "GET":   # the sidebar's "Archived" section
            return _json_resp(200, {"sessions": await asyncio.to_thread(session_live.archived_sessions, self.s.hermes_home)})
        if p == "/hermes-cloud/background" and method == "GET":   # the per-chat "running in background" indicator
            from .activity import background_process_list, background_finished_list
            return _json_resp(200, {"processes": await asyncio.to_thread(background_process_list, self.s.hermes_home)
                                    + self.node_jobs.running(),
                                    "finished": await asyncio.to_thread(background_finished_list, self.s.hermes_home)})
        if p.startswith("/hermes-cloud/background/") and p.endswith("/stop") and method == "POST":
            from .activity import request_background_stop
            self.on_user_activity()
            job = unquote(p.split("/")[3])
            if self.node_jobs.owns(job):   # a command on the person's computer: only they (here) or Vixi end it
                if not self.node_jobs.stop(job, "user"):
                    return _json_resp(404, {"error": {"code": "not_found", "message": "That process is not running."}})
                return _json_resp(202, {"id": job, "stopping": True})
            status, payload = await asyncio.to_thread(request_background_stop, self.s.hermes_home, unquote(p.split("/")[3]))
            return _json_resp(status, payload)
        if p == "/hermes-cloud/nodes" and method == "GET":
            self.reconcile_nodes_soon()
            await self.hands.fresh_names(max_age=5, wait=1.5)  # a rename in Devices shows on the next Computers poll
            return _json_resp(200, {"nodes": self.hands.list(), "inflight": self.hands.inflight()})
        # Control room (docs/handoffs/control-room-server-todo.md 2b). These decide what a Mac may do, so they live here
        # (edge-authenticated user devices only) and NOT in handle_socket, which the model's terminal can reach.
        if p == "/hermes-cloud/node-approvals" and method == "GET":
            return _json_resp(200, {"approvals": self.hands.pending_approvals()})
        if p.startswith("/hermes-cloud/node-approvals/") and method == "POST":
            rid = unquote(p[len("/hermes-cloud/node-approvals/"):])
            try:
                parsed = json.loads(body) if body else {}
                allow = parsed.get("allow")
            except (ValueError, AttributeError):
                parsed, allow = {}, None
            if not isinstance(allow, bool):
                return _json_resp(400, {"error": {"code": "invalid", "message": "allow must be true or false"}})
            who = headers.get("x-hermes-device") or headers.get("X-Hermes-Device") or "unknown"
            try:
                await self.hands.resolve_approval(rid, allow, parsed if allow else None)
            except HandsError as e:
                log.info("node approval %s by device %s: %s", rid[:8], who, e.code)
                status = {"approval_unknown": 404, "signature_required": 400, "signature_rejected": 403,
                          "approval_unanswered": 504}.get(e.code, 409)
                return _json_resp(status, {"error": {"code": e.code, "message": e.message}})
            log.info("node approval %s answered by device %s: %s", rid[:8], who, "allow" if allow else "deny")
            return _json_resp(200, {"resolved": True})
        if p.startswith("/hermes-cloud/nodes/") and p.endswith("/stop") and method == "POST":
            dev = unquote(p[len("/hermes-cloud/nodes/"):-len("/stop")])
            who = headers.get("x-hermes-device") or headers.get("X-Hermes-Device") or "unknown"
            try:
                out = await self.hands.stop_node(dev)
            except HandsError as e:
                log.info("node stop %s by device %s refused: %s", dev, who, e.code)
                return _json_resp(404 if e.code == "node_unknown" else 409, {"error": {"code": e.code if e.code != "node_unknown" else "not_found", "message": e.message}})
            log.warning("node stop %s by device %s", dev, who)
            return _json_resp(200, out)
        if p == "/hermes-cloud/flush" and method == "POST":
            return _json_resp(200, await self.flush(backup=True, reason="flush"))
        if p == "/hermes-cloud/whatsapp/link":
            if method == "GET":
                return _json_resp(200, self.whatsapp.view())
            if method == "POST":
                return _json_resp(200, await self.whatsapp.start())
            if method == "DELETE":
                return _json_resp(200, await self.whatsapp.unlink())
            return _json_resp(405, {"error": {"code": "invalid", "message": f"{method} not allowed"}})
        if p == "/hermes-cloud/telegram/link":
            if method == "GET":
                return _json_resp(200, self.telegram.view())
            if method == "POST":
                return _json_resp(200, await self.telegram.start())
            if method == "DELETE":
                return _json_resp(200, await self.telegram.unlink())
            return _json_resp(405, {"error": {"code": "invalid", "message": f"{method} not allowed"}})
        if p.startswith("/hermes-cloud/swarm/"):
            return await self.swarm.handle_public(method, path, headers, body)
        m = re.fullmatch(r"/hermes-cloud/sessions/([^/]+)/(stream|state|meta|messages|runs|resume|rewind|branch)", p)
        if m:
            return await self.sessions_route(method, path, unquote(m.group(1)), m.group(2), headers, body)
        m = re.fullmatch(r"/hermes-cloud/sessions/([^/]+)/changes(?:/([^/]+)/(diff|undo|redo))?", p)
        if m:
            return await self.session_changes_route(method, path, unquote(m.group(1)), m.group(2) and unquote(m.group(2)),
                                                    m.group(3), body)
        m = re.fullmatch(r"/hermes-cloud/sessions/([^/]+)/devices(?:/([^/]+))?", p)
        if m:
            return await self.session_devices_route(method, unquote(m.group(1)),
                                                    unquote(m.group(2)) if m.group(2) else None, body)
        m = re.fullmatch(r"/hermes-cloud/sessions/([^/]+)/tool-output/([^/]+)", p)
        if m and method == "GET":
            # One tool result's whole output (history reads carry a preview: tool_preview.py). sid = the row's session_id.
            out = await asyncio.to_thread(tool_preview.full_output, self.s.hermes_home / "state.db",
                                          unquote(m.group(1)), unquote(m.group(2)))
            return _json_resp(200, out) if out else _json_resp(404, {"error": {"code": "not_found", "message": "No such tool result"}})
        m = re.fullmatch(r"/hermes-cloud/sessions/([^/]+)/approvals", p)
        if m and method == "GET":
            # The chat's approval cards and how each ended (journal), so a reload shows the answered ones in their turns.
            return _json_resp(200, {"cards": events_journal.session_cards(self.s.hermes_home, unquote(m.group(1)))})
        if p.startswith("/hermes-cloud/sessions/") and p.endswith("/events") and method == "GET":
            # Replay of the journaled session stream (patches/p04): any device catches up from its cursor.
            sid = unquote(p[len("/hermes-cloud/sessions/"):-len("/events")])
            q = parse_qs(path.split("?", 1)[1]) if "?" in path else {}
            try:
                return _json_resp(200, events_journal.page(self.s.hermes_home, sid, (q.get("after") or ["0"])[0]))
            except ValueError as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
        if p == "/hermes-cloud/coding-models" and method == "GET":   # the coding model picker (context_meter.py)
            from . import context_meter
            return _json_resp(200, context_meter.catalog(self.models.tiers(), default_tier=self.models.state(None).get("default")))
        if p.startswith("/hermes-cloud/sessions/") and p.endswith("/context") and method in ("GET", "PUT"):   # live token meter + per-chat compaction limit
            from . import context_meter
            sid = unquote(p[len("/hermes-cloud/sessions/"):-len("/context")])
            if method == "PUT":
                try:
                    d = json.loads(body) if body else {}
                    if not isinstance(d, dict) or "compact_at_tokens" not in d:
                        raise ValueError("compact_at_tokens required (int or null)")
                    val = d["compact_at_tokens"]
                    if val is not None:
                        if isinstance(val, bool) or not isinstance(val, (int, float)):
                            raise ValueError("compact_at_tokens must be an integer or null")
                        val = int(val)
                    context_meter.set_session_compaction(self.s.hermes_home, sid, val)
                except ValueError as exc:
                    return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
            try:   # the picker's current model sets the window at once (before the next call reports it)
                model = self.models.tiers().get(self.models.state(sid).get("effective") or "")
            except Exception:  # noqa: BLE001
                model = None
            return _json_resp(200, context_meter.meter(self.s.hermes_home, sid, model))
        if p == "/hermes-cloud/paste" and method == "POST":   # a paste over 32 KiB becomes an attachment + stub (code_context.paste_to_attachment)
            from .hermes_plugin import code_context
            try:
                d = json.loads(body) if body else {}
                text, path = code_context.paste_to_attachment(str(d.get("text") or ""), str(d.get("name") or "paste"))
            except (ValueError, OSError) as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)[:200]}})
            return _json_resp(200, {"text": text, "path": path})
        if p == "/hermes-cloud/model" and method == "GET":   # before a chat exists: the options and the plan's default
            return _json_resp(200, self.models.state(None))
        if p.startswith("/hermes-cloud/sessions/") and p.endswith("/model") and method in ("GET", "PUT"):
            return await self.session_model(method, unquote(p[len("/hermes-cloud/sessions/"):-len("/model")]), body)
        if p == "/hermes-cloud/answer-timer" and method in ("GET", "PUT"):   # the default (answer_timer.py)
            if method == "GET":
                return _json_resp(200, self.answer_timers.settings.effective(None))
            try:
                return _json_resp(200, self.answer_timers.settings.update(json.loads(body) if body else {}))
            except ValueError as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
        if p.startswith("/hermes-cloud/sessions/") and p.endswith("/answer-timer") and method in ("GET", "POST", "PUT"):
            # GET: this chat's countdowns; POST {hold: true, ids?, mode?}: a screen holds the cards (mode "seen": it shows
            # them now, which runs a helper approval's clock; no mode: a legacy hold, which pauses it; SWARM.md §14.1);
            # PUT {enabled?, seconds?}: setting
            session = unquote(p[len("/hermes-cloud/sessions/"):-len("/answer-timer")])
            try:
                d = json.loads(body) if body else {}
                if method == "PUT":
                    self.answer_timers.settings.update(d, session)
                elif method == "POST" and isinstance(d, dict) and d.get("hold") is True:
                    return _json_resp(200, self.answer_timers.hold(session, d.get("ids"), mode=d.get("mode")))
            except (ValueError, AttributeError) as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
            return _json_resp(200, self.answer_timers.state(session))
        if p == "/hermes-cloud/approvals" and method == "GET":
            session = (parse_qs(path.split("?", 1)[1]).get("session") or [None])[0] if "?" in path else None
            return _json_resp(200, self.permissions.state(session))
        if p.startswith("/hermes-cloud/sessions/") and p.endswith("/approval-mode") and method == "PUT":
            session = unquote(p[len("/hermes-cloud/sessions/"):-len("/approval-mode")])
            try:
                mode = (json.loads(body) if body else {}).get("mode")
                before = self.permissions.effective(session)
                snapshot = {str(c.get("request_id")) for c in self._pending_cards(session)}
                st = self.permissions.set_session(session, mode)
            except (ValueError, AttributeError) as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
            # The gateway caches each chat's mode (hermes_plugin/approvals.py): it reads the new one before this answers,
            # so the next tool call meets it (a switch to Manual never leaves a few seconds of Auto). ``applied``: false
            # when the gateway did not confirm (restarting, older plugin); its risky calls still read the mode again.
            st = {**st, "applied": await self._push_approval_state(session)}
            if before != st["effective"] and st["effective"] in ("auto", "smart"):
                st = {**st, "settled": await self._settle_mode(session, snapshot)}
                # A tool already past its gate at the switch can still raise a card with the old mode, so look once more
                # a little later. Auto only: a card that Smart's guardian raises after the switch is Smart's call (the
                # delayed pass has no snapshot, so Smart skips).
                if st["effective"] == "auto":
                    self._spawn(self._settle_mode_later(session, approvals_plugin._TTL + 1))
            # Other devices showing this chat refetch its mode now (usePermission listens for session.approval_mode).
            self._spawn(self._emit_event("session.approval_mode", {"sessionId": session}))
            return _json_resp(200, st)
        if p == "/hermes-cloud/work/refresh" and method == "POST":
            await self.refresh_work()
            return _json_resp(200, {"ok": True, "rev": self.work.rev})
        if p == "/hermes-cloud/work/ready" and method == "GET":
            q = parse_qs(path.split("?", 1)[1]) if "?" in path else {}
            try:
                wait = float((q.get("wait") or ["8"])[0])
            except ValueError:
                wait = 8.0
            return _json_resp(200, await self.work.ready(wait))
        if p == "/hermes-cloud/settings/refresh" and method == "POST":
            self.usage.invalidate()   # clients call this after a plan change: the new allowance applies at once
            mode = await self.permissions.sync_once()
            return _json_resp(200, {"ok": mode is not None, "mode": mode, "plan": self.permissions.plan})
        if p == "/hermes-cloud/telegram/link/password" and method == "POST":
            # The 2FA password comes from the user's device over the edge and is used once (never logged/stored).
            try:
                pw = (json.loads(body) if body else {}).get("password")
            except (ValueError, AttributeError):
                pw = None
            return _json_resp(200, await self.telegram.submit_password(pw))
        return _json_resp(404, {"error": {"code": "not_found", "message": p}})

    async def handle_socket(self, method: str, target: str, body: bytes, peer: Any = None) -> tuple[int, Any]:
        p = target.split("?", 1)[0].rstrip("/") or "/"
        if p.startswith("/hibernate/"):
            return await self.hibernate_socket(method, p, body, peer)
        # Only the Hermes gateway itself (and root / this agent) may use the socket beyond health checks: the
        # model's terminal runs as the same unix user and must not reach the vault, messaging or node tools.
        if peer is not None and not peer.trusted and not (method == "GET" and p in ("/health", "/activity")):
            log.warning("socket: refused %s %s from untrusted pid %s", method, p, peer.pid)
            return 403, {"error": {"code": "forbidden", "message": "Only the Vixi gateway may use this endpoint."}}
        try:
            data = json.loads(body) if body else None
        except ValueError:
            return 400, {"error": {"code": "invalid", "message": "invalid JSON"}}
        if p == "/health" and method == "GET":
            return 200, await self.status()
        if p == "/activity" and method == "GET":
            return 200, await self.snapshot()
        if p == "/flush" and method == "POST":
            backup = not (isinstance(data, dict) and data.get("backup") is False)
            return 200, await self.flush(backup=backup, reason="flush")
        if p == "/nodes" and method == "GET":
            self.reconcile_nodes_soon()
            # The model's nodes_list uses the Devices names too. Names fetched before are served at once (the refresh runs
            # in the background): a new chat's prompt build reads this and must not wait for control.
            await self.hands.fresh_names(max_age=60, wait=0.0 if self.hands.names_known else 1.5)
            return 200, {"nodes": self.hands.list(), "inflight": self.hands.inflight()}
        if p.startswith("/nodes/") and method == "POST":
            return await self.node_tool(p.split("/", 2)[2], data if isinstance(data, dict) else {})
        if p == "/files/share" and method == "POST":
            try:
                return 200, await self.files.share(data)
            except FileError as e:
                return e.status, {"error": {"code": e.code, "message": str(e)}}
        if p == "/files/links" or p.startswith("/files/links/"):
            # The agent's file_links tool: list / stop public links (docs/FILES.md §6). Revokes are recorded as by the agent.
            q = parse_qs(target.split("?", 1)[1]) if "?" in target else {}
            fid = (q.get("fileId") or [None])[0]
            try:
                if p == "/files/links" and method == "GET":
                    return 200, {"links": await self.files.list_links(fid)}
                if p == "/files/links" and method == "DELETE" and fid:
                    return 200, {"revoked": await self.files.revoke_file_links(fid, "agent")}
                if p.startswith("/files/links/") and method == "DELETE":
                    return 200, await self.files.revoke_link(p.rsplit("/", 1)[1], "agent")
            except FileError as e:
                return e.status, {"error": {"code": e.code, "message": str(e)}}
            return 404, {"error": {"code": "not_found", "message": p}}
        if p == "/browser/handoff" and method == "POST":
            await self.browser_view.ensure()
            try:
                d = data if isinstance(data, dict) else {}
                return 200, self.browser_view.handoff(str(d.get("message") or ""), d.get("tab") or None,
                                                      d.get("site") or None, d.get("provider") or None)
            except ViewError as e:
                return e.status, {"error": {"code": e.code, "message": str(e)}}
        if p == "/browser/page-state" and method == "GET":
            # Read-only: is the calling chat's tab a sign-in page? (the login-wall note in browser_exec results)
            q = parse_qs(target.partition("?")[2])
            port = (q.get("port") or [""])[0]
            await self.browser_view.ensure()
            return 200, await self.browser_view.page_state(int(port) if port.isdigit() else None)
        if p == "/browser/session/restore" and method == "POST":
            # A kept sign-in for this site goes back into the chat's browser (hermes_plugin/browser.py login-wall note).
            d = data if isinstance(data, dict) else {}
            await self.browser_view.ensure()
            port = d.get("port")
            return 200, await self.browser_view.restore_session(str(d.get("site") or ""), port if isinstance(port, int) and port > 0 else None)
        if p == "/browser/controls" and method == "POST":
            # Read-only look at the calling chat's current tab for the cloud-browser floor (hermes_plugin/browser_risk.py):
            # {port?, sel: [...], pts: [[x, y]]} -> the clickable controls and what the selectors / points resolve to.
            d = data if isinstance(data, dict) else {}
            await self.browser_view.ensure()
            port = d.get("port")
            return 200, await self.browser_view.controls(port if isinstance(port, int) and port > 0 else None, d)
        if p == "/browser/linger-state" and method == "GET":
            # Whether a finished turn's browser should stay (hermes_plugin/browser_linger.py); no attach needed.
            port = (parse_qs(target.partition("?")[2]).get("port") or [""])[0]
            return 200, self.browser_view.linger_state(int(port) if port.isdigit() else None)
        if p == "/connector-requests" and method == "POST":
            # The connectors tool: the user wants a service Vixi has no connector for (control routes/connector-requests.ts).
            if not isinstance(data, dict):
                return 400, {"error": {"code": "invalid", "message": "body required"}}
            return await self.control_proxy("POST", "/internal/instance/connector-requests",
                                            {k: data.get(k) for k in ("service", "reason", "url") if data.get(k)})
        if p == "/browser/scrub" and method == "POST":
            text = (data or {}).get("text") if isinstance(data, dict) else None
            return 200, {"text": self.browser_view.scrub(text) if isinstance(text, str) else ""}
        if p == "/browser/turn-end" and method == "POST":
            # A chat turn ended (hermes_plugin/browser.py): the tabs it opened in the user's browsers close (unless kept).
            d = data if isinstance(data, dict) else {}
            return 200, await self.browser_turn_end(str(d.get("session_id") or ""), str(d.get("reason") or "completed"))
        if p.startswith("/browser/") and method == "POST":
            return await self.browser_tool(p.split("/", 2)[2], data if isinstance(data, dict) else {})
        if p == "/pin" and method == "POST":
            return await self.set_pin(data)
        if p == "/background/notice" and method == "POST":
            return await self.background_notice(data if isinstance(data, dict) else {})
        if p == "/turn-mark" and method == "POST":
            # The gateway plugin's first model call of a turn (hermes_plugin/timing.py); unknown sessions are ignored.
            d = data if isinstance(data, dict) else {}
            return 200, {"ok": self.turn_timers.mark(d.get("session"), d.get("at"))}
        if p == "/approval-override" and method == "GET":
            session = (parse_qs(target.split("?", 1)[1]).get("session") or [None])[0] if "?" in target else None
            return 200, self.permissions.state(session)
        if p == "/usage" and method == "GET":
            # The plan's allowance and where the person stands (cached; usage_guard.py): the plugin's plan section,
            # its low-allowance note and the delegate_task refusal at the limit.
            return 200, {"usage": await self.usage.peek()}
        if p == "/connections" and method == "GET":
            fresh = "fresh=1" in (target.split("?", 1)[1] if "?" in target else "").split("&")
            lst = await self.connections.connections(max_age=0 if fresh else None, serve_stale=not fresh)
            if lst is None:
                return 503, {"error": {"code": "instance_unavailable", "message": "connection list unavailable"}}
            return 200, {"connections": lst}
        if p == "/connections/refresh" and method == "POST":
            self.connections.kick.set()
            return 200, {"ok": True}
        if p.startswith("/telegram/") and method == "POST":
            return await self.telegram_tool(p.split("/", 2)[2], data if isinstance(data, dict) else {})
        if p == "/credential-requests" and method == "POST":
            if not isinstance(data, dict):
                return 400, {"error": {"code": "invalid", "message": "body required"}}
            # Empty values are left out: control decides a site login's shape and treats a missing scope as none.
            body_out = {k: data[k] for k in ("service", "fields", "reason", "scope", "origin", "kind")
                        if data.get(k) not in (None, "")}
            self.on_user_activity()  # a pending request needs the user; keep the instance up
            return await self.control_proxy("POST", "/internal/instance/credential-requests", body_out)
        if p.startswith("/credential-requests/") and p.endswith("/cancel") and method == "POST":
            # The run that asked stopped or stopped waiting: the sheet closes on the user's devices.
            rid = unquote(p[len("/credential-requests/"):-len("/cancel")])
            return await self.control_proxy("POST", f"/internal/instance/credential-requests/{quote(rid, safe='')}/cancel", {})
        if p.startswith("/credential-requests/") and method == "GET":
            # The plugin percent-encodes path segments; decode before re-encoding for control (no double encoding).
            rid = unquote(p.split("/", 2)[2])
            status, payload = await self.control_proxy("GET", f"/internal/instance/credential-requests/{quote(rid, safe='')}")
            if status == 200 and isinstance(payload, dict) and payload.get("status") == "fulfilled" \
                    and payload.get("kind") == "site_login":
                # A login saved in the sheet joined Saved site logins: apply it to browser_vault before the tool sees
                # "fulfilled", so the very next browser_vault call (and every later chat) can fill it.
                try:
                    await self.connections.sync()
                except Exception:  # noqa: BLE001 - the periodic sync retries; the request itself succeeded
                    log.exception("credential request: site logins sync failed")
            return status, payload
        if p.startswith("/vault/") and method == "GET":
            ref = unquote(p.split("/", 2)[2])
            return await self.control_proxy("GET", f"/internal/instance/vault/{quote(ref, safe='')}")
        if p.startswith("/connections/") and p.endswith("/auth-failed") and method == "POST":
            # The provider refused a connection's credential: control turns a connected card into "needs attention".
            cid = unquote(p[len("/connections/"):-len("/auth-failed")])
            return await self.control_proxy("POST", f"/internal/instance/connections/{quote(cid, safe='')}/auth-failed", {})
        if p == "/payments" or p.startswith("/payments/"):
            return await self.payments_route(method, p, data)
        if p.startswith("/edu/"):
            if p != "/edu/guard":  # the guard runs on every reply; it is not new user activity
                self.on_user_activity()
            return await self.edu.route(method, target, data)
        if p.startswith("/work/"):
            return await self.work.handle(method, p, data, target.split("?", 1)[1] if "?" in target else "")
        if p.startswith("/shopify/"):
            return await self.shopify.handle(method, p, data)
        if p.startswith("/factory/coder/"):
            return await self.coder_feed_socket(method, p, target, data)
        if p.startswith("/swarm/remote/"):
            return await self.remote_socket(method, p, target, data)
        if p.startswith("/swarm/"):
            return await self.swarm.handle_socket(method, target, data)
        if time_handles(p):
            return await self.time.handle(method, target, data)
        return 404, {"error": {"code": "not_found", "message": p}}




    async def remote_socket(self, method: str, p: str, target: str, data: Any) -> tuple[int, Any]:
        """Remote helpers (remote_helpers.py): the gateway's child thread drives a helper loop on another computer."""
        from urllib.parse import parse_qs
        rh = self.remote_helpers
        d = data if isinstance(data, dict) else {}
        try:
            if p == "/swarm/remote/start" and method == "POST":
                return 200, await rh.start(str(d.get("member_id") or ""), str(d.get("device") or ""),
                                           d.get("spec") if isinstance(d.get("spec"), dict) else {}, str(d.get("session_id") or ""))
            if p == "/swarm/remote/next" and method == "GET":
                q = parse_qs(target.split("?", 1)[1] if "?" in target else "")
                return 200, await rh.next(q.get("member", [""])[0], int(q.get("after", ["0"])[0] or 0),
                                          float(q.get("wait", ["20"])[0] or 20))
            if p == "/swarm/remote/steer" and method == "POST":
                return 200, await rh.steer(str(d.get("member_id") or ""), str(d.get("text") or ""))
            if p == "/swarm/remote/stop" and method == "POST":
                return 200, await rh.stop(str(d.get("member_id") or ""), str(d.get("reason") or ""))
            if p == "/swarm/remote/approval" and method == "POST":
                return 200, await rh.approval(str(d.get("member_id") or ""), str(d.get("id") or ""), str(d.get("choice") or ""),
                                              str(d.get("message") or ""))
            if p == "/swarm/remote/lease" and method == "POST":
                return 200, await self.helper_leases.lease(str(d.get("member_id") or ""), str(d.get("run_id") or ""))
            if p == "/swarm/remote/lease/release" and method == "POST":
                return 200, await self.helper_leases.release(str(d.get("member_id") or ""))
            if p == "/swarm/remote/hosts" and method == "GET":
                return 200, {"hosts": self.helper_hosts()}
        except HandsError as e:
            return 409, e.to_dict()
        return 404, {"error": {"code": "not_found", "message": p}}

    def helper_hosts(self) -> list[dict[str, Any]]:
        """Computers that can run a helper loop right now (registered with the `helper_host` cap, online), with the
        load and power facts the placement uses (docs/handoffs/multi-device.md §2)."""
        now = time.time()
        # this computer (a device runner): known from the runner's env at once, and from the local link once it registered
        own = (self.local_hands.device_id if self.local_hands is not None else None) or os.environ.get("HERMES_RUNNER_DEVICE_ID") or None
        out = []
        for n in self.hands.nodes.values():
            if not n.online(now) or "helper_host" not in n.caps:
                continue
            host = getattr(n, "helper_host", None) or {}
            out.append({"device_id": n.device_id, "name": n.label, "os": n.os, "self": n.device_id == own,
                        "slots": int(host.get("slots") or 1), "running": int(host.get("running") or 0),
                        "on_battery": bool(host.get("on_battery")), "battery_pct": host.get("battery_pct")})
        return out

    # ------------------------------------------------------------------ payments (docs/PAYMENTS.md)

    def after_forwarded(self, method: str, path: str, status: int) -> None:
        """Tunnel hook: the gateway answered a client request. The app's Stop on a turn (``POST /v1/runs/:id/stop``)
        also closes every cloud background process that chat started (owner rule 2026-11-08): a request file the
        gateway plugin turns into kills within a second (hermes_plugin/background.py ``stop_chat``, stopped by the
        user, no notice turn). The chat's laptop command that was the turn's running step is stopped too
        (``NodeJobs.stop_chat``); one the model or the person moved to the background keeps running. The chat's wake-ups
        (``wake_me``) tied to what was stopped are cancelled too, since no turn follows a Stop in which the root could
        cancel them (review #20): every one set since the stopped turn began and every one waiting on the chat's helpers,
        board, mail or a background process. A time-only one set in an earlier turn is the person's reminder and stays
        (#18 of the third review). Send now (a steer, or the older ``/interrupt``) never comes here and never stops a command (owner 2026-11-25:
        the person's terminal runs survive it); the turn shows the root its pending wake-ups (docs/SWARM.md §14.5)."""
        self.session_reporter.after_api(method, path, status)
        m = re.match(r"^/v1/runs/([^/?]+)/stop$", path.split("?", 1)[0])
        if m and method == "POST" and 200 <= status < 300:
            asyncio.ensure_future(self._close_chat_background(unquote(m.group(1))))
            asyncio.ensure_future(self._stop_chat_wakes(unquote(m.group(1))))

    async def _stop_chat_wakes(self, run_id: str) -> None:
        try:
            store = self.swarm.store
            if not await asyncio.to_thread(store.exists):
                return
            sid = await asyncio.to_thread(events_journal.session_of_run, self.s.hermes_home, run_id)
            if sid:
                began = await asyncio.to_thread(events_journal.run_started_at, self.s.hermes_home, sid, run_id)
                # (no journaled event yet: the turn has only just begun, so nothing was set during it)
                ids = await asyncio.to_thread(swarm_wake.cancel_for_stop, store, sid,
                                              began if began is not None else time.time(), reason="stopped by the person")
                if ids:
                    log.info("stop: run %s -> cancelled chat %s wake-up(s) %s", run_id, sid,
                             ", ".join(f"w{i}" for i in ids))
        except Exception:  # noqa: BLE001 - the Stop itself already went through
            log.warning("stop: could not cancel the wake-ups of run %s", run_id, exc_info=True)

    def after_steered(self, run_id: str, body: bytes) -> None:
        """Tunnel hook: a client steered a running turn (``POST /v1/runs/:id/steer`` answered 2xx). The text is a stored
        user message only after the turn ends, so the other devices get it now as a ``session.steered`` nudge
        (``{sessionId, runId, text}``; QA-168). The steering device already shows it and ignores the echo."""
        try:
            data = json.loads(body) if body else {}
        except ValueError:
            return
        text = data.get("text") if isinstance(data, dict) else None
        if isinstance(text, str) and text.strip():
            self._spawn(self._announce_steer(unquote(run_id), text.strip()[:4000]))

    async def _announce_steer(self, run_id: str, text: str) -> None:
        try:
            sid = await asyncio.to_thread(events_journal.session_of_run, self.s.hermes_home, run_id)
            if sid:
                await self._emit_event("session.steered", {"sessionId": sid, "runId": run_id, "text": text})
        except Exception:  # noqa: BLE001 - the steer itself already went through
            log.warning("steer: could not tell the other devices about run %s", run_id, exc_info=True)

    async def _close_chat_background(self, run_id: str) -> None:
        try:
            sid = await asyncio.to_thread(events_journal.session_of_run, self.s.hermes_home, run_id)
            if not sid or "/" in sid or sid.startswith("."):
                return
            stopped = self.node_jobs.stop_chat(sid)
            if stopped:
                log.info("stop: run %s -> stopped chat %s computer command(s) %s", run_id, sid, ", ".join(stopped))
            d = self.s.hermes_home / ".hermes-cloud" / "bg-stop-chat"
            await asyncio.to_thread(lambda: (d.mkdir(parents=True, exist_ok=True), (d / sid).write_text(run_id, encoding="utf-8")))
            log.info("stop: run %s -> closing chat %s background processes", run_id, sid)
        except Exception:  # noqa: BLE001 - the Stop itself already went through
            log.warning("stop: could not close the background processes of run %s", run_id, exc_info=True)




    # ---- factory: a coding agent's coder.event stream, read by the plugin's code_delegate (hermes_plugin/coder_feed.py)









    async def set_pin(self, data: Any) -> tuple[int, Any]:
        try:
            minutes = float((data or {}).get("minutes", 0))
        except (TypeError, ValueError, AttributeError):
            return 400, {"error": {"code": "invalid", "message": "minutes must be a number"}}
        minutes = max(0.0, min(minutes, 24 * 60))
        pin_file = self.s.hermes_home / ".hermes-cloud" / "pin.json"
        pin_file.parent.mkdir(parents=True, exist_ok=True)
        until = iso_z(time.time() + minutes * 60) if minutes > 0 else None
        tmp = pin_file.with_suffix(".tmp")
        tmp.write_text(json.dumps({"until": until, "reason": str((data or {}).get("reason", ""))[:200]}))
        tmp.replace(pin_file)
        self._report_now.set()
        return 200, {"ok": True, "pinnedAwakeUntil": until}

    async def _key_check_later(self) -> None:
        await asyncio.sleep(45)
        try:
            from .diag import model_key_report
            log.info("model key check (after the gateway started): %s", model_key_report(Path(os.environ.get("HERMES_HOME", "/opt/data"))))
        except Exception:  # noqa: BLE001
            log.exception("model key check failed")

    async def _prefetch_edu_context(self) -> None:
        if not (self.s.api_url and self.s.instance_token):
            return
        with contextlib.suppress(Exception):
            await self.edu.context()

    # ------------------------------------------------------------------ main
    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        stop = asyncio.Event()
        _stop_signals(loop, stop)
        await self.local.start()
        self.prompt_sources.bind(loop)
        # An image roll may have changed SOUL.md, the plugin's prompt text or the shipped skills: open chats rebuild once.
        self._tasks.append(asyncio.create_task(self.prompt_sources.check("start")))
        # The first chat turn must not wait on a control round trip for the education context (edu.rewrite_chat).
        self._tasks.append(asyncio.create_task(self._prefetch_edu_context()))
        try:  # one line: where is the model key (names and lengths only)? see diag.py
            from .diag import model_key_report
            log.info("model key check: %s", model_key_report(Path(os.environ.get("HERMES_HOME", "/opt/data"))))
        except Exception:  # noqa: BLE001 - a diagnostic must never stop the agent
            log.exception("model key check failed")
        if self.tunnel:
            self.reconcile_nodes_soon(force=True)      # nodes.json may hold computers that were signed out while this instance slept
        self._tasks.append(asyncio.create_task(self._key_check_later()))   # the gateway starts after the agent: check again once it is up
        self._tasks.append(asyncio.create_task(self.plugin_ready.run()))
        log.info("hermes-cloud-agent %s up (tunnel=%s, control=%s, socket=%s)", __version__,
                 bool(self.tunnel), bool(self.s.api_url and self.s.instance_token), self.s.socket_path)
        if self.tunnel:
            self._tasks.append(asyncio.create_task(self.tunnel.run_forever()))
        if self.local_hands is not None:
            self._tasks.append(asyncio.create_task(self.local_hands.run_forever()))
        if self.s.api_url and self.s.instance_token:
            # Warm the connections list while the gateway starts: the first prompt build reads it (UX-CHAT-4).
            self._tasks.append(asyncio.create_task(self._warm_connections()))
            self._tasks.append(asyncio.create_task(self.reporter_loop()))
            self._tasks.append(asyncio.create_task(self.whatsapp.reconcile()))
            self._tasks.append(asyncio.create_task(self.connections.loop()))
            self._tasks.append(asyncio.create_task(self.permissions.loop()))
            self._tasks.append(asyncio.create_task(self.work.refresh_loop()))
            self._tasks.append(asyncio.create_task(self.session_reporter.loop()))
            self._tasks.append(asyncio.create_task(self.helper_usage.loop()))
            self._tasks.append(asyncio.create_task(self.usage.loop()))
        # One runaway command (a helper's build, a memory hog, a fork bomb) is killed alone instead of the sandbox OOM
        # taking every chat down with it (memguard.py). Off where no sandbox limit is visible (a computer runner).
        MemGuard().start()
        self._tasks.append(asyncio.create_task(self.run_supervisor.loop()))
        self._tasks.append(asyncio.create_task(self.delegation.loop()))
        self._tasks.append(asyncio.create_task(self.swarm.loop()))
        self._tasks.append(asyncio.create_task(self.swarm.asks.loop()))
        self._tasks.append(asyncio.create_task(self.helper_leases.loop()))
        self._tasks.append(asyncio.create_task(self.answer_timers.loop()))
        self._tasks.append(asyncio.create_task(self.resumer.loop()))
        self._tasks.append(asyncio.create_task(self.shot_sweep_loop()))
        if self.s.api_url and self.s.instance_token:
            self._tasks.append(asyncio.create_task(self.cron_watch.loop()))
            self._tasks.append(asyncio.create_task(self.automation_watch.loop()))
            self._tasks.append(asyncio.create_task(cron_import.run_once(self.s.hermes_home, self.control_proxy)))
        if self.backup_configured():
            self._tasks.append(asyncio.create_task(self.nightly_backup_loop()))
        if self.checkpointer and self.checkpointer.device:
            self._tasks.append(asyncio.create_task(self.checkpointer.loop()))
        # asyncio keeps a dead task's exception to itself: say so, or a loop that crashes at once is silent for good.
        for t in self._tasks:
            t.add_done_callback(_log_task_death)
        await stop.wait()
        await self.shutdown()

    def _gateway_running(self) -> bool:
        try:
            return gateway_pid(list_procs(self.proc), self.proc) is not None
        except OSError:   # no /proc (a computer runner on macOS/Windows, tests)
            return False

    async def _wait_gateway_gone(self, timeout: float) -> bool:
        """The container is stopping: s6 TERMs the gateway and this sidecar together. Its drain (a turn finishing, up to
        ~40 s) still writes state.db, so the stop checkpoint waits for it to exit. True when it is gone."""
        deadline = time.monotonic() + max(0.0, timeout)
        while await asyncio.to_thread(self._gateway_running):
            if time.monotonic() >= deadline:
                log.warning("shutdown: the gateway is still running after %.0f s; checkpointing anyway", timeout)
                return False
            await asyncio.sleep(0.5)
        return True

    async def shutdown(self) -> None:
        # Everything below must end inside s6's S6_SERVICES_GRACETIME (70 s, images/hermes-user/Dockerfile) or s6 SIGKILLs
        # it partway. Each step gets what is left.
        # On a computer (HERMES_RUNNER_GEN) the node stops the gateway first and this sidecar within STOP_SIDECAR_S (40 s,
        # hermes_node/runner.py), and /proc there is the person's whole machine: no gateway wait, a budget inside 40 s.
        on_computer = bool(os.environ.get("HERMES_RUNNER_GEN"))
        t0 = time.monotonic()
        budget = float(os.environ.get("HERMES_STOP_BUDGET_S", str(RUNNER_STOP_BUDGET_S if on_computer else STOP_BUDGET_S)))
        left = lambda: budget - (time.monotonic() - t0)  # noqa: E731
        log.info("shutdown: flushing")
        for t in self._tasks:
            t.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        # Cancel & await any in-flight message/handler tasks before closing HTTP/WS or checkpointing state.
        msg_tasks = [t for t in list(self._message_tasks) if not t.done()]
        for t in msg_tasks:
            t.cancel()
        if msg_tasks:
            try:
                await asyncio.wait_for(asyncio.gather(*msg_tasks, return_exceptions=True), timeout=5.0)
            except asyncio.TimeoutError:
                log.warning("shutdown: %d message task(s) did not finish within 5s", sum(1 for t in msg_tasks if not t.done()))
        await self.browser_view.aclose()
        await self.screen_view.aclose()
        await self.whatsapp.close()
        await self.telegram.close()
        if self.tunnel:
            await self.tunnel.stop()
        if not on_computer:
            await self._wait_gateway_gone(min(float(os.environ.get("HERMES_STOP_GATEWAY_WAIT_S", "40")), left() - 20))
        ck = await asyncio.to_thread(checkpoint_all, self.s.hermes_home)
        # The state leaves with control on every stop (runner_state.py): a computer can then take over without waking this
        # container, and the cloud can take back over from a computer that went away.
        if self.checkpointer:
            try:
                await asyncio.wait_for(self.checkpointer.upload("shutdown"),
                                       timeout=max(1.0, min(float(os.environ.get("HERMES_CKPT_STOP_TIMEOUT", "30")), left() - 5)))
            except Exception as exc:  # noqa: BLE001
                log.warning("shutdown: checkpoint upload failed: %s", exc)
        try:
            await asyncio.wait_for(self.report_once(force=True), timeout=max(1.0, min(8.0, left() - 2)))
        except Exception as exc:  # noqa: BLE001
            log.warning("shutdown: final activity report failed: %s", exc)
        if self.s.backup_on_stop and self.backup_configured():
            room = min(float(os.environ.get("HERMES_BACKUP_STOP_TIMEOUT", "45")), left() - 2)
            if room >= 10:
                res = await self.run_backup("stop", timeout=room)
                log.info("shutdown: backup %s", res)
            else:   # the nightly backup (or the next stop) takes it; a SIGKILL mid-backup only leaves a stale lock
                log.warning("shutdown: backup skipped, only %.0f s of the stop budget left", left())
        await self.local.stop()
        await self.http.aclose()
        log.info("shutdown: done in %.1f s (%s)", time.monotonic() - t0, ",".join(f"{k}={v}" for k, v in ck.items()))


def _log_task_death(t: asyncio.Task) -> None:
    """Done-callback for the agent's background loops: log one that ended with an exception (a cancel is a stop)."""
    if t.cancelled():
        return
    exc = t.exception()
    if exc is not None:
        log.error("background task %s died: %r", t.get_coro().__qualname__ if t.get_coro() else t.get_name(), exc,
                  exc_info=exc)


def _socket_call(settings: Settings, method: str, path: str, body: Any = None, timeout: float = 900) -> tuple[int, Any]:
    os.environ.setdefault("HERMES_CLOUD_SOCKET", str(settings.socket_path))
    from .hermes_plugin import client
    return client.call(method, path, body, timeout=timeout)


def _stop_signals(loop: asyncio.AbstractEventLoop, stop: asyncio.Event) -> None:
    """SIGTERM/SIGINT stop the agent. Windows (desktop runner): no add_signal_handler; the node sets the inherited
    event named by HERMES_CLOUD_STOP_EVENT (a windowless child gets no console CTRL_BREAK)."""
    try:
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, stop.set)
        return
    except (NotImplementedError, RuntimeError):
        pass
    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        with contextlib.suppress(AttributeError, ValueError, OSError):
            signal.signal(getattr(signal, name), lambda *_: loop.call_soon_threadsafe(stop.set))
    raw = os.environ.pop("HERMES_CLOUD_STOP_EVENT", "")
    if raw.isdigit():
        import ctypes  # noqa: PLC0415
        import threading  # noqa: PLC0415

        def wait() -> None:
            k = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
            k.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
            k.WaitForSingleObject(ctypes.c_void_p(int(raw)), 0xFFFFFFFF)
            loop.call_soon_threadsafe(stop.set)

        threading.Thread(target=wait, daemon=True, name="stop-event").start()


def harden_process() -> None:
    """PR_SET_DUMPABLE=0: same-uid processes (the model's terminal tools) cannot read this process's
    /proc/<pid>/environ or ptrace it, so the instance token and backup credentials stay private."""
    if not sys.platform.startswith("linux"):
        return
    try:
        import ctypes
        if ctypes.CDLL(None, use_errno=True).prctl(4, 0, 0, 0, 0) != 0:
            log.warning("prctl(PR_SET_DUMPABLE, 0) failed")
    except (OSError, AttributeError):
        log.warning("prctl unavailable; process stays dumpable")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="hermes-cloud-agent")
    ap.add_argument("cmd", nargs="?", default="run", choices=["run", "flush", "snapshot", "db-snapshot", "checkpoint", "status"])
    ap.add_argument("dest", nargs="?")
    ap.add_argument("--no-backup", action="store_true")
    args = ap.parse_args(argv)
    from .winfs import inherit_folder_acls  # noqa: PLC0415
    inherit_folder_acls()   # Windows: what the sidecar makes under the box's folders stays usable by the box
    logging.basicConfig(level=os.environ.get("HERMES_CLOUD_LOG_LEVEL", "INFO"),
                        format="%(asctime)s [hermes-cloud-agent] %(levelname)s %(message)s", stream=sys.stderr)
    # httpx logs every request URL at INFO; some carry a token (Telegram getMe), so keep it quiet.
    for noisy in ("httpx", "httpcore", "telethon"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    if args.cmd == "run":
        harden_process()
        from .hermes_plugin import parent_watch  # noqa: PLC0415
        parent_watch.start()   # desktop: stop with the node that started us (HERMES_PARENT_FD); nothing in the cloud
        load_fd_secrets()  # after the hardening: never in /proc/<pid>/environ (config.load_fd_secrets)
    s = Settings.from_env()
    if args.cmd == "run":
        asyncio.run(Agent(s).run())
        return 0
    if args.cmd == "snapshot":
        async def _snap():
            a = Agent(s)
            try:
                return await a.snapshot()
            finally:
                await a.http.aclose()
        print(json.dumps(asyncio.run(_snap()), indent=2))
        return 0
    if args.cmd == "checkpoint":
        print(json.dumps(checkpoint_all(s.hermes_home)))
        return 0
    if args.cmd == "db-snapshot":
        if not args.dest:
            ap.error("db-snapshot needs a destination directory")
        res = snapshot_dbs(s.hermes_home, Path(args.dest))
        print(json.dumps(res))
        return 0 if all(v == "ok" for v in res.values()) else 1
    if args.cmd in ("flush", "status"):
        path, method, body = ("/flush", "POST", {"backup": not args.no_backup}) if args.cmd == "flush" else ("/health", "GET", None)
        status, payload = _socket_call(s, method, path, body)
        print(json.dumps(payload, indent=2))
        return 0 if status == 200 else 1
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
