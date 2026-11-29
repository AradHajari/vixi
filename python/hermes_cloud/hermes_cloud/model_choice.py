"""Choose the model per chat: named options (Smart / Fast), "Default" = back to the plan's default (docs/API.md).

The pick is applied through upstream's session model lock (``POST /api/sessions/{id}/model``, the ``session_model_lock``
capability: ``{model, provider, require_model_lock: true}``), which the gateway persists on the chat's session row and
applies to every later turn of that chat on any device (``_effective_session_runtime_request``), with the per-turn thinking
level (``model_options.reasoning``, agent.thinking_body) still applied on top. "Default" sends ``{reset: true}`` (image patch
p13, upstream ``/model reset`` semantics: the lock is cleared, the transcript kept, the configured default applies again).

Which options exist is the plan's call: control's ``modelTiers`` (applied by PermissionSync). This module remembers each
chat's pick (``model_choices.json``: tier + the model it locked) to serve the state without asking the gateway, and
re-checks the picks after a plan change (:meth:`ModelChoices.reconcile`): a tier the plan no longer has goes back to the
default, a tier whose model changed is locked again on the new model. People only ever see tier names.
"""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import time
from typing import Any, Awaitable, Callable
from urllib.parse import quote

log = logging.getLogger("hermes_cloud.model_choice")

# Mirrors MODEL_TIERS in @hermes/protocol (models.ts), best first. A tier control adds later is listed after these.
KNOWN_TIERS = ("smart", "fast")
# The thinking effort each pick runs at, on every model and plan (owner 2026-11-27: Default = medium, Fast = low, Best =
# highest). Mirrors TIER_THINKING in @hermes/protocol; applied per turn by agent.thinking_body. "default" = no pick.
TIER_EFFORT = {"smart": "high", "fast": "low", "default": "medium"}
# Names older and newer clients send for the same pick: the app's labels ("best", "default") are accepted as the tier ids.
TIER_ALIASES = {"best": "smart", "default": None, "": None}
# config_init's model.provider for the Vixi model proxy: the lock names it so the turn never resolves another provider.
PROVIDER = "custom:hermes-cloud"

# (method, path, json body) -> (HTTP status, parsed body or None)
Gateway = Callable[[str, str, dict[str, Any]], Awaitable[tuple[int, Any]]]


class ChoiceError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message

    def body(self) -> dict[str, Any]:
        return {"error": {"code": self.code, "message": self.message}}


