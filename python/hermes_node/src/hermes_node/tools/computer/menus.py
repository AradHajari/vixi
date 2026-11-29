"""Application menus: list the items of a menu (and submenus) and make invoke_menu paths forgiving.

Measured on Freeform: the menu bar's items only appear in the accessibility tree once a menu has been opened, and the driver opens one with
invoke_menu on the menu's path. Menu items are labelled as the app labels them at that moment ("Undo Fill Setting", not "Undo"), so a path
that does not match exactly is resolved against the real items when exactly one fits."""

from __future__ import annotations

import asyncio
import re
from typing import Any

from hermes_node.tools import ToolError
from hermes_node.tools.computer.view import refused_as


def _norm(s: Any) -> str:
    return re.sub(r"[…\.\s]+$", "", str(s or "")).strip().lower()


def children(elements: list[dict[str, Any]], path: list[str]) -> list[dict[str, Any]] | None:
    """The items under `path` in a window tree ([] -> the menu bar titles), None when the path is not in the tree."""
    bar = next((i for i, e in enumerate(elements) if e.get("role") == "AXMenuBar"), None)
    if bar is None:
        return None
    depth = elements[bar].get("depth", 0) + 1                  # AXMenuBarItem
    if not path:
        return [{"label": e.get("label"), "enabled": e.get("enabled", True), "submenu": True} for e in elements[bar + 1:]
                if e.get("role") == "AXMenuBarItem" and e.get("depth") == depth]
    i = next((k for k in range(bar + 1, len(elements)) if elements[k].get("role") == "AXMenuBarItem" and elements[k].get("label") == path[0]), None)
    if i is None:
        return None
    for seg in path[1:]:
        depth += 2
        j = next((k for k in range(i + 1, len(elements)) if elements[k].get("role") == "AXMenuItem" and elements[k].get("depth") == depth
                  and elements[k].get("label") == seg), None)
        if j is None:
            return None
        i = j
    out = []
    for k in range(i + 1, len(elements)):
        e = elements[k]
        if e.get("role") in ("AXMenuBarItem", "AXMenuItem") and e.get("depth", 99) <= depth:
            break
        if e.get("role") == "AXMenuItem" and e.get("depth") == depth + 2:
            has_sub = k + 1 < len(elements) and elements[k + 1].get("role") == "AXMenu" and elements[k + 1].get("depth") == depth + 3
            out.append({"label": e.get("label"), "enabled": e.get("enabled", True), "submenu": has_sub})
    return out


class Menus:
    def __init__(self, acts: Any):
        self.acts, self.call = acts, acts.call

    async def items(self, pid: Any, wid: Any, path: list[str]) -> list[dict[str, Any]]:
        """Open the menu at `path` (nothing for the top level) and read its items, then close it."""
        if path:
            res = await self.call("invoke_menu", {"pid": pid, "window_id": wid, "path": path}, 15.0)
            if isinstance(res, dict) and refused_as(res, ""):
                raise ToolError("menu_not_found", f"'{' > '.join(path)}' is not a menu path")
            await asyncio.sleep(0.5)
        st = await self.call("get_window_state", {"pid": pid, "window_id": wid, "include_screenshot": False}, 15.0)
        out = children(st.get("elements") or [], path) if isinstance(st, dict) else None
        if path:                       # close it (one Escape per level)
            # desktop-scope only while the target app is frontmost (its open menu gets it); otherwise the Escape would cancel something
            # in the user's app, so it is addressed to the target app instead
            front = await self.acts.front_pid()
            esc = {"key": "escape", "scope": "desktop"} if front is not None and str(front) == str(pid) else \
                {"pid": pid, "window_id": wid, "key": "escape", "delivery_mode": "foreground"}
            for _ in range(len(path)):
                await self.call("press_key", esc, 8.0)
                await asyncio.sleep(0.15)
        if out is None:
            raise ToolError("menu_not_found", f"'{' > '.join(path)}' is not in the menu tree")
        return out

    async def list(self, args: dict[str, Any]) -> dict[str, Any]:
        path = [str(p) for p in (args.get("path") or [])]
        return {"path": path, "items": await self.items(args.get("pid"), args.get("window_id"), path)}

    async def resolve(self, pid: Any, wid: Any, path: list[str], bad: int) -> list[str] | list[dict[str, Any]]:
        """Fix segment `bad` of `path` against the real items: the one item that equals it ignoring case, or starts with it, or contains it.
        Returns the corrected path, or the list of real items when none (or several) fit."""
        real = await self.items(pid, wid, path[:bad])
        want = _norm(path[bad])
        for fit in (lambda l: _norm(l) == want, lambda l: _norm(l).startswith(want), lambda l: want in _norm(l)):
            hit = [r["label"] for r in real if fit(r["label"] or "")]
            if len(hit) == 1:
                return [*path[:bad], hit[0], *path[bad + 1:]]
        return real
