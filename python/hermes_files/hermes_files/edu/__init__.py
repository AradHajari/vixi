"""Education toolkit (Vixi AI for Education, docs/education/CONTRACT.md §5): CAS checks with steps (``cas``), the
graph expression grammar shared with the apps (``expr``, ``graphspec``), static plots (``plot``), printable PDFs with
typeset math (``pdf``, ``mathrender``) and audio recaps (``audio``).

CLI: ``hermes-files edu <op> --spec F.json [--out PATH]`` with op one of math, verify, graph-check, plot, pdf, audio.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ..util import ToolError

OPS = ("math", "verify", "graph-check", "plot", "pdf", "audio")


def run(op: str, spec: dict[str, Any], out: str | None) -> dict[str, Any]:
    if op == "math":
        from .cas import run as cas_run

        return cas_run(spec)
    if op == "verify":
        from .cas import verify

        items = spec.get("items")
        if not isinstance(items, list):
            raise ToolError("bad_args", "items must be a list")
        return verify(items)
    if op == "graph-check":
        from .graphspec import SpecError, sample_warnings, validate

        try:
            g, warnings = validate(spec.get("spec", spec))
        except SpecError as e:
            raise ToolError("bad_args", str(e)) from None
        try:
            warnings += sample_warnings(g)
        except Exception as e:  # noqa: BLE001 - sampling is advisory
            warnings.append(f"could not sample: {e}")
        return {"ok": True, "spec": g, "warnings": warnings}
    if not out:
        raise ToolError("bad_args", f"edu {op} needs --out")
    if op == "plot":
        from .plot import render

        return render(spec.get("spec", spec), str(spec.get("format") or Path(out).suffix.lstrip(".") or "png"), Path(out),
                      float(spec.get("width") or 6.4), float(spec.get("height") or 4.8))
    if op == "pdf":
        from .pdf import export

        return export(spec, Path(out))
    if op == "audio":
        from .audio import recap

        return recap(spec, Path(out))
    raise ToolError("bad_args", f"edu op must be one of {', '.join(OPS)}")
