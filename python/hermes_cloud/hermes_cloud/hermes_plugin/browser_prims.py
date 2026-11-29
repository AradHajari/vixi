"""Reliable, self-reporting browser_exec primitives (gateway side). The code that runs in the browser is
``browser_exec_runtime.py``; this module ships it with every call and marks failed calls as errors.

1. ``install_exec_wrapper``: upstream (tools/browser_use_cli.py) pipes the model's code into a fresh ``browser-harness``
   process per call through ``_run_cli_killing_process_group(cmd, code, env, timeout)``, the one place where the code and
   the final environment (``BU_NAME`` = the browser session, ``BH_AGENT_WORKSPACE``) are both known. The wrapper sends
   ``wrap_code(code, BU_NAME)`` instead: the runtime's helpers, then the model's code run by ``_vx_main`` with the
   session's saved Python state. The model's own code (what the trajectory, the UI step label and the URL policy see)
   is unchanged: only the CLI's stdin differs, and the runtime costs no prompt tokens.
2. ``mark_failed``: a browser_exec result with ``success: false``, a nonzero ``exit_code`` or a daemon/evaluate timeout
   gets ``"error": "FAILED: <reason>"`` as its first key, so upstream's ``_detect_tool_failure`` flags it (is_error) and
   the model reads the failure first instead of continuing as if the step worked.

Stdlib only; upstream is imported lazily, and a renamed upstream function leaves upstream's behaviour as it was.
"""
from __future__ import annotations

import json
import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

log = logging.getLogger("hermes_cloud.browser_prims")
_MARK = "_vixi_exec_wrapper"
RUNTIME_FILE = Path(__file__).with_name("browser_exec_runtime.py")


@lru_cache(maxsize=1)
def runtime_source() -> str:
    return RUNTIME_FILE.read_text(encoding="utf-8")


def wrap_code(code: str, key: str = "") -> str:
    """The program the CLI runs: the runtime (helpers + _vx_main), then the model's code as one string literal."""
    return (runtime_source() + "\n\n_vx_main(" + repr(code) + ", " + repr(key or "default") + ")\n")


def install_exec_wrapper() -> bool:
    """Wrap upstream's ``_run_cli_killing_process_group``; True when the wrapper is in place (also when it already was)."""
    try:
        import importlib
        mod = importlib.import_module("tools.browser_use_cli")
    except Exception:  # noqa: BLE001 - outside the gateway
        return False
    orig = getattr(mod, "_run_cli_killing_process_group", None)
    if not callable(orig):
        log.warning("browser prims: upstream has no _run_cli_killing_process_group; browser_exec keeps fresh state per call")
        return False
    if getattr(orig, _MARK, False):
        return True

    def _run_cli_killing_process_group(cmd, code, env, timeout, *a, **kw):
        try:
            wrapped = wrap_code(code, (env or {}).get("BU_NAME", "")) if isinstance(code, str) else code
        except Exception:  # noqa: BLE001 - the runtime file is missing: run the model's code as upstream does
            wrapped = code
        return orig(cmd, wrapped, env, timeout, *a, **kw)

    setattr(_run_cli_killing_process_group, _MARK, True)
    mod._run_cli_killing_process_group = _run_cli_killing_process_group
    return True


_TIMEOUT_RE = re.compile(r"(?:Runtime\.evaluate|[\w.]+) timed out(?: after [\d.]+s)?(?: waiting for the daemon)?|"
                         r"browser-use exec timed out after \d+s")
_EXC_RE = re.compile(r"^([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Timeout)\b.*)$", re.M)


def failure_reason(data: dict[str, Any]) -> str | None:
    """Why a browser_exec result failed, in one line; None when it did not."""
    failed = data.get("success") is False
    code = data.get("exit_code")
    if isinstance(code, int) and code != 0:
        failed = True
    stderr = str(data.get("stderr") or "")
    out = str(data.get("output") or "")
    timeout = _TIMEOUT_RE.search(stderr) or _TIMEOUT_RE.search(out)
    if not failed and not timeout:
        return None
    if timeout and not failed:
        return f"{timeout.group(0)} (the step may not have happened)"
    excs = _EXC_RE.findall(stderr) or _EXC_RE.findall(out)
    if excs:
        return excs[-1].strip()[:300]
    if timeout:
        return timeout.group(0)
    last = [ln.strip() for ln in stderr.splitlines() if ln.strip()]
    if last:
        return last[-1][:300]
    return f"exit code {code}" if code not in (None, 0) else "the call failed"


def mark_failed(result: Any) -> str | None:
    """``result`` with ``"error": "FAILED: <reason>"`` first when the browser_exec call failed; None otherwise (also
    when it already carries an ``error``: upstream's own tool_error results are flagged already)."""
    if not isinstance(result, str) or not result.lstrip().startswith("{"):
        return None
    try:
        data = json.loads(result)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("error"):
        return None
    reason = failure_reason(data)
    if not reason:
        return None
    return json.dumps({"error": f"FAILED: {reason}", **data}, ensure_ascii=False)
