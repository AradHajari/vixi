"""Keep upstream Hermes in sync with the user's Hermes Cloud settings and plan.

Control serves them at ``GET /internal/instance/settings`` → ``{"approvalMode", "autoAllow", "plan", "model", "models"}``. On boot
and every ``interval`` seconds (and on ``POST /hermes-cloud/settings/refresh`` from a client) the agent fetches it and
applies what changed, as the hermes user in Hermes' venv:

* approval mode → ``approval_config.py --mode <mode>`` (``approvals.mode`` + the Hermes Cloud deny floors);
* ``autoAllow`` → kept in memory and served with the approval state: the risky actions the user lets run without asking
  in Auto (docs/AUTO-MODE.md). The plugin and the device node read it; nothing is written to config.yaml;
* plan models → ``model_config.py --model <default> --models <allowed> --tiers <tier=model,...>`` (Hermes' default
  model, the provider's model list and the plan's named model options, ``modelTiers``; docs/BILLING.md). After a change
  ``on_models`` runs (the per-chat model picks are re-checked against the new plan: model_choice.py);
* ``timeZone`` (the IANA zone of the device the user last opened, UX-CONN-13) → ``tz_config.py --timezone <zone>``
  (``timezone:`` in config.yaml + recurring jobs re-anchored; image patch p06 lets upstream see it without a
  restart). ``null`` changes nothing: a zone a device set is never cleared.

Upstream re-reads config.yaml per turn, so both apply to the next message without a gateway restart.

Per-chat overrides (manual / smart / auto, same meaning as the default; ``approval_overrides.json``) are served with the
approval state; the gateway plugin applies them. When a chat's effective mode becomes Auto (its own override, the default,
or a newly allowed Auto key), :meth:`PermissionSync.release` settles the approval cards it has open that Auto would have
run without asking (``modes.card_auto_runs``).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Awaitable, Callable

from . import signed_state
from .hermes_plugin import modes

log = logging.getLogger("hermes_cloud.permissions")

MODES = ("manual", "smart", "auto")
MODEL_RE = re.compile(r"^[a-z0-9][a-z0-9.\-]{1,63}$")
SESSION_MODES = modes.SESSION_MODES  # per-chat override; None = follow Settings
# Mirrors APPROVAL_FLOORS in @hermes/protocol (shown in the chat's approval-mode menu).
FLOORS = [
    "Reading Vixi's own protected secrets (its sign-in tokens and sessions)",
    "Operating the Vixi AI app itself or changing its permissions",
    "Changing the firewall or security settings of your Vixi computer",
]
# Mirrors AUTO_ACTIONS / DEFAULT_AUTO_ALLOW in @hermes/protocol (docs/AUTO-MODE.md).
AUTO_ACTIONS = ("quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads",
                "payments", "passwords", "protected_apps")
# Owner policy 2026-11-09: Auto accepts everything by default (the switches are opt-outs); until control answers, the same,
# EXCEPT paying: every payment waits for the user's own approval on their device, in every mode (owner rule 2026-11-22,
# ALWAYS_ASK_ACTIONS in @hermes/protocol). A "payments" in a list from control (an older one) is ignored.
ALWAYS_ASK_ACTIONS = ("payments",)
DEFAULT_AUTO_ALLOW = tuple(k for k in AUTO_ACTIONS if k not in ALWAYS_ASK_ACTIONS)


def parse_auto_allow(v: Any) -> list[str] | None:
    """The known keys of a control ``autoAllow`` list, in contract order; None when it is not a list (keep the last)."""
    if not isinstance(v, list):
        return None
    got = {x for x in v if isinstance(x, str)}
    return [k for k in AUTO_ACTIONS if k in got and k not in ALWAYS_ASK_ACTIONS]

def safe_time_zone(tz: Any) -> bool:
    """Path safety only: the zone becomes an argv value and a zoneinfo key, never a path. Whether it exists is
    ``tz_config.py``'s call (``ZoneInfo``, so EST5EDT, Etc/GMT+5, UTC all work) and a miss is remembered, not retried."""
    return (isinstance(tz, str) and 0 < len(tz) <= 64 and not tz.startswith(("/", "-")) and ".." not in tz
            and all(c.isalnum() or c in "/_+-" for c in tz))


