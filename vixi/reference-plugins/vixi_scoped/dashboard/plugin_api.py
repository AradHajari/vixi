"""``/api/plugins/vixi_scoped/*``: the desktop's Memory screen for Vixi scoped memory.

Mounted by upstream's dashboard plugin mechanism (``dashboard/manifest.json`` ``api``), so the session
token middleware, the ``?profile=`` scope and ``plugins.disabled`` apply as to every plugin route. Each
request binds the store to the profile home it runs under. Scope ids contain ``:`` and ``/``, so ids
travel in the body or query, never in the path. A refused write answers 200 ``{ok: false, error}``
(the desktop transport reads 4xx/5xx as connection trouble); success is ``{ok: true, ...}``.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Optional

from fastapi import APIRouter, Body

log = logging.getLogger(__name__)

router = APIRouter()


def _store_module() -> Any:
    # This file is imported standalone (no package): reach the provider package through upstream's loader.
    from plugins.memory import import_provider_module

    return import_provider_module("vixi_scoped", "store")


def _store() -> Any:
    from hermes_constants import get_hermes_home

    return _store_module().ScopedStore(get_hermes_home())


def _guard(fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    store_mod = _store_module()
    try:
        return {"ok": True, **fn()}
    except store_mod.StoreError as exc:
        return {"ok": False, "error": str(exc)}


def _active_provider() -> str:
    try:
        from hermes_cli.config import load_config_readonly

        config = load_config_readonly()
    except (OSError, ValueError):
        return ""
    memory = config.get("memory") if isinstance(config, dict) else None
    return str(memory.get("provider") or "") if isinstance(memory, dict) else ""


def snapshot(store: Any) -> dict[str, Any]:
    """Everything the screen shows, in one read: scopes (with counts and note), facts, proposals, settings."""
    store_mod = _store_module()
    data = store.read()
    facts = []
    counts: dict[str, dict[str, int]] = {}
    for fact in data.get("facts", {}).values():
        status = fact.get("status", "active")
        if status == "active" and store_mod.is_expired(fact):
            status = "expired"
        tally = counts.setdefault(fact.get("scope", ""), {"active": 0, "archived": 0, "expired": 0})
        tally[status] = tally.get(status, 0) + 1
        facts.append({**fact, "status": status})
    from plugins.memory import import_provider_module

    names_mod = import_provider_module("vixi_scoped", "names")
    scopes = [{**scope, "counts": counts.get(sid, {"active": 0, "archived": 0, "expired": 0}),
               "note": data.get("notes", {}).get(sid), "broad_names": names_mod.broad_names(scope)}
              for sid, scope in data.get("scopes", {}).items()]
    # Live scopes first, most recently used first; archived ones last.
    scopes.sort(key=lambda s: s.get("last_active") or s.get("updated") or "", reverse=True)
    scopes.sort(key=lambda s: bool(s.get("archived")))
    return {
        "provider_active": _active_provider() == "vixi_scoped",
        "settings": store.settings(),
        "scopes": scopes,
        "facts": sorted(facts, key=lambda f: (f.get("scope", ""), not f.get("pinned"), f.get("created", ""))),
        "proposals": sorted(data.get("proposals", {}).values(), key=lambda p: p.get("created", ""), reverse=True),
    }


@router.get("/state")
def get_state() -> dict[str, Any]:
    store = _store()
    return _guard(lambda: snapshot(store))


@router.post("/facts/add")
def add_fact(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()

    def run() -> dict[str, Any]:
        fact, status, scope = store.add_fact(
            str(body.get("scope") or ""), str(body.get("text") or ""),
            sensitivity="sensitive" if body.get("sensitive") else "normal", until=body.get("until"),
            pinned=bool(body.get("pinned")), origin="screen")
        return {"fact": fact, "status": status, "scope": scope}

    return _guard(run)


@router.post("/facts/update")
def update_fact(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    changes = {k: body[k] for k in ("text", "pinned", "sensitivity", "status", "scope") if k in body}
    if "until" in body:
        changes["until"] = body.get("until") or None
    return _guard(lambda: {"fact": store.update_fact(str(body.get("id") or ""), **changes)})


@router.post("/facts/delete")
def delete_fact(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()

    def run() -> dict[str, Any]:
        store.delete_fact(str(body.get("id") or ""))
        return {"deleted": body.get("id")}

    return _guard(run)


@router.post("/scopes/add")
def add_scope(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    kind, name = str(body.get("kind") or "topic"), str(body.get("name") or "")

    def run() -> dict[str, Any]:
        with store.transaction() as data:
            scope = store.ensure_scope_in(data, f"{kind}:{name}")
            if isinstance(body.get("aliases"), list):
                scope["aliases"] = sorted({str(a).strip() for a in body["aliases"] if str(a).strip()})
            return {"scope": dict(scope)}

    return _guard(run)


@router.post("/scopes/update")
def update_scope(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    return _guard(lambda: {"scope": store.update_scope(
        str(body.get("id") or ""), name=body.get("name"),
        aliases=body.get("aliases") if isinstance(body.get("aliases"), list) else None,
        match=body.get("match") if isinstance(body.get("match"), dict) else None,
        archived=body.get("archived") if isinstance(body.get("archived"), bool) else None)})


@router.post("/notes/set")
def set_note(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    return _guard(lambda: {"note": store.set_note(str(body.get("scope") or ""), str(body.get("text") or ""),
                                                  session="screen")})


@router.post("/notes/clear")
def clear_note(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()

    def run() -> dict[str, Any]:
        store.clear_note(str(body.get("scope") or ""))
        return {"cleared": body.get("scope")}

    return _guard(run)


@router.post("/proposals/resolve")
def resolve_proposal(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    return _guard(lambda: store.resolve_proposal(
        str(body.get("id") or ""), bool(body.get("approve")), scope=body.get("scope") or None,
        text=body.get("text") or None))


@router.get("/export")
def export_store() -> dict[str, Any]:
    store = _store()
    return _guard(lambda: {"export": store.export()})


@router.post("/import")
def import_store(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    doc: Optional[dict[str, Any]] = body.get("export") if isinstance(body.get("export"), dict) else body
    return _guard(lambda: {"imported": store.import_document(doc or {})})


@router.post("/settings")
def save_settings(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    store = _store()
    return _guard(lambda: {"settings": store.save_settings(body)})
