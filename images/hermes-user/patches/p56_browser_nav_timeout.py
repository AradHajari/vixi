"""p56: browser_exec page navigations may wait longer than browser-harness's 5 s IPC default (default 45 s since M2.6; VIXI_BROWSER_NAV_TIMEOUT_S=0 turns it off).

browser-harness sends every CDP call to its daemon with a 5 s response timeout (``helpers.py``
``DEFAULT_IPC_RESPONSE_TIMEOUT_SECONDS``); screenshots already get 60 s. ``Page.navigate`` only answers once the new
page's response has started, so a slow site (a government data portal, a big PDF, a cold CDN, a busy proxy) failed
``new_tab(url)`` / ``goto_url(url)`` with "Page.navigate timed out after 5s waiting for the daemon" although the page
would have loaded (GAIA / FRAMES / AssistantBench runs, lane w2-research, 2026-11-20: the agent gave up on the browser
and fell back to curl).

Flag: ``VIXI_BROWSER_NAV_TIMEOUT_S=<seconds>`` in the agent's environment: unset = 45 s (default ON since M2.6); 0 / off / false /
no = upstream behaviour. A short preamble on every ``browser_exec`` call (next to upstream's own
``_OWN_TAB_PREAMBLE``) rebinds the helpers module's ``cdp`` so ``Page.navigate`` / ``Page.reload`` /
``Page.navigateToHistoryEntry`` wait up to that many seconds; every other call keeps upstream's timeout and the user's own
``cdp(...)`` calls are untouched. Idempotent per process. Renumbered from p41 (lane w2-research-resume overlay, quality-web).
"""
from pathlib import Path

from install import edit, must_contain

CLI = "tools/browser_use_cli.py"

PREAMBLE = '''# Vixi p56: navigations may wait VIXI_BROWSER_NAV_TIMEOUT_S (browser-harness's IPC default is 5 s); default 45 s, VIXI_BROWSER_NAV_TIMEOUT_S=0 turns it off
_VIXI_NAV_PREAMBLE = (
    "try:\\n"
    "    _vg = goto_url.__globals__\\n"
    "    if not getattr(_vg.get('cdp'), '_vixi_nav', False):\\n"
    "        _vc = _vg['cdp']\\n"
    "        def _vixi_cdp(method, session_id=None, _response_timeout=None, **params):\\n"
    "            t = _vg.get('DEFAULT_IPC_RESPONSE_TIMEOUT_SECONDS', 5.0) if _response_timeout is None else _response_timeout\\n"
    "            if method in ('Page.navigate', 'Page.reload', 'Page.navigateToHistoryEntry'):\\n"
    "                t = max(t, __VIXI_NAV_S__)\\n"
    "            return _vc(method, session_id=session_id, _response_timeout=t, **params)\\n"
    "        _vixi_cdp._vixi_nav = True\\n"
    "        _vg['cdp'] = _vixi_cdp\\n"
    "except Exception:\\n"
    "    pass\\n"
)


def _vixi_nav_preamble() -> str:
    """The navigation-timeout preamble: 45 s when VIXI_BROWSER_NAV_TIMEOUT_S is unset or not a number; "" when it is 0 / off / false / no."""
    raw = (os.environ.get("VIXI_BROWSER_NAV_TIMEOUT_S") or "").strip().lower()
    if raw in ("off", "false", "no"):
        return ""
    try:
        seconds = float(raw) if raw else 45.0
    except ValueError:
        seconds = 45.0
    if seconds <= 0:
        return ""
    return _VIXI_NAV_PREAMBLE.replace("__VIXI_NAV_S__", repr(min(seconds, 300.0)))


'''
DEF_OLD = '''def browser_exec(code: str, session: str = "", timeout_s: int = _DEFAULT_TIMEOUT_S,'''
DEF_NEW = PREAMBLE + DEF_OLD
USE_OLD = '''    if session and not private_browser:
        code = _OWN_TAB_PREAMBLE + code
'''
USE_NEW = USE_OLD + '''    code = _vixi_nav_preamble() + code  # Vixi p56
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / CLI, (DEF_OLD, DEF_NEW), (USE_OLD, USE_NEW))]


def verify(root: Path) -> None:
    must_contain(root / CLI, "_VIXI_NAV_PREAMBLE = (", "code = _vixi_nav_preamble() + code  # Vixi p56")