TIER_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


def plan_tiers(tiers: Any, allowed: tuple[str, ...]) -> tuple[tuple[str, str], ...]:
    """Control's ``modelTiers`` ({tier: model}) as ordered pairs, only valid names and models the plan allows."""
    if not isinstance(tiers, dict):
        return ()
    return tuple((t, m) for t, m in tiers.items()
                 if isinstance(t, str) and TIER_RE.match(t) and isinstance(m, str) and m in allowed)


def plan_models(model: Any, models: Any, tiers: Any = None) -> tuple[str, tuple[str, ...], tuple[tuple[str, str], ...]] | None:
    """(default, allowed, tiers) as applied for a plan; None when ``model`` is not a valid model id."""
    if not isinstance(model, str) or not MODEL_RE.match(model):
        return None
    allowed = tuple(m for m in (models if isinstance(models, list) else [model]) if isinstance(m, str) and MODEL_RE.match(m))
    allowed = allowed or (model,)
    return model, allowed, plan_tiers(tiers, allowed)


# approval_config.MODES (image): our mode -> upstream ``approvals.mode``
UPSTREAM_MODES = {"manual": "manual", "smart": "smart", "auto": "off"}
MANAGED_SIZE = 4096


def pin_managed(fd: int, mode: str) -> None:
    """Set ``approvals.mode`` in upstream's managed config layer (``/etc/hermes/config.yaml``: root-owned, overlaid on
    config.yaml at every read) through the descriptor root opened for this process. The rest of the file (the floors
    cont-init pinned) is kept. Rewritten in place at one fixed size. The model's terminal can edit config.yaml; it
    cannot write this file or borrow the descriptor of a non-dumpable process."""
    try:
        doc = json.loads(os.pread(fd, 1 << 16, 0) or b"{}")
    except ValueError:
        doc = {}
    if not isinstance(doc, dict):
        doc = {}
    approvals = doc.get("approvals") if isinstance(doc.get("approvals"), dict) else {}
    approvals["mode"] = UPSTREAM_MODES[mode]
    doc["approvals"] = approvals
    data = json.dumps(doc).encode().ljust(MANAGED_SIZE - 1) + b"\n"
    os.pwrite(fd, data, 0)
    os.ftruncate(fd, len(data))


Fetch = Callable[[], Awaitable[tuple[int, Any]]]
Run = Callable[[list[str], bytes | None, float], Awaitable[tuple[int, str]]]
Pending = Callable[[str], list[dict[str, Any]]]
# card → HTTP status, or (status, gateway error code)
Answer = Callable[[dict[str, Any]], Awaitable[Any]]


