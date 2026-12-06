#!/usr/bin/env python3
"""Copy the 23-locale string table of the Chrome indicator (apps/browser-extension/src/page/overlay-i18n.ts) into the
Safari indicator (src/hermes_node/tools/vixi_overlay.js, between the STRINGS-BEGIN / STRINGS-END markers).

    python3 python/hermes_node/scripts/sync_overlay_strings.py           # rewrite
    python3 python/hermes_node/scripts/sync_overlay_strings.py --check   # exit 1 when they differ (tests/test_safari_overlay.py)
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
TS = REPO / "apps/browser-extension/src/page/overlay-i18n.ts"
JS = REPO / "python/hermes_node/src/hermes_node/tools/vixi_overlay.js"
KEYS = ("using", "takeover", "stop", "control", "handback", "stopped", "resume", "dismiss", "emulating", "dialog")
CURSOR_KEYS = (
    "click", "clickAny", "type", "typeAny", "typePw", "scrollDown", "scrollUp", "scrollTop", "scrollBottom", "hover", "hoverAny",
    "drag", "dragAny", "press", "pressAny", "open", "openAny", "back", "forward", "reload",
    "reading", "looking", "checking", "waiting", "viewing", "searching", "finishing", "working", "stillWorking",
    "dblclick", "dblclickAny", "rightclick", "rightclickAny", "upload", "select", "selectAny",
)


def ts_table(table: str = "STRINGS", keys: tuple[str, ...] = KEYS) -> dict[str, dict[str, str]]:
    """The rows of `export const <table>` (one locale per line) as {locale: {key: string}}."""
    src = TS.read_text(encoding="utf8")
    start = src.index(f"export const {table}")
    end = src.index("\n};", start)
    rows: dict[str, dict[str, str]] = {}
    for m in re.finditer(r'^\s*("?[\w-]+"?): \{(.*)\},\s*$', src[start:end], re.M):
        body = m.group(2).strip()
        # bare keys of a one-line object literal: `using: "..."` (values are always double-quoted strings)
        obj = json.loads("{" + re.sub(r'(?:(?<=^)|(?<=, ))([A-Za-z]+): ', r'"\1": ', body) + "}")
        rows[m.group(1).strip('"')] = {k: obj[k] for k in keys}
    return rows


def render(rows: dict[str, dict[str, str]], name: str = "STRINGS") -> str:
    lines = [f"  var {name} = {{"]
    for loc, o in rows.items():
        lines.append(f"    {json.dumps(loc)}: {json.dumps(o, ensure_ascii=False)},")
    lines.append("  };")
    return "\n".join(lines)


def current() -> str:
    return JS.read_text(encoding="utf8")


def synced() -> str:
    src = current()
    for tag, name, table, keys in (("STRINGS", "STRINGS", "STRINGS", KEYS), ("CURSOR-STRINGS", "CURSOR_STRINGS", "CURSOR_STRINGS", CURSOR_KEYS)):
        block = f"  // {tag}-BEGIN (generated)\n{render(ts_table(table, keys), name)}\n  // {tag}-END"
        src = re.sub(rf"  // {tag}-BEGIN \(generated\)\n.*?\n  // {tag}-END", lambda _m: block, src, flags=re.S)
    return src


if __name__ == "__main__":
    want = synced()
    if "--check" in sys.argv:
        sys.exit(0 if want == current() else 1)
    JS.write_text(want, encoding="utf8")
    print(f"wrote {len(ts_table())} locales to {JS}")