class ModelChoices:
    def __init__(self, *, gateway: Gateway, tiers: Callable[[], dict[str, str]],
                 default_model: Callable[[], str | None], state_file: Path | None = None,
                 refresh: Callable[[], Awaitable[Any]] | None = None) -> None:
        self.gateway = gateway
        self.tiers = tiers
        # Re-reads Settings from control (the plan's tiers). Called once before refusing a paid option: right after an
        # upgrade the cached settings still held the old plan for up to a minute ("part of a paid plan" for a new Pro).
        self.refresh = refresh
        self._refreshed = 0.0
        self.default_model = default_model
        self.state_file = state_file
        self.picks: dict[str, dict[str, str]] = self._load()

    # ------------------------------------------------------------------ persistence
    def _load(self) -> dict[str, dict[str, str]]:
        try:
            d = json.loads(self.state_file.read_text(encoding="utf-8")) if self.state_file else {}
        except (OSError, ValueError):
            return {}
        if not isinstance(d, dict):
            return {}
        return {str(k): {"tier": v["tier"], "model": str(v.get("model") or "")} for k, v in d.items()
                if isinstance(v, dict) and isinstance(v.get("tier"), str)}

    def _save(self) -> None:
        if not self.state_file:
            return
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.picks), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(self.state_file)

    # ------------------------------------------------------------------ state
    def state(self, session: str | None) -> dict[str, Any]:
        """ModelChoiceState: {tiers: [{id, available}], default, choice, effective}."""
        tiers = self.tiers()
        names = [*KNOWN_TIERS, *(t for t in tiers if t not in KNOWN_TIERS)]
        choice = self.choice(session)
        # Default is its own option now (medium thinking), never the same as Fast (low) or Best (high), even when the plan's
        # default model is a tier's model: so `default` is null and `effective` is the pick or null (= Default).
        # `levels` / `defaultLevel`: the thinking level of each option (TIER_EFFORT), so the app's per-chat Thinking switch is moot.
        levels = {t: TIER_EFFORT[t] for t in tiers if t in TIER_EFFORT}
        return {"tiers": [{"id": t, "available": t in tiers} for t in names], "default": None, "choice": choice,
                "effective": choice, "levels": levels, "defaultLevel": TIER_EFFORT["default"]}

    def choice(self, session: str | None) -> str | None:
        """This chat's pick when the plan still offers it, else None (= Default)."""
        pick = self.picks.get(session or "")
        return pick["tier"] if pick and pick["tier"] in self.tiers() else None

    def effort(self, session: str | None) -> str:
        """The thinking effort of this chat's next turn: Best high, Fast low, Default medium (TIER_EFFORT)."""
        return TIER_EFFORT.get(self.choice(session) or "default", TIER_EFFORT["default"])

    # ------------------------------------------------------------------ changes
    async def _lock(self, session: str, model: str) -> None:
        status, body = await self.gateway("POST", f"/api/sessions/{quote(session, safe='')}/model",
                                          {"model": model, "provider": PROVIDER, "require_model_lock": True})
        self._check(status, body)

    async def _reset(self, session: str) -> None:
        status, body = await self.gateway("POST", f"/api/sessions/{quote(session, safe='')}/model", {"reset": True})
        self._check(status, body)

    @staticmethod
    def _check(status: int, body: Any) -> None:
        if status == 200:
            return
        if status == 404:
            raise ChoiceError(404, "not_found", "This chat no longer exists.")
        code = ((body or {}).get("error") or {}).get("code") if isinstance(body, dict) else None
        raise ChoiceError(502 if status >= 500 or status == 0 else 409, code or "model_change_failed",
                          "Vixi could not change this chat's model right now. Try again in a moment.")

    async def set(self, session: str, tier: Any) -> dict[str, Any]:
        """Pick ``tier`` for the chat (sticks even when it is today's default) or ``None`` for the default."""
        if not session:
            raise ChoiceError(400, "invalid", "session is required")
        if isinstance(tier, str) and tier.strip().lower() in TIER_ALIASES:
            tier = TIER_ALIASES[tier.strip().lower()]
        if tier is None:
            if session in self.picks:
                try:
                    await self._reset(session)
                except ChoiceError as e:
                    if e.status != 404:
                        raise
                self.picks.pop(session, None)
                self._save()
            return self.state(session)
        tiers = self.tiers()
        if not isinstance(tier, str) or tier not in [*KNOWN_TIERS, *tiers]:
            raise ChoiceError(400, "invalid", "tier must be one of the listed options or null")
        if tier not in tiers and self.refresh is not None and time.monotonic() - self._refreshed > 10:
            self._refreshed = time.monotonic()   # at most one control read per 10 s however often a free user asks
            try:
                await self.refresh()
            except Exception:  # noqa: BLE001 - refuse on the cached plan
                pass
            tiers = self.tiers()
        if tier not in tiers:
            raise ChoiceError(403, "upgrade_required", "This option is part of a paid plan.")
        await self._lock(session, tiers[tier])
        self.picks[session] = {"tier": tier, "model": tiers[tier]}
        self._save()
        return self.state(session)

    async def reconcile(self) -> int:
        """After a plan change: picks the plan lost go back to the default; picks whose model changed are re-locked.
        Returns how many chats changed. Failures keep the pick (retried on the next plan change or pick)."""
        tiers = self.tiers()
        n = 0
        for session, pick in list(self.picks.items()):
            want = tiers.get(pick["tier"])
            if want == pick["model"]:
                continue
            try:
                if want:
                    await self._lock(session, want)
                    self.picks[session] = {"tier": pick["tier"], "model": want}
                else:
                    await self._reset(session)
                    self.picks.pop(session, None)
                n += 1
            except ChoiceError as e:
                if e.status == 404:   # the chat is gone
                    self.picks.pop(session, None)
                    n += 1
                else:
                    log.warning("model choice: re-checking %s failed: %s", session[:8], e.code)
        if n:
            self._save()
            log.info("model choice: %d chat(s) follow the new plan", n)
        return n

    def forget(self, session: str) -> None:
        """A deleted chat."""
        if self.picks.pop(session, None) is not None:
            self._save()