class PermissionSync:
    def __init__(self, *, fetch: Fetch, run: Run, config_cmd: list[str], interval: float = 60.0,
                 state_file: Path | None = None, model_cmd: list[str] | None = None,
                 tz_cmd: list[str] | None = None,
                 compact_cmd: list[str] | None = None,
                 on_change: Callable[[], Awaitable[None]] | None = None,
                 on_state: Callable[[], Any] | None = None,
                 on_models: Callable[[], Awaitable[None]] | None = None,
                 on_time_zone: Callable[[], Awaitable[object]] | None = None,
                 boot_applied: Path | None = None, state_key: str = "",
                 pin: Callable[[str], None] | None = None) -> None:
        self.state_file = state_file
        self.state_key = state_key  # signs the per-chat overrides (signed_state.py)
        self.pin = pin              # mode -> the managed layer (pin_managed); None on an image without it
        self.pinned: str | None = None
        self.overrides: dict[str, str] = self._load()
        self.fetch = fetch
        self.run = run
        self.config_cmd = config_cmd
        self.interval = interval
        self.applied: str | None = None
        self.last_error: str | None = None
        self.model_cmd = model_cmd
        # (default model, allowed models, named tiers) last applied for the plan; None until the first successful apply.
        self.applied_models: tuple[str, tuple[str, ...], tuple[tuple[str, str], ...]] | None = None
        self.on_models = on_models
        self.plan: str | None = None
        self.auto_allow: list[str] = list(DEFAULT_AUTO_ALLOW)
        self.tz_cmd = tz_cmd
        self.applied_tz: str | None = None
        self.failed_tz: str | None = None
        self.compact_cmd = compact_cmd
        self.applied_compaction: int | None = None  # a zone the image could not apply: not retried every sync until control sends another
        # Called after a sync that made more actions run silently (default became Auto, or Auto allows new keys).
        self.on_change = on_change
        # Called (not awaited) after a sync that changed the default or the Auto allow-list in any direction: the gateway's
        # cached copy of every chat's state is read again (agent._push_approval_state, hermes_plugin/approvals.refresh).
        self.on_state = on_state
        # Called after a new time zone was written (it is on the frozen prompt's "Conversation started" line).
        self.on_time_zone = on_time_zone
        self._seed(boot_applied)

    def _seed(self, path: Path | None) -> None:
        """What config_init already applied at this boot (``/run/hermes-cloud/boot-applied.json``): the first sync then
        starts no interpreter unless control's values differ (each one costs ~0.9 s under gVisor, right while the
        gateway boots). A missing or unreadable file keeps the old behaviour: apply once."""
        if path is None:
            return
        try:
            d = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(d, dict):
            return
        if d.get("approvalMode") in MODES:
            self.applied = d["approvalMode"]
        self.applied_models = plan_models(d.get("model"), d.get("models"), d.get("modelTiers"))
        if isinstance(d.get("compactionLimit"), int) and not isinstance(d.get("compactionLimit"), bool) and 100_000 <= d["compactionLimit"] <= 800_000:
            self.applied_compaction = d["compactionLimit"]

    async def sync_once(self) -> str | None:
        """Fetch and apply; returns the applied mode (or None if unknown/unreachable). Calls ``on_change`` when the sync
        made Auto cover more: the default became Auto, or Auto allows new keys while the default or a chat is on Auto."""
        before_mode, before_allow = self.applied, set(self.auto_allow)
        mode = await self._sync()
        if self.on_state and (self.applied != before_mode or set(self.auto_allow) != before_allow):
            try:
                self.on_state()
            except Exception as exc:  # noqa: BLE001 - the gateway's risky calls read the state again anyway
                log.warning("permissions: telling the gateway failed: %s", type(exc).__name__)
        gained = bool(set(self.auto_allow) - before_allow) and (mode == "auto" or "auto" in self.overrides.values())
        if self.on_change and ((mode in ("auto", "smart") and before_mode != mode) or gained):
            try:
                await self.on_change()
            except Exception as exc:  # noqa: BLE001 - settling cards never breaks the settings sync
                log.warning("permissions: settling cards failed: %s", type(exc).__name__)
        return mode

    async def _sync(self) -> str | None:
        try:
            status, payload = await self.fetch()
        except Exception as exc:  # network etc.: keep the last applied mode
            self.last_error = type(exc).__name__
            return self.applied
        if status == 200 and isinstance(payload, dict):
            await self._apply_models(payload)
            await self._apply_time_zone(payload)
            await self._apply_compaction_limit(payload)
            allow = parse_auto_allow(payload.get("autoAllow"))
            if allow is not None and allow != self.auto_allow:
                log.info("permissions: auto-allow %s", ",".join(allow) or "(none)")
                self.auto_allow = allow
        mode = payload.get("approvalMode") if status == 200 and isinstance(payload, dict) else None
        if mode not in MODES:
            # Unknown or unreachable: fail safe to manual only if nothing was ever applied.
            if self.applied is not None:
                return self.applied
            mode = "manual"
        if mode == self.applied:
            self._pin(mode)
            return mode
        code, out = await self.run([*self.config_cmd, "--mode", mode], None, 30.0)
        if code != 0:
            self.last_error = out[-300:]
            log.warning("permissions: applying mode %s failed (%s): %s", mode, code, out[-300:])
            return self.applied
        log.info("permissions: approval mode %s applied", mode)
        self.applied, self.last_error = mode, None
        self._pin(mode)
        return mode

    def _pin(self, mode: str) -> None:
        if self.pin is None or self.pinned == mode:
            return
        try:
            self.pin(mode)
            self.pinned = mode
        except (OSError, KeyError) as exc:
            log.warning("permissions: pinning mode %s in the managed layer failed: %s", mode, type(exc).__name__)

    async def _apply_models(self, payload: dict[str, Any]) -> None:
        """Plan → Vixi default model (only when it changed; an unknown/invalid payload changes nothing)."""
        model = payload.get("model")
        want = plan_models(model, payload.get("models"), payload.get("modelTiers"))
        if not self.model_cmd or want is None:
            return
        if want == self.applied_models:
            if isinstance(payload.get("plan"), str):
                self.plan = payload["plan"]
            return
        code, out = await self.run([*self.model_cmd, "--model", want[0], "--models", ",".join(want[1]),
                                    "--tiers", ",".join(f"{t}={m}" for t, m in want[2])], None, 30.0)
        if code != 0:
            self.last_error = out[-300:]
            log.warning("permissions: applying plan model %s failed (%s): %s", model, code, out[-300:])
            return
        log.info("permissions: plan %s applied (default model %s)", payload.get("plan"), model)
        self.applied_models = want
        self.plan = payload.get("plan") if isinstance(payload.get("plan"), str) else None
        if self.on_models:
            try:
                await self.on_models()
            except Exception as exc:  # noqa: BLE001 - re-checking chat picks never breaks the settings sync
                log.warning("permissions: re-checking chat models failed: %s", type(exc).__name__)

    @property
    def model_tiers(self) -> dict[str, str]:
        """The plan's named model options as last applied ({tier: model}, best first); empty before the first sync."""
        return dict(self.applied_models[2]) if self.applied_models else {}

    @property
    def default_model(self) -> str | None:
        return self.applied_models[0] if self.applied_models else None

    async def _apply_time_zone(self, payload: dict[str, Any]) -> None:
        """The user's time zone → upstream ``timezone:`` (only when it changed; null/invalid changes nothing)."""
        tz = payload.get("timeZone")
        if not self.tz_cmd or not safe_time_zone(tz) or tz in (self.applied_tz, self.failed_tz):
            return
        code, out = await self.run([*self.tz_cmd, "--timezone", tz], None, 30.0)
        if code != 0:
            self.failed_tz = tz
            self.last_error = out[-300:]
            log.warning("permissions: applying time zone %s failed (%s): %s", tz, code, out[-300:])
            return
        log.info("permissions: time zone %s applied", tz)
        self.applied_tz, self.failed_tz = tz, None
        if self.on_time_zone:
            try:
                await self.on_time_zone()
            except Exception:  # noqa: BLE001 - the zone is applied; open chats pick it up with the next refresh
                log.warning("permissions: prompt refresh after the time zone change failed", exc_info=True)

    async def _apply_compaction_limit(self, payload: dict[str, Any]) -> None:
        """Default compaction limit (Settings -> Account -> Your Vixi) -> compression.threshold_tokens."""
        val = payload.get("compactionLimit")
        if not self.compact_cmd or not isinstance(val, int) or isinstance(val, bool) or not (100_000 <= val <= 800_000):
            return
        if val == self.applied_compaction:
            return
        code, out = await self.run([*self.compact_cmd, "--tokens", str(val)], None, 30.0)
        if code != 0:
            self.last_error = out[-300:]
            log.warning("permissions: applying compaction limit %s failed (%s): %s", val, code, out[-300:])
            return
        log.info("permissions: compaction limit %s applied", val)
        self.applied_compaction = val

    # ------------------------------------------------------------------ per-chat overrides
    def _load(self) -> dict[str, str]:
        try:
            d = (signed_state.loads(self.state_file.read_text(encoding="utf-8"), self.state_key, "approval_overrides")
                 if self.state_file else {})
            if d is None:
                log.warning("permissions: per-chat modes file is not signed by this agent; ignored")
            return {str(k): v for k, v in d.items() if v in SESSION_MODES} if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self) -> None:
        if not self.state_file:
            return
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(signed_state.dumps(self.overrides, self.state_key, "approval_overrides"), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(self.state_file)

    def state(self, session: str | None = None) -> dict[str, Any]:
        """ApprovalState for the clients: {mode, sessionMode, effective, floors, autoAllow}."""
        mode = self.applied or "manual"
        session_mode = self.overrides.get(session) if session else None
        return {"mode": mode, "sessionMode": session_mode, "effective": session_mode or mode, "floors": FLOORS,
                "autoAllow": list(self.auto_allow)}

    def effective(self, session: str | None) -> str:
        return self.state(session)["effective"]

    def set_session(self, session: str, mode: str | None) -> dict[str, Any]:
        """Set (or clear, with None) a chat's override; an explicit pick sticks even when it equals the default."""
        if mode is not None and mode not in SESSION_MODES:
            raise ValueError("mode must be manual, smart, auto or null")
        if mode is None:
            self.overrides.pop(session, None)
        else:
            self.overrides[session] = mode
        self._save()
        return self.state(session)

    async def release(self, session: str, *, pending: Pending, answer: Answer, only: set[str] | None = None) -> int:
        """Settle the open approval cards of a chat that is on Auto or Smart: answer ``once`` each card that mode would
        have run without asking (``modes.card_auto_runs`` / ``card_smart_runs``); the others stay open. Re-reads the
        effective mode first, so a chat switched back meanwhile is left alone. ``answer(card) -> HTTP status`` (or
        ``(status, error code)``); returns how many were settled. 409 means a device answered first: not counted, not
        logged. Any other refusal is logged: the card stays and the user can still answer it.

        Smart settles only the cards named in ``only`` (the request ids that were open at the moment of the switch):
        a card Smart's own guardian raises later is Smart's decision and is never answered here. Without ``only`` a
        Smart chat settles nothing. Smart never settles a guardian-denied card (``smart_denied``); Auto does (owner policy
        2026-11-09: Auto accepts everything but org policy). New cards in an Auto chat are settled by the answer timer."""
        mode = self.effective(session)
        if mode not in ("auto", "smart") or (mode == "smart" and not only):
            return 0
        n = 0
        for p in pending(session):
            if not p.get("request_id") or not p.get("run_id"):
                continue
            if mode == "smart" and p["request_id"] not in (only or ()):
                continue
            if self.effective(session) != mode:
                break
            if not (modes.card_auto_runs(p, self.auto_allow) if mode == "auto" else modes.card_smart_runs(p)):
                continue
            try:
                res = await answer(p)
            except Exception as exc:  # noqa: BLE001 - gateway down: the card stays, the user can still answer it
                log.warning("permissions: %s could not settle %s in %s: %s", mode, str(p["request_id"])[:8],
                            session[:8], type(exc).__name__)
                continue
            status, code = (res[0], res[1]) if isinstance(res, tuple) else (res, "")   # (409, "refused", why): the gateway's no
            if status == 200:
                n += 1
            elif status != 409 or code == "refused":
                log.warning("permissions: %s could not settle %s in %s: HTTP %s %s", mode, str(p["request_id"])[:8],
                            session[:8], status, code)
        if n:
            log.info("permissions: %s settled %d card(s) in %s", mode, n, session[:8])
        return n

    async def loop(self) -> None:
        while True:
            await self.sync_once()
            await asyncio.sleep(self.interval)
